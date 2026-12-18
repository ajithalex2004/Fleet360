import { describe, expect, it, vi } from 'vitest';
import { type DrayageDbClient, updateDrayageJobExecutionStatus } from '@/lib/logistics/drayage-domain';

// Second yard placement (container shunted back from the Ramp to the Yard):
// Trailer Attached -> Placed @ Yard -> Trailer Detached -> READY_FOR_PICKUP (L2 activates).

function shuntJobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-shunt-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-4001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'TRAILER_ATTACHED',
    placement_location: 'RAMP',
    terminal_name: 'DP World Jebel Ali T1',
    warehouse_name: 'Al Futtaim JAFZA South',
    container_id: null,
    container_number: 'MAEU7654321',
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    assigned_vehicle_id: 'veh-test-1', // real jobs at these stages always have a truck
    trailer_detached: false,
    pod_required: false,
    l2_activated: true,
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

describe('Drayage — detach step on the second yard placement', () => {
  it('Placed @ Yard (shunted from Ramp) stays at the placement until the trailer is detached', async () => {
    const db = mockDbFor(shuntJobRow());
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-shunt-1',
      status: 'REASSIGN_PLACED_AT_YARD',
      placementLocation: 'YARD',
      actor: 'Driver App',
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('REASSIGN_PLACED_AT_YARD');
  });

  it('driver Trailer Detached at the yard resolves to READY_FOR_PICKUP', async () => {
    const db = mockDbFor(shuntJobRow({ status: 'REASSIGN_PLACED_AT_YARD', placement_location: 'YARD' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-shunt-1',
      status: 'REASSIGN_TRAILER_DETACHED',
      detachTrailer: true,
      actor: 'Driver App',
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('READY_FOR_PICKUP');
  });

  it('dispatcher Trailer Detached @ Yard (explicit YARD placement) resolves to READY_FOR_PICKUP', async () => {
    const db = mockDbFor(shuntJobRow({ status: 'REASSIGN_PLACED_AT_YARD', placement_location: 'YARD' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-shunt-1',
      status: 'REASSIGN_TRAILER_DETACHED',
      placementLocation: 'YARD',
      detachTrailer: true,
      actor: 'ops-user',
      operatorOverride: true,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('READY_FOR_PICKUP');
  });

  it('older driver apps that still send Ready for Pickup keep working', async () => {
    const db = mockDbFor(shuntJobRow({ status: 'REASSIGN_PLACED_AT_YARD', placement_location: 'YARD' }));
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-shunt-1',
      status: 'READY_FOR_PICKUP',
      detachTrailer: true,
      actor: 'Driver App',
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('READY_FOR_PICKUP');
  });

  it('Trailer Detached at the ramp (first shunt) is unchanged and stays at the ramp', async () => {
    const db = mockDbFor(
      shuntJobRow({
        status: 'REASSIGN_PLACED_AT_RAMP',
        placement_location: 'RAMP',
        etc_time: new Date(Date.now() + 3 * 3600000).toISOString(),
      }),
    );
    const res = await updateDrayageJobExecutionStatus(db, {
      tenantId: 'tenant-1',
      jobId: 'job-shunt-1',
      status: 'REASSIGN_TRAILER_DETACHED',
      detachTrailer: true,
      actor: 'Driver App',
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('REASSIGN_TRAILER_DETACHED');
  });
});
