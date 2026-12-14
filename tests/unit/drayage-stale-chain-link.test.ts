import { describe, expect, it, vi } from 'vitest';
import { clearStaleDrayageChainLinks, type DrayageDbClient } from '@/lib/logistics/drayage-domain';

// An active L2 chained to an L1 that already finished on its own (e.g. on another truck) kept the link, so
// it looked as if it already had its next job: no Chain L1 button, no Needs next L1, no Smart Analysis.

function mockDb(staleRows: Array<Record<string, unknown>>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  let selectSql = '';
  let selectParams: unknown[] = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      selectSql = sql;
      selectParams = params;
      return staleRows as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed, select: () => ({ sql: selectSql, params: selectParams }) };
}

describe('clearStaleDrayageChainLinks', () => {
  it('clears an active L2 linked to an L1 that is already completed, and logs it', async () => {
    const { db, executed } = mockDb([
      { l2_id: 'job-l2-8370', l2_code: 'DRY-L2-8370', l1_id: 'job-l1-9677', l1_code: 'DRY-L1-9677', l1_status: 'COMPLETED' },
    ]);
    const cleared = await clearStaleDrayageChainLinks(db, 'tenant-1');
    expect(cleared).toEqual(['DRY-L2-8370']);
    expect(
      executed.some((q) => q.sql.includes('SET street_turn_job_id = NULL, updated_at = NOW()') && q.params[0] === 'job-l2-8370'),
    ).toBe(true);
    // the L1's link back is only cleared when it points at this L2
    const back = executed.find((q) => q.params[0] === 'job-l1-9677');
    expect(back?.sql).toContain('street_turn_job_id = $3');
    expect(back?.params[2]).toBe('job-l2-8370');
    const log = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs'));
    expect(log?.params).toContain('CHAIN_LINK_CLEARED');
    expect(String(log?.params[5])).toContain('Chain to DRY-L1-9677 cleared');
  });

  it('only looks at active L2s whose chained L1 has finished', async () => {
    const { db, executed, select } = mockDb([]);
    expect(await clearStaleDrayageChainLinks(db, 'tenant-1')).toEqual([]);
    expect(executed).toHaveLength(0);
    const { sql, params } = select();
    expect(sql).toContain("l2.job_phase = 'L2'");
    expect(sql).toContain('<> ALL($2::text[])');
    expect(sql).toContain('= ANY($2::text[])');
    expect(params[1]).toEqual(expect.arrayContaining(['COMPLETED', 'CANCELLED']));
  });
});
