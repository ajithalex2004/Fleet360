/**
 * tests/unit/ambulance-calls.test.ts
 *
 * Emergency calls (src/app/api/ambulance/calls/[id], src/lib/ambulance/call-lifecycle.ts):
 *  - EN_ROUTE is an optional step; steps cannot be skipped otherwise
 *  - scene time runs from arrival, not from the call; transport time is saved
 *  - each step announces itself and is carried to the incident the call came from
 *  - an ambulance counts towards its incident's status, without reopening a
 *    closed one or touching Bus Ops' own workflow
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const m = vi.hoisted(() => ({
  call: null as Record<string, unknown> | null,
  incident: null as Record<string, unknown> | null,
  vehicle: null as Record<string, unknown> | null, driver: true, otherCall: null as string | null,
  dispatches: [] as string[],
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  queries: [] as string[],
  step: vi.fn(), closed: vi.fn(),
}));
const tx = {
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    m.queries.push(sql);
    if (/information_schema/.test(sql)) return [{ n: (args[2] as string[]).length }];
    if (/SELECT call_no, status FROM ambulance_calls/.test(sql)) return m.call ? [m.call] : [];
    if (/SELECT call_no FROM ambulance_calls/.test(sql)) return m.otherCall ? [{ call_no: m.otherCall }] : [];
    if (/^SELECT status, COALESCE\(vehicle_code/.test(sql)) return m.vehicle ? [m.vehicle] : [];
    if (/FROM drivers/.test(sql)) return m.driver ? [{ id: args[0] }] : [];
    if (/FROM ambulance_calls c/.test(sql)) return m.call ? [m.call] : [];
    if (/FROM operations\.incident_dispatches/.test(sql)) return m.dispatches.map((status) => ({ status }));
    if (/FROM operations\.incidents/.test(sql)) return m.incident ? [m.incident] : [];
    return [];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => {
    m.executes.push({ sql, args });
    if (/^UPDATE ambulance_calls\s+SET status/.test(sql) && m.call) m.call = { ...m.call, status: args[0] };
    return 1;
  },
};
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({ withTenantRls: <T>(_p: unknown, _t: string, fn: (t: unknown) => Promise<T>) => fn(tx) }));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/incidents/follow-up', () => ({ afterAmbulanceStep: m.step, afterIncidentClosed: m.closed }));

import { NextRequest } from 'next/server';
import { PATCH } from '@/app/api/ambulance/calls/[id]/route';
import { canAssignAmbulance, freeAmbulances, toAmbulanceOption, toDriverOption } from '@/lib/ambulance/assign-options';
import { minutesBetween, nextCallStatus } from '@/lib/ambulance/call-lifecycle';
import { ambulanceCallStage, deriveIncidentStatus, incidentActions } from '@/lib/incidents/dispatch-lifecycle';

const ago = (min: number) => new Date(Date.now() - min * 60_000);
const call = (status: string, over: Record<string, unknown> = {}) => ({
  status, call_no: 'AMB-1', vehicle_id: 'v1', vehicle: 'A-1', incident_id: 'inc-1',
  dispatched_at: ago(50), on_scene_at: ago(40), transport_start_at: ago(25), ...over,
});
const patch = async (body: unknown) => {
  const res = await PATCH(new NextRequest('http://x/api/ambulance/calls/call-1', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'call-1' }) });
  return { status: res.status, body: await res.json() };
};
const saved = () => m.executes.find((e) => /UPDATE ambulance_calls/.test(e.sql))!;
const notes = () => m.executes.filter((e) => /INSERT INTO incident_notes/.test(e.sql)).map((e) => String(e.args[2]));
const incidentStatus = () => m.executes.filter((e) => /UPDATE operations\.incidents/.test(e.sql)).map((e) => e.args[0]);

beforeEach(() => {
  m.call = null; m.incident = { id: 'inc-1', status: 'NEW', incident_no: 'INC-1' }; m.dispatches = [];
  m.executes = []; m.queries = [];
  m.vehicle = { status: 'AVAILABLE', name: 'A-1' }; m.driver = true; m.otherCall = null;
  m.step.mockClear(); m.closed.mockClear();
});

describe('call lifecycle', () => {
  it('goes to the scene directly or via EN_ROUTE, and never skips a step', () => {
    expect(nextCallStatus('DISPATCHED')).toBe('ON_SCENE');
    expect(nextCallStatus('DISPATCHED', 'EN_ROUTE')).toBe('EN_ROUTE');
    expect(nextCallStatus('EN_ROUTE')).toBe('ON_SCENE');
    expect(nextCallStatus('CALL_RECEIVED', 'EN_ROUTE')).toBeNull();
    expect(nextCallStatus('DISPATCHED', 'CLEARED')).toBeNull();
    expect(nextCallStatus('CLEARED')).toBeNull();
  });

  it('measures only complete, ordered periods', () => {
    expect(minutesBetween(ago(15), ago(0))).toBe(15);
    expect(minutesBetween(null, ago(0))).toBeNull();
    expect(minutesBetween(ago(0), ago(15))).toBeNull();
  });
});

describe('moving a call', () => {
  it('saves the scene time from arrival, not from the call', async () => {
    m.call = call('ON_SCENE');
    expect(await patch({ action: 'advance' })).toEqual({ status: 200, body: { ok: true, newStatus: 'TRANSPORTING' } });
    expect(saved().sql).toContain('scene_time_min');
    expect(saved().args.at(-1)).toBe(40);
  });

  it('saves the transport time on arrival at hospital', async () => {
    m.call = call('TRANSPORTING');
    await patch({ action: 'advance' });
    expect(saved().sql).toContain('transport_time_min');
    expect(saved().args.at(-1)).toBe(25);
  });

  it('casts its UUID columns and locks the row', async () => {
    m.call = call('CALL_RECEIVED', { vehicle_id: null });
    await patch({ action: 'assign', vehicleId: 'v1', driverId: '11111111-1111-4111-8111-111111111111' });
    expect(saved().sql).toContain('driver_id = COALESCE($2::uuid, driver_id)');
    expect(saved().sql).toContain('id::text = $4');
    expect(m.queries.find((q) => /FROM ambulance_calls c/.test(q))).toContain('FOR UPDATE');
    expect((await patch({ action: 'assign', vehicleId: 'v1', driverId: 'x' })).status).toBe(400);
  });

  it.each([['DISPATCHED', 'EN_ROUTE'], ['ON_SCENE', null], ['TRANSPORTING', null]] as const)('announces the step after %s', async (from, to) => {
    m.call = call(from);
    const r = await patch({ action: 'advance', to });
    expect(m.step).toHaveBeenCalledWith('tenant-a', 'call-1', r.body.newStatus);
  });

  it('announces nothing for an unknown call or a refused step', async () => {
    expect((await patch({ action: 'advance' })).status).toBe(404);
    m.call = call('ON_SCENE');
    expect((await patch({ action: 'advance', to: 'CLEARED' })).status).toBe(400);
    expect(m.step).not.toHaveBeenCalled();
    expect(m.executes).toEqual([]);
  });
});

describe('assigning an ambulance', () => {
  const none = { vehicle_id: null, vehicle: null };
  const assign = (over: Record<string, unknown> = {}) => patch({ action: 'assign', vehicleId: 'v1', ...over });

  it('dispatches a waiting call and marks the ambulance as out', async () => {
    m.call = call('CALL_RECEIVED', none);
    expect(await assign()).toEqual({ status: 200, body: { ok: true, newStatus: 'DISPATCHED' } });
    expect(saved().sql).toContain("status = 'DISPATCHED', dispatched_at = NOW()");
    expect(m.executes.some((e) => /UPDATE vehicles SET status = 'DISPATCHED'/.test(e.sql) && e.args[0] === 'v1' && e.args[1] === 'tenant-a')).toBe(true);
    expect(m.step).toHaveBeenCalledWith('tenant-a', 'call-1', 'DISPATCHED');
  });

  it.each(['DISPATCHED', 'ON_SCENE', 'AT_HOSPITAL'])('keeps the status and times of a call that is %s', async (status) => {
    m.call = call(status, none);
    expect((await assign()).body).toEqual({ ok: true, newStatus: status });
    expect(saved().sql).not.toMatch(/status =|dispatched_at/);
    expect(notes()).toEqual(['Ambulance A-1 assigned (call AMB-1)']);
    expect(incidentStatus()).toEqual([]);
    expect(m.step).not.toHaveBeenCalled();
  });

  it.each([
    ['no ambulance chosen', () => {}, { vehicleId: '' }, 400],
    ['a cleared call', () => { m.call = call('CLEARED', none); }, {}, 409],
    ['a call that has an ambulance', () => { m.call = call('DISPATCHED'); }, {}, 409],
    ['a vehicle that is not an ambulance of this tenant', () => { m.vehicle = null; }, {}, 404],
    ['an ambulance in maintenance', () => { m.vehicle = { status: 'MAINTENANCE', name: 'A-1' }; }, {}, 409],
    ['an ambulance on another open call', () => { m.otherCall = 'AMB-2'; }, {}, 409],
    ['an unknown driver', () => { m.driver = false; }, { driverId: '11111111-1111-4111-8111-111111111111' }, 404],
  ] as const)('refuses %s and saves nothing', async (_name, set, over, status) => {
    m.call = call('CALL_RECEIVED', none);
    set();
    expect((await assign(over)).status).toBe(status);
    expect(m.executes).toEqual([]);
    expect(m.step).not.toHaveBeenCalled();
  });

  it('offers named, available ambulances that no open call holds', () => {
    const v = (id: string, status: string) => toAmbulanceOption({ id, status, plateNumber: `P-${id}`, model: 'Sprinter' });
    const free = freeAmbulances([v('1', 'AVAILABLE'), v('2', 'AVAILABLE'), v('3', 'MAINTENANCE'), v('4', 'AVAILABLE')], [
      { status: 'CALL_RECEIVED', vehicleId: '2' }, { status: 'CLEARED', vehicleId: '4' },
    ]);
    expect(free.map((f) => f.label)).toEqual(['P-1 · Sprinter', 'P-4 · Sprinter']);
    expect(toDriverOption({ id: 'd', firstName: 'Sara', lastName: null, name: 'x' }).name).toBe('Sara');
    expect(canAssignAmbulance({ status: 'DISPATCHED', vehicleId: null })).toBe(true);
    expect(canAssignAmbulance({ status: 'CLEARED', vehicleId: null })).toBe(false);
  });
});

describe('the incident a call came from', () => {
  it('follows the ambulance, and completes when it clears', async () => {
    m.call = call('DISPATCHED');
    await patch({ action: 'advance' });
    expect(notes()).toEqual(['Ambulance A-1 on scene (call AMB-1)']);
    expect(incidentStatus()).toEqual(['REACHED_LOCATION']);
    expect(m.closed).not.toHaveBeenCalled();

    m.executes = []; m.incident = { ...m.incident, status: 'REACHED_LOCATION' }; m.call = call('AT_HOSPITAL');
    await patch({ action: 'advance' });
    expect(incidentStatus()).toEqual(['COMPLETED']);
    expect(m.closed).toHaveBeenCalledWith('tenant-a', 'inc-1');
  });

  it('stays open while a response vehicle is still working', async () => {
    m.incident = { ...m.incident, status: 'MOVING' }; m.dispatches = ['MOVING']; m.call = call('AT_HOSPITAL');
    await patch({ action: 'advance' });
    expect(incidentStatus()).toEqual(['MOVING']);
    expect(m.closed).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'CANCELLED', 'OPEN', 'RESOLVED'])('only gets a timeline line when it is %s', async (status) => {
    m.incident = { ...m.incident, status }; m.call = call('AT_HOSPITAL');
    await patch({ action: 'advance' });
    expect(notes()).toHaveLength(1);
    expect(incidentStatus()).toEqual([]);
    expect(m.closed).not.toHaveBeenCalled();
  });

  it('is left alone by a call logged by hand', async () => {
    m.call = call('AT_HOSPITAL', { incident_id: null });
    expect((await patch({ action: 'advance' })).status).toBe(200);
    expect(notes()).toEqual([]);
  });
});

describe('incident rules with an ambulance', () => {
  it('counts an ambulance that was sent, but not a call still waiting for one', () => {
    expect(ambulanceCallStage('CALL_RECEIVED')).toBeNull();
    expect(deriveIncidentStatus(['COMPLETED', ambulanceCallStage('TRANSPORTING')!])).toBe('REACHED_LOCATION');
    expect(deriveIncidentStatus([ambulanceCallStage('EN_ROUTE')!])).toBe('MOVING');
  });

  it('cannot be cancelled once the ambulance has arrived', () => {
    expect(incidentActions('MOVING', [], ['MOVING']).cancel).toBe(true);
    expect(incidentActions('REACHED_LOCATION', [], ['REACHED_LOCATION']).cancel).toBe(false);
  });
});
