/**
 * tests/unit/incident-dispatch-db.test.ts
 *
 * src/lib/incidents/dispatch-db.ts against a fake transaction:
 *  - createDispatch sends only a free response vehicle, with its assigned driver
 *  - moveDispatch enforces the lifecycle (transitions, reject reason, external resource)
 *    and stamps the stage's timestamp
 *  - syncIncidentStatus writes the derived status, leaving a cancelled incident alone
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DispatchError, createDispatch, moveDispatch, syncIncidentStatus, type DispatchRow, type ResponseVehicle,
} from '@/lib/incidents/dispatch-db';

const state = {
  vehicles: [] as ResponseVehicle[],
  incidentStatus: 'NEW' as string,
  dispatchStatuses: [] as string[],
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  executes: [] as Array<{ sql: string; args: unknown[] }>,
};

const tx = {
  $queryRawUnsafe: async <T,>(sql: string, ...args: unknown[]): Promise<T> => {
    state.queries.push({ sql, args });
    if (/FROM vehicles v/.test(sql)) return state.vehicles as unknown as T;
    if (/INSERT INTO operations\.incident_dispatches/.test(sql)) return [{ id: 'disp-new' }] as unknown as T;
    if (/FROM operations\.incidents/.test(sql)) return [{ id: 'inc-1', status: state.incidentStatus, incident_no: 'INC-1' }] as unknown as T;
    if (/SELECT status FROM operations\.incident_dispatches/.test(sql)) return state.dispatchStatuses.map((status) => ({ status })) as unknown as T;
    return [] as unknown as T;
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { state.executes.push({ sql, args }); return 1; },
};

const vehicle = (over: Partial<ResponseVehicle> = {}): ResponseVehicle => ({
  id: 'veh-1', plate_number: 'AD 1234', vehicle_code: 'RSP-4', vehicle_type_id: 'vt-1', vehicle_type: 'Tow truck',
  status: 'AVAILABLE', assigned_driver_id: 'drv-9', driver_name: 'Omar', busy_incident_id: null, busy_incident_no: null,
  busy_status: null, ...over,
});

const dispatch = (status: string): DispatchRow => ({
  id: 'disp-1', incident_id: 'inc-1', vehicle_id: 'veh-1', driver_id: 'drv-9', status: status as DispatchRow['status'],
  is_additional: false, reassigned_from: null, dispatched_by: 'op', dispatched_at: new Date(), job_received_at: null,
  accepted_at: null, moving_at: null, reached_at: null, external_requested_at: null, external_reached_at: null,
  completed_at: null, rejected_at: null, reassigned_at: null, cancelled_at: null, reject_reason: null,
  external_resource: null, delay_reason: null, last_update_reason: null, last_updated_by: null,
  vehicle_plate: 'AD 1234', vehicle_code: 'RSP-4', vehicle_type: 'Tow truck', driver_name: 'Omar',
});

beforeEach(() => {
  state.vehicles = []; state.incidentStatus = 'NEW'; state.dispatchStatuses = [];
  state.queries = []; state.executes = [];
});

describe('createDispatch', () => {
  it('dispatches a free response vehicle with its assigned driver', async () => {
    state.vehicles = [vehicle()];
    const id = await createDispatch(tx, { tenantId: 't1', incidentId: 'inc-1', vehicleId: 'veh-1', by: 'Sara' });
    expect(id).toBe('disp-new');
    const insert = state.queries.find((q) => /INSERT INTO operations\.incident_dispatches/.test(q.sql))!;
    expect(insert.args).toEqual(['t1', 'inc-1', 'veh-1', 'drv-9', false, null, 'Sara']);
    const list = state.queries.find((q) => /FROM vehicles v/.test(q.sql))!;
    expect(list.sql).toContain('v.vehicle_usage = $2');
    expect(list.args).toEqual(['t1', 'RESPONSE']);
  });

  it('refuses a busy, unavailable or non-response vehicle', async () => {
    state.vehicles = [vehicle({ busy_incident_id: 'inc-2', busy_incident_no: 'INC-2' })];
    await expect(createDispatch(tx, { tenantId: 't1', incidentId: 'inc-1', vehicleId: 'veh-1', by: 'x' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('INC-2') });
    state.vehicles = [vehicle({ status: 'MAINTENANCE' })];
    await expect(createDispatch(tx, { tenantId: 't1', incidentId: 'inc-1', vehicleId: 'veh-1', by: 'x' }))
      .rejects.toMatchObject({ status: 409 });
    state.vehicles = [];
    await expect(createDispatch(tx, { tenantId: 't1', incidentId: 'inc-1', vehicleId: 'veh-1', by: 'x' }))
      .rejects.toBeInstanceOf(DispatchError);
    expect(state.queries.some((q) => /INSERT/.test(q.sql))).toBe(false);
  });
});

describe('moveDispatch', () => {
  it('stamps the stage timestamp; accepting straight from DISPATCHED also records receipt', async () => {
    await moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('DISPATCHED'), to: 'ACCEPTED', by: 'Omar' });
    const u = state.executes[0];
    expect(u.sql).toContain('accepted_at = NOW()');
    expect(u.sql).toContain('job_received_at = COALESCE(job_received_at, NOW())');
    expect(u.args[0]).toBe('ACCEPTED');
    expect(u.args.slice(-2)).toEqual(['disp-1', 't1']);
  });

  it('refuses transitions the lifecycle does not allow', async () => {
    await expect(moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('DISPATCHED'), to: 'REACHED_LOCATION', by: 'x' }))
      .rejects.toMatchObject({ status: 409 });
    await expect(moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('ACCEPTED'), to: 'REJECTED', by: 'x', reason: 'late' }))
      .rejects.toMatchObject({ status: 409 });
    await expect(moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('REACHED_LOCATION'), to: 'REASSIGNED', by: 'x' }))
      .rejects.toMatchObject({ status: 409 });
    expect(state.executes).toHaveLength(0);
  });

  it('requires a reason to reject and a resource to request external service', async () => {
    await expect(moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('JOB_RECEIVED'), to: 'REJECTED', by: 'x' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(moveDispatch(tx, { tenantId: 't1', dispatch: dispatch('REACHED_LOCATION'), to: 'EXTERNAL_SERVICE_REQUESTED', by: 'x' }))
      .rejects.toMatchObject({ status: 400 });
    await moveDispatch(tx, {
      tenantId: 't1', dispatch: dispatch('REACHED_LOCATION'), to: 'EXTERNAL_SERVICE_REQUESTED', by: 'x', externalResource: 'Recovery / tow truck',
    });
    expect(state.executes[0].sql).toContain('external_requested_at = NOW()');
    expect(state.executes[0].args[2]).toBe('Recovery / tow truck');
  });
});

describe('syncIncidentStatus', () => {
  it('writes the status the dispatches imply and stamps completion', async () => {
    state.dispatchStatuses = ['MOVING', 'REJECTED'];
    expect(await syncIncidentStatus(tx, 't1', 'inc-1')).toBe('MOVING');
    state.dispatchStatuses = ['COMPLETED'];
    expect(await syncIncidentStatus(tx, 't1', 'inc-1')).toBe('COMPLETED');
    const last = state.executes.at(-1)!;
    expect(last.sql).toContain("completed_at = CASE WHEN $1 = 'COMPLETED'");
    expect(last.args).toEqual(['COMPLETED', 'inc-1', 't1']);
  });

  it('leaves a cancelled incident cancelled', async () => {
    state.incidentStatus = 'CANCELLED';
    state.dispatchStatuses = ['CANCELLED'];
    expect(await syncIncidentStatus(tx, 't1', 'inc-1')).toBe('CANCELLED');
    expect(state.executes).toHaveLength(0);
  });
});
