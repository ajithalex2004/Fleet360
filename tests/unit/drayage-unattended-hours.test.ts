import { describe, expect, it, vi } from 'vitest';
import {
  bookDrayageJobToken,
  canUndoChainedNextL1,
  isDrayageTokenMissing,
  isWithinDispatcherHours,
  needsNextL1,
  normalizeClockTime,
  undoChainedNextL1,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Remain Coupled, phase 3: dispatcher hours, off-hours auto-chain, pre-accepted L1s, undo, needs-next-L1

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const dubaiHour = () => new Date(Date.now() + 4 * 3_600_000).getUTCHours();
const hh = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
/** A dispatcher window that does not include the current time. */
const offHoursWindow = () => ({ dispatcherHoursStart: hh(dubaiHour() + 2), dispatcherHoursEnd: hh(dubaiHour() + 3) });

function sourceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-src',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-6001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'UNLOAD_LOAD_COMPLETE',
    placement_location: 'RAMP',
    terminal_id: 'term-t2',
    terminal_name: 'DPW-Jebel Ali-T2',
    warehouse_name: 'VIVA WAREHOUSE-JAFZA',
    container_id: null,
    container_number: 'MAEU1234567',
    container_size: '40HC',
    container_type: 'DRY',
    trailer_detached: false,
    remain_coupled: true,
    pod_required: false,
    l2_activated: false,
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-1001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Sidhik',
    assigned_trailer_id: 'tr-1',
    assigned_trailer_plate: 'TR-1',
    planned_next_l1_id: null,
    current_lat: null,
    current_lng: null,
    ...overrides,
  };
}

function pendingL1(overrides: Record<string, unknown> = {}) {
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
    terminal_id: 'term-t2',
    terminal_name: 'DPW-Jebel Ali-T2',
    warehouse_name: 'NIP WAREHOUSE',
    priority: 'STANDARD',
    do_expiry_date: hoursFromNow(96),
    assigned_vehicle_id: null,
    reserved_for_job_id: null,
    ...overrides,
  };
}

function mockDb(initial: Array<Record<string, unknown>>, config: Record<string, unknown>) {
  const rows = new Map(initial.map((r) => [String(r.id), { ...r }]));
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      if (sql.includes('INSERT INTO logistics_drayage_jobs')) {
        const src = rows.get('job-src')!;
        rows.set(String(params[0]), { ...src, id: String(params[0]), job_code: 'DRY-L2-6001', job_phase: 'L2', status: 'PENDING' });
      }
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_status_logs WHERE id = $1')) {
        return [{ notes: JSON.stringify(config), actor: 'admin', created_at: new Date() }] as unknown as T;
      }
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1') || sql.includes('SELECT job_code FROM logistics_drayage_jobs WHERE id = $1')) {
        const r = rows.get(String(params[0]));
        return (r ? [r] : []) as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: 'job-src' }] as unknown as T;
      if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) return [{ trailer_type: '40FT_SKELETAL' }] as unknown as T;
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
  return { db, executed };
}

const returnToPort = (db: DrayageDbClient) =>
  updateDrayageJobExecutionStatus(db, { tenantId: 'tenant-1', jobId: 'job-src', status: 'RETURN_TO_PORT', actor: 'Driver App' });

describe('Dispatcher hours', () => {
  it('normalises clock times', () => {
    expect(normalizeClockTime('7:05', '07:00')).toBe('07:05');
    expect(normalizeClockTime('25:00', '07:00')).toBe('07:00');
    expect(normalizeClockTime(undefined, '19:00')).toBe('19:00');
  });

  it('handles day windows, windows across midnight, and around the clock (Dubai time)', () => {
    const at = (dubaiHHMM: string) => new Date(`2026-12-11T${dubaiHHMM}:00+04:00`);
    const day = { dispatcherHoursStart: '07:00', dispatcherHoursEnd: '19:00' };
    expect(isWithinDispatcherHours(day, at('06:00'))).toBe(false);
    expect(isWithinDispatcherHours(day, at('07:00'))).toBe(true);
    expect(isWithinDispatcherHours(day, at('18:59'))).toBe(true);
    expect(isWithinDispatcherHours(day, at('19:00'))).toBe(false);
    const night = { dispatcherHoursStart: '22:00', dispatcherHoursEnd: '06:00' };
    expect(isWithinDispatcherHours(night, at('23:30'))).toBe(true);
    expect(isWithinDispatcherHours(night, at('05:59'))).toBe(true);
    expect(isWithinDispatcherHours(night, at('12:00'))).toBe(false);
    expect(isWithinDispatcherHours({ dispatcherHoursStart: '00:00', dispatcherHoursEnd: '00:00' }, at('03:00'))).toBe(true);
  });
});

describe('Off-hours auto-chain at Return to Port', () => {
  it('chains the best clean L1 on the same truck (ASSIGNED until the L2 is done), and logs the decision', async () => {
    const { db, executed } = mockDb([sourceRow(), pendingL1()], { autoChainOffHours: true, ...offHoursWindow() });
    const res = await returnToPort(db);
    expect(res.status).toBe('COMPLETED');
    expect(res.nextL1JobCode).toBe('DRY-L1-7001');
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(assign?.params[2]).toBe('veh-1');
    // The truck still has the L2 to finish: the chained L1 is accepted only when the L2 completes
    expect(executed.some((q) => q.sql.includes("SET status = 'ACCEPTED'") && q.params[0] === 'job-next')).toBe(false);
    expect(executed.some((q) => q.params[4] === 'NEXT_JOB_AUTO_CHAINED' && q.params[2] === 'job-next')).toBe(true);
  });

  it('does nothing during dispatcher hours', async () => {
    const { db, executed } = mockDb([sourceRow(), pendingL1()], {
      autoChainOffHours: true,
      dispatcherHoursStart: '00:00',
      dispatcherHoursEnd: '00:00',
    });
    const res = await returnToPort(db);
    expect(res.nextL1JobCode).toBeUndefined();
    expect(executed.some((q) => q.params[4] === 'NEXT_JOB_AUTO_CHAINED')).toBe(false);
  });

  it('does nothing when auto-chain is off', async () => {
    const { db } = mockDb([sourceRow(), pendingL1()], { autoChainOffHours: false, ...offHoursWindow() });
    expect((await returnToPort(db)).nextL1JobCode).toBeUndefined();
  });

  it('skips an L1 with a timing risk (nobody on duty to accept it) and logs why', async () => {
    const { db, executed } = mockDb([sourceRow(), pendingL1({ do_expiry_date: hoursFromNow(1.5) })], {
      autoChainOffHours: true,
      ...offHoursWindow(),
    });
    const res = await returnToPort(db);
    expect(res.nextL1JobCode).toBeUndefined();
    const log = executed.find((q) => q.params[4] === 'NEXT_JOB_NOT_FOUND');
    expect(String(log?.params[5])).toMatch(/without a blocker or timing risk/);
  });
});

describe('Undo a chained next L1', () => {
  it('only before Container Picked', () => {
    expect(canUndoChainedNextL1({ jobPhase: 'L1', status: 'ACCEPTED', streetTurnJobId: 'l2' })).toBe(true);
    expect(canUndoChainedNextL1({ jobPhase: 'L1', status: 'AWAITING_CONTAINER', streetTurnJobId: 'l2' })).toBe(true);
    expect(canUndoChainedNextL1({ jobPhase: 'L1', status: 'CONTAINER_PICKED', streetTurnJobId: 'l2' })).toBe(false);
    expect(canUndoChainedNextL1({ jobPhase: 'L1', status: 'ACCEPTED', streetTurnJobId: null })).toBe(false);
  });

  it('puts the L1 back in the queue and unlinks the L2', async () => {
    const { db, executed } = mockDb(
      [
        pendingL1({ status: 'ACCEPTED', street_turn_job_id: 'job-l2', assigned_vehicle_id: 'veh-1' }),
        { id: 'job-l2', tenant_id: 'tenant-1', job_code: 'DRY-L2-6001', job_phase: 'L2', street_turn_job_id: 'job-next' },
      ],
      {},
    );
    const res = await undoChainedNextL1(db, { tenantId: 'tenant-1', l1JobId: 'job-next' });
    expect(res.l2JobCode).toBe('DRY-L2-6001');
    expect(executed.some((q) => q.sql.includes("SET status = 'PENDING'") && q.params[0] === 'job-next')).toBe(true);
    expect(executed.some((q) => q.sql.includes('SET street_turn_job_id = NULL') && q.params[0] === 'job-l2')).toBe(true);
    expect(executed.filter((q) => q.params[4] === 'NEXT_JOB_UNDONE')).toHaveLength(2);
  });

  it('refuses once the container is picked up', async () => {
    const { db } = mockDb([pendingL1({ status: 'CONTAINER_PICKED', street_turn_job_id: 'job-l2' })], {});
    await expect(undoChainedNextL1(db, { tenantId: 'tenant-1', l1JobId: 'job-next' })).rejects.toThrow(/can't be undone/);
  });
});

describe('Needs next L1', () => {
  it('flags an L2 with a truck on its way to the port and no next job', () => {
    const base = { jobPhase: 'L2', assignedVehicleId: 'veh-1', streetTurnJobId: null };
    expect(needsNextL1({ ...base, status: 'EN_ROUTE_TERMINAL' })).toBe(true);
    expect(needsNextL1({ ...base, status: 'ARRIVED_AT_PORT' })).toBe(true);
    expect(needsNextL1({ ...base, status: 'COMPLETED' })).toBe(false);
    expect(needsNextL1({ ...base, status: 'PENDING' })).toBe(false);
    // straight after Merge → Port the L2 is Assigned to the truck: listed right away
    expect(needsNextL1({ ...base, status: 'ASSIGNED' })).toBe(true);
    expect(needsNextL1({ ...base, status: 'ACCEPTED' })).toBe(true);
    expect(needsNextL1({ ...base, status: 'EN_ROUTE_TERMINAL', streetTurnJobId: 'job-next' })).toBe(false);
    expect(needsNextL1({ ...base, status: 'EN_ROUTE_TERMINAL', assignedVehicleId: null })).toBe(false);
  });
});

describe('Token missing on driver / system-started jobs', () => {
  const flagged = (executed: Array<{ sql: string; params: unknown[] }>, id: string) =>
    executed.some((q) => q.sql.includes('SET pcs_token_status = $3') && q.params[0] === id && q.params[2] === 'MISSING');

  it('flags the new L2 after a driver Return to Port (nobody typed a token)', async () => {
    const { db, executed } = mockDb([sourceRow()], { autoChainOffHours: false });
    const res = await returnToPort(db);
    expect(flagged(executed, String(res.l2JobId))).toBe(true);
  });

  it('flags an auto-chained L1 that has no token of its own', async () => {
    const { db, executed } = mockDb([sourceRow(), pendingL1()], { autoChainOffHours: true, ...offHoursWindow() });
    await returnToPort(db);
    expect(flagged(executed, 'job-next')).toBe(true);
  });

  it('keeps the chained L1’s own booked token and does not flag it', async () => {
    const { db, executed } = mockDb([sourceRow(), pendingL1({ pcs_token_number: 'DPW-T2-77001' })], {
      autoChainOffHours: true,
      ...offHoursWindow(),
    });
    await returnToPort(db);
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l1Assign?.params[8]).toBe('DPW-T2-77001');
    expect(flagged(executed, 'job-next')).toBe(false);
  });

  it('shows the flag only while the job is active with a truck, and booking clears it', async () => {
    expect(isDrayageTokenMissing({ pcsTokenStatus: 'MISSING', assignedVehicleId: 'veh-1', status: 'ASSIGNED' })).toBe(true);
    expect(isDrayageTokenMissing({ pcsTokenStatus: 'MISSING', assignedVehicleId: null, status: 'ASSIGNED' })).toBe(false);
    expect(isDrayageTokenMissing({ pcsTokenStatus: 'MISSING', assignedVehicleId: 'veh-1', status: 'COMPLETED' })).toBe(false);
    expect(isDrayageTokenMissing({ pcsTokenStatus: 'BOOKED', assignedVehicleId: 'veh-1', status: 'ASSIGNED' })).toBe(false);
    const { db, executed } = mockDb([pendingL1({ status: 'ACCEPTED', assigned_vehicle_id: 'veh-1', pcs_token_status: 'MISSING' })], {});
    const res = await bookDrayageJobToken(db, { tenantId: 'tenant-1', jobId: 'job-next', tokenNumber: 'dpw-t2-88002' });
    expect(res.tokenNumber).toBe('DPW-T2-88002');
    expect(executed.some((q) => q.sql.includes("pcs_token_status = 'BOOKED'") && q.params[0] === 'job-next')).toBe(true);
    await expect(bookDrayageJobToken(db, { tenantId: 'tenant-1', jobId: 'job-next', tokenNumber: ' ' })).rejects.toThrow(/Enter the port token/);
  });
});
