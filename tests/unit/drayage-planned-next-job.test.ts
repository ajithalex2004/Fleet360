import { describe, expect, it, vi } from 'vitest';
import {
  assignDrayageJob,
  canPlanNextJob,
  clearPlannedNextL1,
  findMergeNextL1Candidates,
  setPlannedNextL1,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Remain Coupled, phase 2: planned next job (reserve → re-check at Return to Port → chain or release)

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

function sourceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-src',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-6001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PLACED_AT_RAMP',
    placement_location: 'RAMP',
    terminal_id: 'term-t1',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'Al Futtaim JAFZA South',
    container_id: null,
    container_number: 'MAEU1234567',
    container_size: '40HC',
    container_type: 'DRY',
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    trailer_detached: false,
    remain_coupled: true,
    pod_required: false,
    l2_activated: false,
    etc_time: hoursFromNow(2),
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-1001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Ravi',
    assigned_trailer_id: 'tr-1',
    assigned_trailer_plate: 'TR-1',
    planned_next_l1_id: null,
    current_lat: null,
    current_lng: null,
    ...overrides,
  };
}

function nextRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-next',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-7001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PENDING',
    container_number: 'MSCU7654321',
    container_size: '40HC',
    container_type: 'DRY',
    terminal_id: 'term-t1',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'NIP WAREHOUSE',
    customer_name: 'MAERSK AS',
    priority: 'STANDARD',
    do_expiry_date: hoursFromNow(96),
    pcs_slot_start: null,
    pcs_slot_end: null,
    assigned_vehicle_id: null,
    reserved_for_job_id: null,
    ...overrides,
  };
}

/** A small in-memory jobs table: SELECTs read the current rows, reservation/plan UPDATEs change them. */
function mockDb(initial: Array<Record<string, unknown>>) {
  const rows = new Map(initial.map((r) => [String(r.id), { ...r }]));
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  let insertedL2Id: string | null = null;
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      const target = rows.get(String(params[0]));
      if (target && sql.includes('SET reserved_for_job_id = NULL') && target.reserved_for_job_id === params[2]) {
        target.reserved_for_job_id = null;
      }
      if (target && sql.includes('SET planned_next_l1_id = NULL')) target.planned_next_l1_id = null;
      if (target && sql.includes('SET planned_next_l1_id = $3')) target.planned_next_l1_id = params[2];
      if (sql.includes('INSERT INTO logistics_drayage_jobs')) {
        insertedL2Id = String(params[0]);
        const src = rows.get('job-src')!;
        rows.set(insertedL2Id, { ...src, id: insertedL2Id, job_code: 'DRY-L2-6001', job_phase: 'L2', status: 'PENDING' });
      }
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('SET reserved_for_job_id = $3')) {
        const t = rows.get(String(params[0]));
        if (t && t.status === 'PENDING' && !t.assigned_vehicle_id && (!t.reserved_for_job_id || t.reserved_for_job_id === params[2])) {
          t.reserved_for_job_id = params[2];
          return [{ id: t.id }] as unknown as T;
        }
        return [] as unknown as T;
      }
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1') || sql.includes('SELECT job_code FROM logistics_drayage_jobs WHERE id = $1')) {
        const r = rows.get(String(params[0]));
        return (r ? [r] : []) as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: 'job-src' }] as unknown as T;
      if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) {
        return [{ trailer_type: '40FT_SKELETAL' }] as unknown as T;
      }
      if (sql.includes("job_phase = 'L1'") && sql.includes("status = 'PENDING'")) {
        return [...rows.values()].filter((r) => r.status === 'PENDING' && r.id !== params[1]) as unknown as T;
      }
      if (sql.includes('WHERE id = ANY($1::text[])')) {
        const ids = params[0] as string[];
        return [...rows.values()].filter((r) => ids.includes(String(r.id))) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed, rows };
}

const update = (db: DrayageDbClient, status: string, extra: Record<string, unknown> = {}) =>
  updateDrayageJobExecutionStatus(db, { tenantId: 'tenant-1', jobId: 'job-src', status, actor: 'Driver App', ...extra });

describe('Planned next job — eligibility', () => {
  it('only for an L1 on its truck, still coupled or on the way, before it leaves the customer', () => {
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'PLACED_AT_RAMP', assignedVehicleId: 'v' })).toBe(true);
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'UNLOAD_LOAD_COMPLETE', assignedVehicleId: 'v' })).toBe(true);
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'EN_ROUTE_WAREHOUSE', assignedVehicleId: 'v' })).toBe(true);
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'PLACED_AT_RAMP', assignedVehicleId: null })).toBe(false);
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'PLACED_AT_RAMP', assignedVehicleId: 'v', trailerDetached: true })).toBe(false);
    expect(canPlanNextJob({ jobPhase: 'L1', status: 'SHUNTING_TO_YARD', assignedVehicleId: 'v' })).toBe(false);
    expect(canPlanNextJob({ jobPhase: 'L2', status: 'CONTAINER_PICKED', assignedVehicleId: 'v' })).toBe(false);
  });
});

describe('Planned next job — plan and reserve', () => {
  it('reserves the L1 for this truck and records the plan on both jobs', async () => {
    const { db, rows, executed } = mockDb([sourceRow(), nextRow()]);
    const res = await setPlannedNextL1(db, { tenantId: 'tenant-1', l1JobId: 'job-src', nextL1JobId: 'job-next' });
    expect(res.nextL1JobCode).toBe('DRY-L1-7001');
    expect(rows.get('job-next')?.reserved_for_job_id).toBe('job-src');
    expect(rows.get('job-src')?.planned_next_l1_id).toBe('job-next');
    expect(executed.filter((q) => q.params[4] === 'NEXT_JOB_PLANNED')).toHaveLength(2);
  });

  it('refuses an L1 the chassis cannot carry, and one with timing risks unless accepted', async () => {
    const blocked = mockDb([sourceRow(), nextRow({ container_size: '45HC' })]);
    await expect(
      setPlannedNextL1(blocked.db, { tenantId: 'tenant-1', l1JobId: 'job-src', nextL1JobId: 'job-next' }),
    ).rejects.toThrow(/can't be planned/);

    const risky = mockDb([sourceRow(), nextRow({ do_expiry_date: hoursFromNow(3) })]);
    await expect(
      setPlannedNextL1(risky.db, { tenantId: 'tenant-1', l1JobId: 'job-src', nextL1JobId: 'job-next' }),
    ).rejects.toThrow(/timing risks/);
    const ok = await setPlannedNextL1(risky.db, {
      tenantId: 'tenant-1',
      l1JobId: 'job-src',
      nextL1JobId: 'job-next',
      acceptRisk: true,
    });
    expect(ok.warnings.length).toBeGreaterThan(0);
  });

  it('a reserved L1 is hidden from other jobs and cannot be assigned to another truck', async () => {
    const { db } = mockDb([
      sourceRow({ id: 'job-other', job_code: 'DRY-L1-OTHER', status: 'MT_Reassign to Yard', remain_coupled: false }),
      sourceRow(),
      nextRow({ reserved_for_job_id: 'job-src' }),
    ]);
    const merge = await findMergeNextL1Candidates(db, { tenantId: 'tenant-1', l1JobId: 'job-other' });
    expect(merge.candidates.map((c) => c.jobId)).not.toContain('job-next');
    await expect(
      assignDrayageJob(db, {
        tenantId: 'tenant-1',
        jobId: 'job-next',
        vehicleId: 'veh-9',
        vehiclePlate: 'DXB-9',
        driverId: 'drv-9',
        driverName: 'Other',
        trailerId: 'tr-9',
        trailerPlate: 'TR-9',
        tokenNumber: '',
      }),
    ).rejects.toThrow(/reserved as the planned next job of DRY-L1-6001/);
  });

  it('dispatch can clear the plan: the L1 goes back to normal dispatch', async () => {
    const { db, rows } = mockDb([sourceRow({ planned_next_l1_id: 'job-next' }), nextRow({ reserved_for_job_id: 'job-src' })]);
    const res = await clearPlannedNextL1(db, { tenantId: 'tenant-1', l1JobId: 'job-src' });
    expect(res.cleared).toBe(true);
    expect(rows.get('job-next')?.reserved_for_job_id).toBeNull();
    expect(rows.get('job-src')?.planned_next_l1_id).toBeNull();
  });
});

describe('Planned next job — released by Move to Yard or a detach', () => {
  it('Move to Yard releases the planned L1', async () => {
    const { db, rows, executed } = mockDb([
      sourceRow({ status: 'UNLOAD_LOAD_COMPLETE', planned_next_l1_id: 'job-next' }),
      nextRow({ reserved_for_job_id: 'job-src' }),
    ]);
    await update(db, 'SHUNTING_TO_YARD', { notes: 'Port gate closed' });
    expect(rows.get('job-next')?.reserved_for_job_id).toBeNull();
    expect(executed.some((q) => q.params[4] === 'NEXT_JOB_RELEASED')).toBe(true);
  });

  it('Trailer Detached releases the planned L1', async () => {
    const { db, rows } = mockDb([
      sourceRow({ planned_next_l1_id: 'job-next', remain_coupled: false }),
      nextRow({ reserved_for_job_id: 'job-src' }),
    ]);
    await update(db, 'TRAILER_DETACHED', { detachTrailer: true });
    expect(rows.get('job-next')?.reserved_for_job_id).toBeNull();
  });
});

describe('Planned next job — Return to Port', () => {
  it('re-checks the plan and chains the L1 on the same truck after the drop', async () => {
    const { db, executed } = mockDb([
      sourceRow({ status: 'UNLOAD_LOAD_COMPLETE', planned_next_l1_id: 'job-next' }),
      nextRow({ reserved_for_job_id: 'job-src' }),
    ]);
    const res = await update(db, 'RETURN_TO_PORT');
    expect(res.status).toBe('COMPLETED');
    expect(res.nextL1JobCode).toBe('DRY-L1-7001');
    expect(res.plannedNextReleasedReason).toBeUndefined();
    // the next L1 is linked to the new L2 and assigned to the same truck
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-next')).toBe(true);
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(assign?.params[2]).toBe('veh-1');
    expect(executed.some((q) => q.params[4] === 'NEXT_JOB_STARTED')).toBe(true);
  });

  it('releases the plan instead when the L1 no longer fits, and still returns to the port', async () => {
    const { db, rows, executed } = mockDb([
      sourceRow({ status: 'UNLOAD_LOAD_COMPLETE', planned_next_l1_id: 'job-next' }),
      nextRow({ reserved_for_job_id: 'job-src', do_expiry_date: hoursFromNow(-1) }),
    ]);
    const res = await update(db, 'RETURN_TO_PORT');
    expect(res.status).toBe('COMPLETED');
    expect(res.nextL1JobCode).toBeUndefined();
    expect(res.plannedNextReleasedReason).toMatch(/DO has expired/);
    expect(rows.get('job-next')?.reserved_for_job_id).toBeNull();
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-next')).toBe(false);
  });
});
