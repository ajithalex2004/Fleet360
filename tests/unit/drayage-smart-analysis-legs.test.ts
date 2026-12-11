import { describe, expect, it, vi } from 'vitest';
import {
  clampSmartAnalysisMaxLegs,
  executeStreetTurnTriangulation,
  getTenantAutomationConfig,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Per-company Smart Analysis chain length: 2 = L2 + L1 only, 3 = also the 3-Leg Daisy-Chain

function configDb(saved: Record<string, unknown> | null) {
  const executed: string[] = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      executed.push(sql);
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_status_logs WHERE id = $1')) {
        return (saved ? [{ notes: JSON.stringify(saved), actor: 'admin', created_at: new Date() }] : []) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('Smart Analysis chain length', () => {
  it('only accepts 2 or 3 legs; anything else falls back to 3', () => {
    expect(clampSmartAnalysisMaxLegs(2)).toBe(2);
    expect(clampSmartAnalysisMaxLegs('2')).toBe(2);
    expect(clampSmartAnalysisMaxLegs(3)).toBe(3);
    expect(clampSmartAnalysisMaxLegs(5)).toBe(3);
    expect(clampSmartAnalysisMaxLegs(undefined)).toBe(3);
  });

  it('defaults to 3 legs and reads a saved 2-leg setting', async () => {
    expect((await getTenantAutomationConfig(configDb(null).db, 'tenant-1')).smartAnalysisMaxLegs).toBe(3);
    expect((await getTenantAutomationConfig(configDb({ smartAnalysisMaxLegs: 2 }).db, 'tenant-1')).smartAnalysisMaxLegs).toBe(2);
  });

  it('refuses a 3rd leg on execution when the company allows only 2 legs, and writes nothing', async () => {
    const { db, executed } = configDb({ smartAnalysisMaxLegs: 2 });
    await expect(
      executeStreetTurnTriangulation(db, {
        tenantId: 'tenant-1',
        l2JobId: 'job-l2',
        exportJobId: 'job-l1',
        leg3JobId: 'job-l2-b',
        matchMode: 'DAISY_CHAIN_3LEG',
      }),
    ).rejects.toThrow(/only 2-leg chains/);
    expect(executed).toHaveLength(0);
  });
});
