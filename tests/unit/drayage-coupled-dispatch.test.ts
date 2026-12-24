import { describe, expect, it, vi } from 'vitest';
import {
  assignDrayageJob,
  dispatchSmartAnalysisPair,
  executeStreetTurnTriangulation,
  resolveCoupledDispatchMode,
  swapTractorForPortSlotRescue,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Smart Analysis dispatch of a coupled L1: always on its own truck, through Return to Port or a planned next job

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

function coupledL1(overrides: Record<string, unknown> = {}) {
  return {
    id: 'src',
    tenant_id: 't1',
    job_code: 'DRY-L1-8001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'UNLOAD_LOAD_COMPLETE',
    placement_location: 'RAMP',
    terminal_id: 'term-1',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'JAFZA South',
    container_number: 'MAEU1234567',
    container_size: '40HC',
    container_type: 'DRY',
    trailer_detached: false,
    remain_coupled: true,
    l2_activated: false,
    etc_time: hoursFromNow(2),
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-1001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Driver One',
    assigned_trailer_id: 'tr-1',
    assigned_trailer_plate: 'TR-1',
    planned_next_l1_id: null,
    street_turn_job_id: null,
    ...overrides,
  };
}

function pending(id: string, code: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    tenant_id: 't1',
    job_code: code,
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PENDING',
    container_number: 'MSCU7654321',
    container_size: '40HC',
    container_type: 'DRY',
    terminal_id: 'term-1',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'NIP',
    do_expiry_date: hoursFromNow(96),
    assigned_vehicle_id: null,
    reserved_for_job_id: null,
    street_turn_job_id: null,
    ...overrides,
  };
}

function mockDb(initial: Array<Record<string, unknown>>) {
  const rows = new Map<string, Record<string, unknown>>(initial.map((r) => [String(r.id), { ...r }]));
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  let l2Id = '';
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      if (sql.includes('INSERT INTO logistics_drayage_jobs')) {
        l2Id = String(params[0]);
        rows.set(l2Id, {
          ...rows.get('src'),
          id: l2Id,
          job_code: 'DRY-L2-8001',
          job_phase: 'L2',
          status: 'PENDING',
          assigned_vehicle_id: null,
          remain_coupled: false,
        });
        return 1;
      }
      const row = rows.get(String(params[0]));
      if (!row || !sql.includes('UPDATE logistics_drayage_jobs')) return 1;
      if (sql.includes('assigned_vehicle_id = $3')) {
        Object.assign(row, {
          assigned_vehicle_id: params[2],
          assigned_driver_id: params[4],
          assigned_trailer_id: params[6],
          token_number: params[8],
          status: params[9],
        });
      } else {
        const literal = /SET status = '([A-Z_]+)'/.exec(sql);
        if (literal) row.status = literal[1];
        if (sql.includes('SET status = $3')) row.status = params[2];
      }
      if (sql.includes('SET token_number = $3')) row.token_number = params[2];
      if (/street_turn_job_id = \$3/.test(sql) && !sql.includes('AND street_turn_job_id')) row.street_turn_job_id = params[2];
      if (sql.includes('SET remain_coupled = FALSE')) row.remain_coupled = false;
      if (sql.includes('SET planned_next_l1_id = $3')) row.planned_next_l1_id = params[2];
      if (sql.includes('SET planned_next_l1_id = NULL')) row.planned_next_l1_id = null;
      if (sql.includes('SET reserved_for_job_id = NULL')) row.reserved_for_job_id = null;
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      const out = (() => {
        if (sql.includes('SET reserved_for_job_id = $3')) {
          rows.get(String(params[0]))!.reserved_for_job_id = params[2];
          return [{ id: params[0] }];
        }
        if (sql.includes('RETURNING id')) return [{ id: 'src' }];
        if (sql.includes('logistics_drayage_trailers WHERE id = $1')) return [{ trailer_type: '40FT_SKELETAL' }];
        if (sql.includes('ANY($1::text[])')) return [...rows.values()].filter((r) => (params[0] as string[]).includes(String(r.id)));
        if (sql.includes("job_phase = 'L1'") && sql.includes("status = 'PENDING'")) {
          return [...rows.values()].filter((r) => r.status === 'PENDING' && r.job_phase === 'L1' && r.id !== params[1]);
        }
        if (/FROM logistics_drayage_jobs\s+WHERE id = \$1/.test(sql)) {
          const r = rows.get(String(params[0]));
          return r ? [{ ...r }] : [];
        }
        return [];
      })();
      return out as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed, rows, l2: () => rows.get(l2Id) };
}

const ownTruck = { vehicleId: 'veh-1', driverId: 'drv-1', trailerId: 'tr-1' };
const reload = {
  tenantId: 't1',
  l2JobId: 'src',
  exportJobId: 'next',
  matchMode: 'PORT_TERMINAL_RELOAD' as const,
  ...ownTruck,
  tokenNumber: 'DPW-L2',
  exportTokenNumber: 'DPW-L1',
};

describe('Coupled dispatch — what the pair does', () => {
  const l1 = { jobPhase: 'L1', assignedVehicleId: 'v', remainCoupled: true, shipmentType: 'IMPORT' };
  it('depends on whether the customer is done and on the pairing', () => {
    expect(resolveCoupledDispatchMode({ ...l1, status: 'UNLOAD_LOAD_COMPLETE' }, false)).toBe('RETURN_TO_PORT');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'REASSIGN_PLACED_AT_YARD' }, false)).toBe('RETURN_TO_PORT');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'PLACED_AT_RAMP' }, false)).toBe('PLAN_NEXT');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'SHUNTING_TO_YARD' }, false)).toBe('BLOCKED');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'UNLOAD_LOAD_COMPLETE' }, true)).toBe('STREET_TURN');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'PLACED_AT_RAMP' }, true)).toBe('BLOCKED');
    expect(resolveCoupledDispatchMode({ ...l1, status: 'UNLOAD_LOAD_COMPLETE', shipmentType: 'EXPORT' }, true)).toBe('BLOCKED');
  });
  it('leaves jobs that are not coupled to normal dispatch', () => {
    expect(resolveCoupledDispatchMode({ ...l1, status: 'PLACED_AT_RAMP', remainCoupled: false }, false)).toBeNull();
    expect(resolveCoupledDispatchMode({ ...l1, jobPhase: 'L2', status: 'PENDING' }, false)).toBeNull();
  });
});

describe('Coupled dispatch — unloading complete', () => {
  it('closes the L1, starts the L2 and chains the next L1 on the same truck', async () => {
    const m = mockDb([coupledL1(), pending('next', 'DRY-L1-9001')]);
    const res = await dispatchSmartAnalysisPair(m.db, reload);
    expect(res).toMatchObject({ coupledMode: 'RETURN_TO_PORT', l1JobCode: 'DRY-L1-8001', l2JobCode: 'DRY-L2-8001', exportJobCode: 'DRY-L1-9001' });
    expect(m.l2()).toMatchObject({ assigned_vehicle_id: 'veh-1', status: 'CONTAINER_PICKED', token_number: 'DPW-L2', street_turn_job_id: 'next' });
    expect(m.rows.get('next')).toMatchObject({ assigned_vehicle_id: 'veh-1', assigned_driver_id: 'drv-1', assigned_trailer_id: 'tr-1', status: 'ASSIGNED', token_number: 'DPW-L1' });
    // the L1 itself is never assigned again
    expect(m.executed.some((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'src')).toBe(false);
    expect((res as { tokenGate?: { driverId: string } }).tokenGate?.driverId).toBe('drv-1');
  });

  it('dispatches leg 3 on the same truck', async () => {
    const m = mockDb([
      coupledL1(),
      pending('next', 'DRY-L1-9001'),
      pending('leg3', 'DRY-L2-7001', { job_phase: 'L2', token_number: 'DPW-X' }),
    ]);
    await dispatchSmartAnalysisPair(m.db, { ...reload, matchMode: 'DAISY_CHAIN_3LEG', leg3JobId: 'leg3' });
    expect(m.rows.get('leg3')).toMatchObject({ assigned_vehicle_id: 'veh-1', street_turn_job_id: 'next' });
  });

  it('releases an earlier plan when dispatch picks a different next L1', async () => {
    const m = mockDb([
      coupledL1({ planned_next_l1_id: 'old' }),
      pending('old', 'DRY-L1-9000', { reserved_for_job_id: 'src' }),
      pending('next', 'DRY-L1-9001'),
    ]);
    await dispatchSmartAnalysisPair(m.db, reload);
    expect(m.rows.get('old')).toMatchObject({ reserved_for_job_id: null, status: 'PENDING', assigned_vehicle_id: null });
    expect(m.rows.get('next')?.assigned_vehicle_id).toBe('veh-1');
  });

  it.each([
    ['another truck', { vehicleId: 'veh-2' }, /must keep that truck/],
    ['another driver', { driverId: 'drv-2' }, /must keep that truck/],
    ['another chassis', { trailerId: 'tr-2' }, /must keep that truck/],
    ['no L2 token', { tokenNumber: ' ' }, /port token for the L2/],
    ['no next L1 token', { exportTokenNumber: undefined }, /port token for the next L1/],
  ])('refuses %s and writes nothing', async (_name, change, message) => {
    const m = mockDb([coupledL1(), pending('next', 'DRY-L1-9001')]);
    await expect(dispatchSmartAnalysisPair(m.db, { ...reload, ...change })).rejects.toThrow(message);
    expect(m.executed).toHaveLength(0);
  });

  it('needs timing risks accepted', async () => {
    const risky = () => mockDb([coupledL1(), pending('next', 'DRY-L1-9001', { do_expiry_date: hoursFromNow(1) })]);
    await expect(dispatchSmartAnalysisPair(risky().db, reload)).rejects.toThrow(/timing risks/);
    await expect(dispatchSmartAnalysisPair(risky().db, { ...reload, acceptRisk: true })).resolves.toMatchObject({ ok: true });
  });
});

describe('Coupled dispatch — still unloading', () => {
  it('reserves the next L1 and leaves the L1 as it is', async () => {
    const m = mockDb([coupledL1({ status: 'PLACED_AT_RAMP' }), pending('next', 'DRY-L1-9001')]);
    const res = await dispatchSmartAnalysisPair(m.db, { ...reload, tokenNumber: undefined, exportTokenNumber: undefined });
    expect(res).toMatchObject({ coupledMode: 'PLAN_NEXT', exportJobCode: 'DRY-L1-9001' });
    expect(m.rows.get('next')).toMatchObject({ reserved_for_job_id: 'src', status: 'PENDING', assigned_vehicle_id: null });
    expect(m.rows.get('src')).toMatchObject({ planned_next_l1_id: 'next', status: 'PLACED_AT_RAMP', assigned_vehicle_id: 'veh-1' });
  });
});

describe('Coupled dispatch — export street-turn', () => {
  const turn = { ...reload, matchMode: 'INLAND_STREET_TURN' as const };
  const booking = () => pending('next', 'EXP-9001', { shipment_type: 'EXPORT', container_number: 'TBD' });

  it('keeps the truck and creates no L2', async () => {
    const m = mockDb([coupledL1(), booking()]);
    await dispatchSmartAnalysisPair(m.db, turn);
    expect(m.rows.get('src')).toMatchObject({ status: 'STREET_TURNED', remain_coupled: false });
    expect(m.rows.get('next')?.assigned_vehicle_id).toBe('veh-1');
    expect(m.l2()).toBeUndefined();
  });

  it('refuses another truck, and a container that is still full', async () => {
    const other = mockDb([coupledL1(), booking()]);
    await expect(dispatchSmartAnalysisPair(other.db, { ...turn, vehicleId: 'veh-2' })).rejects.toThrow(/must keep that truck/);
    const full = mockDb([coupledL1({ status: 'PLACED_AT_RAMP' }), booking()]);
    await expect(dispatchSmartAnalysisPair(full.db, turn)).rejects.toThrow(/unloading must be complete/);
    expect([...other.executed, ...full.executed]).toHaveLength(0);
  });
});

describe('Coupled jobs keep their truck on every server path', () => {
  const assign = {
    tenantId: 't1', jobId: 'src', vehiclePlate: 'P', driverName: 'D', trailerPlate: 'T', tokenNumber: 'TKN', ...ownTruck,
  };
  it.each(['UNLOAD_LOAD_COMPLETE', 'PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_YARD'])('assign is refused at %s', async (status) => {
    for (const vehicleId of ['veh-1', 'veh-2']) {
      const m = mockDb([coupledL1({ status })]);
      await expect(assignDrayageJob(m.db, { ...assign, vehicleId })).rejects.toThrow(/still coupled to DXB-1001/);
      expect(m.executed).toHaveLength(0);
    }
  });
  it('a detached job can still be reassigned', async () => {
    const m = mockDb([coupledL1({ status: 'TRAILER_DETACHED', trailer_detached: true, remain_coupled: false })]);
    await assignDrayageJob(m.db, { ...assign, vehicleId: 'veh-2' });
    expect(m.rows.get('src')).toMatchObject({ assigned_vehicle_id: 'veh-2', status: 'RE-ASSIGNED' });
  });
  it('slot rescue and a direct port reload are refused', async () => {
    const m = mockDb([coupledL1(), pending('next', 'DRY-L1-9001')]);
    await expect(swapTractorForPortSlotRescue(m.db, { tenantId: 't1', jobId: 'src' })).rejects.toThrow(/still coupled/);
    await expect(executeStreetTurnTriangulation(m.db, reload)).rejects.toThrow(/Return to Port/);
    expect(m.executed).toHaveLength(0);
  });
});
