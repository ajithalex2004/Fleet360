import { describe, expect, it, vi } from 'vitest';
import {
  canReturnCoupledJobToPort,
  checkAndAutoActivateExpiredEtcJobs,
  clampCoupledAlertGraceMinutes,
  evaluateDispatcherJobReassignState,
  isDrayageJobCoupled,
  isMergeableIntoL2,
  resolveCoupledReturnLabel,
  returnCoupledJobToPort,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// L1 → L2 Workflow with Remain Coupled (Phase 1)

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

function l1Row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-rc-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-5001',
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
    remain_coupled: false,
    coupled_at: null,
    pod_required: false,
    l2_activated: false,
    etc_time: minutesFromNow(120),
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-1001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Ravi',
    assigned_trailer_id: 'tr-1',
    assigned_trailer_plate: 'TR-1',
    current_lat: null,
    current_lng: null,
    ...overrides,
  };
}

function mockDb(row: Record<string, unknown>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  let insertedL2Id: string | null = null;
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      if (sql.includes('INSERT INTO logistics_drayage_jobs')) insertedL2Id = String(params[0]);
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        if (params[0] === row.id) return [row] as unknown as T;
        if (insertedL2Id && params[0] === insertedL2Id) {
          return [{ ...row, id: insertedL2Id, job_code: 'DRY-L2-5001', job_phase: 'L2', status: 'PENDING' }] as unknown as T;
        }
        return [] as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: row.id }] as unknown as T;
      if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) {
        return [{ trailer_type: '40FT_SKELETAL' }] as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

const update = (db: DrayageDbClient, status: string, extra: Record<string, unknown> = {}) =>
  updateDrayageJobExecutionStatus(db, {
    tenantId: 'tenant-1',
    jobId: 'job-rc-1',
    status,
    actor: 'Driver App',
    ...extra,
  });

describe('Remain Coupled — helpers', () => {
  it('treats a job as coupled only while the flag is on at a placement, or in a coupled-only step', () => {
    expect(isDrayageJobCoupled({ status: 'PLACED_AT_RAMP', remainCoupled: true })).toBe(true);
    expect(isDrayageJobCoupled({ status: 'PLACED_AT_RAMP', remainCoupled: false })).toBe(false);
    expect(isDrayageJobCoupled({ status: 'PLACED_AT_RAMP', remain_coupled: true, trailer_detached: true })).toBe(false);
    expect(isDrayageJobCoupled({ status: 'UNLOAD_LOAD_COMPLETE' })).toBe(true);
    expect(isDrayageJobCoupled({ status: 'SHUNTING_TO_YARD' })).toBe(true);
    expect(isDrayageJobCoupled({ status: 'COMPLETED', remainCoupled: true })).toBe(false);
  });

  it('labels the return by shipment type', () => {
    expect(resolveCoupledReturnLabel('IMPORT')).toBe('Return Empty to Port');
    expect(resolveCoupledReturnLabel('EXPORT')).toBe('Return FCL to Port');
  });

  it('never offers Reassign or Merge on another truck for a coupled job', () => {
    const coupled = { jobPhase: 'L1', status: 'PLACED_AT_RAMP', placementLocation: 'RAMP', remainCoupled: true, etcTime: minutesFromNow(-90) };
    expect(evaluateDispatcherJobReassignState(coupled).canReassign).toBe(false);
    expect(isMergeableIntoL2(coupled)).toBe(false);
    // control: the same job detached would be reassignable after its ETC
    expect(evaluateDispatcherJobReassignState({ ...coupled, remainCoupled: false }).canReassign).toBe(true);
  });

  it('allows Return to Port after Unloading Complete, or coupled at the second yard placement', () => {
    expect(canReturnCoupledJobToPort({ jobPhase: 'L1', status: 'UNLOAD_LOAD_COMPLETE' })).toBe(true);
    expect(canReturnCoupledJobToPort({ jobPhase: 'L1', status: 'REASSIGN_PLACED_AT_YARD', remainCoupled: true })).toBe(true);
    expect(canReturnCoupledJobToPort({ jobPhase: 'L1', status: 'REASSIGN_PLACED_AT_YARD', remainCoupled: false })).toBe(false);
    expect(canReturnCoupledJobToPort({ jobPhase: 'L1', status: 'PLACED_AT_RAMP', remainCoupled: true })).toBe(false);
    expect(canReturnCoupledJobToPort({ jobPhase: 'L2', status: 'UNLOAD_LOAD_COMPLETE' })).toBe(false);
  });

  it('keeps the coupled-truck alert grace between 5 and 240 minutes', () => {
    expect(clampCoupledAlertGraceMinutes(30)).toBe(30);
    expect(clampCoupledAlertGraceMinutes(1)).toBe(5);
    expect(clampCoupledAlertGraceMinutes(999)).toBe(240);
    expect(clampCoupledAlertGraceMinutes('abc')).toBe(30);
  });
});

describe('Remain Coupled — driver steps', () => {
  it('Remain Coupled at Placed @ Ramp keeps the status and sets the coupled flag', async () => {
    const { db, executed } = mockDb(l1Row());
    const res = await update(db, 'REMAIN_COUPLED');
    expect(res.status).toBe('PLACED_AT_RAMP');
    expect(executed.some((q) => q.sql.includes('SET remain_coupled = TRUE'))).toBe(true);
    expect(executed.some((q) => q.sql.includes('operational_status = $3') && q.params[2] === 'COUPLED_AT_RAMP')).toBe(true);
    expect(executed.some((q) => q.sql.includes('logistics_drayage_status_logs') && q.params[4] === 'REMAIN_COUPLED')).toBe(true);
    // never cleared the truck
    expect(executed.some((q) => q.sql.includes('assigned_vehicle_id = NULL'))).toBe(false);
  });

  it('refuses Remain Coupled when the trailer is already detached', async () => {
    const { db } = mockDb(l1Row({ trailer_detached: true }));
    await expect(update(db, 'REMAIN_COUPLED')).rejects.toThrow(/already detached/);
  });

  it('an expired ETC does not move a coupled ramp job to Reassign', async () => {
    const coupled = mockDb(l1Row({ remain_coupled: true, etc_time: minutesFromNow(-45) }));
    const res = await update(coupled.db, 'PLACED_AT_RAMP', { placementLocation: 'RAMP' });
    expect(res.status).toBe('PLACED_AT_RAMP');

    // control: not coupled, same ETC → MT_Reassign to Yard
    const detached = mockDb(l1Row({ etc_time: minutesFromNow(-45) }));
    const ctl = await update(detached.db, 'PLACED_AT_RAMP', { placementLocation: 'RAMP' });
    expect(ctl.status).toBe('MT_Reassign to Yard');
  });

  it('Unloading / Loading Complete only from a coupled ramp placement', async () => {
    const ok = mockDb(l1Row({ remain_coupled: true, coupled_at: minutesFromNow(-50) }));
    const res = await update(ok.db, 'UNLOAD_LOAD_COMPLETE');
    expect(res.status).toBe('UNLOAD_LOAD_COMPLETE');
    const log = ok.executed.find((q) => q.sql.includes('logistics_drayage_status_logs') && q.params[4] === 'UNLOAD_LOAD_COMPLETE');
    expect(String(log?.params[5])).toMatch(/waited 50 min/);

    const notCoupled = mockDb(l1Row());
    await expect(update(notCoupled.db, 'UNLOAD_LOAD_COMPLETE')).rejects.toThrow(/remains coupled at the ramp/);
  });

  it('Move to Yard needs a reason and keeps the same driver (no reassign)', async () => {
    const noReason = mockDb(l1Row({ status: 'UNLOAD_LOAD_COMPLETE', remain_coupled: true }));
    await expect(update(noReason.db, 'SHUNTING_TO_YARD')).rejects.toThrow(/reason/);

    const withReason = mockDb(l1Row({ status: 'UNLOAD_LOAD_COMPLETE', remain_coupled: true }));
    const res = await update(withReason.db, 'SHUNTING_TO_YARD', { notes: 'Port gate closed' });
    expect(res.status).toBe('SHUNTING_TO_YARD');
    const log = withReason.executed.find((q) => q.sql.includes('logistics_drayage_status_logs'));
    expect(String(log?.params[5])).toMatch(/Reason: Port gate closed/);
    expect(withReason.executed.some((q) => q.sql.includes('assigned_driver_id = NULL'))).toBe(false);
  });

  it('Move to Ramp only from a coupled first yard placement', async () => {
    const ok = mockDb(l1Row({ status: 'PLACED_AT_YARD', placement_location: 'YARD', remain_coupled: true }));
    expect((await update(ok.db, 'SHUNTING_TO_RAMP')).status).toBe('SHUNTING_TO_RAMP');

    const notCoupled = mockDb(l1Row({ status: 'PLACED_AT_YARD', placement_location: 'YARD' }));
    await expect(update(notCoupled.db, 'SHUNTING_TO_RAMP')).rejects.toThrow(/remains coupled at the yard/);
  });

  it('placing after a coupled shunt ends the coupling (next: Trailer Detached / Remain Coupled)', async () => {
    const { db, executed } = mockDb(l1Row({ status: 'SHUNTING_TO_YARD', remain_coupled: true }));
    const res = await update(db, 'REASSIGN_PLACED_AT_YARD', { placementLocation: 'YARD' });
    expect(res.status).toBe('REASSIGN_PLACED_AT_YARD');
    expect(executed.some((q) => q.sql.includes('SET remain_coupled = FALSE'))).toBe(true);
  });

  it('Remain Coupled steps are refused on an L2', async () => {
    const { db } = mockDb(l1Row({ job_phase: 'L2', job_code: 'DRY-L2-5001', status: 'CONTAINER_PICKED' }));
    await expect(update(db, 'RETURN_TO_PORT')).rejects.toThrow(/L1 delivery/);
  });
});

describe('Remain Coupled — Return to Port on the same truck', () => {
  it('refuses before unloading is complete, and writes nothing', async () => {
    const { db, executed } = mockDb(l1Row({ remain_coupled: true }));
    await expect(returnCoupledJobToPort(db, { tenantId: 'tenant-1', l1JobId: 'job-rc-1' })).rejects.toThrow(
      /can't return to the port yet/,
    );
    expect(executed.length).toBe(0);
  });

  it('closes the L1 and starts the L2 at Awaiting Token on the job’s own truck', async () => {
    const { db, executed } = mockDb(l1Row({ status: 'UNLOAD_LOAD_COMPLETE', remain_coupled: true }));
    const res = await update(db, 'RETURN_TO_PORT');
    expect(res.status).toBe('COMPLETED');
    expect(res.l2JobCode).toBe('DRY-L2-5001');
    // L1 closed at the ramp
    expect(executed.some((q) => q.sql.includes("SET status = 'READY_FOR_PICKUP'") && q.params[0] === 'job-rc-1' && q.params[3] === 'RAMP')).toBe(true);
    // L2 assigned to the same truck, driver and chassis
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === res.l2JobId);
    expect(assign?.params[2]).toBe('veh-1');
    expect(assign?.params[4]).toBe('drv-1');
    expect(assign?.params[6]).toBe('tr-1');
    // Container already on the chassis, but no port token yet: the L2 waits at Awaiting Token
    expect(
      executed.some((q) => q.sql.includes('SET status = $3') && q.params[0] === res.l2JobId && q.params[2] === 'AWAITING_TOKEN'),
    ).toBe(true);
    expect(executed.some((q) => q.sql.includes("SET status = 'CONTAINER_PICKED'") && q.params[0] === res.l2JobId)).toBe(false);
  });

  it('from a coupled second yard placement closes the L1 at the yard', async () => {
    const { db, executed } = mockDb(
      l1Row({ status: 'REASSIGN_PLACED_AT_YARD', placement_location: 'YARD', remain_coupled: true, shipment_type: 'EXPORT' }),
    );
    const res = await update(db, 'RETURN_TO_PORT');
    expect(res.status).toBe('COMPLETED');
    expect(executed.some((q) => q.sql.includes("SET status = 'READY_FOR_PICKUP'") && q.params[3] === 'YARD')).toBe(true);
  });
});

describe('Remain Coupled — ETC background worker', () => {
  function workerDb(row: Record<string, unknown>) {
    const executed: string[] = [];
    const db: DrayageDbClient = {
      $executeRawUnsafe: vi.fn(async (sql: string) => {
        executed.push(sql);
        return 1;
      }),
      $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
        if (sql.includes("job_phase = 'L1' AND l2_activated = FALSE")) return [row] as unknown as T;
        return [] as unknown as T;
      }) as DrayageDbClient['$queryRawUnsafe'],
    };
    return { db, executed };
  }

  it('does not free a coupled truck when the ETC expires', async () => {
    const { db, executed } = workerDb(l1Row({ remain_coupled: true, etc_time: new Date(Date.now() - 3_600_000) }));
    const res = await checkAndAutoActivateExpiredEtcJobs(db, 'tenant-1');
    expect(res.reassigned ?? []).toHaveLength(0);
    expect(executed.some((sql) => sql.includes('assigned_vehicle_id = NULL'))).toBe(false);
  });

  it('still moves a non-coupled ramp job to Reassign when the ETC expires', async () => {
    const { db } = workerDb(l1Row({ etc_time: new Date(Date.now() - 3_600_000) }));
    const res = await checkAndAutoActivateExpiredEtcJobs(db, 'tenant-1');
    expect(res.reassigned?.[0]?.newStatus).toBe('MT_Reassign to Yard');
  });
});
