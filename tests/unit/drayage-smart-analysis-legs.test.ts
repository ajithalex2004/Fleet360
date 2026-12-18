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
  it('accepts 2 to 6 legs; missing or invalid falls back to 3', () => {
    expect(clampSmartAnalysisMaxLegs(2)).toBe(2);
    expect(clampSmartAnalysisMaxLegs('2')).toBe(2);
    expect(clampSmartAnalysisMaxLegs(5)).toBe(5);
    expect(clampSmartAnalysisMaxLegs(9)).toBe(6);
    expect(clampSmartAnalysisMaxLegs(1)).toBe(2);
    expect(clampSmartAnalysisMaxLegs(undefined)).toBe(3);
    expect(clampSmartAnalysisMaxLegs('abc')).toBe(3);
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

// Multi-leg chains (legs 4..N) on one truck
function job(id: string, code: string, phase: 'L1' | 'L2', extra: Record<string, unknown> = {}) {
  return {
    id,
    tenant_id: 'tenant-1',
    job_code: code,
    job_phase: phase,
    shipment_type: 'IMPORT',
    status: 'PENDING',
    container_number: `CONT${id}`,
    container_size: '40HC',
    container_type: 'DRY',
    terminal_name: 'DPW-Jebel Ali-T2',
    return_terminal_name: 'DPW-Jebel Ali-T2',
    warehouse_name: 'VIVA WAREHOUSE-JAFZA',
    assigned_vehicle_id: null,
    ...extra,
  };
}

function chainDb(maxLegs: number) {
  const rows = [
    job('l2a', 'DRY-L2-1', 'L2'),
    job('l1a', 'DRY-L1-1', 'L1'),
    job('l2b', 'DRY-L2-2', 'L2'),
    job('l1b', 'DRY-L1-2', 'L1'),
  ];
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_status_logs WHERE id = $1')) {
        return [{ notes: JSON.stringify({ smartAnalysisMaxLegs: maxLegs }), actor: 'admin', created_at: new Date() }] as unknown as T;
      }
      if (sql.includes('WHERE id = ANY($1::text[])')) {
        const ids = params[0] as string[];
        return rows.filter((r) => ids.includes(r.id)) as unknown as T;
      }
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return rows.filter((r) => r.id === params[0]) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

const truck = {
  vehicleId: 'veh-1',
  vehiclePlate: 'DXB-1',
  driverId: 'drv-1',
  driverName: 'Sidhik',
  trailerId: 'tr-1',
  trailerPlate: 'TR-1',
};

describe('Multi-leg chains', () => {
  it('links leg 4 after leg 3 and assigns it to the same truck', async () => {
    const { db, executed } = chainDb(4);
    const res = await executeStreetTurnTriangulation(db, {
      tenantId: 'tenant-1',
      l2JobId: 'l2a',
      exportJobId: 'l1a',
      leg3JobId: 'l2b',
      extraLegJobIds: ['l1b'],
      matchMode: 'MULTI_LEG_CHAIN',
      ...truck,
    });
    expect(res.totalLegs).toBe(4);
    expect(res.extraLegJobCodes).toEqual(['DRY-L1-2']);
    expect(executed.some((q) => q.sql.includes('street_turn_job_id = $3') && q.params[0] === 'l1b' && q.params[2] === 'l2b')).toBe(true);
    const assign = executed.find((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === 'l1b');
    expect(assign?.params[2]).toBe('veh-1');
  });

  it('refuses a chain longer than the company allows, and writes nothing', async () => {
    const { db, executed } = chainDb(3);
    await expect(
      executeStreetTurnTriangulation(db, {
        tenantId: 'tenant-1',
        l2JobId: 'l2a',
        exportJobId: 'l1a',
        leg3JobId: 'l2b',
        extraLegJobIds: ['l1b'],
        matchMode: 'MULTI_LEG_CHAIN',
        ...truck,
      }),
    ).rejects.toThrow(/up to 3 legs; this one has 4/);
    expect(executed).toHaveLength(0);
  });

  it('needs leg 3 dispatched (not held) before legs 4 and later', async () => {
    const { db } = chainDb(6);
    await expect(
      executeStreetTurnTriangulation(db, {
        tenantId: 'tenant-1',
        l2JobId: 'l2a',
        exportJobId: 'l1a',
        leg3JobId: 'l2b',
        holdLeg3: true,
        extraLegJobIds: ['l1b'],
        ...truck,
      }),
    ).rejects.toThrow(/leg 3 dispatched/);
  });
});
