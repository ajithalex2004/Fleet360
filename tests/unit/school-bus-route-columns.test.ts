/**
 * tests/unit/school-bus-route-columns.test.ts
 *
 * The route list, detail, picker and assignment endpoints named columns that
 * `vehicles` / `drivers` do not have (registration_number, phone, ...) and
 * compared their TEXT ids with `$1::uuid`. Postgres rejected every query, so
 * no vehicle or driver could be assigned to a school bus route.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const OTHER = 'tenant-b';
const ROUTE = '22222222-2222-4222-8222-222222222222';

const rec = vi.hoisted(() => ({
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  audits: [] as Array<Record<string, unknown>>,
  routeStatus: 'ACTIVE',
  failOn: null as RegExp | null,
}));

const tx = vi.hoisted(() => {
  const run = async (sql: string, ...args: unknown[]) => {
    rec.calls.push({ sql, args });
    if (rec.failOn?.test(sql)) throw new Error('query failed');
    return [{
      id: 'x1', status: rec.routeStatus, student_count: 20, capacity: 30, type: 'BUS',
      reg: 'A 123', name: 'Ali Khan', assigned_vehicle_id: 'v1', assigned_driver_id: 'd1',
      departure_time: new Date('1970-01-01T07:05:00Z'), reassignment_history: [],
    }];
  };
  return { $queryRawUnsafe: run, $executeRawUnsafe: async (s: string, ...a: unknown[]) => { await run(s, ...a); return 1; } };
});
// Unscoped queries on the global client must not happen: it has no methods.
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => fn(tx),
}));
vi.mock('@/lib/dispatch/schema', () => ({ ensureDispatchSchema: async () => {} }));
vi.mock('@/lib/audit', () => ({
  logAuditInTx: async (p: Record<string, unknown>) => { rec.audits.push(p); },
}));

import { NextRequest } from 'next/server';
import * as routes from '@/app/api/school-bus/routes/route';
import * as route from '@/app/api/school-bus/routes/[id]/route';
import * as options from '@/app/api/school-bus/routes/options/route';
import { toBoardRoute } from '@/lib/school-bus-board';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' };
const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost/api/school-bus/routes${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
const props = { params: Promise.resolve({ id: ROUTE }) };
const act = (body: Record<string, unknown>) => route.POST(req(`/${ROUTE}`, 'POST', body), props);

const WRONG = /registration_number|licence_number|\bv\.capacity|\bd\.phone|\bmobile\b|actor_id|(vehicles|drivers)[^;]*\bid = \$\d+::uuid AND deleted_at/;

function expectRealColumnsAndTenant() {
  expect(rec.calls.length).toBeGreaterThan(0);
  for (const { sql, args } of rec.calls) {
    if (/SAVEPOINT/.test(sql)) continue;
    expect(sql).not.toMatch(WRONG);
    expect(args, sql).toContain(TENANT);
    expect(args, sql).not.toContain(OTHER);
    expect(sql).not.toContain(OTHER);
  }
}

beforeEach(() => { rec.calls = []; rec.audits = []; rec.routeStatus = 'ACTIVE'; rec.failOn = null; });

describe('school bus route queries', () => {
  it.each([
    ['list', () => routes.GET(req(''))],
    ['detail', () => route.GET(req(`/${ROUTE}`), props)],
    ['options', () => options.GET(req('/options'))],
    ['assign', () => act({ action: 'assign', vehicleId: 'v1', driverId: 'd1', tenantId: OTHER })],
    ['auto-assign', () => act({ action: 'auto-assign', tenantId: OTHER })],
    ['reassign', () => act({ action: 'reassign', vehicleId: 'v2', reason: 'breakdown' })],
    ['trigger', () => act({ action: 'trigger' })],
    ['complete', () => act({ action: 'complete' })],
  ] as Array<[string, () => Promise<Response>]>)('%s uses real columns and the session tenant', async (_n, call) => {
    const res = await call();
    expect(res.status, await res.clone().text()).toBe(200);
    expectRealColumnsAndTenant();
  });

  it('compares vehicle and driver ids as text', async () => {
    await act({ action: 'assign', vehicleId: 'v1', driverId: 'd1' });
    const lookups = rec.calls.filter((c) => /FROM (vehicles|drivers)/.test(c.sql));
    expect(lookups).toHaveLength(2);
    for (const c of lookups) expect(c.sql).not.toContain('::uuid');
  });

  it('sends departure time as HH:MM', async () => {
    const body = await (await routes.GET(req(''))).json();
    expect(body.data[0].departure_time).toBe('07:05');
  });

  it('records who assigned the route', async () => {
    await act({ action: 'assign', vehicleId: 'v1', driverId: 'd1' });
    expect(rec.audits).toEqual([expect.objectContaining({
      tenantId: TENANT, entityId: ROUTE, action: 'ASSIGNED', userId: 'u1',
    })]);
  });

  it('answers 500 with an error when a query fails', async () => {
    rec.failOn = /FROM vehicles/;
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const res = await act({ action: 'assign', vehicleId: 'v1', driverId: 'd1' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain('query failed');
  });

  it('does not reassign a route in progress', async () => {
    rec.routeStatus = 'IN_PROGRESS';
    expect((await act({ action: 'assign', vehicleId: 'v1', driverId: 'd1' })).status).toBe(409);
    expect(rec.calls.some((c) => /UPDATE/.test(c.sql))).toBe(false);
  });

  it('saves blank form fields as null', async () => {
    await routes.PATCH(req('', 'PATCH', { id: ROUTE, arrivalTime: '', assignedVehicleId: '', routeName: 'A' }));
    expect(rec.calls[0].args).toEqual(['A', null, null, ROUTE]);
  });
});

describe('dispatch board card', () => {
  const now = new Date(2026, 11, 26, 5, 0);

  it('offers a new route for assignment', () => {
    const r = toBoardRoute({ id: '1', route_name: 'A', status: 'ACTIVE', departure_time: '07:05' }, now);
    expect(r).toMatchObject({ name: 'A', status: 'SCHEDULED', vehicle: undefined, driver: undefined });
    expect(new Date(r.scheduled_departure!)).toEqual(new Date(2026, 11, 26, 7, 5));
  });

  it('shows the assigned bus and driver', () => {
    expect(toBoardRoute({
      id: '1', route_name: 'A', status: 'ACTIVE', assigned_vehicle_id: 'v1', assigned_driver_id: 'd1',
      vehicle_reg: 'A 123', vehicle_capacity: 30, driver_name: 'Ali Khan',
    }, now)).toMatchObject({
      status: 'ASSIGNED', vehicle_id: 'v1', driver_id: 'd1',
      vehicle: { plate_number: 'A 123', capacity: 30 }, driver: { name: 'Ali Khan' },
    });
  });
});
