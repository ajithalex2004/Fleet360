/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * tests/unit/maintenance-work-order-status.test.ts
 *
 * Work order statuses as the screens show and save them, and the completion
 * email: sent only for the caller's own completed work order, and never
 * reported as sent when it was not.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const state = vi.hoisted(() => ({
  requests: [] as any[], emails: [] as any[], audits: [] as any[], inTx: false, sentInTx: false,
  result: { sent: true } as { sent: boolean; reason?: string }, language: 'en',
}));
const tx = vi.hoisted(() => ({
  maintenanceRequest: {
    findFirst: async ({ where }: any) => state.requests.find((r) => r.id === where.id && r.tenantId === where.tenantId) ?? null,
  },
  $queryRawUnsafe: async (sql: string) => (sql.includes('FROM tenants') ? [{ name: 'Acme Fleet', default_language: state.language }] : []),
}));
vi.mock('@/lib/prisma', () => ({ prisma: tx }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => {
    state.inTx = true;
    try { return await fn(tx); } finally { state.inTx = false; }
  },
}));
vi.mock('@/lib/rls-scope', () => ({ runAsTenant: (_t: string, fn: () => unknown) => fn() }));
vi.mock('@/lib/branding', () => ({ getBranding: async () => null }));
vi.mock('@/lib/session-user', () => ({ sessionUser: async () => ({ email: 'sara@acme.test' }) }));
vi.mock('@/lib/audit', () => ({ logAudit: async (a: unknown) => { state.audits.push(a); } }));
vi.mock('@/lib/email', () => ({
  sendEmail: async (m: unknown) => { state.sentInTx ||= state.inTx; state.emails.push(m); return state.result; },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/maintenance/[id]/completion-email/route';
import { isWorkOrder, nextStatuses, SAVED_AS, toWorkOrderStatus } from '@/lib/maintenance/work-order-status';
import { MaintenanceStatus as M, WorkOrderStatus as W } from '@/types/maintenance';
import { decide } from '@/lib/authz/policy';
import { SYSTEM_ROLES } from '@/lib/permissions';

const send = (body: unknown, id = 'mr-1') => POST(
  new NextRequest('http://localhost/api/maintenance/x/completion-email', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'x-tenant-id': 'tenant-a', 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
  }),
  { params: Promise.resolve({ id }) },
);

beforeEach(() => {
  const done = { status: 'Maintenance Completed', workOrderNo: 'WO-1', completionDate: new Date('2026-12-23T08:00:00Z'), actualCost: 704.9, Vehicle: { make: 'Toyota', model: 'Hilux', licensePlate: 'DXB-1' } };
  Object.assign(state, {
    requests: [{ id: 'mr-1', tenantId: 'tenant-a', ...done }, { id: 'mr-open', tenantId: 'tenant-a', ...done, status: 'Under Maintenance' }, { id: 'mr-b', tenantId: 'tenant-b', ...done }],
    emails: [], audits: [], result: { sent: true }, language: 'en', sentInTx: false,
  });
});

describe('work order statuses', () => {
  it('shows a saved status again after a reload', () => {
    for (const [shown, saved] of Object.entries(SAVED_AS)) {
      expect(toWorkOrderStatus(saved)).toBe(shown);
      expect(isWorkOrder(saved)).toBe(true);
    }
    expect(toWorkOrderStatus('INVOICE_SUBMITTED')).toBe(W.SUBMIT_INVOICE);
  });

  it('keeps every repair stage in the work orders list, and earlier requests out', () => {
    for (const s of [M.QUALITY_INSPECTION, M.READY_FOR_SERVICE, M.INSPECTION_FAILED, M.REPAIR_COMPLETED, M.CLOSED]) expect(isWorkOrder(s)).toBe(true);
    for (const s of [M.SUBMITTED, M.UNDER_ESTIMATION, M.ESTIMATION_APPROVED, M.REJECTED, null]) expect(isWorkOrder(s)).toBe(false);
  });

  it('does not start unapproved work, or bill a closed or invoiced order again', () => {
    for (const s of [M.SUBMITTED, M.PENDING_ESTIMATION_APPROVAL, M.REJECTED, M.CLOSED, M.INVOICE_SUBMITTED]) expect(nextStatuses(s)).toEqual([]);
    expect(nextStatuses(M.ESTIMATION_APPROVED)).toEqual([W.IN_PROGRESS]);
    expect(nextStatuses(M.READY_FOR_SERVICE)).toContain(W.COMPLETED);
    for (const x of [M.UNDER_MAINTENANCE, M.REPAIR_COMPLETED, M.QUALITY_INSPECTION, M.INSPECTION_FAILED]) expect(nextStatuses(x)).not.toContain(W.COMPLETED); // not inspected
    expect(nextStatuses(M.PENDING_INVOICE)).toEqual([W.SUBMIT_INVOICE]);
  });
});

describe('completion email', () => {
  it('sends the template to the customer, outside the transaction, and records it', async () => {
    expect((await send({ to: ' customer@x.test ', notes: 'Pads <b>replaced</b>' })).status).toBe(200);
    expect(state.emails).toHaveLength(1);
    const [email] = state.emails;
    expect(email).toMatchObject({ to: 'customer@x.test', subject: 'Maintenance completed: WO-1', replyTo: 'sara@acme.test' });
    for (const part of ['Toyota Hilux', 'DXB-1', '23 Dec 2026', 'Acme Fleet']) expect(email.text).toContain(part);
    expect(email.html).not.toContain('<b>replaced');
    expect(email.text).not.toContain('704.90'); // the cost is opt-in
    expect(state.sentInTx).toBe(false);
    expect(state.audits).toHaveLength(1);
  });

  it('uses Arabic for an Arabic company', async () => {
    state.language = 'ar';
    await send({ to: 'customer@x.test' });
    expect(state.emails[0].subject).toBe('اكتملت أعمال الصيانة: WO-1');
  });

  it('never reports an email that was not sent', async () => {
    for (const [reason, status] of [['quarantined_in_staging', 503], ['smtp_not_configured', 503], ['resend_error', 502]] as const) {
      state.result = { sent: false, reason };
      const res = await send({ to: 'customer@x.test' });
      expect(res.status).toBe(status);
      expect((await res.json()).error).toMatch(/not (emailed|be sent)/);
    }
    expect(state.audits).toHaveLength(0);
  });

  it('refuses bad addresses, unfinished work and other tenants', async () => {
    for (const to of ['', 'nope', 'a@b.test,c@d.test', 'a@b.test\nBcc: x@y.test', ['a@b.test']]) expect((await send({ to })).status).toBe(400);
    expect((await send({ to: 'a@b.test' }, 'mr-open')).status).toBe(409);
    expect((await send({ to: 'a@b.test' }, 'mr-b')).status).toBe(404);
    expect(state.emails).toHaveLength(0);
  });

  it('is open to a Fleet Manager and closed to a Viewer', () => {
    const may = (code: string, method: string, path: string) => decide({ pathname: `/api/maintenance/${path}`, method }, {
      role: code, tenantId: 'tenant-a', plan: 'ENTERPRISE',
      permissions: SYSTEM_ROLES.find((r) => r.code === code)!.permissions.map((x) => `${x.module}:${x.action}:${x.resource}`),
    }).allow;
    expect([may('FLEET_MANAGER', 'POST', 'mr-1/completion-email'), may('FLEET_MANAGER', 'GET', 'technicians')]).toEqual([true, true]);
    expect(may('VIEWER', 'POST', 'mr-1/completion-email')).toBe(false);
  });
});
