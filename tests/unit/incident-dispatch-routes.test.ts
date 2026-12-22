/**
 * tests/unit/incident-dispatch-routes.test.ts
 *
 * The dispatch lifecycle's API routes, with the database layer mocked:
 *  - operator: dispatch (and refusals), update status (reason required),
 *    reassign, cancel (reason required; not after a vehicle reached the site)
 *  - driver app: fetching jobs marks them received; a driver acts only on
 *    their own jobs and only with the actions the stage allows
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const db = vi.hoisted(() => ({
  available: true,
  incident: { id: 'inc-1', status: 'NEW', incident_no: 'INC-1' } as null | { id: string; status: string; incident_no: string },
  dispatches: [] as Array<Record<string, unknown>>,
  driverJobs: [] as Array<Record<string, unknown>>,
  createDispatch: vi.fn(async () => 'disp-new'),
  moveDispatch: vi.fn(async () => {}),
  syncIncidentStatus: vi.fn(async () => 'DISPATCHED'),
  addIncidentNote: vi.fn(async () => {}),
  executes: [] as Array<{ sql: string; args: unknown[] }>,
}));

vi.mock('@/lib/incidents/dispatch-db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/dispatch-db')>('@/lib/incidents/dispatch-db');
  return {
    ...actual,
    dispatchAvailable: async () => db.available,
    getIncidentState: async () => db.incident,
    listDispatches: async () => db.dispatches,
    getDispatch: async (_tx: unknown, _t: string, id: string) => db.dispatches.find((d) => d.id === id) ?? null,
    listDriverDispatches: async () => db.driverJobs,
    createDispatch: db.createDispatch,
    moveDispatch: db.moveDispatch,
    syncIncidentStatus: db.syncIncidentStatus,
    addIncidentNote: db.addIncidentNote,
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (tx: unknown) => Promise<T>) => fn({
    $queryRawUnsafe: async (sql: string) => (/SELECT status FROM operations\.incidents/.test(sql) && db.incident ? [{ status: db.incident.status }] : []),
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { db.executes.push({ sql, args }); return 1; },
  }),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/exchange/outsource-engine', () => ({ OutsourceEngine: {} }));
vi.mock('@/lib/exchange/marketplace-service', () => ({ MarketplaceService: {} }));
vi.mock('@/lib/driver-session', () => ({ requireDriverSessionForTenant: async () => ({ tenantId: 'tenant-a', userId: 'u-9' }) }));
vi.mock('@/lib/driver-app-actor', () => ({
  requireDriverActor: async () => ({ tenantId: 'tenant-a', driverId: 'drv-9', driverName: 'Omar', activeTrip: null, shiftVehicle: { id: 'veh-1', plate: 'AD 1' } }),
}));

import { NextRequest } from 'next/server';

const row = (over: Record<string, unknown>) => ({
  id: 'disp-1', incident_id: 'inc-1', vehicle_id: 'veh-1', driver_id: 'drv-9', status: 'DISPATCHED', is_additional: false,
  reassigned_from: null, dispatched_by: 'op', dispatched_at: new Date('2026-12-23T08:00:00Z'), job_received_at: null,
  accepted_at: null, moving_at: null, reached_at: null, external_requested_at: null, external_reached_at: null,
  completed_at: null, rejected_at: null, reassigned_at: null, cancelled_at: null, reject_reason: null,
  external_resource: null, delay_reason: null, last_update_reason: null, last_updated_by: null,
  vehicle_plate: 'AD 1', vehicle_code: 'RSP-4', vehicle_type: 'Tow', driver_name: 'Omar', ...over,
});

const req = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://x${url}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const json = async (res: Response) => ({ status: res.status, body: await res.json() });

beforeEach(() => {
  db.available = true;
  db.incident = { id: 'inc-1', status: 'NEW', incident_no: 'INC-1' };
  db.dispatches = []; db.driverJobs = []; db.executes = [];
  for (const f of [db.createDispatch, db.moveDispatch, db.syncIncidentStatus, db.addIncidentNote]) f.mockClear();
});

describe('POST /api/incidents/:id/dispatches', () => {
  const post = async (body: unknown) => {
    const { POST } = await import('@/app/api/incidents/[id]/dispatches/route');
    return json(await POST(req('/api/incidents/inc-1/dispatches', 'POST', body), { params: Promise.resolve({ id: 'inc-1' }) }));
  };

  it('dispatches a vehicle to a NEW incident and notes it', async () => {
    const r = await post({ vehicleId: 'veh-1' });
    expect(r.status).toBe(201);
    expect(db.createDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ incidentId: 'inc-1', vehicleId: 'veh-1', additional: false }));
    expect(db.syncIncidentStatus).toHaveBeenCalled();
    expect(db.addIncidentNote).toHaveBeenCalled();
  });

  it('dispatches an additional vehicle when one is already working', async () => {
    db.incident!.status = 'MOVING';
    db.dispatches = [row({ status: 'MOVING' })];
    expect((await post({ vehicleId: 'veh-2' })).status).toBe(201);
    expect(db.createDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ additional: true }));
  });

  it('refuses closed incidents, missing vehicles, busy vehicles and a missing migration', async () => {
    db.incident!.status = 'COMPLETED';
    expect((await post({ vehicleId: 'veh-1' })).status).toBe(409);
    db.incident!.status = 'NEW';
    expect((await post({})).status).toBe(400);
    const { DispatchError } = await import('@/lib/incidents/dispatch-db');
    db.createDispatch.mockRejectedValueOnce(new DispatchError('Vehicle is already dispatched to INC-2', 409));
    const busy = await post({ vehicleId: 'veh-1' });
    expect(busy).toMatchObject({ status: 409, body: { error: expect.stringContaining('INC-2') } });
    db.available = false;
    expect((await post({ vehicleId: 'veh-1' })).status).toBe(503);
  });
});

describe('PATCH /api/incidents/:id/dispatches/:dispatchId', () => {
  const patch = async (body: unknown) => {
    const { PATCH } = await import('@/app/api/incidents/[id]/dispatches/[dispatchId]/route');
    return json(await PATCH(req('/api/incidents/inc-1/dispatches/disp-1', 'PATCH', body), { params: Promise.resolve({ id: 'inc-1', dispatchId: 'disp-1' }) }));
  };

  it('records an operator status update with its reason', async () => {
    db.dispatches = [row({ status: 'REACHED_LOCATION' })];
    const r = await patch({ action: 'update_status', status: 'COMPLETED', reason: 'Confirmed by phone', delayReason: 'Heavy traffic' });
    expect(r.status).toBe(200);
    expect(db.moveDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      to: 'COMPLETED', reason: 'Confirmed by phone', delayReason: 'Heavy traffic',
    }));
  });

  it('requires a reason and a real later stage', async () => {
    db.dispatches = [row({ status: 'ACCEPTED' })];
    expect((await patch({ action: 'update_status', status: 'MOVING' })).status).toBe(400);
    expect((await patch({ action: 'update_status', status: 'DISPATCHED', reason: 'x' })).status).toBe(400);
    expect(db.moveDispatch).not.toHaveBeenCalled();
  });

  it('reassigns: the old dispatch is REASSIGNED and the new vehicle dispatched in its place', async () => {
    db.dispatches = [row({ status: 'MOVING' })];
    const r = await patch({ action: 'reassign', vehicleId: 'veh-2', reason: 'Breakdown' });
    expect(r.status).toBe(200);
    expect(db.moveDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ to: 'REASSIGNED' }));
    expect(db.createDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ vehicleId: 'veh-2', reassignedFrom: 'disp-1' }));
    expect((await patch({ action: 'reassign', vehicleId: 'veh-1' })).status).toBe(400);
  });

  it('404s a dispatch of another incident', async () => {
    db.dispatches = [row({ incident_id: 'inc-other' })];
    expect((await patch({ action: 'update_status', status: 'ACCEPTED', reason: 'x' })).status).toBe(404);
  });
});

describe('PATCH /api/incidents/:id cancel', () => {
  const cancel = async (body: unknown) => {
    const { PATCH } = await import('@/app/api/incidents/[id]/route');
    return json(await PATCH(req('/api/incidents/inc-1', 'PATCH', { action: 'cancel', ...(body as object) }), { params: Promise.resolve({ id: 'inc-1' }) }));
  };

  it('requires a reason', async () => {
    expect((await cancel({})).status).toBe(400);
  });

  it('cancels the incident and its open dispatches', async () => {
    db.incident!.status = 'MOVING';
    db.dispatches = [row({ status: 'MOVING' }), row({ id: 'disp-0', status: 'REJECTED' })];
    const r = await cancel({ reason: 'Resolved before arrival', note: 'Caller fixed it' });
    expect(r).toMatchObject({ status: 200, body: { status: 'CANCELLED' } });
    expect(db.moveDispatch).toHaveBeenCalledTimes(1);
    expect(db.moveDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ to: 'CANCELLED' }));
    const upd = db.executes.find((e) => /SET status = 'CANCELLED'/.test(e.sql))!;
    expect(upd.args).toEqual(['inc-1', 'tenant-a', 'Resolved before arrival — Caller fixed it']);
  });

  it('refuses once a vehicle has reached the site', async () => {
    db.incident!.status = 'REACHED_LOCATION';
    db.dispatches = [row({ status: 'REACHED_LOCATION' })];
    expect((await cancel({ reason: 'Duplicate report' })).status).toBe(409);
    expect(db.executes).toHaveLength(0);
  });
});

describe('driver app', () => {
  it('marks newly dispatched jobs as received and lists them with their actions', async () => {
    db.driverJobs = [row({ status: 'DISPATCHED', incident_no: 'INC-1', incident_type: 'BREAKDOWN', severity: 'HIGH', description: 'Flat', location: 'E11', incident_date: null })];
    const { GET } = await import('@/app/api/driver-app/incident-jobs/route');
    const r = await json(await GET(req('/api/driver-app/incident-jobs', 'GET')));
    expect(r.status).toBe(200);
    expect(db.moveDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ to: 'JOB_RECEIVED', by: 'Omar' }));
    expect(r.body.jobs[0]).toMatchObject({ incident_no: 'INC-1', actions: ['accept', 'reject'] });
  });

  const act = async (id: string, body: unknown) => {
    const { POST } = await import('@/app/api/driver-app/incident-jobs/[id]/route');
    return json(await POST(req(`/api/driver-app/incident-jobs/${id}`, 'POST', body), { params: Promise.resolve({ id }) }));
  };

  it('lets the driver accept their own job', async () => {
    db.driverJobs = [row({ status: 'JOB_RECEIVED' })];
    db.dispatches = [row({ status: 'ACCEPTED' })];
    const r = await act('disp-1', { action: 'accept' });
    expect(r.status).toBe(200);
    expect(db.moveDispatch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ to: 'ACCEPTED', by: 'Omar' }));
    expect(r.body.job.actions).toEqual(['start']);
  });

  it('refuses another driver’s job, unknown actions and out-of-order steps', async () => {
    db.driverJobs = [row({ status: 'ACCEPTED' })];
    expect((await act('disp-x', { action: 'start' })).status).toBe(404);
    expect((await act('disp-1', { action: 'teleport' })).status).toBe(400);
    expect((await act('disp-1', { action: 'complete' })).status).toBe(409);
    expect(db.moveDispatch).not.toHaveBeenCalled();
  });
});
