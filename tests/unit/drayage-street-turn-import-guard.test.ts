import { describe, expect, it, vi } from 'vitest';
import { executeStreetTurnTriangulation, type DrayageDbClient } from '@/lib/logistics/drayage-domain';

// The pair seen in production: an emptied import at the ramp (DRY-L1-3363, due back to T3) and a
// pending IMPORT L1 (DRY-L1-8370, full container waiting at T2), which Smart Analysis had labelled
// "Outbound Export Loading".
const inboundRow = {
  id: 'job-3363',
  tenant_id: 'tenant-1',
  job_code: 'DRY-L1-3363',
  job_phase: 'L1',
  shipment_type: 'IMPORT',
  status: 'MT_Reassign to Yard',
  container_id: 'cnt-tcnu',
  container_number: 'TCNU262628',
  container_size: '40HC',
  container_type: 'DRY',
  terminal_name: 'DPW-Jebel Ali-T3',
  warehouse_name: 'VIVA WAREHOUSE-JAFZA',
};
const importOutboundRow = {
  id: 'job-8370',
  tenant_id: 'tenant-1',
  job_code: 'DRY-L1-8370',
  job_phase: 'L1',
  shipment_type: 'IMPORT',
  status: 'PENDING',
  container_id: 'cnt-mrsu',
  container_number: 'MRSU340573',
  container_size: '40HC',
  container_type: 'DRY',
  terminal_name: 'DPW-Jebel Ali-T2',
  warehouse_name: 'VIVA WAREHOUSE-JAFZA',
};

function mockDb(outbound: Record<string, unknown>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('WHERE id = ANY($1::text[])')) return [inboundRow, outbound] as unknown as T;
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('executeStreetTurnTriangulation — empty reuse only into an export booking', () => {
  it('refuses an inland street-turn into a pending IMPORT and changes nothing', async () => {
    const { db, executed } = mockDb(importOutboundRow);
    await expect(
      executeStreetTurnTriangulation(db, {
        tenantId: 'tenant-1',
        l2JobId: 'job-3363',
        exportJobId: 'job-8370',
        matchMode: 'INLAND_STREET_TURN',
      }),
    ).rejects.toThrow(/needs an export booking, but DRY-L1-8370 is an import/);
    // The import's container must not have been overwritten, nor the inbound marked street-turned
    expect(executed.some((q) => q.sql.includes('UPDATE logistics_drayage_jobs'))).toBe(false);
  });

  it('still allows an inland street-turn into a real export booking', async () => {
    const exportRow = { ...importOutboundRow, id: 'job-exp', job_code: 'EXP-1001', shipment_type: 'EXPORT', container_number: 'TBD' };
    const { db, executed } = mockDb(exportRow);
    const res = await executeStreetTurnTriangulation(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-3363',
      exportJobId: 'job-exp',
      matchMode: 'INLAND_STREET_TURN',
    });
    expect(res.ok).toBe(true);
    expect(executed.some((q) => q.sql.includes("SET status = 'STREET_TURNED'"))).toBe(true);
  });

  it('still allows a Port Terminal Reload with a pending import (each job keeps its own container)', async () => {
    const { db, executed } = mockDb({ ...importOutboundRow, terminal_name: 'DPW-Jebel Ali-T3' });
    const res = await executeStreetTurnTriangulation(db, {
      tenantId: 'tenant-1',
      l2JobId: 'job-3363',
      exportJobId: 'job-8370',
      matchMode: 'PORT_TERMINAL_RELOAD',
    });
    expect(res.ok).toBe(true);
    expect(executed.some((q) => q.sql.includes('container_number = $4'))).toBe(false);
  });
});
