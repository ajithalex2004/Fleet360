/**
 * A PM plan through two services over the real routes and PostgreSQL with
 * RLS. Cleanup deletes only the records created by this suite.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { POST as generate } from '@/app/api/maintenance/pm-plans/[id]/generate-requests/route';
import { PATCH as patch } from '@/app/api/maintenance-requests/[id]/route';
import { POST as inspect } from '@/app/api/maintenance/[id]/quality-inspection/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, other, planId, vehicleId] = Array.from({ length: 4 }, () => crypto.randomUUID());
const tag = Date.now().toString().slice(-7);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

const call = (method: string, body?: unknown, tenantId = tenant) => new NextRequest('http://localhost/api/x', {
  method,
  headers: { 'x-tenant-id': tenantId, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const run = async () => (await generate(call('POST'), at(planId))).json() as Promise<{ created: number; requestIds: string[] }>;
const read = (id: string) => withPlatformAdmin(prisma, (tx) => tx.maintenanceRequest.findUniqueOrThrow({ where: { id } }));

async function service(id: string) {
  expect((await patch(call('PATCH', { status: 'Under Maintenance' }), at(id))).status).toBe(200);
  expect((await patch(call('PATCH', { status: 'Maintenance Completed' }), at(id))).status).toBe(409);
  expect((await inspect(call('POST', { overallResult: 'PASS', inspectorName: 'QA', checklist: [{ item: 'Oil', result: 'PASS' }] }), at(id))).status).toBe(201);
  expect((await run()).created).toBe(0); // passed, but not completed yet
  expect((await patch(call('PATCH', { status: 'Maintenance Completed' }), at(id))).status).toBe(200);
}

describe.skipIf(!hasDb)('a PM plan repeats (Postgres)', () => {
  beforeAll(() => withPlatformAdmin(prisma, async (tx) => {
    await tx.tenant.createMany({ data: [tenant, other].map((id, i) => ({ id, name: `PMR ${tag}-${i}`, code: `PMR${tag}${i}`, domain: `pmr-${tag}-${i}.example.com`, isActive: true })) });
    await tx.vehicle.create({ data: { id: vehicleId, tenantId: tenant, licensePlate: `PMR-${tag}`, vin: `PMR-${tag}`, status: 'AVAILABLE', isActive: true, odometerReading: 20_100n } });
    await tx.maintenancePlan.create({ data: {
      id: planId, tenantId: tenant, name: 'Oil service', maintenanceType: 'PREVENTIVE', applicability: { allVehicles: true }, isActive: true,
      triggers: { create: [
        { triggerType: 'CALENDAR', intervalValue: 180, intervalUnit: 'DAYS' },
        { triggerType: 'ODOMETER', intervalValue: 10_000, intervalUnit: 'KM' },
      ] },
      scheduleItems: { create: [{ tenantId: tenant, vehicleId, lastServiceDate: daysAgo(200), lastOdometerKm: 10_000, status: 'UPCOMING' }] },
    } });
  }));
  afterAll(() => withPlatformAdmin(prisma, async (tx) => {
    const where = { tenantId: { in: [tenant, other] } };
    await tx.qualityInspection.deleteMany({ where });
    await tx.statusHistory.deleteMany({ where });
    await tx.maintenanceRequest.deleteMany({ where });
    await tx.pMScheduleItem.deleteMany({ where });
    await tx.pMTrigger.deleteMany({ where: { planId } });
    await tx.maintenancePlan.deleteMany({ where });
    await tx.vehicle.deleteMany({ where });
    await tx.tenant.deleteMany({ where: { id: { in: [tenant, other] } } });
  }));

  it('creates one request per service, and another when the next is due', async () => {
    // Two clicks at once still create one.
    const both = await Promise.all([run(), run()]);
    expect(both.map((r) => r.created).sort()).toEqual([0, 1]);
    const first = both.flatMap((r) => r.requestIds)[0];
    expect(await read(first)).toMatchObject({ vehicleId, status: 'Requested', maintenanceJobs: ['Oil service'], odometer: 20_100n, priority: 'HIGH' });

    await service(first);
    const done = await read(first);
    expect(done.completionDate).toBeInstanceOf(Date);
    expect((await run()).created).toBe(0); // just serviced

    // Invoicing sends a new date; the service keeps its own.
    expect((await patch(call('PATCH', { status: 'INVOICE_SUBMITTED', completionDate: '2030-01-01' }), at(first))).status).toBe(200);
    expect((await read(first)).completionDate).toEqual(done.completionDate);

    await withPlatformAdmin(prisma, (tx) => tx.vehicle.update({ where: { id: vehicleId }, data: { odometerReading: 30_200n } }));
    const again = await run();
    expect(again.created).toBe(1);
    expect(again.requestIds[0]).not.toBe(first);
  });

  it("refuses another tenant's plan, and one switched off", async () => {
    expect((await generate(call('POST', undefined, other), at(planId))).status).toBe(404);
    await withPlatformAdmin(prisma, (tx) => tx.maintenancePlan.update({ where: { id: planId }, data: { isActive: false } }));
    expect((await generate(call('POST'), at(planId))).status).toBe(409);
  });
});
