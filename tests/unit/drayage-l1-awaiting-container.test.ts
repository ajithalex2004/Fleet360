import { describe, expect, it, vi } from 'vitest';
import {
  DRAYAGE_L1_STAGE,
  type DrayageDbClient,
  formatMilestoneLabelForCustomer,
  getDrayageOperationalStageIndex,
  resolveDrayageInspectionStatus,
  toDrayageCustomerMilestoneStage,
  updateDrayageJobExecutionStatus,
} from '@/lib/logistics/drayage-domain';

function l1JobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-l1-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-3001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'ACCEPTED',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'Al Futtaim JAFZA South',
    container_id: 'cnt-l1-1',
    container_number: 'MAEU1234567',
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    assigned_vehicle_id: 'veh-test-1', // real jobs at these stages always have a truck
    trailer_detached: false,
    pod_required: false,
    ...overrides,
  };
}

function mockDbFor(row: Record<string, unknown>) {
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async () => 1),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return [row] as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return db;
}

describe('Port & Container Drayage — L1 Awaiting Container @ Terminal stage', () => {
  it('places Awaiting Container between Accepted and Container Picked on L1', () => {
    expect(getDrayageOperationalStageIndex('ACCEPTED')).toBe(DRAYAGE_L1_STAGE.ACCEPTED);
    expect(getDrayageOperationalStageIndex('AWAITING_CONTAINER')).toBe(DRAYAGE_L1_STAGE.AWAITING_CONTAINER);
    expect(getDrayageOperationalStageIndex('CONTAINER_PICKED')).toBe(DRAYAGE_L1_STAGE.CONTAINER_PICKED);
    expect(getDrayageOperationalStageIndex('UNDER_INSPECTION')).toBe(DRAYAGE_L1_STAGE.UNDER_INSPECTION);
    expect(getDrayageOperationalStageIndex('EN_ROUTE_WAREHOUSE')).toBe(DRAYAGE_L1_STAGE.EN_ROUTE_WAREHOUSE);
    expect(getDrayageOperationalStageIndex('PLACED_AT_RAMP')).toBe(DRAYAGE_L1_STAGE.PLACED);
    expect(getDrayageOperationalStageIndex('PLACED_AT_YARD', true)).toBe(DRAYAGE_L1_STAGE.DONE);
    expect(getDrayageOperationalStageIndex('TRAILER_DETACHED')).toBe(DRAYAGE_L1_STAGE.DONE);
  });

  it('keeps the customer tracking milestones on their 1..6 scale', () => {
    const milestone = (status: string, detached = false) =>
      toDrayageCustomerMilestoneStage(getDrayageOperationalStageIndex(status, detached));
    expect(milestone('ASSIGNED')).toBe(0);
    expect(milestone('ACCEPTED')).toBe(1); // Gate-In (current)
    expect(milestone('AWAITING_CONTAINER')).toBe(1); // still Gate-In
    expect(milestone('CONTAINER_PICKED')).toBe(2); // Loaded at Terminal
    expect(milestone('UNDER_INSPECTION')).toBe(3); // Customs Cleared
    expect(milestone('EN_ROUTE_WAREHOUSE')).toBe(4); // En Route
    expect(milestone('PLACED_AT_RAMP')).toBe(5); // At Warehouse
    expect(milestone('TRAILER_DETACHED')).toBe(6); // ePOD / done
    expect(formatMilestoneLabelForCustomer('AWAITING_CONTAINER').stageNumber).toBe(1);
  });

  it('still keeps an inspection hold until the job leaves the port', () => {
    const base = { customsInspection: true, inspectionStatus: 'CLEARED', jobPhase: 'L1', jobCode: 'DRY-L1-3001' };
    expect(resolveDrayageInspectionStatus({ ...base, status: 'AWAITING_CONTAINER' })).toBe('HOLD_PENDING');
    expect(resolveDrayageInspectionStatus({ ...base, status: 'UNDER_INSPECTION' })).toBe('HOLD_PENDING');
    expect(resolveDrayageInspectionStatus({ ...base, status: 'EN_ROUTE_WAREHOUSE' })).toBe('CLEARED');
  });

  it('is mandatory from the Dispatch Console: Accepted cannot skip to Container Picked', async () => {
    const db = mockDbFor(l1JobRow());
    await expect(
      updateDrayageJobExecutionStatus(db, {
        tenantId: 'tenant-1',
        jobId: 'job-l1-1',
        status: 'CONTAINER_PICKED',
        actor: 'Dispatch Console',
        operatorOverride: false,
      }),
    ).rejects.toThrow(/Sequential stage progression required/);

    const step = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l1-1',
      status: 'AWAITING_CONTAINER',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(step.ok).toBe(true);
    expect(step.status).toBe('AWAITING_CONTAINER');
  });

  it('moves from Awaiting Container to Container Picked', async () => {
    const db = mockDbFor(l1JobRow({ status: 'AWAITING_CONTAINER' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l1-1',
      status: 'CONTAINER_PICKED',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('CONTAINER_PICKED');
  });

  it('keeps the green-channel inspection bypass at the new stage numbers (Picked -> En Route)', async () => {
    const db = mockDbFor(l1JobRow({ status: 'CONTAINER_PICKED' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l1-1',
      status: 'EN_ROUTE_WAREHOUSE',
      actor: 'Dispatch Console',
      operatorOverride: false,
    });
    expect(res.ok).toBe(true);
  });
});
