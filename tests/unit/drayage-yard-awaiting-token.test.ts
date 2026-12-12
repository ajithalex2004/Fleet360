import { describe, expect, it, vi } from 'vitest';
import {
  activateL2EmptyReturnJob,
  assignDrayageJob,
  canPrebookL2Token,
  isDrayageL2AwaitingDispatchToken,
  prebookDrayageL2Token,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Yard Awaiting Token (dispatcher side): Reassign to Yard -> Placed @ Yard -> Trailer Detached leaves the container
// in the customer's yard. Its L2 waits for dispatch to book the port token before any truck is sent to it.

function l1Row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-l1-yard',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-6001',
    job_phase: 'L1',
    shipment_type: 'IMPORT',
    status: 'READY_FOR_PICKUP',
    placement_location: 'YARD',
    trailer_detached: true,
    l2_activated: false,
    terminal_id: 'term-1',
    terminal_name: 'DPW-Jebel Ali T4',
    customer_id: 'cust-1',
    customer_name: 'KONE',
    warehouse_id: 'wh-1',
    warehouse_name: 'Plot TPO10412',
    container_id: null,
    container_number: 'HMMU6000001',
    container_size: '40HC',
    container_type: 'DRY',
    assigned_trailer_id: null,
    boxcare_inspection: false,
    pod_required: false,
    current_lat: null,
    current_lng: null,
    ...overrides,
  };
}

function activationDb(l1: Record<string, unknown>, prebookedNotes: string | null = null) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('SELECT * FROM logistics_drayage_jobs WHERE id = $1') && params[0] === l1.id) {
        return [l1] as unknown as T;
      }
      if (sql.includes('RETURNING id')) return [{ id: l1.id }] as unknown as T;
      if (sql.includes('FROM logistics_drayage_status_logs') && params.includes('L2_TOKEN_PREBOOKED')) {
        return (prebookedNotes ? [{ notes: prebookedNotes }] : []) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('Yard Awaiting Token — rules', () => {
  it('flags only a pending, unassigned L2 whose token is missing', () => {
    const l2 = { jobPhase: 'L2', jobCode: 'DRY-L2-6001', status: 'PENDING', assignedVehicleId: null, pcsTokenStatus: 'MISSING' };
    expect(isDrayageL2AwaitingDispatchToken(l2)).toBe(true);
    expect(isDrayageL2AwaitingDispatchToken({ ...l2, pcsTokenStatus: 'BOOKED' })).toBe(false);
    expect(isDrayageL2AwaitingDispatchToken({ ...l2, assignedVehicleId: 'veh-1' })).toBe(false);
    expect(isDrayageL2AwaitingDispatchToken({ ...l2, status: 'ASSIGNED' })).toBe(false);
    expect(isDrayageL2AwaitingDispatchToken({ ...l2, jobPhase: 'L1', jobCode: 'DRY-L1-6001' })).toBe(false);
    // raw DB rows work too
    expect(
      isDrayageL2AwaitingDispatchToken({ job_phase: 'L2', status: 'PENDING', assigned_vehicle_id: null, pcs_token_status: 'MISSING' }),
    ).toBe(true);
  });

  it('offers the early L2 token only while the container is heading to (or placed at) the yard', () => {
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'MT_Reassign to Yard' })).toBe(true);
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'REASSIGN_PLACED_AT_YARD' })).toBe(true);
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'TRAILER_ATTACHED', placementLocation: 'RAMP' })).toBe(true);
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'TRAILER_ATTACHED', placementLocation: 'YARD' })).toBe(false);
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'PLACED_AT_RAMP' })).toBe(false);
    expect(canPrebookL2Token({ jobPhase: 'L1', status: 'MT_Reassign to Yard', l2Activated: true })).toBe(false);
    expect(canPrebookL2Token({ jobPhase: 'L2', status: 'MT_Reassign to Yard' })).toBe(false);
  });
});

describe('Yard Awaiting Token — L2 created after Trailer Detached at the yard', () => {
  it('marks the L2 as waiting for its token and sends no truck', async () => {
    const { db, executed } = activationDb(l1Row());
    const res = await activateL2EmptyReturnJob(db, {
      tenantId: 'tenant-1',
      l1JobId: 'job-l1-yard',
      preAssignTractor: true,
      awaitDispatchToken: true,
    });
    expect(res.l2JobCode).toBe('DRY-L2-6001');
    expect(
      executed.some((q) => q.sql.includes('SET pcs_token_status = $3') && q.params[0] === res.l2JobId && q.params[2] === 'MISSING'),
    ).toBe(true);
    const log = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs') && q.params.includes('AWAITING_TOKEN'));
    expect(log).toBeDefined();
    // Auto-L2 pre-assignment is skipped: no placeholder token, no truck
    expect(executed.some((q) => q.sql.includes('assigned_vehicle_id = $3') && q.params[0] === res.l2JobId)).toBe(false);
  });

  it('uses a token booked early, so the L2 is ready to dispatch', async () => {
    const { db, executed } = activationDb(l1Row(), 'L2 return token pre-booked: DPW-778899');
    const res = await activateL2EmptyReturnJob(db, {
      tenantId: 'tenant-1',
      l1JobId: 'job-l1-yard',
      awaitDispatchToken: true,
    });
    const booked = executed.find((q) => q.sql.includes("pcs_token_status = 'BOOKED'") && q.params[0] === res.l2JobId);
    expect(booked?.params[2]).toBe('DPW-778899');
    expect(executed.some((q) => q.params.includes('MISSING') && q.params[0] === res.l2JobId)).toBe(false);
  });

  it('leaves a ramp L2 as before', async () => {
    const { db, executed } = activationDb(l1Row({ placement_location: 'RAMP' }));
    const res = await activateL2EmptyReturnJob(db, { tenantId: 'tenant-1', l1JobId: 'job-l1-yard' });
    expect(executed.some((q) => q.params.includes('MISSING') && q.params[0] === res.l2JobId)).toBe(false);
  });
});

describe('Yard Awaiting Token — dispatch and early booking', () => {
  function rowDb(row: Record<string, unknown>) {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const db: DrayageDbClient = {
      $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
        executed.push({ sql, params });
        return 1;
      }),
      $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
        if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1') && params[0] === row.id) return [row] as unknown as T;
        return [] as unknown as T;
      }) as DrayageDbClient['$queryRawUnsafe'],
    };
    return { db, executed };
  }

  it('blocks Assign Fleet on the waiting L2 until a token is given', async () => {
    const { db } = rowDb({
      id: 'job-l2-yard',
      job_code: 'DRY-L2-6001',
      job_phase: 'L2',
      status: 'PENDING',
      assigned_vehicle_id: null,
      pcs_token_status: 'MISSING',
    });
    await expect(
      assignDrayageJob(db, {
        tenantId: 'tenant-1',
        jobId: 'job-l2-yard',
        vehicleId: 'veh-1',
        vehiclePlate: 'DXB-1',
        driverId: 'drv-1',
        driverName: 'Ravi',
        trailerId: 'tr-1',
        trailerPlate: 'TR-1',
        tokenNumber: '',
      }),
    ).rejects.toThrow(/waiting for its port token/i);
  });

  it('records an early L2 token on the L1 while it is heading to the yard', async () => {
    const { db, executed } = rowDb({ id: 'job-l1-yard', job_code: 'DRY-L1-6001', job_phase: 'L1', status: 'SHUNTING_TO_YARD' });
    const res = await prebookDrayageL2Token(db, { tenantId: 'tenant-1', l1JobId: 'job-l1-yard', tokenNumber: 'dpw-1234' });
    expect(res.tokenNumber).toBe('DPW-1234');
    const log = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs'));
    expect(log?.params).toContain('L2_TOKEN_PREBOOKED');
    expect(log?.params).toContain('L2 return token pre-booked: DPW-1234');
  });

  it('refuses an early L2 token outside the yard leg', async () => {
    const { db } = rowDb({ id: 'job-l1-yard', job_code: 'DRY-L1-6001', job_phase: 'L1', status: 'EN_ROUTE_WAREHOUSE' });
    await expect(
      prebookDrayageL2Token(db, { tenantId: 'tenant-1', l1JobId: 'job-l1-yard', tokenNumber: 'DPW-1' }),
    ).rejects.toThrow(/only while the container is being moved to the yard/);
  });
});
