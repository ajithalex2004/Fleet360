/**
 * Starting a shift in the Driver App puts the driver on the dispatch list; signing out takes them off. Over the
 * real routes and PostgreSQL with RLS. Cleanup deletes only the records created here.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

const who = vi.hoisted(() => ({ tenantId: '', userId: '' }));
vi.mock('@/lib/driver-session', () => {
  const ctx = async () => ({ ...who, plan: '', role: 'DRIVER' });
  return { getDriverTenantContext: ctx, requireDriverSession: ctx, requireDriverSessionForTenant: ctx };
});

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { getEligibleCandidates } from '@/lib/dispatch/eligibility';
import { endDriverShift } from '@/lib/dispatch/driver-shift';
import type { DispatchJob } from '@/lib/dispatch/types';
import { POST as startShift } from '@/app/api/driver-app/shift/current/route';
import { POST as endShift } from '@/app/api/driver-app/shift/[id]/end/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, driverId, loginId, van, truck, dispatchJob] = Array.from({ length: 6 }, () => crypto.randomUUID());
const call = (body: unknown) => new NextRequest('http://localhost/api/x', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'x-tenant-id': tenant, 'x-user-id': who.userId, 'x-user-role': 'DRIVER', 'content-type': 'application/json' },
});
const sql = <T>(q: string, ...v: unknown[]) => withPlatformAdmin(prisma, (tx) => tx.$queryRawUnsafe<T[]>(q, ...v));
const row = async () => (await sql<Record<string, unknown>>(`SELECT * FROM driver_availability WHERE driver_id = $1`, driverId))[0];
const offeredFor = async (serviceType: string) =>
  (await withTenantRls(prisma, tenant, () =>
    getEligibleCandidates({ id: dispatchJob, tenantId: tenant, serviceType, metadata: {} } as unknown as DispatchJob, 50, false))).map((c) => c.driverId);
const start = async (vehicleId: string, startOdometer = 1000) => {
  const res = await startShift(call({ vehicleId, startOdometer }));
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(201);
  return body.shift.id as string;
};

describe.skipIf(!hasDb)('driver shift and dispatch', () => {
  beforeAll(async () => {
    Object.assign(who, { tenantId: tenant, userId: driverId });
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.tenant.create({ data: { id: tenant, name: `DSH ${tenant}`, code: `DSH${tenant.slice(0, 8)}`, domain: `${tenant}.example.com`, isActive: true } });
      await tx.$executeRawUnsafe(`INSERT INTO drivers (id, tenant_id, name, status, updated_at) VALUES ($1, $2, 'Shift Driver', 'ACTIVE', NOW())`, driverId, tenant);
      for (const [id, vehicleUsage] of [[van, 'STAFF'], [truck, 'LOGISTICS']]) {
        await tx.vehicle.create({ data: { id, tenantId: tenant, licensePlate: `S-${id.slice(0, 8)}`, vehicleUsage, status: 'ACTIVE', assignedDriverId: driverId } as never });
      }
    });
  }, 60_000);

  beforeEach(async () => {
    who.userId = driverId;
    await endDriverShift({ tenantId: tenant, userId: driverId });
    await sql(`UPDATE vehicles SET status = 'ACTIVE' WHERE tenant_id = $1 RETURNING id`, tenant);
  });

  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      for (const t of ['driver_availability', 'dispatch_jobs', 'logistics_drayage_jobs', 'shifts', 'vehicles', 'drivers']) {
        await tx.$executeRawUnsafe(`DELETE FROM ${t} WHERE tenant_id::text = $1`, tenant);
      }
      await tx.user.deleteMany({ where: { id: loginId } });
      await tx.tenant.deleteMany({ where: { id: tenant } });
    });
  });

  it('starting a shift makes the driver available with their vehicle, ending it takes them off', async () => {
    const shiftId = await start(van, 12345);
    expect(await row()).toMatchObject({ status: 'AVAILABLE', vehicle_id: van, service_types: ['PASSENGER'] });
    const [v] = await sql<{ status: string; odo: string }>(`SELECT status, odometer_reading::text AS odo FROM vehicles WHERE id = $1`, van);
    expect(v).toEqual({ status: 'AVAILABLE', odo: '12345' });
    expect(await offeredFor('PASSENGER')).toHaveLength(1);

    const ended = await endShift(call({}), { params: Promise.resolve({ id: shiftId }) });
    expect(ended.status).toBe(200);
    expect(await row()).toMatchObject({ status: 'OFF_DUTY' });
    expect(await offeredFor('PASSENGER')).toEqual([]);
  });

  it('signing out closes the shift, also for a profile linked to a separate login', async () => {
    await withPlatformAdmin(prisma, (tx) => tx.user.create({ data: { id: loginId, email: `${loginId}@example.com`, firstName: 'Shift', username: loginId, updatedAt: new Date() } as never }));
    await sql(`UPDATE drivers SET user_id = $2 WHERE id = $1 RETURNING id`, driverId, loginId);
    who.userId = loginId;
    await start(van);
    expect(await row()).toMatchObject({ status: 'AVAILABLE' });
    await endDriverShift({ tenantId: tenant, userId: loginId });
    expect(await row()).toMatchObject({ status: 'OFF_DUTY' });
    expect(await sql(`SELECT id FROM shifts WHERE tenant_id::text = $1 AND status = 'ACTIVE'`, tenant)).toEqual([]);
  });

  it('offers a truck driver freight only, and nothing while on a container job', async () => {
    await start(truck);
    expect(await offeredFor('PASSENGER')).toEqual([]);
    expect(await offeredFor('FREIGHT')).toHaveLength(1);
    await sql(
      `INSERT INTO logistics_drayage_jobs (id, tenant_id, job_code, status, customer_name, terminal_name, warehouse_name, container_number, assigned_driver_id)
       VALUES ($1, $2, 'DRY-L1-9999', 'IN_TRANSIT', 'C', 'T', 'W', 'ABCU1234567', $3) RETURNING id`, `job-${tenant.slice(0, 12)}`, tenant, driverId);
    expect(await offeredFor('FREIGHT')).toEqual([]);
    await sql(`UPDATE logistics_drayage_jobs SET status = 'COMPLETED' WHERE tenant_id = $1 RETURNING id`, tenant);
    expect(await offeredFor('FREIGHT')).toHaveLength(1);
  });

  it('keeps a driver busy on their dispatch job, and a vehicle in repair in repair', async () => {
    await start(van);
    await sql(`INSERT INTO dispatch_jobs (id, tenant_id, service_type, status) VALUES ($1, $2, 'PASSENGER', 'IN_PROGRESS') RETURNING id`, dispatchJob, tenant);
    await sql(`UPDATE driver_availability SET status = 'BUSY', current_job_id = $2::uuid WHERE driver_id = $1 RETURNING driver_id`, driverId, dispatchJob);
    await sql(`UPDATE vehicles SET status = 'MAINTENANCE' WHERE id = $1 RETURNING id`, van);
    await start(van);
    expect(await row()).toMatchObject({ status: 'BUSY' });
    expect((await sql<{ status: string }>(`SELECT status FROM vehicles WHERE id = $1`, van))[0].status).toBe('MAINTENANCE');
  });
});
