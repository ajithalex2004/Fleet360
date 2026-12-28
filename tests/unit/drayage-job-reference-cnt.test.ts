import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRAYAGE_CNT_CODE_CUTOVER,
  activateL2EmptyReturnJob,
  createDrayageJobsBatch,
  drayageJobCodePrefix,
  drayageJobCodeYear,
  drayageL1CodeFor,
  drayageL2CodeFor,
  generateDrayageShortTrackingToken,
  isDrayageL2Code,
  isDrayageL2Job,
  resolveDrayageCustomerTrackingToken,
  usesCntJobCode,
  verifyDrayageCustomerTrackingToken,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

const CUTOVER = new Date('2027-01-01T00:00:00+04:00');

describe('cutover', () => {
  it('is midnight on 1 Jan 2027 in Dubai', () => {
    expect(DRAYAGE_CNT_CODE_CUTOVER.toISOString()).toBe('2026-12-31T20:00:00.000Z');
    expect(usesCntJobCode(CUTOVER)).toBe(true);
    expect(usesCntJobCode(new Date(CUTOVER.getTime() - 1))).toBe(false);
  });

  it('takes the year from the Dubai date', () => {
    expect(drayageJobCodeYear(CUTOVER)).toBe('27');
    expect(drayageJobCodeYear(new Date('2027-12-31T19:59:59.999Z'))).toBe('27');
    expect(drayageJobCodeYear(new Date('2027-12-31T20:00:00Z'))).toBe('28');
  });
});

describe('customer prefix', () => {
  it.each([
    ['MRSK', 'Maersk', 'MRSK'],
    [' acc-001 ', 'Maersk', 'ACC001'],
    [null, 'Al Futtaim', 'ALFU'],
    [' -/ ', 'a.b', 'AB'],
    ['', 'شركة', 'GEN'],
    [undefined, null, 'GEN'],
  ])('%j / %j gives %s', (accountCode, name, expected) => {
    expect(drayageJobCodePrefix(accountCode, name)).toBe(expected);
  });
});

describe('L1 and L2 codes', () => {
  it.each([
    ['DRY-L1-4939', 'DRY-L2-4939'],
    ['CNT-MRSK-27-10001', 'CNT-MRSK-27-10001-L2'],
    ['CNT-L1X-27-10001', 'CNT-L1X-27-10001-L2'],
    ['CNT-L2-27-10001', 'CNT-L2-27-10001-L2'],
  ])('%s pairs with %s', (l1, l2) => {
    expect(drayageL2CodeFor(l1)).toBe(l2);
    expect(drayageL1CodeFor(l2)).toBe(l1);
    expect(isDrayageL2Code(l1)).toBe(false);
    expect(isDrayageL2Code(l2)).toBe(true);
  });

  it('an L1 of a customer whose account code starts with L2 is not an L2', () => {
    expect(isDrayageL2Job({ jobPhase: 'L1', jobCode: 'CNT-L2X-27-10001' })).toBe(false);
  });
});

/** Keeps the counters and customers in memory and records the inserts. */
function fakeDb(customers: Array<{ id: string; tenant: string; code: string | null }> = [], jobs: Array<Record<string, unknown>> = []) {
  const counters = new Map<string, number>();
  const inserted: unknown[] = [];
  const db = {
    $queryRawUnsafe: vi.fn(async (sql: string, ...p: unknown[]) => {
      if (/INSERT INTO logistics_document_sequences/.test(sql)) {
        const key = p.slice(0, 3).join('|');
        const next = (counters.get(key) ?? Number(p[3])) + Number(p[4]);
        counters.set(key, next);
        return [{ current_val: BigInt(next) }];
      }
      if (/SELECT account_code FROM customers/.test(sql)) {
        return customers.filter((c) => c.id === p[0] && c.tenant === p[1]).map((c) => ({ account_code: c.code }));
      }
      if (/SELECT \* FROM logistics_drayage_jobs WHERE id = \$1/.test(sql)) return jobs.filter((j) => j.id === p[0]);
      if (/SET l2_activated = TRUE/.test(sql)) return [{ id: p[0] }];
      return [];
    }),
    $executeRawUnsafe: vi.fn(async (sql: string, ...p: unknown[]) => {
      if (/INSERT INTO logistics_drayage_jobs/.test(sql)) inserted.push(p[2]);
      return 1;
    }),
  };
  return { db: db as unknown as DrayageDbClient, inserted, counters };
}

describe('creating jobs', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: CUTOVER }); });
  afterEach(() => { vi.useRealTimers(); });

  const create = (db: DrayageDbClient, tenantId: string, customerId: string | null, customerName: string, boxes: string[]) =>
    createDrayageJobsBatch(db, {
      tenantId, customerId, customerName, shipmentType: 'IMPORT', warehouseName: 'W', terminalName: 'T',
      containers: boxes.map((containerNumber) => ({ containerNumber, size: '40HC', containerType: 'DRY' })),
    }).then((r) => r.jobCodes);

  it('numbers from 10001, shared by all customers of a tenant, restarting each year', async () => {
    const { db, inserted, counters } = fakeDb([
      { id: 'c1', tenant: 't1', code: 'MRSK' },
      { id: 'c2', tenant: 't1', code: null },
      { id: 'c3', tenant: 't2', code: 'OTHER' },
    ]);
    expect(await create(db, 't1', 'c1', 'Maersk', ['AAAU1', ' ', 'BBBU2'])).toEqual(['CNT-MRSK-27-10001', 'CNT-MRSK-27-10002']);
    expect(await create(db, 't1', 'c2', 'Al Futtaim', ['CCCU3'])).toEqual(['CNT-ALFU-27-10003']);
    // Another tenant's customer is not looked up, and each tenant has its own counter
    expect(await create(db, 't2', 'c1', 'Maersk', ['DDDU4'])).toEqual(['CNT-MAER-27-10001']);
    expect(inserted).toEqual(['CNT-MRSK-27-10001', 'CNT-MRSK-27-10002', 'CNT-ALFU-27-10003', 'CNT-MAER-27-10001']);

    vi.setSystemTime(new Date('2028-01-01T00:00:00+04:00'));
    expect(await create(db, 't1', 'c1', 'Maersk', ['AAAU1'])).toEqual(['CNT-MRSK-28-10001']);
    expect([...counters.keys()]).toContain('t1|DRAYAGE_JOB|28');
  });

  it('keeps the old format, and leaves the counter alone, one millisecond before', async () => {
    vi.setSystemTime(new Date(CUTOVER.getTime() - 1));
    const { db, counters } = fakeDb([{ id: 'c1', tenant: 't1', code: 'MRSK' }]);
    const [code] = await create(db, 't1', 'c1', 'Maersk', ['AAAU1']);
    expect(code).toMatch(/^DRY-L1-\d{4}$/);
    expect(counters.size).toBe(0);
  });

  it.each([
    ['CNT-MRSK-27-10001', 'CNT-MRSK-27-10001-L2'],
    ['DRY-L1-4939', 'DRY-L2-4939'],
  ])('activating the L2 of %s creates %s', async (l1Code, l2Code) => {
    const { db, inserted } = fakeDb([], [{
      id: 'l1', tenant_id: 't1', job_code: l1Code, job_phase: 'L1', status: 'READY_FOR_PICKUP', customer_name: 'C',
      warehouse_name: 'W', terminal_name: 'T', container_number: 'AAAU1',
    }]);
    const res = await activateL2EmptyReturnJob(db, { tenantId: 't1', l1JobId: 'l1' });
    expect(res.l2JobCode).toBe(l2Code);
    expect(inserted).toEqual([l2Code]);
  });
});

describe('short tracking links when two tenants have the same code', () => {
  beforeEach(() => { vi.stubEnv('DRAYAGE_TRACKING_SECRET', 'unit-test-tracking-secret'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('each link opens its own tenant, and an unknown one is looked up', async () => {
    const link = (tenantId: string, jobCode: string) => generateDrayageShortTrackingToken({ tenantId, jobCode, containerNumber: `BOX-${tenantId}`.toUpperCase() });
    const a = link('ta', 'CNT-GEN-27-10001');
    const b = link('tb', 'CNT-GEN-27-10001');
    expect(verifyDrayageCustomerTrackingToken(a)).toMatchObject({ valid: true, tenantId: 'ta', containerNumber: 'BOX-TA' });
    expect(verifyDrayageCustomerTrackingToken(b)).toMatchObject({ valid: true, tenantId: 'tb', containerNumber: 'BOX-TB' });

    // A restarted server knows the code only from tenant ta, and gets a link from tenant tb
    vi.resetModules();
    const fresh = await import('@/lib/logistics/drayage/public-tracking');
    fresh.generateDrayageShortTrackingToken({ tenantId: 'ta', jobCode: 'CNT-GEN-27-10001' });
    expect(fresh.verifyDrayageCustomerTrackingToken(b).valid).toBe(false);
    const rows = ['ta', 'tb'].map((t) => ({ tenant_id: t, job_code: 'CNT-GEN-27-10001', container_number: `BOX-${t}` }));
    const db = { $queryRawUnsafe: vi.fn(async () => rows) } as unknown as DrayageDbClient;
    expect(await fresh.resolveDrayageCustomerTrackingToken(db, b)).toMatchObject({ valid: true, tenantId: 'tb' });
    expect((await resolveDrayageCustomerTrackingToken(db, 'c-CNT-GEN-27-10001-00000000')).valid).toBe(false);
  });
});
