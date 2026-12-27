/**
 * tests/unit/school-bus-trip-cancel.test.ts
 *
 * Cancelling one school bus trip messages the guardians of its route's
 * students: once, after it is saved, never for a past date, and only when the
 * dispatcher wants it. The report counts that trip's messages only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const TRIP = '33333333-3333-4333-8333-333333333333';
const ROUTE = '22222222-2222-4222-8222-222222222222';

const st = vi.hoisted(() => ({
  order: [] as string[],
  notify: [] as unknown[][],
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  status: 'SCHEDULED' as string | null,
  raced: false,
  routeId: null as string | null,
  notPast: true,
  commitFails: false,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRawUnsafe: async () => (st.status ? [{ id: 't', status: st.status }] : []) },
}));
vi.mock('@/lib/dispatch/schema', () => ({ ensureDispatchSchema: async () => {} }));
vi.mock('@/lib/school-bus-notify', () => ({
  notifyGuardians: async (...a: unknown[]) => { st.order.push('notify'); st.notify.push(a); return []; },
}));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => Promise<unknown>) => {
    const q = async (sql: string, ...args: unknown[]) => {
      st.calls.push({ sql, args });
      if (/COUNT\(\*\)::int AS total/.test(sql)) return [{ total: 3 }];
      if (/INSERT INTO school_bus_trips /.test(sql)) return [{ id: 't1' }, { id: 't2' }];
      if (/UPDATE school_bus_trips/.test(sql)) {
        return st.raced ? [] : [{
          id: args[0], status: 'CANCELLED', route_id: st.routeId, route_name: 'Al Barsha', trip_code: 'T-1',
          notes: args[2], trip_date: '28/12/2026', trip_time: '06:45', not_past: st.notPast,
          updated_at: new Date('2026-12-27T02:00:00Z'),
        }];
      }
      if (/FROM school_bus_trips/.test(sql)) return st.status ? [{ route_id: st.routeId, not_past: st.notPast }] : [];
      if (/FROM school_bus_students/.test(sql)) return [{ id: 's1', name: 'S One', has_contact: true, sent: true }, { id: 's2', name: 'S Two', has_contact: false, sent: false }];
      return [];
    };
    const out = await fn({ $queryRawUnsafe: q, $executeRawUnsafe: q });
    if (st.commitFails) throw new Error('commit failed');
    st.order.push('commit');
    return out;
  },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/school-bus/trips/[id]/action/route';
import { POST as generate } from '@/app/api/school-bus/trips/generate/route';
import { GET } from '@/app/api/school-bus/trips/[id]/cancellation/route';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' };
const props = { params: Promise.resolve({ id: TRIP }) };
const url = `http://localhost/api/school-bus/trips/${TRIP}`;
const cancel = (body: Record<string, unknown> = {}) =>
  POST(new NextRequest(`${url}/action`, { method: 'POST', headers, body: JSON.stringify({ action: 'cancel', ...body }) }), props);
const report = (query = '') => GET(new NextRequest(`${url}/cancellation${query}`, { headers }), props);

beforeEach(() => {
  Object.assign(st, {
    order: [], notify: [], calls: [], status: 'SCHEDULED', raced: false, routeId: ROUTE, notPast: true, commitFails: false,
  });
});

describe('cancelling a trip', () => {
  it("messages every student's guardians after the cancellation is saved", async () => {
    const res = await cancel({ reason: 'Bad weather / flooding', notes: 'Roads closed' });
    expect(await res.json()).toMatchObject({ ok: true, students: 2, cancelledAt: '2026-12-27T02:00:00.000Z', trip: { id: TRIP, status: 'CANCELLED' } });
    expect(st.order).toEqual(['commit', 'notify']);
    const notice = { tripId: TRIP, routeName: 'Al Barsha', date: '28/12/2026', time: '06:45', details: 'Bad weather / flooding: Roads closed' };
    expect(st.notify).toEqual([[TENANT, 'TRIP_CANCELLED', [{ studentId: 's1', ...notice }, { studentId: 's2', ...notice }]]]);
    for (const c of st.calls) if (!/SAVEPOINT/.test(c.sql)) expect(c.args).toContain(TENANT);
  });

  it('does not send "Other" or the internal default as the reason', async () => {
    await cancel({ reason: 'Other', notes: 'Road works' });
    await cancel({ reason: 'Other' });
    const details = st.notify.map((n) => (n[2] as Array<{ details: string | null }>)[0].details);
    expect(details).toEqual(['Road works', null]);
  });

  it.each([
    ['the dispatcher says no', () => {}, { notify: false }],
    ['the trip date has passed', () => { st.notPast = false; }, {}],
    ['the trip has no route', () => { st.routeId = null; }, {}],
  ] as Array<[string, () => void, Record<string, unknown>]>)('cancels but messages nobody when %s', async (_n, set, body) => {
    set();
    const res = await cancel(body);
    expect(res.status).toBe(200);
    expect((await res.json()).students).toBe(0);
    expect(st.notify).toEqual([]);
  });

  it('messages nobody when the trip is finished, taken by someone else, missing or not saved', async () => {
    for (const s of ['COMPLETED', 'CANCELLED']) { st.status = s; expect((await cancel()).status).toBe(409); }
    st.status = 'SCHEDULED'; st.raced = true;
    expect((await cancel()).status).toBe(409);
    st.status = null;
    expect((await cancel()).status).toBe(404);
    Object.assign(st, { status: 'SCHEDULED', raced: false, commitFails: true });
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await cancel()).status).toBe(500);
    expect(st.notify).toEqual([]);
  });
});

describe('trip cancellation report', () => {
  it("counts this trip's messages only", async () => {
    const body = await (await report('?since=2026-12-27T02:00:00.000Z')).json();
    expect(body).toMatchObject({ students: 2, noContact: 1, sent: 1, waiting: [], past: false });
    expect(body.notSent.map((p: { id: string }) => p.id)).toEqual(['s2']);
    const { sql, args } = st.calls.find((c) => /guardian_notifications/.test(c.sql))!;
    expect(sql).toContain('n.attempts_json @> $5::jsonb');
    expect(args.slice(2)).toEqual(['TRIP_CANCELLED', '2026-12-27T02:00:00.000Z', JSON.stringify([{ tripId: TRIP }])]);
  });

  it('answers for a past trip, a trip without a route, a missing trip and a bad date', async () => {
    st.notPast = false;
    expect(await (await report()).json()).toMatchObject({ past: true });
    st.routeId = null;
    expect(await (await report()).json()).toMatchObject({ students: 0 });
    st.status = null;
    expect((await report()).status).toBe(404);
    expect((await report('?since=nope')).status).toBe(400);
  });
});

describe('generating trips', () => {
  const run = (body: Record<string, unknown>) =>
    generate(new NextRequest('http://localhost/api/school-bus/trips/generate', { method: 'POST', headers, body: JSON.stringify(body) }));

  it('keeps the route on each trip, so a cancelled trip finds its students', async () => {
    const res = await run({ date: '2026-12-28', routeIds: [ROUTE] });
    expect(await res.json()).toMatchObject({ ok: true, generated: 2, skipped: 1, total: 3 });
    const { sql, args } = st.calls.find((c) => /INSERT INTO school_bus_trips /.test(c.sql))!;
    expect(sql).toMatch(/tenant_id, trip_code, route_id,/);
    expect(sql).not.toMatch(/r\.(vehicle_reg|driver_name)/);
    expect(args).toEqual([TENANT, [ROUTE], '2026-12-28']);
  });

  it('rejects an impossible date', async () => {
    expect((await run({ date: '2026-02-30' })).status).toBe(400);
    expect(st.calls).toEqual([]);
  });
});
