import { describe, expect, it, vi } from 'vitest';
import {
  isDrayageL1OnlyStatus,
  isDrayageL2Job,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// An L2 (return to port) can't be given the L1's ramp / yard / detach / Reassign steps.
// DRY-L2-8370 was set to PLACED_AT_RAMP by hand, got a ramp ETC and then showed as MT_Reassign to Yard.

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-l2-8370',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L2-8370',
    job_phase: 'L2',
    shipment_type: 'IMPORT',
    status: 'ASSIGNED',
    placement_location: null,
    terminal_id: 'term-t2',
    terminal_name: 'DPW-Jebel Ali-T2',
    warehouse_name: 'VIVA WAREHOUSE-JAFZA',
    container_id: null,
    container_number: 'MRSU340573',
    container_size: '40HC',
    container_type: 'DRY',
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    trailer_detached: false,
    remain_coupled: false,
    pod_required: false,
    l2_activated: false,
    etc_time: null,
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: '19412',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Suresh',
    assigned_trailer_id: null,
    assigned_trailer_plate: null,
    current_lat: null,
    current_lng: null,
    ...overrides,
  };
}

function mockDb(row: Record<string, unknown>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return (params[0] === row.id ? [row] : []) as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: row.id }] as unknown as T;
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

const update = (db: DrayageDbClient, jobId: string, status: string) =>
  updateDrayageJobExecutionStatus(db, {
    tenantId: 'tenant-1',
    jobId,
    status,
    actor: 'Dispatch Console',
    operatorOverride: true,
  });

const jobUpdates = (executed: Array<{ sql: string }>) =>
  executed.filter((e) => /UPDATE logistics_drayage_jobs/.test(e.sql));

describe('L1-only statuses', () => {
  it('covers ramp / yard placement, detach, Reassign, Remain Coupled steps and Ready for Pickup', () => {
    for (const s of [
      'PLACED_AT_RAMP',
      'placed_at_yard',
      'REASSIGN_PLACED_AT_RAMP',
      'TRAILER_DETACHED',
      'REASSIGN_TRAILER_DETACHED',
      'MT_Reassign to Yard',
      'FCL_Reassign to Ramp',
      'READY_FOR_PICKUP',
      'REMAIN_COUPLED',
      'RETURN_TO_PORT',
    ]) {
      expect(isDrayageL1OnlyStatus(s), s).toBe(true);
    }
    for (const s of ['ASSIGNED', 'ACCEPTED', 'CONTAINER_PICKED', 'TRAILER_ATTACHED', 'AWAITING_POD', 'EN_ROUTE_TERMINAL', 'ARRIVED_AT_PORT', 'AWAITING_TOKEN', 'CONTAINER_DROPPED', 'COMPLETED']) {
      expect(isDrayageL1OnlyStatus(s), s).toBe(false);
    }
  });

  it('recognises an L2 by phase or by job code', () => {
    expect(isDrayageL2Job({ jobPhase: 'L2' })).toBe(true);
    expect(isDrayageL2Job({ job_code: 'DRY-L2-8370' })).toBe(true);
    expect(isDrayageL2Job({ job_phase: 'L1', job_code: 'DRY-L1-8370' })).toBe(false);
  });
});

describe('Update Status on an L2', () => {
  it('refuses an L1 step such as Placed @ Ramp, even with the dispatcher override', async () => {
    for (const status of ['PLACED_AT_RAMP', 'MT_Reassign to Yard', 'TRAILER_DETACHED', 'READY_FOR_PICKUP']) {
      const { db, executed } = mockDb(jobRow());
      await expect(update(db, 'job-l2-8370', status)).rejects.toThrow(/DRY-L2-8370 is an L2 \(return to port\).*L1 step/);
      expect(jobUpdates(executed)).toHaveLength(0);
    }
  });

  it('still allows the L2 steps', async () => {
    const { db, executed } = mockDb(jobRow());
    await expect(update(db, 'job-l2-8370', 'CONTAINER_PICKED')).resolves.toBeTruthy();
    expect(jobUpdates(executed).length).toBeGreaterThan(0);
  });

  it('lets an L2 already stuck at PLACED_AT_RAMP be moved on to an L2 step', async () => {
    const { db } = mockDb(jobRow({ status: 'PLACED_AT_RAMP', placement_location: 'RAMP' }));
    await expect(update(db, 'job-l2-8370', 'CONTAINER_PICKED')).resolves.toBeTruthy();
  });

  it('does not affect an L1 placed at the ramp', async () => {
    const { db, executed } = mockDb(
      jobRow({ id: 'job-l1-8370', job_code: 'DRY-L1-8370', job_phase: 'L1', status: 'EN_ROUTE_WAREHOUSE' }),
    );
    await expect(update(db, 'job-l1-8370', 'PLACED_AT_RAMP')).resolves.toBeTruthy();
    expect(jobUpdates(executed).length).toBeGreaterThan(0);
  });
});
