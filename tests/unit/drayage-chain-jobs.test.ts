import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  chainL2WithNextL1,
  findChainL1Candidates,
  isChainableL2,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

const NOW = new Date('2026-12-10T08:00:00.000Z');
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

const l2Row = {
  id: 'job-l2',
  tenant_id: 'tenant-1',
  job_code: 'DRY-L2-3363',
  job_phase: 'L2',
  shipment_type: 'IMPORT',
  status: 'PENDING',
  container_number: 'TCNU262628',
  container_size: '40HC',
  container_type: 'DRY',
  terminal_id: 'term-t3',
  terminal_name: 'DPW-Jebel Ali-T3',
  return_terminal_id: 'term-t3',
  return_terminal_name: 'DPW-Jebel Ali-T3',
  warehouse_name: 'VIVA WAREHOUSE-JAFZA',
  street_turn_job_id: null,
  bogie_job_id: null,
  trailer_detached: false,
  assigned_vehicle_id: null,
  assigned_driver_id: null,
  assigned_trailer_id: null,
  current_lat: null,
  current_lng: null,
};

// The same L2, already on a truck and on its way to the port
const l2EnRoute = {
  ...l2Row,
  status: 'EN_ROUTE_TERMINAL',
  assigned_vehicle_id: 'veh-24833',
  assigned_vehicle_plate: '24833',
  assigned_driver_id: 'drv-g',
  assigned_driver_name: 'Gurbaksh',
  assigned_trailer_id: 'tr-40',
  assigned_trailer_plate: 'TR-40',
};

function l1(overrides: Record<string, unknown>) {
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

function mockDb(opts: { l2?: Record<string, unknown>; trailerTypes?: Record<string, string>; l1s?: Array<Record<string, unknown>> }) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const l2 = opts.l2 ?? l2Row;
  const pool = [l2, ...(opts.l1s ?? [])];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return pool.filter((r) => r.id === params[0]) as unknown as T;
      }
      if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) {
        const t = (opts.trailerTypes ?? {})[String(params[0])] ?? '40FT_SKELETAL';
        return [{ trailer_type: t }] as unknown as T;
      }
      if (sql.includes("job_phase = 'L1'") && sql.includes("status = 'PENDING'")) {
        return (opts.l1s ?? []) as unknown as T;
      }
      if (sql.includes('WHERE id = ANY($1::text[])')) {
        const ids = params[0] as string[];
        return pool.filter((r) => ids.includes(String(r.id))) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

const assignedTo = (executed: Array<{ sql: string; params: unknown[] }>) =>
  executed.filter((q) => q.sql.includes('assigned_vehicle_id = $3')).map((q) => [q.params[0], q.params[2]]);

describe('Chain Jobs — which L2s can take a next L1', () => {
  it('allows an L2 until its container is dropped, unless it is already linked', () => {
    expect(isChainableL2({ jobPhase: 'L2', status: 'PENDING' })).toBe(true);
    expect(isChainableL2({ jobPhase: 'L2', status: 'ASSIGNED' })).toBe(true);
    expect(isChainableL2({ jobPhase: 'L2', status: 'AWAITING_POD' })).toBe(true);
    expect(isChainableL2({ jobPhase: 'L2', status: 'EN_ROUTE_TERMINAL' })).toBe(true);
    expect(isChainableL2({ jobPhase: 'L2', status: 'UNDER_INSPECTION' })).toBe(true);
    expect(isChainableL2({ jobPhase: 'L2', status: 'CONTAINER_DROPPED' })).toBe(false);
    expect(isChainableL2({ jobPhase: 'L2', status: 'COMPLETED' })).toBe(false);
    expect(isChainableL2({ jobPhase: 'L2', status: 'CANCELLED' })).toBe(false);
    expect(isChainableL2({ jobPhase: 'L2', status: 'PENDING', streetTurnJobId: 'job-other' })).toBe(false);
    expect(isChainableL2({ jobPhase: 'L2', status: 'PENDING', bogieJobId: 'bogie-1' })).toBe(false);
    expect(isChainableL2({ jobPhase: 'L1', status: 'PENDING' })).toBe(false);
    expect(isChainableL2({ jobCode: 'DRY-L2-9', status: 'ASSIGNED' })).toBe(true);
  });

  it('books the L2 drop token on the L2 and the pickup token on the L1', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    await chainL2WithNextL1(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-l2',
      l1JobId: 'job-next',
      vehicleId: 'veh-19412',
      driverId: 'drv-s',
      trailerId: 'tr-40',
      tokenNumber: 'TKN-L1-PICK',
      l2TokenNumber: 'TKN-L2-DROP',
    });
    const l2Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-l2');
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l2Assign?.params[8]).toBe('TKN-L2-DROP');
    expect(l1Assign?.params[8]).toBe('TKN-L1-PICK');
  });
});

describe('Chain Jobs — L1 list', () => {
  it('lists every pending L1 at the drop terminal: clean fits first, then timing risks, then blocked', async () => {
    const { db } = mockDb({
      l1s: [
        l1({ id: 'a', job_code: 'DRY-L1-PLAIN' }),
        l1({ id: 'b', job_code: 'DRY-L1-45', container_size: '45HC' }),
        l1({ id: 'c', job_code: 'DRY-L1-DOGONE', do_expiry_date: hoursFromNow(-1) }),
        l1({ id: 'd', job_code: 'DRY-L1-DOTIGHT', do_expiry_date: hoursFromNow(1) }),
        l1({ id: 'e', job_code: 'DRY-L1-SLOT', pcs_slot_start: hoursFromNow(1), pcs_slot_end: hoursFromNow(3) }),
      ],
    });
    const res = await findChainL1Candidates(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', trailerId: 'tr-40', now: NOW });
    expect(res.terminalName).toBe('DPW-Jebel Ali-T3');
    expect(res.assignedTruck).toBeNull();
    const order = res.candidates.map((c) => c.jobCode);
    expect(order.slice(0, 3)).toEqual(['DRY-L1-SLOT', 'DRY-L1-PLAIN', 'DRY-L1-DOTIGHT']);
    expect(order.slice(3).sort()).toEqual(['DRY-L1-45', 'DRY-L1-DOGONE']);
    const byCode = Object.fromEntries(res.candidates.map((c) => [c.jobCode, c]));
    expect(byCode['DRY-L1-45'].blockers[0]).toMatch(/Chassis can't carry/);
    expect(byCode['DRY-L1-DOGONE'].blockers).toContain('DO has expired');
    expect(byCode['DRY-L1-DOTIGHT'].warnings[0]).toMatch(/DO expires within an hour/);
  });

  it('refuses an L2 that has already dropped its container', async () => {
    const { db } = mockDb({ l2: { ...l2Row, status: 'CONTAINER_DROPPED' } });
    await expect(findChainL1Candidates(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', now: NOW })).rejects.toThrow(
      /can't be chained/,
    );
  });

  it("checks the chassis of an L2 that already has a truck, not the one picked in the window", async () => {
    const { db } = mockDb({
      l2: l2EnRoute,
      trailerTypes: { 'tr-40': '40FT_SKELETAL', 'tr-20': '20FT_SKELETAL' },
      l1s: [l1({ id: 'a', job_code: 'DRY-L1-40' })],
    });
    const res = await findChainL1Candidates(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', trailerId: 'tr-20', now: NOW });
    expect(res.assignedTruck?.vehiclePlate).toBe('24833');
    expect(res.candidates[0].blockers).toEqual([]);
  });

  it('books the L2 drop token on the L2 and the pickup token on the L1', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    await chainL2WithNextL1(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-l2',
      l1JobId: 'job-next',
      vehicleId: 'veh-19412',
      driverId: 'drv-s',
      trailerId: 'tr-40',
      tokenNumber: 'TKN-L1-PICK',
      l2TokenNumber: 'TKN-L2-DROP',
    });
    const l2Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-l2');
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l2Assign?.params[8]).toBe('TKN-L2-DROP');
    expect(l1Assign?.params[8]).toBe('TKN-L1-PICK');
  });
});

describe('Chain Jobs — chainL2WithNextL1', () => {
  const truck = {
    vehicleId: 'veh-19412',
    vehiclePlate: '19412',
    driverId: 'drv-s',
    driverName: 'Suresh',
    trailerId: 'tr-40',
    trailerPlate: 'TR-40',
    tokenNumber: 'TKN-L1-PICK',
    l2TokenNumber: 'TKN-L2-DROP',
  };

  it('unassigned L2: links both jobs and assigns both to the chosen truck', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    const res = await chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-next', ...truck });
    expect(res.ok).toBe(true);
    expect(res.keptExistingTruck).toBe(false);
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-l2')).toBe(true);
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-next')).toBe(true);
    expect(assignedTo(executed)).toEqual(expect.arrayContaining([['job-l2', 'veh-19412'], ['job-next', 'veh-19412']]));
    expect(executed.filter((q) => q.sql.includes("'JOBS_CHAINED'")).length).toBe(2);
  });

  it('L2 already under way: keeps it as is and puts the L1 on its truck', async () => {
    const { db, executed } = mockDb({ l2: l2EnRoute, l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    const res = await chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-next', ...truck });
    expect(res.keptExistingTruck).toBe(true);
    expect(res.vehiclePlate).toBe('24833');
    // The L2 is linked but never re-assigned (that would reset its status)
    expect(assignedTo(executed)).toEqual([['job-next', 'veh-24833']]);
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'job-l2')).toBe(true);
  });

  it('needs a truck when the L2 has none, and writes nothing', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next' })] });
    await expect(chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-next' })).rejects.toThrow(
      /prime mover, driver and chassis/,
    );
    expect(executed.length).toBe(0);
  });

  it('refuses a blocked L1 (chassis too small), and writes nothing', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-45', job_code: 'DRY-L1-45', container_size: '45HC' })] });
    await expect(
      chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-45', ...truck }),
    ).rejects.toThrow(/DRY-L1-45 can't be chained: Chassis can't carry/);
    expect(executed.length).toBe(0);
  });

  it('refuses an L1 from another terminal or already taken, and writes nothing', async () => {
    const { db, executed } = mockDb({ l1s: [] });
    await expect(
      chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-elsewhere', ...truck }),
    ).rejects.toThrow(/pending, unassigned L1 collected at DPW-Jebel Ali-T3/);
    expect(executed.length).toBe(0);
  });

  it('allows an L1 with a timing risk and records the accepted risk', async () => {
    const { db, executed } = mockDb({
      // chainL2WithNextL1 uses the real clock
      l1s: [l1({ id: 'job-tight', job_code: 'DRY-L1-TIGHT', do_expiry_date: new Date(Date.now() + 3_600_000).toISOString() })],
    });
    const res = await chainL2WithNextL1(db, { tenantId: 'tenant-1', l2JobId: 'job-l2', l1JobId: 'job-tight', ...truck });
    expect(res.warnings[0]).toMatch(/DO expires within an hour/);
    const log = executed.find((q) => q.sql.includes("'JOBS_CHAINED'"));
    expect(String(log?.params[4])).toContain('Accepted risks');
  });

  it('books the L2 drop token on the L2 and the pickup token on the L1', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    await chainL2WithNextL1(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-l2',
      l1JobId: 'job-next',
      vehicleId: 'veh-19412',
      driverId: 'drv-s',
      trailerId: 'tr-40',
      tokenNumber: 'TKN-L1-PICK',
      l2TokenNumber: 'TKN-L2-DROP',
    });
    const l2Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-l2');
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l2Assign?.params[8]).toBe('TKN-L2-DROP');
    expect(l1Assign?.params[8]).toBe('TKN-L1-PICK');
  });
});

describe('Chain Jobs — mandatory port tokens', () => {
  it('refuses to chain without the L1 pickup token or an L2 drop token, and writes nothing', async () => {
    const run = async (tokens: Record<string, string>) => {
      const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
      await expect(
        chainL2WithNextL1(db, {
          tenantId: 'tenant-1',
          l2JobId: 'job-l2',
          l1JobId: 'job-next',
          vehicleId: 'veh-19412',
          driverId: 'drv-s',
          trailerId: 'tr-40',
          ...tokens,
        }),
      ).rejects.toThrow(/port token/);
      expect(executed.length).toBe(0);
    };
    await run({ l2TokenNumber: 'TKN-L2' });
    await run({ tokenNumber: 'TKN-L1' });
  });

  it('books the L2 drop token on the L2 and the pickup token on the L1', async () => {
    const { db, executed } = mockDb({ l1s: [l1({ id: 'job-next', job_code: 'DRY-L1-NEXT' })] });
    await chainL2WithNextL1(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-l2',
      l1JobId: 'job-next',
      vehicleId: 'veh-19412',
      driverId: 'drv-s',
      trailerId: 'tr-40',
      tokenNumber: 'TKN-L1-PICK',
      l2TokenNumber: 'TKN-L2-DROP',
    });
    const l2Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-l2');
    const l1Assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'job-next');
    expect(l2Assign?.params[8]).toBe('TKN-L2-DROP');
    expect(l1Assign?.params[8]).toBe('TKN-L1-PICK');
  });
});
