/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * tests/unit/maintenance-work-progress.test.ts
 *
 * Work log, parts, checklist and actual costs as the work order screen saves
 * them: each change survives the next load, one change never drops another,
 * and nothing is read or written across tenants.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const db = vi.hoisted(() => ({ requests: [] as any[] }));
const tx = vi.hoisted(() => ({
  $queryRaw: async () => [],
  user: { findFirst: async () => ({ firstName: 'Sara', lastName: 'Khan', username: 'sara' }) },
  maintenanceRequest: {
    findFirst: async ({ where }: any) => {
      const r = db.requests.find((x) => x.id === where.id && x.tenantId === where.tenantId);
      return r ? { ...r } : null;
    },
    update: async ({ where, data }: any) => ({ ...Object.assign(db.requests.find((x) => x.id === where.id), data) }),
  },
}));
vi.mock('@/lib/prisma', () => ({ prisma: tx }));
vi.mock('@/lib/rls', () => ({ withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => fn(tx) }));

import { NextRequest } from 'next/server';
import { GET, PATCH } from '@/app/api/maintenance/[id]/work-progress/route';
import { DEFAULT_CHECKLIST, readProgress } from '@/lib/maintenance/work-progress';
import { decide } from '@/lib/authz/policy';
import { SYSTEM_ROLES } from '@/lib/permissions';

const req = (method: string, body?: unknown, tenant = 'tenant-a') =>
  new NextRequest('http://localhost/api/maintenance/x/work-progress', {
    method,
    headers: { 'x-tenant-id': tenant, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const at = (id = 'mr-1') => ({ params: Promise.resolve({ id }) });
const patch = (body: unknown, id?: string, tenant?: string) => PATCH(req('PATCH', body, tenant), at(id));
const load = async () => (await GET(req('GET'), at())).json();

const LOG = { technicianId: 't1', technicianName: 'Ali', activity: 'Brake pads', hoursSpent: 1.5, notes: '' };
const PART = { partName: 'Oil filter', partNumber: 'OF-1', quantityUsed: 3, unitCost: 19.99, source: 'Stock' };

beforeEach(() => {
  const empty = { workLog: null, partsUsed: null, checklistItems: null, assignedTechnicians: null, actualCostsData: null };
  db.requests = [
    { id: 'mr-1', tenantId: 'tenant-a', status: 'Under Maintenance', ...empty },
    { id: 'mr-b', tenantId: 'tenant-b', status: 'Under Maintenance', ...empty },
  ];
});

describe('work order progress', () => {
  it('starts empty, with the standard checklist and no actual costs', async () => {
    expect(await load()).toEqual({ workLog: [], partsUsed: [], checklistItems: DEFAULT_CHECKLIST, assignedTechnicians: [] });
  });

  it('keeps every kind of change on the next load', async () => {
    for (const body of [
      { workLogEntry: LOG }, { part: PART }, { checklistItem: { id: 'check-2', completed: true } },
      { actualCosts: { parts: 100.1, labor: 200.2, other: 0 } }, { assignedTechnicians: [{ id: 't1', name: 'Ali', specialization: ['Brakes'] }] },
    ]) expect((await patch(body)).status).toBe(200);
    const p = await load();
    expect(p.workLog).toMatchObject([{ ...LOG }]);
    expect(p.partsUsed).toMatchObject([{ ...PART, totalCost: 59.97 }]);
    expect(p.checklistItems[1]).toMatchObject({ completed: true, completedBy: 'Sara Khan' });
    expect(p.checklistItems.filter((i: any) => i.completed)).toHaveLength(1);
    expect(p.actualCosts).toEqual({ parts: 100.1, labor: 200.2, other: 0, total: 300.3 });
    expect(p.assignedTechnicians).toMatchObject([{ name: 'Ali' }]);
    // The request details screen, reports and Finance read these columns.
    expect(db.requests[0]).toMatchObject({ actualPartsCost: 100.1, actualLaborCost: 200.2, actualOtherCost: 0, actualCost: 300.3 });
  });

  it('adds to what is stored and edits one entry without touching the others', async () => {
    await patch({ workLogEntry: LOG });
    const two = await (await patch({ workLogEntry: { ...LOG, activity: 'Test drive' } })).json();
    const [first, second] = two.workLog;
    const after = await (await patch({ workLogEntry: { ...LOG, id: first.id, hoursSpent: 4 } })).json();
    expect(after.workLog).toEqual([{ ...first, hoursSpent: 4 }, second]);
    expect((await patch({ workLogEntry: { ...LOG, id: 'gone' } })).status).toBe(404);
  });

  it('unticking a checklist item clears who ticked it', async () => {
    await patch({ checklistItem: { id: 'check-1', completed: true } });
    const p = await (await patch({ checklistItem: { id: 'check-1', completed: false } })).json();
    expect(p.checklistItems[0]).toEqual(DEFAULT_CHECKLIST[0]);
  });

  it('refuses bad input and saves none of it', async () => {
    for (const body of [
      null, {}, { workLogEntry: { ...LOG, hoursSpent: null } }, { workLogEntry: { ...LOG, hoursSpent: -1 } },
      { workLogEntry: { ...LOG, technicianName: '' } }, { part: { ...PART, quantityUsed: 0 } }, { part: { ...PART, unitCost: null } },
      { part: { ...PART, source: 'Magic' } }, { checklistItem: { id: 'check-1' } }, { actualCosts: { parts: null, labor: 1, other: 1 } },
      { actualCosts: { parts: -5, labor: 1, other: 1 } }, { workLogEntry: LOG, part: { ...PART, partName: ' ' } },
    ]) expect((await patch(body)).status).toBe(400);
    expect(db.requests[0].workLog).toBeNull();
    expect(db.requests[0].actualCost).toBeUndefined();
  });

  it('does not change costs once the invoice is submitted', async () => {
    for (const status of ['Invoice Submitted', 'INVOICE_SUBMITTED', 'Closed']) {
      db.requests[0].status = status;
      expect((await patch({ actualCosts: { parts: 1, labor: 1, other: 1 } })).status).toBe(409);
    }
  });

  it('is closed to other tenants', async () => {
    expect((await patch({ workLogEntry: LOG }, 'mr-b')).status).toBe(404);
    expect((await patch({ workLogEntry: LOG }, 'mr-1', 'tenant-b')).status).toBe(404);
    expect((await GET(req('GET'), at('mr-b'))).status).toBe(404);
    expect(db.requests.every((r) => r.workLog === null)).toBe(true);
  });

  it('lets a Fleet Manager save changes, and a Viewer only read them', () => {
    const may = (code: string, method: string) => decide(
      { pathname: '/api/maintenance/mr-1/work-progress', method },
      {
        role: code, tenantId: 'tenant-a', plan: 'ENTERPRISE',
        permissions: SYSTEM_ROLES.find((r) => r.code === code)!.permissions.map((x) => `${x.module}:${x.action}:${x.resource}`),
      },
    ).allow;
    for (const code of ['FLEET_MANAGER', 'TENANT_ADMIN']) expect([may(code, 'GET'), may(code, 'PATCH')]).toEqual([true, true]);
    expect([may('VIEWER', 'GET'), may('VIEWER', 'PATCH')]).toEqual([true, false]);
  });

  it('does not take quoted amounts for entered costs, and survives damaged text', () => {
    const row = { workLog: '{oops', partsUsed: '"x"', checklistItems: '[]', assignedTechnicians: null, actualCostsData: null, actualPartsCost: '500', actualCost: '500' };
    expect(readProgress(row)).toEqual({ workLog: [], partsUsed: [], checklistItems: DEFAULT_CHECKLIST, assignedTechnicians: [] });
    // The invoice screen later corrects the columns: those win.
    const entered = { ...row, actualCostsData: '{"parts":1,"labor":2,"other":3,"total":6}', actualLaborCost: '20', actualOtherCost: null };
    expect(readProgress(entered).actualCosts).toEqual({ parts: 500, labor: 20, other: 3, total: 500 });
  });
});
