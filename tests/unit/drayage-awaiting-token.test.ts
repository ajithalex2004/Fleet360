import { describe, expect, it, vi } from 'vitest';
import {
  DRAYAGE_AWAITING_TOKEN,
  bookDrayageJobToken,
  drayageStatusRequiresTruck,
  getDrayageOperationalStageIndex,
  needsNextL1,
  isChainableL2,
  releaseDrayageAwaitingTokenGate,
  updateDrayageJobExecutionStatus,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';
import { getDrayageDriverStatus } from '@/lib/logistics/drayage-driver-status';

// Awaiting Token: after a coupled Return to Port with no port token, the L2 waits on its truck at the customer
// until dispatch books the token; booking it moves the L2 on to Container Picked and tells the driver.

function l2Row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-l2-1',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L2-7001',
    job_phase: 'L2',
    shipment_type: 'IMPORT',
    status: DRAYAGE_AWAITING_TOKEN,
    container_id: null,
    container_number: 'MSCU7000001',
    token_number: 'PENDING-TOKEN',
    pcs_token_status: 'MISSING',
    trailer_detached: false,
    assigned_vehicle_id: 'veh-1',
    assigned_vehicle_plate: 'DXB-7001',
    assigned_driver_id: 'drv-1',
    assigned_driver_name: 'Ravi',
    assigned_trailer_id: 'tr-1',
    street_turn_job_id: null,
    customs_inspection: false,
    municipality_inspection: false,
    cpip_inspection: false,
    merc_inspection: false,
    boxcare_inspection: false,
    inspection_status: 'CLEARED',
    pod_required: false,
    ...overrides,
  };
}

function mockDb(row: Record<string, unknown>, others: Record<string, Record<string, unknown>> = {}) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1') || sql.includes('FROM logistics_drayage_jobs\n')) {
        if (params[0] === row.id) return [row] as unknown as T;
        const other = others[String(params[0])];
        return (other ? [other] : []) as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('Awaiting Token — status rules', () => {
  it('needs a truck, sits with the container on the truck, and still takes a next L1', () => {
    expect(drayageStatusRequiresTruck(DRAYAGE_AWAITING_TOKEN)).toBe(true);
    expect(getDrayageOperationalStageIndex(DRAYAGE_AWAITING_TOKEN, false, true)).toBe(
      getDrayageOperationalStageIndex('CONTAINER_PICKED', false, true),
    );
    const job = { jobPhase: 'L2', jobCode: 'DRY-L2-7001', status: DRAYAGE_AWAITING_TOKEN, assignedVehicleId: 'veh-1' };
    expect(isChainableL2(job)).toBe(true);
    expect(needsNextL1(job)).toBe(true);
    expect(needsNextL1({ ...job, streetTurnJobId: 'job-l1-9' })).toBe(false);
  });

  it('shows the driver "Waiting for Port Token" in amber', () => {
    expect(getDrayageDriverStatus({ status: DRAYAGE_AWAITING_TOKEN, jobPhase: 'L2' })).toEqual({
      tone: 'amber',
      label: 'Waiting for Port Token',
    });
  });

  it('does not let the driver move the L2 on by themselves', async () => {
    const { db } = mockDb(l2Row());
    await expect(
      updateDrayageJobExecutionStatus(db, {
        tenantId: 'tenant-1',
        jobId: 'job-l2-1',
        status: 'EN_ROUTE_TERMINAL',
        actor: 'Driver App',
      }),
    ).rejects.toThrow(/waiting for the port token/i);
  });
});

describe('Awaiting Token — booking the token opens the gate', () => {
  it('moves the L2 on to Container Picked, logs it and messages the driver', async () => {
    const { db, executed } = mockDb(l2Row());
    const res = await releaseDrayageAwaitingTokenGate(db, {
      tenantId: 'tenant-1',
      jobId: 'job-l2-1',
      tokenNumber: 'dpw-12345',
      actor: 'sajil',
    });
    expect(res).toMatchObject({ jobCode: 'DRY-L2-7001', tokenNumber: 'DPW-12345', driverId: 'drv-1', nextL1JobCode: null });
    expect(executed.some((q) => q.sql.includes("SET status = 'CONTAINER_PICKED'") && q.params[0] === 'job-l2-1')).toBe(true);
    const log = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_status_logs'));
    expect(log?.params).toContain('CONTAINER_PICKED');
    const chat = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_messages'));
    expect(String(chat?.params[6])).toContain('Port token DPW-12345 booked for DRY-L2-7001. Proceed to the port.');
  });

  it('names a next L1 that is already chained on the truck', async () => {
    const { db, executed } = mockDb(l2Row({ street_turn_job_id: 'job-l1-9' }), {
      'job-l1-9': { id: 'job-l1-9', job_code: 'DRY-L1-9009' },
    });
    const res = await releaseDrayageAwaitingTokenGate(db, { tenantId: 'tenant-1', jobId: 'job-l2-1', tokenNumber: 'T-1' });
    expect(res?.nextL1JobCode).toBe('DRY-L1-9009');
    const chat = executed.find((q) => q.sql.includes('INSERT INTO logistics_drayage_messages'));
    expect(String(chat?.params[6])).toContain('Next job after the drop: DRY-L1-9009.');
  });

  it('does nothing for a job that is not waiting for its token', async () => {
    const { db, executed } = mockDb(l2Row({ status: 'EN_ROUTE_TERMINAL' }));
    const res = await releaseDrayageAwaitingTokenGate(db, { tenantId: 'tenant-1', jobId: 'job-l2-1', tokenNumber: 'T-1' });
    expect(res).toBeNull();
    expect(executed).toHaveLength(0);
  });

  it('is part of Book Port Token', async () => {
    const { db, executed } = mockDb(l2Row());
    const res = await bookDrayageJobToken(db, { tenantId: 'tenant-1', jobId: 'job-l2-1', tokenNumber: 'DPW-555' });
    expect(res.tokenNumber).toBe('DPW-555');
    expect(res.tokenGate?.driverId).toBe('drv-1');
    expect(executed.some((q) => q.sql.includes("pcs_token_status = 'BOOKED'") && q.params[2] === 'DPW-555')).toBe(true);
    expect(executed.some((q) => q.sql.includes("SET status = 'CONTAINER_PICKED'"))).toBe(true);
  });

  it('leaves a job that is already moving alone when its token changes', async () => {
    const { db, executed } = mockDb(l2Row({ status: 'EN_ROUTE_TERMINAL', pcs_token_status: 'BOOKED' }));
    const res = await bookDrayageJobToken(db, { tenantId: 'tenant-1', jobId: 'job-l2-1', tokenNumber: 'DPW-556' });
    expect(res.tokenGate).toBeNull();
    expect(executed.some((q) => q.sql.includes("SET status = 'CONTAINER_PICKED'"))).toBe(false);
  });
});
