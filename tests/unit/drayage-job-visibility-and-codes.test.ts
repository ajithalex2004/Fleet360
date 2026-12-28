import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activateL2EmptyReturnJob,
  allocateDrayageL1Codes,
  createDrayageJobsBatch,
  getDrayageWorkspaceData,
  isDrayageJobFinished,
  isDrayageJobReopened,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';
import { DRAYAGE_DRIVER_HISTORY_STATUSES } from '@/lib/logistics/drayage-driver-status';

type Row = Record<string, unknown>;

/** Answers job queries from `jobs`, everything else with no rows, and records the writes. */
function fakeDb(jobs: Row[]) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      if (/SELECT job_code FROM logistics_drayage_jobs/.test(sql)) return jobs;
      if (/SELECT \* FROM logistics_drayage_jobs WHERE tenant_id = \$1 ORDER BY/.test(sql)) return jobs;
      if (/SELECT \* FROM logistics_drayage_jobs WHERE id = \$1/.test(sql)) return jobs.filter((j) => j.id === params[0]);
      return [];
    }),
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      writes.push({ sql, params });
      return 1;
    }),
  };
  const deletedIds = () =>
    writes.filter((w) => /DELETE FROM logistics_drayage_jobs WHERE id = \$1/.test(w.sql)).map((w) => w.params[0]);
  return { db: db as unknown as DrayageDbClient, writes, deletedIds };
}

const row = (id: string, code: string, extra: Row = {}): Row => ({
  id, tenant_id: 't1', job_code: code, job_phase: code.includes('-L2-') ? 'L2' : 'L1', status: 'PENDING',
  shipment_type: 'IMPORT', customer_name: 'C', warehouse_name: 'W', terminal_name: 'T', container_number: `CONT${id}`,
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...extra,
});

describe('loading the workspace never deletes a different job', () => {
  beforeEach(() => {
    vi.stubEnv('DRAYAGE_TRACKING_SECRET', 'unit-test-tracking-secret');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  const load = async (tenant: string, jobs: Row[]) => {
    const f = fakeDb(jobs.map((j) => ({ ...j, tenant_id: tenant })));
    const data = await getDrayageWorkspaceData(f.db, tenant);
    return { ids: data.jobs.map((j) => j.id).sort(), deleted: f.deletedIds() };
  };

  it('keeps two L1s that share a code', async () => {
    const r = await load('ws-1', [
      row('a', 'DRY-L1-5527', { status: 'IN_TRANSIT', assigned_driver_id: 'd', assigned_vehicle_id: 'v' }),
      row('b', 'DRY-L1-5527'),
    ]);
    expect(r).toEqual({ ids: ['a', 'b'], deleted: [] });
  });

  it('keeps two L2s that share a code but belong to different L1s', async () => {
    const r = await load('ws-2', [
      row('a', 'DRY-L2-5527', { parent_job_id: 'p1' }),
      row('b', 'DRY-L2-5527', { parent_job_id: 'p2' }),
    ]);
    expect(r).toEqual({ ids: ['a', 'b'], deleted: [] });
  });

  it('still removes an unassigned L2 created twice for the same L1', async () => {
    const r = await load('ws-3', [
      row('a', 'DRY-L2-5527', { parent_job_id: 'p1' }),
      row('b', 'DRY-L2-5527', { parent_job_id: 'p1', status: 'ASSIGNED', assigned_driver_id: 'd', assigned_vehicle_id: 'v' }),
    ]);
    expect(r).toEqual({ ids: ['b'], deleted: ['a'] });
  });

  it('keeps both copies once drivers were sent on both', async () => {
    const sent = { parent_job_id: 'p1', status: 'ASSIGNED', assigned_driver_id: 'd', assigned_vehicle_id: 'v' };
    const r = await load('ws-4', [row('a', 'DRY-L2-5527', sent), row('b', 'DRY-L2-5527', sent)]);
    expect(r).toEqual({ ids: ['a', 'b'], deleted: [] });
  });
});

describe('new job codes before 1 Jan 2027', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:59:59.999+04:00') }); });
  afterEach(() => { vi.useRealTimers(); });

  it('never reuses a number an L1 or L2 has, nor a sample code the cleanup deletes', async () => {
    // Every 4-digit number is taken except the sample ones and 7777
    const jobs: Row[] = [];
    for (let n = 1000; n <= 9999; n++) {
      if ((n >= 1001 && n <= 1006) || n === 7777) continue;
      jobs.push({ job_code: `DRY-L${n % 2 ? 1 : 2}-${n}` });
    }
    const codes = await allocateDrayageL1Codes(fakeDb(jobs).db, 't1', 50);
    expect(new Set(codes).size).toBe(50);
    for (const c of codes) expect(c).toMatch(/^DRY-L1-(7777|\d{5})$/);
  });

  it('gives each container of a batch its own code, skipping blank rows', async () => {
    const { db, writes } = fakeDb([]);
    const c = (containerNumber: string) => ({ containerNumber, size: '40HC', containerType: 'DRY' });
    const res = await createDrayageJobsBatch(db, {
      tenantId: 't1', shipmentType: 'IMPORT', customerName: 'C', warehouseName: 'W', terminalName: 'T',
      containers: [c('AAAU1'), c(' '), c('BBBU2'), c('CCCU3')],
    });
    const inserted = writes.filter((w) => /INSERT INTO logistics_drayage_jobs/.test(w.sql)).map((w) => w.params[2]);
    expect(res.createdCount).toBe(3);
    expect(new Set(inserted).size).toBe(3);
    for (const code of inserted) expect(code).toMatch(/^DRY-L1-\d{4}$/);
    expect(writes.some((w) => /pg_advisory_xact_lock/.test(w.sql))).toBe(true);
  });
});

it('activating an L2 looks for an existing one by parent only, never by code', async () => {
  const { db } = fakeDb([row('l1', 'DRY-L1-5527', { status: 'READY_FOR_PICKUP' })]);
  await activateL2EmptyReturnJob(db, { tenantId: 't1', l1JobId: 'l1' }).catch(() => {});
  const lookup = vi.mocked(db.$queryRawUnsafe).mock.calls.map((c) => String(c[0])).find((s) => /job_phase = 'L2'/.test(s));
  expect(lookup).toMatch(/parent_job_id = \$2/);
  expect(lookup).not.toMatch(/job_code/);
});

describe('Job Assignment window and Driver App agree on what is finished', () => {
  it('shows a reopened L1 although its L2 was activated', () => {
    const reopened = { jobPhase: 'L1', status: 'IN_TRANSIT', l2Activated: true };
    expect(isDrayageJobFinished(reopened)).toBe(false);
    expect(isDrayageJobReopened(reopened)).toBe(true);
    expect(isDrayageJobReopened({ ...reopened, status: 'COMPLETED' })).toBe(false);
    expect(isDrayageJobReopened({ ...reopened, l2Activated: false })).toBe(false);
  });

  it('every status the window hides is History for the driver (cancelled jobs are never sent to the app)', () => {
    for (const status of ['COMPLETED', 'STREET_TURNED', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED']) {
      expect(isDrayageJobFinished({ status })).toBe(true);
      expect(DRAYAGE_DRIVER_HISTORY_STATUSES.has(status)).toBe(true);
    }
  });
});
