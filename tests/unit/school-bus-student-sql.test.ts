/**
 * tests/unit/school-bus-student-sql.test.ts
 *
 * Students and attendance joined bus_routes (staff transport, TEXT ids) on a
 * uuid, compared dates with text and hid the error with .catch(() => []), so
 * the screens were always empty. Driver scores and the pre-trip check failed
 * the same way. tests/integration/school-bus-sql-postgres.test.ts runs the
 * same handlers on a real schema.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const OTHER = 'tenant-b';
const ID = '22222222-2222-4222-8222-222222222222';
const ROUTE = '33333333-3333-4333-8333-333333333333';

const rec = vi.hoisted(() => ({
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  failOn: null as RegExp | null,
  emptyOn: null as RegExp | null,
  vehicleUpdates: [] as unknown[],
}));
const tx = vi.hoisted(() => {
  const run = async (sql: string, ...args: unknown[]) => {
    rec.calls.push({ sql, args });
    if (rec.failOn?.test(sql)) throw new Error('query failed');
    if (rec.emptyOn?.test(sql)) return [];
    return [{
      id: 'x1', student_code: 'SB-1', first_name: 'Mona', last_name: 'Ali', total: 1n, nextval: 7n,
      route_name: 'Route 1', date_of_birth: new Date('2016-03-04T00:00:00Z'), enrollment_date: new Date('2026-09-01T00:00:00Z'),
      driver_id: null, driver_name: 'Ahmed', vehicle_id: 'v1', trips_total: 1n, raw_score: 100, rag_status: 'GREEN',
    }];
  };
  return {
    $queryRawUnsafe: run,
    $executeRawUnsafe: async (s: string, ...a: unknown[]) => (await run(s, ...a)).length,
    busPreTripCheck: { findFirst: async () => null, create: async ({ data }: { data: unknown }) => data },
    vehicle: { updateMany: async (a: unknown) => { rec.vehicleUpdates.push(a); return { count: 1 }; } },
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => fn(tx),
}));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/sentry', () => ({ captureException: () => {} }));

import { NextRequest } from 'next/server';
import * as students from '@/app/api/school-bus/students/route';
import * as student from '@/app/api/school-bus/students/[id]/route';
import * as attendance from '@/app/api/school-bus/attendance/route';
import * as scores from '@/app/api/school-bus/driver-scores/route';
import * as pretrip from '@/app/api/school-bus/trips/[id]/pretrip-check/route';
import { dateOnly, isUuid } from '@/lib/school-bus-students';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' };
const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost/api/school-bus/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
const props = (id = ID) => ({ params: Promise.resolve({ id }) });
const name = { firstName: 'Mona', lastName: 'Ali' };
const mark = { date: '2026-12-01', sessionType: 'MORNING', status: 'PRESENT' };

const CALLS: Array<[string, () => Promise<Response>]> = [
  ['students list', () => students.GET(req(`students?routeId=${ROUTE}&q=a&grade=5`))],
  ['student enrol', () => students.POST(req('students', 'POST', { ...name, routeId: ROUTE, tenantId: OTHER }))],
  ['student detail', () => student.GET(req(`students/${ID}`), props())],
  ['student edit', () => student.PATCH(req(`students/${ID}`, 'PATCH', { ...name, routeId: ROUTE, dateOfBirth: '' }), props())],
  ['student archive', () => student.DELETE(req(`students/${ID}`, 'DELETE'), props())],
  ['attendance list', () => attendance.GET(req(`attendance?date=2026-12-01&routeId=${ROUTE}&q=a`))],
  ['attendance mark', () => attendance.POST(req('attendance', 'POST', { action: 'mark', studentId: ID, ...mark }))],
  ['attendance bulk', () => attendance.POST(req('attendance', 'POST', { action: 'bulk_mark', studentIds: [ID], ...mark }))],
  ['attendance notify', () => attendance.POST(req('attendance', 'POST', { action: 'notify_absent', routeId: ROUTE, ...mark }))],
  ['driver scores', () => scores.GET(req('driver-scores?period=2026-12'))],
  ['driver score save', () => scores.POST(req('driver-scores', 'POST', { driverName: 'Ahmed', period: '2026-12' }))],
  ['pre-trip save', () => pretrip.POST(req(`trips/${ID}/pretrip-check`, 'POST', { items: [{ key: 'brakes', ok: false }] }), props())],
];

beforeEach(() => { rec.calls = []; rec.failOn = null; rec.emptyOn = null; rec.vehicleUpdates = []; });

describe('school bus student, attendance, score and pre-trip SQL', () => {
  it.each(CALLS)('%s: right table, casts and tenant', async (_n, call) => {
    const res = await call();
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(rec.calls.length).toBeGreaterThan(0);
    for (const { sql, args } of rec.calls) {
      expect(sql).not.toMatch(/(?<!school_)bus_routes/);
      expect(sql).not.toMatch(/\b(route_id|date|date_of_birth|enrollment_date) = \$\d+(?!\d|::)/);
      if (/tenant_id/.test(sql)) expect(args, sql).toContain(TENANT);
      expect(args, sql).not.toContain(OTHER);
    }
  });

  it.each(CALLS)('%s: a failed query answers 500, not an empty result', async (_n, call) => {
    rec.failOn = /./;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await call()).status).toBe(500);
    // The transaction is aborted, so nothing may run after the failure.
    expect(rec.calls).toHaveLength(1);
    quiet.mockRestore();
  });

  it('sends dates a date input accepts', async () => {
    const { students: [s] } = await (await students.GET(req('students'))).json();
    expect(s).toMatchObject({ dateOfBirth: '2016-03-04', enrollmentDate: '2026-09-01', routeName: 'Route 1' });
  });

  it('refuses a route that is not a school bus route of the tenant', async () => {
    rec.emptyOn = /FROM school_bus_routes/;
    expect((await students.POST(req('students', 'POST', { ...name, routeId: ROUTE }))).status).toBe(400);
    expect((await students.POST(req('students', 'POST', { ...name, routeId: 'not-a-uuid' }))).status).toBe(400);
    expect((await student.PATCH(req(`students/${ID}`, 'PATCH', { routeId: ROUTE }), props())).status).toBe(400);
    expect(rec.calls.some((c) => /INSERT|UPDATE/.test(c.sql))).toBe(false);
  });

  it('takes a random student code when the next number belongs to another tenant', async () => {
    let inserts = 0;
    const original = tx.$queryRawUnsafe;
    tx.$queryRawUnsafe = async (sql: string, ...args: unknown[]) => {
      const rows = await original(sql, ...args);
      return /INSERT/.test(sql) && ++inserts === 1 ? [] : rows;
    };
    try {
      expect((await students.POST(req('students', 'POST', name))).status).toBe(201);
    } finally { tx.$queryRawUnsafe = original; }
    const codes = rec.calls.filter((c) => /INSERT/.test(c.sql)).map((c) => c.args[1]);
    expect(codes).toEqual([expect.stringMatching(/^SB-\d{6}-0007$/), expect.stringMatching(/^SB-\d{6}-[0-9A-F]{8}$/)]);
  });

  it('does not query with an id that is not a uuid', async () => {
    expect((await student.GET(req('students/abc'), props('abc'))).status).toBe(404);
    expect((await students.GET(req('students?routeId=abc'))).status).toBe(400);
    expect((await attendance.GET(req('attendance?routeId=abc'))).status).toBe(400);
    expect((await attendance.POST(req('attendance', 'POST', { action: 'bulk_mark', studentIds: ['abc'], ...mark }))).status).toBe(400);
    expect((await scores.GET(req('driver-scores?period=2026-13'))).status).toBe(400);
    expect(rec.calls).toHaveLength(0);
  });

  it('grounds the bus of the tenant after a failed blocking item', async () => {
    await CALLS[11][1]();
    expect(rec.vehicleUpdates).toEqual([{ where: { id: 'v1', tenantId: TENANT }, data: { status: 'GROUNDED', isActive: false } }]);
  });

  it('reads dates and uuids', () => {
    expect([dateOnly(null), dateOnly('2026-01-02T00:00:00Z')]).toEqual([null, '2026-01-02']);
    expect([isUuid(ID), isUuid('1'), isUuid(null)]).toEqual([true, false, false]);
  });
});
