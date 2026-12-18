import { describe, expect, it, vi } from 'vitest';
import { canEditDrayageEtc, extendDrayageJobEtcTime, type DrayageDbClient } from '@/lib/logistics/drayage-domain';
import { describeEtcCountdown } from '@/components/logistics/drayage/ExtendEtcModal';

// Dispatcher: see and extend the offloading ETC

const NOW = new Date('2026-12-10T14:00:00.000Z');
const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-8780',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-8780',
    job_phase: 'L1',
    status: 'TRAILER_DETACHED',
    placement_location: 'RAMP',
    trailer_detached: true,
    l2_activated: false,
    etc_time: at(12 * 60),
    assigned_vehicle_id: 'veh-81959',
    ...overrides,
  };
}

function mockDb(row: Record<string, unknown>, lastDetach = 'TRAILER_DETACHED') {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) return [row] as unknown as T;
      if (sql.includes('FROM logistics_drayage_status_logs')) return [{ status: lastDetach }] as unknown as T;
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

const base = { tenantId: 'tenant-1', jobId: 'job-8780', now: NOW };

describe('Extend ETC', () => {
  it('adds the time to an ETC that is still ahead', async () => {
    const { db } = mockDb(jobRow());
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.etcTime).toBe(at(13 * 60));
    expect(res.previousEtcTime).toBe(at(12 * 60));
  });

  it('extends an expired ETC from now, not from the old time', async () => {
    const { db } = mockDb(jobRow({ etc_time: at(-90) }));
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 30 });
    expect(res.etcTime).toBe(at(30));
  });

  it('sets an exact new time, which must be in the future and within 48 hours', async () => {
    const { db } = mockDb(jobRow());
    const res = await extendDrayageJobEtcTime(db, { ...base, newEtcTime: at(20 * 60) });
    expect(res.etcTime).toBe(at(20 * 60));
    await expect(extendDrayageJobEtcTime(db, { ...base, newEtcTime: at(-5) })).rejects.toThrow(/later than now/);
    await expect(extendDrayageJobEtcTime(db, { ...base, newEtcTime: at(50 * 60) })).rejects.toThrow(/48 hours/);
    await expect(extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 0 })).rejects.toThrow(/1 minute to 24 hours/);
  });

  it('undoes the automatic MT Reassign to Yard when no truck was assigned yet', async () => {
    const { db, executed } = mockDb(
      jobRow({ status: 'MT_Reassign to Yard', etc_time: at(-20), assigned_vehicle_id: null }),
      'REASSIGN_TRAILER_DETACHED',
    );
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60, reason: 'customer short of labour' });
    expect(res.revertedTo).toBe('REASSIGN_TRAILER_DETACHED');
    const upd = executed.find((q) => q.sql.includes('SET etc_time = $3'));
    expect(upd?.params[3]).toBe('REASSIGN_TRAILER_DETACHED');
    const log = executed.find((q) => q.sql.includes("'ETC_EXTENDED'"));
    expect(String(log?.params[4])).toMatch(/Reason: customer short of labour/);
  });

  it('undoes a Reassign to Yard that still has the job\'s own truck on it (set by hand, e.g. DRY-L1-6222)', async () => {
    const { db, executed } = mockDb(jobRow({ status: 'MT_Reassign to Yard', etc_time: at(-20), assigned_vehicle_id: 'veh-2' }));
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('TRAILER_DETACHED');
    expect(res.releasedShunt).toBeNull();
    const upd = executed.find((q) => q.sql.includes('SET etc_time = $3'));
    expect(upd?.params[3]).toBe('TRAILER_DETACHED');
    // truck kept: no replacement and no clearing
    expect(upd?.params.slice(4)).toEqual([null, null, null, null, false]);
  });

  it('releases a shunt truck assigned for the Reassign to Yard and goes back to the ramp', async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const row = jobRow({
      status: 'RE-ASSIGNED',
      etc_time: at(-20),
      assigned_vehicle_id: 'veh-shunt',
      assigned_vehicle_plate: '55120',
      assigned_driver_name: 'Imran',
    });
    const db: DrayageDbClient = {
      $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
        executed.push({ sql, params });
        return 1;
      }),
      $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
        if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) return [row] as unknown as T;
        if (sql.includes('FROM logistics_drayage_status_logs'))
          return [{ status: 'MT_Reassign to Yard', notes: null }, { status: 'TRAILER_DETACHED', notes: null }] as unknown as T;
        return [] as unknown as T;
      }) as DrayageDbClient['$queryRawUnsafe'],
    };
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('TRAILER_DETACHED');
    expect(res.releasedShunt).toEqual({ plate: '55120', driverName: 'Imran' });
    const upd = executed.find((q) => q.sql.includes('SET etc_time = $3'));
    expect(upd?.params.slice(3)).toEqual(['TRAILER_DETACHED', null, null, null, null, true]);
    expect(String(executed.find((q) => q.sql.includes("'ETC_EXTENDED'"))?.params[4])).toMatch(/Shunt truck 55120 \/ Imran released/);
  });

  it('leaves a truck pre-assigned at the ramp alone when there was no Reassign to Yard', async () => {
    const { db, executed } = mockDb(jobRow({ status: 'RE-ASSIGNED', assigned_vehicle_id: 'veh-3' }));
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBeNull();
    expect(res.releasedShunt).toBeNull();
    expect(executed.find((q) => q.sql.includes('SET etc_time = $3'))?.params[8]).toBe(false);
  });

  it('refuses jobs that have left the customer', async () => {
    const { db } = mockDb(jobRow({ status: 'COMPLETED' }));
    await expect(extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 30 })).rejects.toThrow(/still at the customer/);
    expect(canEditDrayageEtc({ jobPhase: 'L2', status: 'CONTAINER_PICKED', etcTime: at(10) })).toBe(false);
    expect(canEditDrayageEtc({ jobPhase: 'L1', status: 'PLACED_AT_RAMP', etcTime: null })).toBe(true);
    expect(canEditDrayageEtc({ jobPhase: 'L1', status: 'EN_ROUTE_WAREHOUSE', etcTime: null })).toBe(false);
  });

  it('describes the countdown for the dispatcher', () => {
    expect(describeEtcCountdown(at(11 * 60 + 54), NOW.getTime()).text).toBe('in 11h 54m');
    expect(describeEtcCountdown(at(-40), NOW.getTime()).text).toBe('expired 40m ago');
  });
});
