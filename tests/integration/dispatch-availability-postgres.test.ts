/**
 * Driver check-in and shift end over the real route and PostgreSQL with RLS.
 * Driver and vehicle ids are text columns; comparing them as uuid failed every
 * check-in. Cleanup deletes only the records created here.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { GET, PATCH, POST } from '@/app/api/dispatch/availability/route';
import { POST as postLocation } from '@/app/api/dispatch/location/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, otherTenant, driverId, freeVan, repairVan] = Array.from({ length: 5 }, () => crypto.randomUUID());
const call = (method: string, body?: unknown, tenantId = tenant) => new NextRequest('http://localhost/api/dispatch/availability', {
  method, ...(body ? { body: JSON.stringify(body) } : {}),
  headers: { 'x-tenant-id': tenantId, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
});
const vehicleStatus = async (id: string) => (await withPlatformAdmin(prisma, (tx) => tx.vehicle.findFirst({ where: { id }, select: { status: true } })))?.status;

describe.skipIf(!hasDb)('driver availability', () => {
  beforeAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.tenant.createMany({ data: [tenant, otherTenant].map((id) => ({ id, name: `DAV ${id}`, code: `DAV${id.slice(0, 8)}`, domain: `${id}.example.com`, isActive: true })) });
      await tx.$executeRawUnsafe(`INSERT INTO drivers (id, tenant_id, name, status, updated_at) VALUES ($1, $2, 'Test Driver', 'ACTIVE', NOW())`, driverId, tenant);
      for (const [id, status] of [[freeVan, 'IN_USE'], [repairVan, 'MAINTENANCE']]) {
        await tx.vehicle.create({ data: { id, tenantId: tenant, licensePlate: `T-${id.slice(0, 8)}`, status } as never });
      }
    });
  }, 60_000);

  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM vehicle_locations WHERE tenant_id = $1`, tenant);
      await tx.$executeRawUnsafe(`DELETE FROM driver_availability WHERE driver_id = $1`, driverId);
      await tx.$executeRawUnsafe(`DELETE FROM drivers WHERE id = $1`, driverId);
      await tx.vehicle.deleteMany({ where: { id: { in: [freeVan, repairVan] } } });
      await tx.tenant.deleteMany({ where: { id: { in: [tenant, otherTenant] } } });
    });
  });

  it('checks a driver in, lists them with their vehicle, and ends the shift', async () => {
    const checkIn = await POST(call('POST', { driverId, vehicleId: freeVan }));
    expect(await checkIn.json()).toEqual({ ok: true, driverId, status: 'AVAILABLE' });
    expect(checkIn.status).toBe(201);
    expect(await vehicleStatus(freeVan)).toBe('AVAILABLE');

    for (const lat of [25.1, 25.2]) expect((await postLocation(call('POST', { vehicleId: freeVan, lat, lng: 55.3 }))).status).toBe(200);
    const list = await (await GET(call('GET'))).json();
    expect(list.total).toBe(1);
    expect(list.data[0]).toMatchObject({ driver_id: driverId, vehicle_reg: `T-${freeVan.slice(0, 8)}` });
    expect(Number(list.data[0].last_lat)).toBe(25.2);

    const end = await PATCH(call('PATCH', { driverId, status: 'OFF_DUTY', vehicleId: freeVan }));
    expect(await end.json()).toEqual({ ok: true, driverId, status: 'OFF_DUTY' });
  });

  it('does not take a vehicle out of repair', async () => {
    expect((await POST(call('POST', { driverId, vehicleId: repairVan }))).status).toBe(201);
    expect((await PATCH(call('PATCH', { driverId, status: 'BREAK', vehicleId: repairVan }))).status).toBe(200);
    expect(await vehicleStatus(repairVan)).toBe('MAINTENANCE');
  });

  it("rejects another company's driver and an unknown id with 404", async () => {
    expect((await POST(call('POST', { driverId }, otherTenant))).status).toBe(404);
    expect((await POST(call('POST', { driverId: 'not-a-uuid' }))).status).toBe(404);
  });
});
