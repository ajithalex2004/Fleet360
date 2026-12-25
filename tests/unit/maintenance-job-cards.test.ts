/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * tests/unit/maintenance-job-cards.test.ts
 *
 * Job cards and quality inspections as the work order screen saves them:
 *  - a card is saved on the maintenance request, no WorkOrder row needed
 *  - a card or task of another request or tenant can't be read or changed
 *  - clearing an optional field is saved
 *  - an inspection stores the statuses the rest of the app uses, only while
 *    the vehicle is in repair, and a failed item can't be recorded as a pass
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ requests: [] as any[], cards: [] as any[], tasks: [] as any[], inspections: [] as any[], history: [] as any[], events: [] as string[], vehicles: [] as any[] }));
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 100;

const tx = vi.hoisted(() => {
  const mine = (id: string, tenantId: string) => db.requests.find((r) => r.id === id && r.tenantId === tenantId);
  // The shape cardsOf() builds: the request arm of the OR.
  const match = (c: any, where: any) => {
    const arm = where.OR[0];
    return (where.id === undefined || c.id === where.id) && c.requestId === arm.requestId && !!mine(c.requestId, arm.MaintenanceRequest.tenantId);
  };
  const out = (c: any) => ({ ...c, tasks: db.tasks.filter((t) => t.jobCardId === c.id) });
  return {
    maintenanceRequest: {
      findFirst: async ({ where }: any) => { const r = mine(where.id, where.tenantId); return r ? { ...r } : null; },
      update: async ({ where, data }: any) => Object.assign(db.requests.find((r) => r.id === where.id), data),
    },
    vehicle: { updateMany: async ({ where, data }: any) => { db.vehicles.push({ id: where.id, ...data }); return { count: 1 }; } },
    $queryRawUnsafe: async () => [],
    $executeRawUnsafe: async () => 0,
    vehicleDocument: { findMany: async () => [] },
    statusHistory: { create: async ({ data }: any) => { db.history.push(data); } },
    qualityInspection: {
      create: async ({ data }: any) => { const row = { id: 'qi', ...data }; db.inspections.push(row); return row; },
      findMany: async () => db.inspections,
    },
    jobCard: {
      findMany: async ({ where }: any) => db.cards.filter((c) => match(c, where)).map(out),
      findFirst: async ({ where }: any) => db.cards.find((c) => match(c, where)) ?? null,
      create: async ({ data: { tasks, ...data } }: any) => {
        const card = { id: uid(seq++), status: 'PENDING', ...data };
        db.cards.push(card);
        for (const t of tasks.create) db.tasks.push({ id: uid(seq++), jobCardId: card.id, completed: false, ...t });
        return out(card);
      },
      update: async ({ where, data }: any) => out(Object.assign(db.cards.find((c) => c.id === where.id), data)),
      deleteMany: async ({ where }: any) => {
        const n = db.cards.length;
        db.cards = db.cards.filter((c) => !match(c, where));
        return { count: n - db.cards.length };
      },
    },
    jobTask: {
      createMany: async ({ data }: any) => { for (const t of data) db.tasks.push({ id: uid(seq++), completed: false, ...t }); },
      updateMany: async ({ where, data }: any) => {
        db.tasks.filter((t) => t.id === where.id && t.jobCardId === where.jobCardId).forEach((t) => Object.assign(t, data));
      },
    },
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: tx }));
vi.mock('@/lib/rls', () => ({ withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => unknown) => fn(tx) }));
vi.mock('@/lib/maintenance/publish-event', () => ({
  publishInspectionPassed: async () => { db.events.push('passed'); },
  publishInspectionFailed: async () => { db.events.push('failed'); },
}));

import { NextRequest } from 'next/server';
import * as cards from '@/app/api/maintenance/[id]/job-cards/route';
import * as cardById from '@/app/api/maintenance/[id]/job-cards/[cardId]/route';
import * as qc from '@/app/api/maintenance/[id]/quality-inspection/route';
import { decide } from '@/lib/authz/policy';
import { SYSTEM_ROLES } from '@/lib/permissions';
import { canInspect, parseInspection, parseJobCard, toJobCard } from '@/lib/maintenance/job-cards';

const req = (method: string, body?: unknown, tenant = 'tenant-a') =>
  new NextRequest('http://localhost/api/maintenance/x', {
    method,
    headers: { 'x-tenant-id': tenant, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const p = <T extends Row>(v: T) => ({ params: Promise.resolve(v) });
const newCard = async (extra: Row = {}) =>
  (await cards.POST(req('POST', { title: 'Oil change', tasks: ['Drain oil'], ...extra }), p({ id: 'mr-1' }))).json();

beforeEach(() => {
  Object.assign(db, {
    requests: [
      { id: 'mr-1', tenantId: 'tenant-a', status: 'Under Maintenance', vehicleId: 'v1' },
      { id: 'mr-2', tenantId: 'tenant-a', status: 'Submitted', vehicleId: 'v2' },
      { id: 'mr-b', tenantId: 'tenant-b', status: 'Under Maintenance', vehicleId: 'v3' },
    ],
    cards: [], tasks: [], inspections: [], history: [], events: [],
  });
});

describe('job cards', () => {
  it('saves a card on the request and returns it on the next load', async () => {
    const res = await cards.POST(req('POST', { title: ' Oil change ', estimatedHours: 2.5, tasks: ['Drain oil', ' '] }), p({ id: 'mr-1' }));
    expect(res.status).toBe(201);
    const list = await (await cards.GET(req('GET'), p({ id: 'mr-1' }))).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ requestId: 'mr-1', title: 'Oil change', estimatedHours: 2.5 });
    expect(list[0].tasks.map((t: Row) => t.description)).toEqual(['Drain oil']);
  });

  it('refuses a card without a title or on another tenant\'s request', async () => {
    expect((await cards.POST(req('POST', { title: ' ' }), p({ id: 'mr-1' }))).status).toBe(400);
    expect((await cards.POST(req('POST', { title: 'X' }), p({ id: 'mr-b' }))).status).toBe(404);
    expect(db.cards).toHaveLength(0);
  });

  it('saves edits, including a cleared technician, and leaves other fields alone', async () => {
    const card = await newCard({ technicianId: 't1', technicianName: 'Ali', estimatedHours: 3 });
    const res = await cardById.PUT(req('PUT', { technicianId: null, technicianName: null, status: 'COMPLETED' }), p({ id: 'mr-1', cardId: card.id }));
    expect(await res.json()).toMatchObject({ title: 'Oil change', technicianId: null, technicianName: null, status: 'COMPLETED', estimatedHours: 3 });
  });

  it('ticks and adds tasks, but never a task of another card', async () => {
    const a = await newCard();
    const b = await newCard({ title: 'Brakes', tasks: ['Pads'] });
    const res = await cardById.PUT(
      req('PUT', { tasksToToggle: [{ id: a.tasks[0].id, completed: true }, { id: b.tasks[0].id, completed: true }], tasksToAdd: ['Refill'] }),
      p({ id: 'mr-1', cardId: a.id }),
    );
    expect((await res.json()).tasks.map((t: Row) => [t.description, t.completed])).toEqual([['Drain oil', true], ['Refill', false]]);
    expect(db.tasks.find((t) => t.id === b.tasks[0].id).completed).toBe(false);
  });

  it('hides a card from other tenants and other requests', async () => {
    const card = await newCard();
    for (const [id, tenant] of [['mr-1', 'tenant-b'], ['mr-2', 'tenant-a']]) {
      expect((await cardById.PUT(req('PUT', { title: 'Hacked' }, tenant), p({ id, cardId: card.id }))).status).toBe(404);
      expect((await cardById.DELETE(req('DELETE', undefined, tenant), p({ id, cardId: card.id }))).status).toBe(404);
    }
    expect(db.cards[0].title).toBe('Oil change');
    expect((await cardById.DELETE(req('DELETE'), p({ id: 'mr-1', cardId: card.id }))).status).toBe(200);
    expect(db.cards).toHaveLength(0);
  });

  it('lets a Fleet Manager add and change cards, and a Viewer only read them', () => {
    const may = (code: string, method: string, path: string) => decide(
      { pathname: `/api/maintenance/mr-1/${path}`, method },
      {
        role: code, tenantId: 'tenant-a', plan: 'ENTERPRISE',
        permissions: SYSTEM_ROLES.find((r) => r.code === code)!.permissions.map((x) => `${x.module}:${x.action}:${x.resource}`),
      },
    ).allow;
    for (const code of ['FLEET_MANAGER', 'TENANT_ADMIN']) {
      expect([may(code, 'GET', 'job-cards'), may(code, 'POST', 'job-cards'), may(code, 'PUT', 'job-cards/c1'), may(code, 'POST', 'quality-inspection')])
        .toEqual([true, true, true, true]);
    }
    expect([may('VIEWER', 'GET', 'job-cards'), may('VIEWER', 'POST', 'job-cards'), may('VIEWER', 'PUT', 'job-cards/c1')]).toEqual([true, false, false]);
  });

  it('checks fields and reads API rows into the screen\'s shape', () => {
    expect(parseJobCard({ status: 'DONE' }, true).ok).toBe(false);
    expect(parseJobCard({ estimatedHours: -1 }, true).ok).toBe(false);
    expect(parseJobCard({ title: null }, true).ok).toBe(false);
    expect(toJobCard({ id: 'c', title: 'T', status: 'PENDING', estimatedHours: '2.5', description: null, tasks: [] }))
      .toMatchObject({ estimatedHours: 2.5, description: undefined, tasks: [] });
  });
});

describe('quality inspection', () => {
  const inspect = (body: Row, id = 'mr-1', tenant = 'tenant-a') => qc.POST(req('POST', body, tenant), p({ id }));
  const item = (result: string) => ({ id: 'qc-1', item: 'Brakes', result });

  it('stores a pass as Ready For Service, with history and event', async () => {
    const res = await inspect({ overallResult: 'PASS', inspectorName: 'Sara', checklist: [item('PASS')] });
    expect(res.status).toBe(201);
    expect(db.requests[0].status).toBe('Ready For Service');
    expect(db.history).toEqual([expect.objectContaining({ status: 'Ready For Service', actor: 'Sara' })]);
    expect(db.events).toEqual(['passed']);
  });

  it('records a failed item as a fail even when the body says pass', async () => {
    expect((await (await inspect({ overallResult: 'PASS', checklist: [item('FAIL')] })).json()).overallResult).toBe('FAIL');
    expect(db.requests[0].status).toBe('Inspection Failed');
    expect(db.events).toEqual(['failed']);
  });

  it('refuses one before the repair is approved, on another tenant, or with a bad checklist', async () => {
    expect((await inspect({ overallResult: 'PASS', checklist: [item('PASS')] }, 'mr-2')).status).toBe(409);
    expect((await inspect({ overallResult: 'PASS', checklist: [item('PASS')] }, 'mr-b')).status).toBe(404);
    expect((await inspect({ overallResult: 'PASS', checklist: [item('OK')] })).status).toBe(400);
    for (const checklist of [[], [item('NA')]]) expect((await inspect({ overallResult: 'PASS', checklist })).status).toBe(400); // nothing was checked
    expect(db.inspections).toHaveLength(0);
    expect(db.requests.map((r) => r.status)).toEqual(['Under Maintenance', 'Submitted', 'Under Maintenance']);
  });

  it('allows re-inspection but not of a finished job, in either spelling', () => {
    expect(['READY_FOR_SERVICE', 'Inspection Failed', 'Repair Completed'].every(canInspect)).toBe(true);
    expect(['Maintenance Completed', 'Invoice Submitted', 'Closed', null].some(canInspect)).toBe(false);
    expect(parseInspection({ overallResult: 'MAYBE' }).ok).toBe(false);
  });
});
