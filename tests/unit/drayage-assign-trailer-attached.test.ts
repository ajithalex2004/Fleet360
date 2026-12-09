import { describe, expect, it, vi } from 'vitest';
import { assignDrayageJob, type DrayageDbClient } from '@/lib/logistics/drayage-domain';

function jobRow(overrides: Record<string, unknown>) {
  return {
    id: 'job-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-3363',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'PENDING',
    terminal_name: 'DPW-Jebel Ali-T3',
    warehouse_name: 'VIVA WAREHOUSE-JAFZA',
    container_id: 'cnt-1',
    container_number: 'TCNU262628',
    placement_location: null,
    trailer_detached: false,
    ...overrides,
  };
}

async function assignedStatusFor(row: Record<string, unknown>) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) return [row] as unknown as T;
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  await assignDrayageJob(db, {
    tenantId: 'tenant-1',
    jobId: 'job-1',
    vehicleId: 'veh-19412',
    vehiclePlate: '19412',
    driverId: 'drv-1',
    driverName: 'Suresh',
    trailerId: 'tr-1',
    trailerPlate: 'TR-1',
    tokenNumber: '',
  }).catch(() => {
    // later best-effort steps (alerts, logs) may need more mocks; only the job UPDATE matters here
  });
  const update = executed.find((q) => q.sql.includes('UPDATE logistics_drayage_jobs') && q.sql.includes('assigned_vehicle_id = $3'));
  // $10 = next status, $11 = placement location
  return { status: update?.params[9], placement: update?.params[10] };
}

describe('assignDrayageJob — Trailer Attached during a Reassign shunt', () => {
  it('keeps an L1 job at TRAILER_ATTACHED (mid MT/FCL Reassign shunt) in the reassign flow', async () => {
    const res = await assignedStatusFor(jobRow({ status: 'TRAILER_ATTACHED', placement_location: 'RAMP' }));
    expect(res.status).toBe('RE-ASSIGNED');
    expect(res.placement).toBe('RAMP');
  });

  it('does not treat an L2 job at TRAILER_ATTACHED as a reassignment', async () => {
    const res = await assignedStatusFor(
      jobRow({ job_phase: 'L2', job_code: 'DRY-L2-3363', status: 'TRAILER_ATTACHED' }),
    );
    expect(res.status).toBe('ASSIGNED');
  });

  it('still assigns a new L1 normally', async () => {
    const res = await assignedStatusFor(jobRow({ status: 'PENDING' }));
    expect(res.status).toBe('ASSIGNED');
  });

  it('still treats MT_Reassign to Yard as a reassignment', async () => {
    const res = await assignedStatusFor(jobRow({ status: 'MT_Reassign to Yard', placement_location: 'RAMP' }));
    expect(res.status).toBe('RE-ASSIGNED');
  });
});
