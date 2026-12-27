/**
 * tests/unit/school-bus-incident-approval.test.ts
 *
 * Who may decide on a driver's incident report, and that guardians are
 * messaged only after a valid decision is saved. The locking and SQL run on
 * PostgreSQL in tests/integration/school-bus-incident-approval-postgres.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const ID = '33333333-3333-4333-8333-333333333333';

const st = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  user: null as Record<string, unknown> | null,
  decided: null as Record<string, unknown> | null,
  commitFails: false,
  order: [] as string[],
  inserts: [] as unknown[][],
  notify: [] as unknown[][],
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/tenant-session', () => ({ getVerifiedRequestSession: async () => st.session }));
vi.mock('@/lib/school-bus-notify', () => ({ notifyGuardians: async (...a: unknown[]) => { st.order.push('notify'); st.notify.push(a); return []; } }));
vi.mock('@/lib/rls', () => ({
  withPlatformAdmin: async (_p: unknown, fn: (t: unknown) => unknown) => fn({ user: { findUnique: async () => st.user } }),
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => Promise<unknown>) => {
    const out = await fn({
      $queryRawUnsafe: async (sql: string) => {
        if (/event_type = 'INCIDENT'/.test(sql)) return [{ id: ID, tripId: 't1', text: 'Tyre burst' }];
        if (/SELECT event_time AS at/.test(sql)) return st.decided ? [{ at: new Date(), metadata: st.decided }] : [];
        if (/FROM school_bus_students/.test(sql)) return [{ id: 's1' }, { id: 's2' }];
        return [];
      },
      $executeRawUnsafe: async (_sql: string, ...args: unknown[]) => { st.inserts.push(args); return 1; },
    });
    if (st.commitFails) throw new Error('commit failed');
    st.order.push('commit');
    return out;
  },
}));

import { NextRequest } from 'next/server';
import { decide as policy } from '@/lib/authz/policy';
import { systemRolePermissions } from '@/lib/authz/session-permissions';
import { GET as list } from '@/app/api/school-bus/incidents/route';
import { GET, POST } from '@/app/api/school-bus/incidents/[id]/approval/route';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TRANSPORT_OPERATOR', 'content-type': 'application/json' };
const at = (id = ID) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, id = ID) => POST(new NextRequest('http://localhost/api/x', { method: 'POST', headers, body: JSON.stringify(body) }), at(id));
const get = () => new NextRequest('http://localhost/api/x', { headers });
const SEND = { decision: 'send', text: '  The bus is late.  ' };

beforeEach(() => {
  Object.assign(st, {
    session: { userId: 'u1', tenantId: TENANT, role: 'TRANSPORT_OPERATOR', permissions: ['school-bus:approve:*'] },
    user: { email: 'dana@x.test', firstName: 'Dana', lastName: null, userType: 'STAFF', isActive: true },
    decided: null, commitFails: false, order: [], inserts: [], notify: [],
  });
});

describe('who may decide', () => {
  it.each([
    ['no signed session', () => { st.session = null; }, 401],
    ["someone else's session", () => { st.session!.userId = 'u2'; }, 401],
    ['another tenant', () => { st.session!.tenantId = 'tenant-b'; }, 401],
    ['no approve permission', () => { st.session!.permissions = ['school-bus:view:*', 'school-bus:create:*', 'school-bus:edit:*']; }, 403],
    ['no permission claim', () => { st.session!.permissions = null; }, 403],
    ['a driver login holding approve', () => { st.user!.userType = 'DRIVER'; }, 403],
    ['a deactivated user', () => { st.user!.isActive = false; }, 403],
  ] as Array<[string, () => void, number]>)('refuses %s', async (_n, set, status) => {
    set();
    expect((await post(SEND)).status).toBe(status);
    expect((await GET(get(), at())).status).toBe(status);
    expect((await list(get())).status).toBe(status);
    expect(st.inserts).toEqual([]);
    expect(st.notify).toEqual([]);
  });

  it('is also asked by the central policy, for the decision itself', () => {
    const ask = (role: string, permissions: string[]) =>
      policy({ pathname: `/api/school-bus/incidents/${ID}/approval`, method: 'POST' }, { role, tenantId: TENANT, plan: 'PROFESSIONAL', permissions });
    expect(ask('CUSTOM', ['school-bus:view:*', 'school-bus:create:*'])).toMatchObject({ allow: false, required: 'school-bus:approve:*' });
    const allowed = ['TENANT_ADMIN', 'TRANSPORT_MANAGER', 'TRANSPORT_OPERATOR', 'FLEET_MANAGER', 'FINANCE_MANAGER', 'VIEWER', 'PARTNER']
      .filter((r) => ask(r, systemRolePermissions(r)).allow);
    expect(allowed).toEqual(['TENANT_ADMIN', 'TRANSPORT_MANAGER', 'TRANSPORT_OPERATOR']);
  });
});

describe('deciding', () => {
  it("records who sent what, then messages guardians with the office's text", async () => {
    expect(await (await post(SEND)).json()).toEqual({ ok: true, students: 2 });
    expect(st.order).toEqual(['commit', 'notify']);
    expect(JSON.parse(st.inserts[0][3] as string)).toEqual({
      incidentId: ID, decision: 'send', text: 'The bus is late.', studentIds: ['s1', 's2'], decidedBy: { userId: 'u1', name: 'Dana' },
    });
    expect(st.notify).toEqual([[TENANT, 'INCIDENT', ['s1', 's2'].map((studentId) => ({ studentId, details: 'The bus is late.', incidentId: ID }))]]);
  });

  it('messages nobody when dismissed, already decided or not saved', async () => {
    expect(await (await post({ decision: 'dismiss' })).json()).toEqual({ ok: true, students: 0 });
    st.decided = { decision: 'send', decidedBy: { name: 'Omar' } };
    const late = await post(SEND);
    expect(late.status).toBe(409);
    expect((await late.json()).error).toContain('Omar already sent this');
    Object.assign(st, { decided: null, commitFails: true });
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await post(SEND)).status).toBe(500);
    expect(st.notify).toEqual([]);
  });

  it('rejects an unknown decision, an empty or overlong message and a malformed id', async () => {
    for (const bad of [{}, { decision: 'maybe' }, { decision: 'send', text: '  ' }, { decision: 'send', text: 'x'.repeat(1001) }]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect((await post(SEND, 'nope')).status).toBe(404);
    expect(st.inserts).toEqual([]);
  });
});
