import { describe, expect, it, vi } from 'vitest';
import { acceptChainedL1AfterL2 } from '@/lib/logistics/drayage/internal/db';
import type { DrayageDbClient } from '@/lib/logistics/drayage-domain';

const l2Job = {
  id: 'job-l2',
  job_code: 'DRY-L2-9166',
  job_phase: 'L2',
  status: 'COMPLETED',
  street_turn_job_id: 'job-l1',
  assigned_vehicle_plate: '24833',
};

function mockDb(chainedL1: Array<{ id: string; job_code: string }>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const queried: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      queried.push({ sql, params });
      return chainedL1 as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed, queried };
}

describe('acceptChainedL1AfterL2 (chained L1 stays ASSIGNED until its L2 is done)', () => {
  it('accepts the L1 chained behind a completed L2, and logs why', async () => {
    const { db, executed, queried } = mockDb([{ id: 'job-l1', job_code: 'DRY-L1-5585' }]);
    const res = await acceptChainedL1AfterL2(db, { tenantId: 'tenant-1', l2Job });
    expect(res).toEqual({ accepted: true, jobId: 'job-l1', jobCode: 'DRY-L1-5585' });
    // Only the L1 linked back to this L2, and only while it is still ASSIGNED
    expect(queried[0].params).toEqual(['job-l1', 'tenant-1', 'job-l2']);
    expect(queried[0].sql).toContain('street_turn_job_id = $3');
    expect(queried[0].sql).toContain("= 'ASSIGNED'");
    const update = executed.find((q) => q.sql.includes("SET status = 'ACCEPTED'"));
    expect(update?.params).toEqual(['job-l1', 'tenant-1']);
    expect(update?.sql).toContain("status = 'ASSIGNED'");
    const log = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs'));
    expect(log?.params).toEqual(
      expect.arrayContaining(['job-l1', 'DRY-L1-5585', 'ACCEPTED', 'System (chained next job)']),
    );
    expect(String(log?.params[5])).toContain('DRY-L2-9166 completed on 24833');
  });

  it('does nothing when no L1 is chained behind the L2', async () => {
    const { db, executed, queried } = mockDb([]);
    const res = await acceptChainedL1AfterL2(db, { tenantId: 'tenant-1', l2Job: { ...l2Job, street_turn_job_id: null } });
    expect(res).toEqual({ accepted: false });
    expect(queried).toHaveLength(0);
    expect(executed).toHaveLength(0);
  });

  it('does nothing when the linked L1 has moved on or was unlinked', async () => {
    const { db, executed } = mockDb([]);
    const res = await acceptChainedL1AfterL2(db, { tenantId: 'tenant-1', l2Job });
    expect(res).toEqual({ accepted: false });
    expect(executed).toHaveLength(0);
  });
});
