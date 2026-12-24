import { describe, expect, it, vi } from 'vitest';
import {
  resolveReopenedReturn,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// An L1 reopened after its L2 was created keeps l2_activated = TRUE. Return Empty to Port used to be refused
// with "it must be coupled and unloading must be complete", although both were true (DRY-L1-5527).

type Row = Record<string, unknown>;

function l1Row(overrides: Row = {}): Row {
  return {
    id: 'l1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-5527',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'UNLOAD_LOAD_COMPLETE',
    placement_location: 'RAMP',
    terminal_id: 'term-t1',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'Al Futtaim JAFZA South',
    container_id: null,
    container_number: 'MAEU1234567',
    container_size: '40HC',
    container_type: 'DRY',
    trailer_detached: false,
    remain_coupled: true,
    l2_activated: true,
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-1001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Atin',
    assigned_trailer_id: 'tr-1',
    assigned_trailer_plate: 'TR-1',
    planned_next_l1_id: null,
    ...overrides,
  };
}

function l2Row(overrides: Row = {}): Row {
  return {
    ...l1Row(),
    id: 'l2',
    job_code: 'DRY-L2-5527',
    job_phase: 'L2',
    parent_job_id: 'l1',
    status: 'PENDING',
    remain_coupled: false,
    l2_activated: false,
    assigned_vehicle_id: null,
    assigned_vehicle_plate: null,
    assigned_driver_id: null,
    assigned_driver_name: null,
    pcs_token_status: 'MISSING',
    token_number: null,
    pcs_token_number: null,
    street_turn_job_id: null,
    ...overrides,
  };
}

/** In-memory jobs table: applies the SET list of each jobs UPDATE to the row with id = $1. */
function mockDb(initial: Row[]) {
  const rows = new Map(initial.map((r) => [String(r.id), { ...r }]));
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      const target = rows.get(String(params[0]));
      const set = /UPDATE logistics_drayage_jobs\s+SET([\s\S]+?)WHERE id = \$1/.exec(sql)?.[1];
      if (target && set) {
        for (const m of set.matchAll(/(\w+) = (?:\$(\d+)|'([^']*)'|(TRUE|FALSE|NULL)\b)/g)) {
          target[m[1]] = m[2] ? params[Number(m[2]) - 1] : m[3] ?? { TRUE: true, FALSE: false, NULL: null }[m[4]!];
        }
      }
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      let out: Row[] = [];
      if (sql.includes("job_phase = 'L2'") && sql.includes('parent_job_id = $2')) {
        out = [...rows.values()].filter((r) => r.job_phase === 'L2' && r.parent_job_id === params[1]);
      } else if (/FROM logistics_drayage_jobs\s+WHERE id = \$1/.test(sql)) {
        out = [rows.get(String(params[0]))].filter(Boolean) as Row[];
      } else if (sql.includes('FROM logistics_drayage_trailers WHERE id = $1')) {
        out = [{ trailer_type: '40FT_SKELETAL' }];
      }
      return out.map((r) => ({ ...r })) as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed, rows };
}

const returnToPort = (db: DrayageDbClient) =>
  updateDrayageJobExecutionStatus(db, {
    tenantId: 'tenant-1',
    jobId: 'l1',
    status: 'RETURN_TO_PORT',
    actor: 'Driver App',
  });

describe('Return to Port on a reopened L1', () => {
  it('continues on the existing L2 and waits there for the port token', async () => {
    const { db, rows, executed } = mockDb([l1Row(), l2Row()]);
    const res = await returnToPort(db);
    expect(res).toMatchObject({ status: 'COMPLETED', l2JobId: 'l2', l2JobCode: 'DRY-L2-5527' });
    expect(rows.get('l1')).toMatchObject({ status: 'COMPLETED', remain_coupled: false });
    expect(rows.get('l2')).toMatchObject({
      status: 'AWAITING_TOKEN',
      pcs_token_status: 'MISSING',
      assigned_vehicle_id: 'veh-1',
      assigned_driver_id: 'drv-1',
      assigned_trailer_id: 'tr-1',
    });
    // no second L2
    expect(executed.some((q) => q.sql.includes('INSERT INTO logistics_drayage_jobs'))).toBe(false);
  });

  it('keeps a port token that is already booked, so the driver can leave straight away', async () => {
    const { db, rows } = mockDb([
      l1Row(),
      l2Row({ pcs_token_status: 'BOOKED', token_number: 'DPW-777', pcs_token_number: 'DPW-777' }),
    ]);
    await returnToPort(db);
    expect(rows.get('l2')).toMatchObject({
      status: 'CONTAINER_PICKED',
      pcs_token_status: 'BOOKED',
      token_number: 'DPW-777',
      assigned_vehicle_id: 'veh-1',
    });
  });

  it('keeps the next job already chained behind the L2 and releases the plan', async () => {
    const { db, rows } = mockDb([
      l1Row({ planned_next_l1_id: 'plan' }),
      l2Row({ street_turn_job_id: 'chained' }),
      { id: 'plan', job_code: 'DRY-L1-7001', job_phase: 'L1', status: 'PENDING', reserved_for_job_id: 'l1' },
    ]);
    const res = await returnToPort(db);
    expect(res.plannedNextReleasedReason).toMatch(/already has a next job/);
    expect(rows.get('plan')?.reserved_for_job_id).toBeNull();
    expect(rows.get('l2')).toMatchObject({ street_turn_job_id: 'chained', status: 'AWAITING_TOKEN' });
  });

  it.each(['AWAITING_TOKEN', 'CONTAINER_PICKED', 'EN_ROUTE_TERMINAL', 'AT_PORT'])(
    'only closes the L1 when the L2 is already at %s on the same truck',
    async (status) => {
      const l2 = l2Row({ status, assigned_vehicle_id: 'veh-1', assigned_driver_id: 'drv-1', token_number: 'DPW-777' });
      const { db, rows } = mockDb([l1Row(), l2]);
      const res = await returnToPort(db);
      expect(res).toMatchObject({ status: 'COMPLETED', l2JobId: 'l2' });
      expect(rows.get('l1')).toMatchObject({ status: 'COMPLETED', remain_coupled: false });
      expect(rows.get('l2')).toEqual(l2);
    },
  );

  it.each<[string, Row, Row | null, RegExp]>([
    ['the L2 is completed', {}, l2Row({ status: 'COMPLETED' }), /DRY-L2-5527\) is already completed\. Contact dispatch/],
    ['the L2 is cancelled', {}, l2Row({ status: 'CANCELLED' }), /was cancelled/],
    ['the L2 is street-turned', {}, l2Row({ status: 'STREET_TURNED' }), /was street-turned/],
    [
      'the L2 is on another truck',
      {},
      l2Row({ status: 'ASSIGNED', assigned_vehicle_id: 'veh-2', assigned_vehicle_plate: 'DXB-2002', assigned_driver_id: 'drv-2', assigned_driver_name: 'Ravi' }),
      /already assigned to another driver or truck \(Ravi, DXB-2002\)/,
    ],
    ['the L1 was street-turned', { notes: 'Inland Street-Turned to Export Job EXP-1 (ST-1)' }, null, /street-turned to an export job/],
    ['the L2 is missing', {}, null, /return job can't be found/],
    ['the L1 has no chassis', { assigned_trailer_id: null }, l2Row(), /no truck, driver or chassis/],
    ['unloading is not complete', { status: 'PLACED_AT_RAMP' }, l2Row(), /unloading must be complete/],
  ])('refuses with the real reason and writes nothing when %s', async (_name, l1, l2, message) => {
    const { db, executed } = mockDb([l1Row(l1), ...(l2 ? [l2] : [])]);
    await expect(returnToPort(db)).rejects.toThrow(message);
    expect(executed).toHaveLength(0);
  });

  it('refuses a moving L2 that has nobody on it', () => {
    expect(resolveReopenedReturn(l1Row(), l2Row({ status: 'EN_ROUTE_TERMINAL' })).action).toBe('REFUSE');
  });
});
