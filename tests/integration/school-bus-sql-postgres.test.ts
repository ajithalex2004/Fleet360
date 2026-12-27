/**
 * Students, attendance, driver scores and pre-trip checks through the real
 * handlers and PostgreSQL with RLS. Every one of them used SQL that PostgreSQL
 * rejects (text = uuid, date >= text, a missing column, ON CONFLICT without its
 * index predicate). Cleanup deletes only the records created here.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Only the staff transport session check is replaced; the queries are real.
vi.mock('@/lib/bus-ops/access', () => ({ requireBusOpsRequest: async () => null }));

import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import * as students from '@/app/api/school-bus/students/route';
import * as student from '@/app/api/school-bus/students/[id]/route';
import * as attendance from '@/app/api/school-bus/attendance/route';
import * as scores from '@/app/api/school-bus/driver-scores/route';
import * as pretrip from '@/app/api/school-bus/trips/[id]/pretrip-check/route';
import * as busOpsPretrip from '@/app/api/bus-ops/schedules/[id]/pretrip-check/route';
import { PRETRIP_CHECKLIST } from '@/lib/bus-pretrip-checklist';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, other, route, otherRoute, bus, trip, staffRoute, schedule] = Array.from({ length: 8 }, () => crypto.randomUUID());
const call = (method: string, path: string, body?: unknown, t = tenant) => new NextRequest(`http://localhost/api/${path}`, {
  method, ...(body ? { body: JSON.stringify(body) } : {}),
  headers: { 'x-tenant-id': t, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
});
const at = (id: string) => ({ params: Promise.resolve({ id }) });
async function ok(res: Response, status = 200) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(status);
  return body;
}
const enrol = (body: Record<string, unknown>, t = tenant) => students.POST(call('POST', 'school-bus/students', { firstName: 'Mona', lastName: 'Ali', ...body }, t));

describe.skipIf(!hasDb)('school bus endpoints on PostgreSQL', () => {
  beforeAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.tenant.createMany({ data: [tenant, other].map((id) => ({ id, name: `SBQ ${id}`, code: `SBQ${id.slice(0, 8)}`, domain: `${id}.example.com`, isActive: true })) });
      for (const [id, t, n] of [[route, tenant, 'Route A'], [otherRoute, other, 'Route B']]) {
        await tx.$executeRawUnsafe(`INSERT INTO school_bus_routes (id, tenant_id, route_name, departure_time) VALUES ($1::uuid, $2, $3, '07:00')`, id, t, n);
      }
      await tx.vehicle.create({ data: { id: bus, tenantId: tenant, licensePlate: `T-${bus.slice(0, 8)}`, status: 'AVAILABLE' } as never });
      // Driver with an id: two trips, the first with two incidents. One driver by name only.
      for (const [id, driverId, driver, date] of [
        [trip, 'drv-1', 'Ahmed', '2026-10-01'], [crypto.randomUUID(), 'drv-1', 'Ahmed', '2026-10-31'],
        [crypto.randomUUID(), 'drv-1', 'Ahmed', '2026-11-01'], [crypto.randomUUID(), null, 'Omar', '2026-10-05'],
      ]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO school_bus_trips (id, tenant_id, route_id, vehicle_id, driver_id, driver_name, scheduled_date, status, distance_km, students_total, speeding_events)
           VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7::date, 'COMPLETED', 12.5, 10, 1)`, id, tenant, route, bus, driverId, driver, date);
      }
      await tx.$executeRawUnsafe(`INSERT INTO school_bus_trip_events (tenant_id, trip_id, event_type) VALUES ($1, $2::uuid, 'INCIDENT'), ($1, $2::uuid, 'INCIDENT')`, tenant, trip);
      await tx.busRoute.create({ data: { id: staffRoute, tenantId: tenant, name: `SBQ ${staffRoute}`, origin: 'A', destination: 'B' } as never });
      await tx.tripSchedule.create({ data: {
        id: schedule, tenantId: tenant, routeId: staffRoute, vehicleId: bus, status: 'SCHEDULED',
        departureTime: new Date(), arrivalTime: new Date(Date.now() + 3_600_000),
      } as never });
    });
  });

  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      for (const table of ['school_bus_attendance', 'school_bus_students', 'school_bus_driver_scores', 'school_bus_trip_events', 'school_bus_trips', 'school_bus_routes', 'bus_pretrip_checks', 'trip_schedules', 'bus_routes', 'vehicles']) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id::text = ANY($1::text[])`, [tenant, other]);
      }
      await tx.tenant.deleteMany({ where: { id: { in: [tenant, other] } } });
    });
  });

  it('enrols, lists, edits and archives a student', async () => {
    const { id } = await ok(await enrol({ routeId: route, dateOfBirth: '2016-03-04', enrollmentDate: '', grade: '5' }), 201);
    // Student codes are unique across tenants: the other tenant's first student must not fail.
    const theirs = await ok(await enrol({ routeId: otherRoute }, other), 201);

    const list = await ok(await students.GET(call('GET', `school-bus/students?routeId=${route}&q=mona&grade=5`)));
    expect(list).toMatchObject({ total: 1, students: [{ id, routeId: route, routeName: 'Route A', dateOfBirth: '2016-03-04' }] });
    expect((await ok(await students.GET(call('GET', 'school-bus/students')))).total).toBe(1);

    await ok(await student.PATCH(call('PATCH', 's', { firstName: 'Muna', routeId: '', dateOfBirth: '', enrollmentDate: '2026-09-01' }), at(id)));
    expect(await ok(await student.GET(call('GET', 's'), at(id)))).toMatchObject({
      firstName: 'Muna', routeId: null, routeName: null, dateOfBirth: null, enrollmentDate: '2026-09-01',
    });
    await ok(await student.PATCH(call('PATCH', 's', { routeId: route }), at(id)));
    await ok(await student.PATCH(call('PATCH', 's', { routeId: otherRoute }), at(id)), 400);

    await ok(await student.GET(call('GET', 's'), at(theirs.id)), 404);
    await ok(await student.PATCH(call('PATCH', 's', { firstName: 'X' }), at(theirs.id)), 404);
    await ok(await student.DELETE(call('DELETE', 's'), at(id)));
    await ok(await student.GET(call('GET', 's'), at(id)), 404);
  });

  it('marks attendance once per session and notifies absences once', async () => {
    const a = await ok(await enrol({ routeId: route }), 201);
    const b = await ok(await enrol({ firstName: 'Zain', routeId: route }), 201);
    const theirs = await ok(await enrol({}, other), 201);
    const post = (body: Record<string, unknown>) => attendance.POST(call('POST', 'school-bus/attendance', { date: '2026-12-01', sessionType: 'MORNING', ...body }));
    const day = async () => ok(await attendance.GET(call('GET', `school-bus/attendance?date=2026-12-01&routeId=${route}&q=`)));

    expect((await day()).summary).toMatchObject({ total: 2, absent: 2 });
    await ok(await post({ action: 'mark', studentId: a.id, status: 'LATE', boardedAt: new Date().toISOString() }));
    await ok(await post({ action: 'mark', studentId: a.id, status: 'PRESENT', boardedAt: null }));
    await ok(await post({ action: 'mark', studentId: theirs.id, status: 'PRESENT' }), 404);
    const after = await day();
    expect(after.summary).toMatchObject({ present: 1, absent: 1 });
    expect(after.records.find((r: { studentId: string }) => r.studentId === a.id)).toMatchObject({ routeName: 'Route A', status: 'PRESENT' });
    expect(after.records.find((r: { studentId: string }) => r.studentId === a.id).boardedAt).toBeTruthy();

    expect(await ok(await post({ action: 'bulk_mark', studentIds: [a.id, b.id, b.id, theirs.id], status: 'ABSENT' }))).toMatchObject({ count: 2 });
    expect((await ok(await post({ action: 'notify_absent', routeId: route }))).notified).toBe(2);
    expect((await ok(await post({ action: 'notify_absent' }))).notified).toBe(0);
    expect((await day()).summary.notified).toBe(2);
  });

  it('scores drivers for the whole month without adding rows on reload', async () => {
    const load = async () => ok(await scores.GET(call('GET', 'school-bus/driver-scores?period=2026-10')));
    await load();
    const { scores: rows } = await load();
    expect(rows).toHaveLength(2);
    // 100 - 2 speeding x5 - 2 incidents x15; trip totals are not doubled by the incidents.
    expect(rows[0]).toMatchObject({ driver_name: 'Ahmed', trips_total: 2, total_distance_km: 25, speeding_events: 2, incidents: 2, raw_score: 60, rag_status: 'AMBER' });
    expect(rows[1]).toMatchObject({ driver_name: 'Omar', driver_id: null, raw_score: 95 });

    for (const driver of [{ driverId: 'drv-1', driverName: 'Ahmed' }, { driverName: 'Omar' }]) {
      await ok(await scores.POST(call('POST', 'school-bus/driver-scores', { ...driver, period: '2026-10', incidents: 5, manualOverride: true, overrideReason: 'review' })), 201);
    }
    const kept = await load();
    expect(kept.scores).toHaveLength(2);
    expect(kept.summary).toMatchObject({ total: 2, red: 2 });
    expect((await ok(await scores.GET(call('GET', 'school-bus/driver-scores?period=2026-10&ragStatus=RED')))).scores).toHaveLength(2);
  });

  it('records the school bus and staff transport pre-trip checks', async () => {
    const save = (id: string, t = tenant) => pretrip.POST(call('POST', 'p', { items: [{ key: 'brakes', ok: false }] }, t), at(id));
    expect((await ok(await pretrip.GET(call('GET', 'p'), at(trip)))).check).toBeNull();
    await ok(await save(trip, other), 404);
    const { check } = await ok(await save(trip), 201);
    expect((await ok(await pretrip.GET(call('GET', 'p'), at(trip)))).check).toMatchObject({ id: check.id, overallPass: false });
    const vehicle = await withPlatformAdmin(prisma, (tx) => tx.vehicle.findFirst({ where: { id: bus }, select: { status: true, isActive: true } }));
    expect(vehicle).toEqual({ status: 'GROUNDED', isActive: false });

    const items = PRETRIP_CHECKLIST.map((i) => ({ key: i.key, ok: i.key !== 'brakes' }));
    const staff = await ok(await busOpsPretrip.POST(call('POST', 'bus-ops/schedules/x/pretrip-check', { items }), at(schedule)), 201);
    expect((await ok(await busOpsPretrip.GET(call('GET', 'bus-ops/schedules/x/pretrip-check'), at(schedule)))).check.id).toBe(staff.check.id);
  });
});
