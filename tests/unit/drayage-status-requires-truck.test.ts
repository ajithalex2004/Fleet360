import { describe, expect, it, vi } from 'vitest';
import {
  drayageStatusRequiresTruck,
  isDrayageJobWithoutTruck,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// A dispatcher used Update Status to set ASSIGNED / ACCEPTED on a job that never had a truck or
// driver (DRY-L1-9677), so the queue showed it as assigned while no driver had it.

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-nt-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-9677',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PENDING',
    placement_location: 'RAMP',
    terminal_id: 'term-t2',
    terminal_name: 'DPW-Jebel Ali-T2',
    warehouse_name: 'VIVA WAREHOUSE-JAFZA',
    container_id: null,
    container_number: 'MIEU400951',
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
    assigned_vehicle_id: null,
    assigned_vehicle_plate: null,
    assigned_driver_id: null,
    assigned_driver_name: null,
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

const update = (db: DrayageDbClient, status: string, extra: Record<string, unknown> = {}) =>
  updateDrayageJobExecutionStatus(db, {
    tenantId: 'tenant-1',
    jobId: 'job-nt-1',
    status,
    actor: 'admin@trexla-logistics.ae',
    operatorOverride: true,
    ...extra,
  });

const jobUpdates = (executed: Array<{ sql: string }>) =>
  executed.filter((e) => /UPDATE logistics_drayage_jobs/.test(e.sql));

describe('drayageStatusRequiresTruck', () => {
  it('covers assigned, accepted and every driving / holding status', () => {
    for (const s of [
      'ASSIGNED',
      'RE-ASSIGNED',
      'ACCEPTED',
      'CONTAINER_PICKED',
      'UNDER_INSPECTION',
      'EN_ROUTE_WAREHOUSE',
      'PLACED_AT_RAMP',
      'PLACED_AT_YARD',
      'TRAILER_ATTACHED',
      'REASSIGN_PLACED_AT_YARD',
      'UNLOAD_LOAD_COMPLETE',
      'RETURN_TO_PORT',
      'EN_ROUTE_TERMINAL',
      'ARRIVED_AT_PORT',
      'accepted',
    ]) {
      expect(drayageStatusRequiresTruck(s)).toBe(true);
    }
  });

  it('leaves out statuses reached with no truck on the job', () => {
    for (const s of [
      'PENDING',
      'MT_Reassign to Yard',
      'FCL_Reassign to Yard',
      'FCL_Reassign to Ramp',
      'MT_Reassign to Ramp',
      'TRAILER_DETACHED',
      'CONTAINER_DETACHED',
      'REASSIGN_TRAILER_DETACHED',
      'READY_FOR_PICKUP',
      'CONTAINER_DROPPED',
      'COMPLETED',
      '',
      null,
    ]) {
      expect(drayageStatusRequiresTruck(s)).toBe(false);
    }
  });
});

describe('isDrayageJobWithoutTruck', () => {
  it('is true only when there is neither a truck nor a driver', () => {
    expect(isDrayageJobWithoutTruck({ assigned_vehicle_id: null, assigned_driver_id: null })).toBe(true);
    expect(isDrayageJobWithoutTruck({ assignedVehicleId: '', assignedDriverId: '  ' })).toBe(true);
    expect(isDrayageJobWithoutTruck({})).toBe(true);
    expect(isDrayageJobWithoutTruck({ assigned_vehicle_id: 'veh-1', assigned_driver_id: null })).toBe(false);
    expect(isDrayageJobWithoutTruck({ assignedVehicleId: null, assignedDriverId: 'drv-1' })).toBe(false);
  });
});

describe('Update Status on a job with no truck or driver', () => {
  it.each(['ASSIGNED', 'ACCEPTED', 'CONTAINER_PICKED', 'EN_ROUTE_WAREHOUSE', 'PLACED_AT_RAMP'])(
    'refuses %s and changes nothing',
    async (status) => {
      const { db, executed } = mockDb(jobRow());
      await expect(update(db, status)).rejects.toThrow(
        /DRY-L1-9677 has no truck or driver\. Use Assign Fleet/,
      );
      expect(jobUpdates(executed)).toHaveLength(0);
    },
  );

  it('refuses even with the operator override that Update Status always sends', async () => {
    const { db } = mockDb(jobRow({ status: 'ASSIGNED' }));
    await expect(update(db, 'ACCEPTED', { operatorOverride: true })).rejects.toThrow(/no truck or driver/);
  });

  it('lets a job stuck at ASSIGNED with no truck be moved back to PENDING', async () => {
    const { db, executed } = mockDb(jobRow({ status: 'ASSIGNED' }));
    await expect(update(db, 'PENDING')).resolves.toBeTruthy();
    expect(jobUpdates(executed).length).toBeGreaterThan(0);
  });

  it('still allows re-saving the current status (Edit Job)', async () => {
    const { db } = mockDb(jobRow({ status: 'ASSIGNED' }));
    await expect(update(db, 'ASSIGNED')).resolves.toBeTruthy();
  });

  it('allows the ETC reassign statuses, which have no truck by design', async () => {
    const { db } = mockDb(
      jobRow({ status: 'TRAILER_DETACHED', trailer_detached: true, placement_location: 'YARD' }),
    );
    await expect(update(db, 'MT_Reassign to Yard')).resolves.toBeTruthy();
  });
});

describe('Update Status on an assigned job (control)', () => {
  it('still sets ACCEPTED when a truck and driver are on the job', async () => {
    const { db, executed } = mockDb(
      jobRow({
        status: 'ASSIGNED',
        assigned_vehicle_id: 'veh-1',
        assigned_vehicle_plate: 'DXB-1001',
        assigned_driver_id: 'drv-1',
        assigned_driver_name: 'Ravi',
      }),
    );
    await expect(update(db, 'ACCEPTED')).resolves.toBeTruthy();
    expect(jobUpdates(executed).length).toBeGreaterThan(0);
  });

  it('accepts a job that has only a driver (driver app matched by driver)', async () => {
    const { db } = mockDb(jobRow({ status: 'ASSIGNED', assigned_driver_id: 'drv-1' }));
    await expect(update(db, 'ACCEPTED', { actor: 'Driver App', operatorOverride: false })).resolves.toBeTruthy();
  });
});
