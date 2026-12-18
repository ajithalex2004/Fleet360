import { describe, expect, it, vi } from 'vitest';
import {
  DRAYAGE_L2_STAGE,
  type DrayageDbClient,
  getDrayageOperationalStageIndex,
  isDrayagePodRequired,
  resolveDrayageInspectionStatus,
  resolveDrayagePodStatus,
  updateDrayageJobExecutionStatus,
} from '@/lib/logistics/drayage-domain';

function l2JobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-l2-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L2-2001',
    job_phase: 'L2',
    shipment_type: 'IMPORT',
    status: 'CONTAINER_PICKED',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'Al Futtaim JAFZA South',
    container_id: 'cnt-l2-1',
    container_number: 'MSCU7654321',
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    assigned_vehicle_id: 'veh-test-1', // real jobs at these stages always have a truck
    trailer_detached: false,
    pod_required: false,
    pod_signed_at: null,
    ...overrides,
  };
}

function mockDbFor(row: Record<string, unknown>) {
  const executedSql: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executedSql.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return [row] as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executedSql };
}

describe('Port & Container Drayage — Optional L2 Awaiting POD stage', () => {
  it('is opt-in: POD is NOT_REQUIRED unless the container/job is flagged', () => {
    expect(isDrayagePodRequired({})).toBe(false);
    expect(resolveDrayagePodStatus({ podRequired: false, podSignedAt: '2026-12-08T10:00:00Z' })).toBe(
      'NOT_REQUIRED',
    );
    expect(resolveDrayagePodStatus({ pod_required: true })).toBe('PENDING');
    expect(resolveDrayagePodStatus({ pod_required: true, pod_signed_at: '2026-12-08T10:00:00Z' })).toBe(
      'CAPTURED',
    );
  });

  it('places Awaiting POD between Container Picked and En Route to Terminal on L2 only', () => {
    expect(getDrayageOperationalStageIndex('CONTAINER_PICKED', false, true)).toBe(DRAYAGE_L2_STAGE.CONTAINER_PICKED);
    expect(getDrayageOperationalStageIndex('AWAITING_POD', false, true)).toBe(DRAYAGE_L2_STAGE.AWAITING_POD);
    expect(getDrayageOperationalStageIndex('EN_ROUTE_TERMINAL', false, true)).toBe(
      DRAYAGE_L2_STAGE.EN_ROUTE_TERMINAL,
    );
    expect(getDrayageOperationalStageIndex('ARRIVED_AT_PORT', false, true)).toBe(DRAYAGE_L2_STAGE.AT_PORT);
    expect(getDrayageOperationalStageIndex('UNDER_INSPECTION', false, true)).toBe(
      DRAYAGE_L2_STAGE.UNDER_INSPECTION,
    );
    expect(getDrayageOperationalStageIndex('CONTAINER_DROPPED', false, true)).toBe(DRAYAGE_L2_STAGE.DROPPED);
    // AWAITING_POD is L2-only and never appears in the L1 numbering
    expect(getDrayageOperationalStageIndex('AWAITING_POD', false, false)).toBe(0);
  });

  it('keeps L2 Boxcare inspection on hold at port and clears it only once dropped', () => {
    const base = { boxcareInspection: true, inspectionStatus: 'CLEARED', jobPhase: 'L2', jobCode: 'DRY-L2-2001' };
    expect(resolveDrayageInspectionStatus({ ...base, status: 'ARRIVED_AT_PORT' })).toBe('HOLD_PENDING');
    expect(resolveDrayageInspectionStatus({ ...base, status: 'UNDER_INSPECTION' })).toBe('HOLD_PENDING');
    expect(resolveDrayageInspectionStatus({ ...base, status: 'CONTAINER_DROPPED' })).toBe('CLEARED');
  });

  it('bypasses Awaiting POD from the Dispatch Console when POD is not flagged and logs POD_SKIPPED', async () => {
    const { db, executedSql } = mockDbFor(l2JobRow());
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      status: 'EN_ROUTE_TERMINAL',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('EN_ROUTE_TERMINAL');
    expect(
      executedSql.some(
        (q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs') && q.sql.includes("'POD_SKIPPED'"),
      ),
    ).toBe(true);
  });

  it('blocks a POD-flagged L2 job from leaving the ramp until the POD is captured (any actor)', async () => {
    for (const actor of ['Dispatch Console', 'Driver Ahmed']) {
      const { db } = mockDbFor(l2JobRow({ pod_required: true, status: 'AWAITING_POD' }));
      await expect(
        updateDrayageJobExecutionStatus(db, {
          tenantId: 'tenant-1',
          jobId: 'job-l2-1',
          status: 'EN_ROUTE_TERMINAL',
          actor,
          operatorOverride: false,
        }),
      ).rejects.toThrow(/POD required/);
    }
  });

  it('requires stepping into Awaiting POD (no skip) from the Dispatch Console when POD is flagged', async () => {
    const { db } = mockDbFor(
      l2JobRow({ pod_required: true, pod_signed_at: '2026-12-08T10:00:00Z', status: 'CONTAINER_PICKED' }),
    );
    await expect(
      updateDrayageJobExecutionStatus(db, {
        tenantId: 'tenant-1',
        jobId: 'job-l2-1',
        status: 'EN_ROUTE_TERMINAL',
        actor: 'Dispatch Console',
        operatorOverride: false,
      }),
    ).rejects.toThrow(/Sequential stage progression required/);

    const step = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      status: 'AWAITING_POD',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(step.ok).toBe(true);
    expect(step.status).toBe('AWAITING_POD');
  });

  it('lets a POD-flagged job depart once the POD is captured, without logging POD_SKIPPED', async () => {
    const { db, executedSql } = mockDbFor(
      l2JobRow({ pod_required: true, pod_signed_at: '2026-12-08T10:00:00Z', status: 'AWAITING_POD' }),
    );
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      status: 'EN_ROUTE_TERMINAL',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(res.ok).toBe(true);
    expect(executedSql.some((q) => q.sql.includes("'POD_SKIPPED'"))).toBe(false);
  });

  it('allows an explicit operator override past a pending POD', async () => {
    const { db } = mockDbFor(l2JobRow({ pod_required: true, status: 'AWAITING_POD' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      status: 'EN_ROUTE_TERMINAL',
      actor: 'Dispatch Console',
      operatorOverride: true,
    });
    expect(res.ok).toBe(true);
  });

  it('does not re-block a job already past the ramp if POD is flagged later', async () => {
    const { db } = mockDbFor(l2JobRow({ pod_required: true, status: 'EN_ROUTE_TERMINAL' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      status: 'ARRIVED_AT_PORT',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(res.ok).toBe(true);
  });
});
