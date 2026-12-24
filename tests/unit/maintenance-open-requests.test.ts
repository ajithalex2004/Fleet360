/**
 * New maintenance requests were saved as "Open", which the workflow does not
 * know: they were missing from Approvals and had no next status. They now
 * start as Requested, and rows already saved as "Open" are read that way.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('next/server', async () => await import('next/server.js'));

const rec = vi.hoisted(() => ({
  row: { id: 'mr1', status: 'Open', vehicleId: 'v1', estimatedCost: 9000 } as Record<string, unknown>,
  rules: [] as object[],
  writes: [] as Array<{ model: string; data: Record<string, unknown> }>,
}));
const tx = vi.hoisted(() => {
  const write = (model: string) => async ({ data }: { data: Record<string, unknown> }) => {
    rec.writes.push({ model, data });
    return { ...rec.row, reportedAt: new Date(), ...data };
  };
  return {
    $queryRawUnsafe: async () => [{ max: 0 }],
    vehicle: { findFirst: async () => ({ id: 'v1' }) },
    maintenanceRequest: { findMany: async () => [rec.row], findFirst: async () => rec.row, create: write('request'), update: write('request') },
    breakdownReport: { create: write('breakdown'), update: write('breakdown') },
    maintenanceApprovalRule: { findMany: async () => rec.rules },
    userTenant: { findMany: async () => [] },
    quotation: { findMany: async () => [] },
    user: { findFirst: async () => null },
    statusHistory: { create: write('history') },
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: tx }));
vi.mock('@/lib/rls', () => ({ withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => fn(tx) }));
vi.mock('@/lib/rls-scope', () => ({ runAsTenant: async <T>(_t: string, fn: () => Promise<T>) => fn() }));
vi.mock('@/lib/workflow/approvals', () => ({ approvalInProgress: async () => null, withApprovalStart: async (r: unknown) => r }));
vi.mock('@/lib/workflow-db', () => ({ hasTenantWorkflow: async () => false }));
vi.mock('@/lib/maintenance/publish-event', async (orig) =>
  Object.fromEntries(Object.keys(await orig<object>()).map((k) => [k, async () => {}])));

import { NextRequest } from 'next/server';
import * as list from '@/app/api/maintenance-requests/route';
import * as one from '@/app/api/maintenance-requests/[id]/route';
import * as breakdowns from '@/app/api/maintenance/breakdown-reports/route';
import { requestStatus } from '@/lib/maintenance/approval-rules';
import { getNextStatuses } from '@/services/workflowStateMachine-client';
import type { MaintenanceStatus } from '@/types/maintenance';

const call = (method: string, body?: unknown) => new NextRequest('http://localhost/api/x', {
  method,
  headers: { 'x-tenant-id': 'tenant-a', 'x-user-id': 'u1', 'x-user-role': 'DRIVER', 'content-type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const params = { params: Promise.resolve({ id: 'mr1' }) };
const saved = (model: string) => rec.writes.find((w) => w.model === model)?.data;

beforeEach(() => { rec.writes = []; rec.rules = []; rec.row = { ...rec.row, status: 'Open' }; });

describe('new requests start as Requested', () => {
  it.each([[undefined], ['Open'], ['']])('from the create form, status %j', async (status) => {
    const res = await list.POST(call('POST', { vehicleId: 'v1', description: 'Brakes', status }));
    expect(res.status).toBe(201);
    expect(saved('request')?.status).toBe('Requested');
  });
  it('keeps a status that was sent', async () => {
    await list.POST(call('POST', { vehicleId: 'v1', status: 'Submitted' }));
    expect(saved('request')?.status).toBe('Submitted');
  });
  it('from a breakdown report', async () => {
    const res = await breakdowns.POST(call('POST', { vehicleId: 'v1' }));
    expect(res.status).toBe(201);
    expect(saved('request')?.status).toBe('Requested');
  });
  it('from a forwarded service ticket', () => {
    expect(readFileSync('src/app/api/service-tickets/[id]/forward/route.ts', 'utf8')).toContain('status: REQUESTED,');
  });
});

describe('requests already saved as Open', () => {
  it('are shown as Requested, which has next statuses', async () => {
    expect((await (await list.GET(call('GET'))).json())[0].status).toBe('Requested');
    expect((await (await one.GET(call('GET'), params)).json()).status).toBe('Requested');
    expect(getNextStatuses(requestStatus('OPEN') as MaintenanceStatus)).toContain('Accepted');
    expect(requestStatus('Under Maintenance')).toBe('Under Maintenance');
  });
  it('can be accepted, with the change in the history', async () => {
    const res = await one.PATCH(call('PATCH', { status: 'Accepted' }), params);
    expect(res.status).toBe(200);
    expect(saved('request')?.status).toBe('Accepted');
    expect(saved('history')?.status).toBe('Accepted');
  });
  it('keep their stored status when something else is edited', async () => {
    const res = await one.PATCH(call('PATCH', { description: 'x' }), params);
    expect((await res.json()).status).toBe('Requested');
    expect(saved('request')).toEqual({ description: 'x' });
    expect(saved('history')).toBeUndefined();
  });
  it('cannot skip the estimate approval', async () => {
    rec.rules = [{ id: 'r', name: 'Big', minCost: 1000, maxCost: null, requiredRoles: ['FINANCE_MANAGER'], autoApprove: false, isActive: true }];
    const res = await one.PATCH(call('PATCH', { status: 'Under Maintenance' }), params);
    expect(res.status).toBe(403);
    expect(rec.writes).toEqual([]);
  });
});
