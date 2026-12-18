import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  chassisFitsContainer,
  estimateMergeDropAt,
  findMergeNextL1Candidates,
  isMergeableIntoL2,
  mergeReassignIntoL2,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

const NOW = new Date('2026-12-09T08:00:00.000Z');
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

// The fixtures are dated relative to NOW (DO expiry, slots), and some code paths read the real clock:
// pin the clock to NOW so the tests don't start failing once the calendar passes the fixture dates.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const l1Row = {
  id: 'job-3363',
  tenant_id: 'tenant-1',
  job_code: 'DRY-L1-3363',
  job_phase: 'L1',
  shipment_type: 'IMPORT',
  status: 'MT_Reassign to Yard',
  placement_location: 'RAMP',
  l2_activated: false,
  container_id: 'cnt-tcnu',
  container_number: 'TCNU262628',
  container_size: '40HC',
  container_type: 'DRY',
  terminal_id: 'term-t3',
  terminal_name: 'DPW-Jebel Ali-T3',
  warehouse_name: 'VIVA WAREHOUSE-JAFZA',
  assigned_trailer_id: 'tr-40',
  current_lat: null,
  current_lng: null,
};

function candidate(overrides: Record<string, unknown>) {
  return {
    id: 'job-x',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-X',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PENDING',
    container_number: 'MSCU1111111',
    container_size: '40HC',
    container_type: 'DRY',
    terminal_id: 'term-t3',
    terminal_name: 'DPW-Jebel Ali-T3',
    warehouse_name: 'NIP WAREHOUSE',
    customer_name: 'MAERSK AS',
    priority: 'STANDARD',
    do_expiry_date: hoursFromNow(96),
    pcs_slot_start: null,
    pcs_slot_end: null,
    ...overrides,
  };
}

function mockDb(opts: { l1?: Record<string, unknown>; trailerType?: string; candidates?: Array<Record<string, unknown>> }) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  let insertedL2Id: string | null = null;
  const l1 = opts.l1 ?? l1Row;
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      if (sql.includes('INSERT INTO logistics_drayage_jobs')) insertedL2Id = String(params[0]);
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        if (params[0] === l1.id) return [l1] as unknown as T;
        if (insertedL2Id && params[0] === insertedL2Id) {
          return [{ ...l1, id: insertedL2Id, job_code: 'DRY-L2-3363', job_phase: 'L2', status: 'PENDING' }] as unknown as T;
        }
        const cand = (opts.candidates ?? []).find((c) => c.id === params[0]);
        return (cand ? [cand] : []) as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: l1.id }] as unknown as T;
      if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) {
        return [{ trailer_type: opts.trailerType ?? '40FT_SKELETAL' }] as unknown as T;
      }
      if (sql.includes("job_phase = 'L1'") && sql.includes("status = 'PENDING'")) {
        return (opts.candidates ?? []) as unknown as T;
      }
      if (sql.includes('WHERE id = ANY($1::text[])')) {
        const ids = params[0] as string[];
        const pool = [
          ...(opts.candidates ?? []),
          ...(insertedL2Id ? [{ ...l1, id: insertedL2Id, job_code: 'DRY-L2-3363', job_phase: 'L2', status: 'ASSIGNED' }] : []),
        ];
        return pool.filter((r) => ids.includes(String(r.id))) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('Merge Jobs — eligibility and helpers', () => {
  it('only offers L1 containers still at the ramp', () => {
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'MT_Reassign to Yard', placementLocation: 'RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'FCL_Reassign to Yard', placementLocation: 'RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'PLACED_AT_RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'TRAILER_ATTACHED', placementLocation: 'RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'TRAILER_ATTACHED', placementLocation: 'YARD' })).toBe(false);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'PLACED_AT_YARD', placementLocation: 'YARD' })).toBe(false);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'MT_Reassign to Yard', l2Activated: true })).toBe(false);
    expect(isMergeableIntoL2({ jobPhase: 'L2', status: 'PENDING' })).toBe(false);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'CONTAINER_PICKED' })).toBe(false);
  });

  it('offers a job detached at the ramp straight away (before the ETC flips it to Reassign)', () => {
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'TRAILER_DETACHED', placementLocation: 'RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'REASSIGN_TRAILER_DETACHED', placementLocation: 'RAMP' })).toBe(true);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'CONTAINER_DETACHED', placementLocation: 'RAMP' })).toBe(true);
    // detached at the yard follows the normal L2 flow
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'TRAILER_DETACHED', placementLocation: 'YARD' })).toBe(false);
    expect(isMergeableIntoL2({ jobPhase: 'L1', status: 'TRAILER_DETACHED', placementLocation: 'RAMP', l2Activated: true })).toBe(false);
  });

  it('checks chassis fit by container size', () => {
    expect(chassisFitsContainer('40FT_SKELETAL', '40HC')).toBe(true);
    expect(chassisFitsContainer('40FT_SKELETAL', '20FT')).toBe(true);
    expect(chassisFitsContainer('20FT_SKELETAL', '40HC')).toBe(false);
    expect(chassisFitsContainer('40FT_SKELETAL', '45HC')).toBe(false);
    expect(chassisFitsContainer('45FT_SKELETAL', '45HC')).toBe(true);
    expect(chassisFitsContainer(null, '45HC')).toBe(true);
  });

  it('estimates the drop time from coupling, drive and gate time', () => {
    // 20 km at 40 km/h = 30 min, plus 15 coupling + 20 gate = 65 min
    expect(estimateMergeDropAt(20, NOW).toISOString()).toBe('2026-12-09T09:05:00.000Z');
  });
});

describe('Merge + Next L1 — candidate list', () => {
  it('keeps only L1s that fit the chassis, outlive the drop on DO, and whose slot is still open; best first', async () => {
    const { db } = mockDb({
      trailerType: '40FT_SKELETAL',
      candidates: [
        candidate({ id: 'ok-plain', job_code: 'DRY-L1-PLAIN' }),
        candidate({ id: 'ok-slot', job_code: 'DRY-L1-SLOT', pcs_slot_start: hoursFromNow(1), pcs_slot_end: hoursFromNow(3) }),
        candidate({ id: 'too-big', job_code: 'DRY-L1-45', container_size: '45HC' }),
        candidate({ id: 'do-expired', job_code: 'DRY-L1-DO', do_expiry_date: hoursFromNow(1) }),
        candidate({ id: 'slot-closed', job_code: 'DRY-L1-LATE', pcs_slot_start: hoursFromNow(-2), pcs_slot_end: hoursFromNow(0.25) }),
      ],
    });
    const res = await findMergeNextL1Candidates(db, { tenantId: 'tenant-1', l1JobId: 'job-3363', now: NOW });
    expect(res.returnTerminalName).toBe('DPW-Jebel Ali-T3');
    expect(res.candidates.map((c) => c.jobCode)).toEqual(['DRY-L1-SLOT', 'DRY-L1-PLAIN']);
    expect(res.candidates[0].reasons).toContain('Token slot fits the expected drop time');
  });
});

describe('Merge Jobs — mergeReassignIntoL2', () => {
  const assets = {
    tenantId: 'tenant-1',
    l1JobId: 'job-3363',
    vehicleId: 'veh-19412',
    vehiclePlate: '19412',
    driverId: 'drv-1',
    driverName: 'Suresh',
    trailerId: 'tr-40',
    trailerPlate: 'TR-40',
    tokenNumber: 'TKN-L2-DROP',
  };

  it('refuses a job whose container is no longer at the ramp, and writes nothing', async () => {
    const { db, executed } = mockDb({ l1: { ...l1Row, status: 'CONTAINER_PICKED' } });
    await expect(mergeReassignIntoL2(db, assets)).rejects.toThrow(/can't be merged/);
    expect(executed.length).toBe(0);
  });

  it('refuses a next L1 that is no longer eligible, and writes nothing', async () => {
    const { db, executed } = mockDb({ candidates: [] });
    await expect(mergeReassignIntoL2(db, { ...assets, nextL1JobId: 'job-gone' })).rejects.toThrow(/no longer eligible/);
    expect(executed.length).toBe(0);
  });

  it('merges on its own: closes the L1 at the ramp, creates the L2 and assigns it to the truck', async () => {
    const { db, executed } = mockDb({});
    const res = await mergeReassignIntoL2(db, assets);
    expect(res.ok).toBe(true);
    expect(res.l2JobCode).toBe('DRY-L2-3363');
    expect(executed.some((q) => q.sql.includes("SET status = 'READY_FOR_PICKUP'") && q.params[0] === 'job-3363')).toBe(true);
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === res.l2JobId);
    expect(assign?.params[2]).toBe('veh-19412');
    expect(executed.filter((q) => q.sql.includes("'JOB_MERGED'")).length).toBe(2);
  });

  it('requires the L2 drop token, and the next L1 pickup token when chaining, before writing anything', async () => {
    const a = mockDb({});
    await expect(mergeReassignIntoL2(a.db, { ...assets, tokenNumber: '' })).rejects.toThrow(/port token for the L2/);
    expect(a.executed.length).toBe(0);
    const next = candidate({ id: 'job-next', job_code: 'DRY-L1-NEXT' });
    const b = mockDb({ candidates: [next] });
    await expect(mergeReassignIntoL2(b.db, { ...assets, nextL1JobId: 'job-next' })).rejects.toThrow(/port token for the next L1/);
    expect(b.executed.length).toBe(0);
  });

  it('books the L2 drop token on the L2 and the pickup token on the next L1', async () => {
    const next = candidate({ id: 'job-next', job_code: 'DRY-L1-NEXT' });
    const { db, executed } = mockDb({ candidates: [next] });
    const res = await mergeReassignIntoL2(db, { ...assets, nextL1JobId: 'job-next', nextL1TokenNumber: 'TKN-L1-PICK' });
    const l2Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === res.l2JobId);
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l2Assign?.params[8]).toBe('TKN-L2-DROP');
    expect(l1Assign?.params[8]).toBe('TKN-L1-PICK');
  });

  it('merges a job that is Trailer Detached at the ramp, before its ETC', async () => {
    const { db, executed } = mockDb({ l1: { ...l1Row, status: 'TRAILER_DETACHED', placement_location: 'RAMP', trailer_detached: true } });
    const res = await mergeReassignIntoL2(db, assets);
    expect(res.ok).toBe(true);
    expect(executed.some((q) => q.sql.includes("SET status = 'READY_FOR_PICKUP'") && q.params[0] === 'job-3363')).toBe(true);
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === res.l2JobId);
    expect(assign?.params[2]).toBe('veh-19412');
  });

  it('merges + chains the next L1 from the same terminal on the same truck', async () => {
    const next = candidate({ id: 'job-next', job_code: 'DRY-L1-NEXT' });
    const { db, executed } = mockDb({ candidates: [next] });
    const res = await mergeReassignIntoL2(db, { ...assets, nextL1JobId: 'job-next', nextL1TokenNumber: 'TKN-L1-PICK' });
    expect(res.nextL1JobCode).toBe('DRY-L1-NEXT');
    // Both jobs linked (street_turn_job_id) and both assigned to the same truck
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === res.l2JobId)).toBe(true);
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-next')).toBe(true);
    const assigned = executed
      .filter((q) => q.sql.includes('assigned_vehicle_id = $3'))
      .map((q) => [q.params[0], q.params[2]]);
    expect(assigned).toEqual(expect.arrayContaining([[res.l2JobId, 'veh-19412'], ['job-next', 'veh-19412']]));
    // The truck is still on the L2: the next L1 is not accepted yet (that happens when the L2 completes)
    expect(executed.some((q) => q.sql.includes("SET status = 'ACCEPTED'"))).toBe(false);
  });
});
