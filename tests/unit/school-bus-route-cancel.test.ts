/**
 * tests/unit/school-bus-route-cancel.test.ts
 *
 * Cancelling a school bus route messages the guardians of its students: once,
 * only after the cancellation is saved, and with a report for the dispatcher.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const ROUTE = '22222222-2222-4222-8222-222222222222';

const st = vi.hoisted(() => ({
  order: [] as string[],
  notify: [] as unknown[][],
  audits: [] as Array<Record<string, unknown>>,
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  status: 'ASSIGNED' as string | null,
  students: [] as Array<Record<string, unknown>>,
  commitFails: false,
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/dispatch/schema', () => ({ ensureDispatchSchema: async () => {} }));
vi.mock('@/lib/audit', () => ({ logAuditInTx: async (p: Record<string, unknown>) => { st.audits.push(p); } }));
vi.mock('@/lib/school-bus-notify', () => ({
  notifyGuardians: async (...a: unknown[]) => { st.order.push('notify'); st.notify.push(a); return []; },
}));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => Promise<unknown>) => {
    const q = async (sql: string, ...args: unknown[]) => {
      st.calls.push({ sql, args });
      if (/UPDATE school_bus_routes/.test(sql)) {
        return st.status && !['CANCELLED', 'COMPLETED'].includes(st.status)
          ? [{
              id: ROUTE, route_name: 'Al Barsha', departure_time: new Date('1970-01-01T06:45:00Z'),
              assigned_driver_id: 'd1', updated_at: new Date('2026-12-27T02:00:00Z'),
            }]
          : [];
      }
      if (/SELECT status FROM school_bus_routes/.test(sql)) return st.status ? [{ status: st.status }] : [];
      if (/FROM school_bus_students/.test(sql)) return st.students;
      return [];
    };
    const out = await fn({ $queryRawUnsafe: q, $executeRawUnsafe: q });
    if (st.commitFails) throw new Error('commit failed');
    st.order.push('commit');
    return out;
  },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/school-bus/routes/[id]/route';
import { GET } from '@/app/api/school-bus/routes/[id]/cancellation/route';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' };
const props = { params: Promise.resolve({ id: ROUTE }) };
const url = `http://localhost/api/school-bus/routes/${ROUTE}`;
const cancel = (body: Record<string, unknown> = {}) =>
  POST(new NextRequest(url, { method: 'POST', headers, body: JSON.stringify({ action: 'cancel', ...body }) }), props);
const report = (query = '') => GET(new NextRequest(`${url}/cancellation${query}`, { headers }), props);

beforeEach(() => {
  Object.assign(st, {
    order: [], notify: [], audits: [], calls: [], status: 'ASSIGNED',
    students: [{ id: 's1' }, { id: 's2' }], commitFails: false,
  });
});

describe('cancelling a route', () => {
  it('messages every student\'s guardians after the cancellation is saved', async () => {
    const res = await cancel({ reason: '  Vehicle breakdown ' });
    expect(await res.json()).toEqual({
      ok: true, id: ROUTE, status: 'CANCELLED', students: 2, cancelledAt: '2026-12-27T02:00:00.000Z',
    });
    expect(st.order).toEqual(['commit', 'notify']);
    const notice = { routeName: 'Al Barsha', time: '06:45', details: 'Vehicle breakdown' };
    expect(st.notify).toEqual([[TENANT, 'ROUTE_CANCELLED', [
      { studentId: 's1', ...notice }, { studentId: 's2', ...notice },
    ]]]);
    expect(st.audits).toEqual([expect.objectContaining({ action: 'CANCELLED', userId: 'u1' })]);
  });

  it('picks only active students of this route and tenant', async () => {
    await cancel();
    const { sql, args } = st.calls.find((c) => /FROM school_bus_students/.test(c.sql))!;
    expect(sql).toMatch(/s\.deleted_at IS NULL AND s\.is_active = true/);
    expect(args).toEqual([ROUTE, TENANT]);
  });

  it.each(['CANCELLED', 'COMPLETED'])('refuses a %s route and messages nobody', async (status) => {
    st.status = status;
    expect((await cancel()).status).toBe(409);
    expect(st.notify).toEqual([]);
  });

  it('messages nobody when the route is missing, empty, or not saved', async () => {
    st.status = null;
    expect((await cancel()).status).toBe(404);
    st.status = 'ASSIGNED';
    st.students = [];
    expect((await cancel()).status).toBe(200);
    st.students = [{ id: 's1' }];
    st.commitFails = true;
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await cancel()).status).toBe(500);
    expect(st.notify).toEqual([]);
  });
});

describe('cancellation report', () => {
  const row = (id: string, sent: boolean | null, has_contact = true) => ({
    id, name: id, guardian1_name: 'Mona', guardian1_phone: '050', guardian2_name: null, guardian2_phone: null, has_contact, sent,
  });

  it('counts students before cancelling', async () => {
    st.students = [row('a', null), row('b', null, false)];
    expect(await (await report()).json()).toEqual({ students: 2, noContact: 1 });
  });

  it('lists who still has to be phoned', async () => {
    st.students = [row('a', true), row('b', false), row('c', null)];
    const body = await (await report('?since=2026-12-27T02:00:00.000Z')).json();
    expect(body).toMatchObject({ students: 3, sent: 1 });
    expect(body.notSent).toEqual([{ id: 'b', name: 'b', guardians: [{ name: 'Mona', phone: '050' }] }]);
    expect(body.waiting.map((p: { id: string }) => p.id)).toEqual(['c']);
    expect(st.calls[0].args).toEqual([ROUTE, TENANT, 'ROUTE_CANCELLED', '2026-12-27T02:00:00.000Z']);
  });

  it('rejects a bad date', async () => {
    expect((await report('?since=nope')).status).toBe(400);
  });
});
