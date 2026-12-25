/**
 * A vehicle's fleet status through its repair, over the real routes and
 * PostgreSQL with RLS: held while in the workshop, released when it leaves,
 * and never taken from a rental, a grounding or another tenant.
 *
 * Cleanup deletes only the records created by this suite.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { runAsTenant } from '@/lib/rls-scope';
import { POST as create } from '@/app/api/maintenance-requests/route';
import { PATCH as patch, DELETE as remove } from '@/app/api/maintenance-requests/[id]/route';
import { POST as inspect } from '@/app/api/maintenance/[id]/quality-inspection/route';
import { FleetMaintenanceConsumer } from '@/events/consumers/fleet-maintenance.consumer';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const tenant = crypto.randomUUID();
const other = crypto.randomUUID();
const tag = Date.now().toString().slice(-7);

const call = (method: string, body?: unknown, tenantId = tenant) => new NextRequest('http://localhost/api/x', {
  method,
  headers: { 'x-tenant-id': tenantId, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const at = (id: string) => ({ params: Promise.resolve({ id }) });

let n = 0;
async function vehicle(status: string | null = 'AVAILABLE', extra: { isActive?: boolean } = {}): Promise<string> {
  const id = crypto.randomUUID();
  await withPlatformAdmin(prisma, (tx) => tx.vehicle.create({
    data: { id, tenantId: tenant, licensePlate: `MVS-${tag}-${++n}`, vin: `MVS-${tag}-${n}`, status, isActive: true, ...extra },
  }));
  return id;
}
const read = (id: string) => withPlatformAdmin(prisma, (tx) =>
  tx.vehicle.findUniqueOrThrow({ where: { id }, select: { status: true, isActive: true } }));
const status = async (id: string) => (await read(id)).status;

async function request(vehicleId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await create(call('POST', { vehicleId, description: 'Brakes', maintenanceType: 'CORRECTIVE', ...extra }));
  expect(res.status).toBe(201);
  return (await res.json()).id;
}
async function move(id: string, to: string) {
  const res = await patch(call('PATCH', { status: to }), at(id));
  expect(res.status).toBe(200);
}
const qc = (id: string, overallResult: string) => inspect(call('POST', {
  overallResult, inspectorName: 'QA', checklist: [{ id: 'c1', item: 'Brakes', result: overallResult }],
}), at(id));
/** Passes the inspection, then completes the repair. */
async function finish(id: string) {
  expect((await qc(id, 'PASS')).status).toBe(201);
  await move(id, 'Maintenance Completed');
}

describe.skipIf(!hasDb)('vehicle status through a repair (Postgres)', () => {
  beforeAll(() => withPlatformAdmin(prisma, async (tx) => {
    await tx.tenant.createMany({ data: [tenant, other].map((id, i) => ({ id, name: `MVS ${tag}-${i}`, code: `MVS${tag}${i}`, domain: `mvs-${tag}-${i}.example.com`, isActive: true })) });
  }));
  afterAll(() => withPlatformAdmin(prisma, async (tx) => {
    const where = { tenantId: { in: [tenant, other] } };
    await tx.$executeRawUnsafe(`DELETE FROM service_tickets WHERE tenant_id = $1`, tenant);
    await tx.qualityInspection.deleteMany({ where });
    await tx.statusHistory.deleteMany({ where });
    await tx.maintenanceRequest.deleteMany({ where });
    await tx.vehicle.deleteMany({ where });
    await tx.tenant.deleteMany({ where: { id: { in: [tenant, other] } } });
  }));

  it('is held from repair start and released on completion, before any invoice', async () => {
    const v = await vehicle();
    const r = await request(v);
    await move(r, 'Under Estimation');
    expect(await status(v)).toBe('AVAILABLE'); // still on the road while being quoted
    await move(r, 'Under Maintenance');
    expect(await status(v)).toBe('MAINTENANCE');
    await move(r, 'Quality Inspection');
    expect(await status(v)).toBe('MAINTENANCE');
    await finish(r);
    expect(await read(v)).toEqual({ status: 'AVAILABLE', isActive: true });
  });

  it('follows the quality inspection', async () => {
    const v = await vehicle('IN_USE');
    const r = await request(v);
    await move(r, 'Under Maintenance');
    expect((await qc(r, 'FAIL')).status).toBe(201);
    expect(await status(v)).toBe('MAINTENANCE');
    expect((await qc(r, 'PASS')).status).toBe(201);
    expect(await status(v)).toBe('AVAILABLE');
    // Sent back after the pass: it needs a new inspection.
    await move(r, 'Under Maintenance');
    for (const to of ['Ready For Service', 'MAINTENANCE_COMPLETED', 'Invoice Submitted', 'Closed']) {
      expect((await patch(call('PATCH', { status: to }), at(r))).status).toBe(409);
    }
    expect(await status(v)).toBe('MAINTENANCE');
  });

  it('stays held until the last of two repairs is finished', async () => {
    const v = await vehicle();
    const [a, b] = [await request(v), await request(v)];
    await move(a, 'Under Maintenance');
    await move(b, 'Under Maintenance');
    await finish(a);
    expect(await status(v)).toBe('MAINTENANCE');
    // The first job's invoice must not release it either.
    const consumer = new FleetMaintenanceConsumer() as unknown as { handle(e: unknown): Promise<void> };
    await runAsTenant(tenant, () => consumer.handle({ data: { vehicleId: v, requestId: a } }));
    expect(await status(v)).toBe('MAINTENANCE');
    await finish(b);
    expect(await status(v)).toBe('AVAILABLE');
  });

  it('releases once when two repairs finish at the same moment', async () => {
    const v = await vehicle();
    const [a, b] = [await request(v), await request(v)];
    await move(a, 'Under Maintenance');
    await move(b, 'Under Maintenance');
    await Promise.all([finish(a), finish(b)]);
    expect(await status(v)).toBe('AVAILABLE');
  });

  it('invoice still releases a vehicle left in maintenance', async () => {
    const v = await vehicle('MAINTENANCE');
    const consumer = new FleetMaintenanceConsumer() as unknown as { handle(e: unknown): Promise<void> };
    await runAsTenant(tenant, () => consumer.handle({ data: { vehicleId: v, requestId: 'x' } }));
    expect(await status(v)).toBe('AVAILABLE');
  });

  it.each(['RENTED', 'RESERVED', 'GROUNDED', 'SOLD'])('leaves a %s vehicle as it is', async (s) => {
    const v = await vehicle(s);
    const r = await request(v);
    await move(r, 'Under Maintenance');
    expect(await status(v)).toBe(s);
    await finish(r);
    expect(await status(v)).toBe(s);
  });

  it('becomes GROUNDED, not AVAILABLE, while a critical ticket is open', async () => {
    const v = await vehicle();
    const r = await request(v);
    await move(r, 'Under Maintenance');
    await withPlatformAdmin(prisma, (tx) => tx.$executeRawUnsafe(
      `INSERT INTO service_tickets (tenant_id, vehicle_id, title, status, priority, ticket_type, requestor_id) VALUES ($1, $2, 'Brake defect', 'Pending', 'Critical', 'MAINTENANCE', 'it-user')`, tenant, v));
    await finish(r);
    expect(await read(v)).toEqual({ status: 'GROUNDED', isActive: false });
  });

  it('is released when the request is deleted, sent back, or moved to another vehicle', async () => {
    const [v1, v2, v3] = [await vehicle(), await vehicle(), await vehicle()];
    const [r1, r2] = [await request(v1, { status: 'Under Maintenance' }), await request(v2)];
    expect(await status(v1)).toBe('MAINTENANCE');
    expect((await remove(call('DELETE'), at(r1))).status).toBe(200);
    expect(await status(v1)).toBe('AVAILABLE');
    await move(r2, 'Under Maintenance');
    expect((await patch(call('PATCH', { vehicleId: v3 }), at(r2))).status).toBe(200);
    expect([await status(v2), await status(v3)]).toEqual(['AVAILABLE', 'MAINTENANCE']);
    await move(r2, 'Under Estimation');
    expect(await status(v3)).toBe('AVAILABLE');
  });

  it("does not touch another tenant's vehicle or request", async () => {
    const v = await vehicle();
    const r = await request(v);
    expect((await patch(call('PATCH', { status: 'Under Maintenance' }, other), at(r))).status).toBe(404);
    expect(await status(v)).toBe('AVAILABLE');
  });
});
