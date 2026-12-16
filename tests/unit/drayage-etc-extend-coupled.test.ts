import { describe, expect, it, vi } from 'vitest';
import {
  extendDrayageJobEtcTime,
  formatFreedEtcTruckNote,
  parseFreedEtcTruck,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

// Extending the ETC on a coupled ramp job the ETC worker moved to MT Reassign to Yard (e.g. DRY-L1-8987)

const NOW = new Date('2026-12-14T13:00:00.000Z');
const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

const freedNote = `Auto-Trigger: First ETC Alert (EXPIRED) - Transitioned to MT_Reassign to Yard · ${formatFreedEtcTruckNote({
  vehicleId: 'veh-19412',
  vehiclePlate: '19412',
  driverId: 'drv-7',
  driverName: 'Suresh',
})}`;

function setup(opts: {
  row?: Record<string, unknown>;
  logs?: Array<{ status: string; notes: string | null }>;
  busy?: boolean;
}) {
  const row = {
    id: 'job-8987',
    tenant_id: 'tenant-1',
    job_code: 'DRY-L1-8987',
    job_phase: 'L1',
    status: 'MT_Reassign to Yard',
    placement_location: 'RAMP',
    trailer_detached: false,
    l2_activated: false,
    etc_time: at(-75),
    assigned_vehicle_id: null,
    ...opts.row,
  };
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) return [row] as unknown as T;
      if (sql.includes('FROM logistics_drayage_status_logs')) return (opts.logs ?? []) as unknown as T;
      if (sql.includes('assigned_vehicle_id = $3')) return (opts.busy ? [{ job_code: 'DRY-L1-1111' }] : []) as unknown as T;
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  const update = () => executed.find((q) => q.sql.includes('SET etc_time = $3'));
  const log = () => executed.find((q) => q.sql.includes("'ETC_EXTENDED'"));
  return { db, update, log };
}

const base = { tenantId: 'tenant-1', jobId: 'job-8987', now: NOW };

describe('Extend ETC on a coupled ramp job moved to Reassign to Yard', () => {
  it('goes back to Placed @ Ramp with the truck the worker freed', async () => {
    const { db, update, log } = setup({
      logs: [
        { status: 'MT_Reassign to Yard', notes: freedNote },
        { status: 'PLACED_AT_RAMP', notes: null },
      ],
    });
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 120, reason: 'not offloaded' });
    expect(res.revertedTo).toBe('PLACED_AT_RAMP');
    expect(res.restoredTruck).toEqual({ vehicleId: 'veh-19412', vehiclePlate: '19412', driverId: 'drv-7', driverName: 'Suresh' });
    expect(update()?.params.slice(3)).toEqual(['PLACED_AT_RAMP', 'veh-19412', '19412', 'drv-7', 'Suresh', false]);
    expect(String(log()?.params[4])).toMatch(/back to PLACED AT RAMP at the ramp · Truck 19412 \/ Suresh put back/);
  });

  it('goes back to Reassign Placed @ Ramp when that was the last placement', async () => {
    const { db } = setup({
      logs: [
        { status: 'MT_Reassign to Yard', notes: freedNote },
        { status: 'REASSIGN_PLACED_AT_RAMP', notes: null },
      ],
    });
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('REASSIGN_PLACED_AT_RAMP');
  });

  it('does not take a truck that is now on another job', async () => {
    const { db, update } = setup({
      logs: [
        { status: 'MT_Reassign to Yard', notes: freedNote },
        { status: 'PLACED_AT_RAMP', notes: null },
      ],
      busy: true,
    });
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('PLACED_AT_RAMP');
    expect(res.restoredTruck).toBeNull();
    expect(update()?.params.slice(4)).toEqual([null, null, null, null, false]);
  });

  it('still reverts when the worker did not record the truck (older jobs)', async () => {
    const { db } = setup({
      logs: [
        { status: 'MT_Reassign to Yard', notes: 'Auto-Trigger: First' },
        { status: 'PLACED_AT_RAMP', notes: null },
      ],
    });
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('PLACED_AT_RAMP');
    expect(res.restoredTruck).toBeNull();
  });

  it('goes back to Placed @ Ramp and keeps the job\'s own truck when it is still on the job', async () => {
    const { db, update } = setup({
      row: { assigned_vehicle_id: 'veh-2' },
      logs: [
        { status: 'MT_Reassign to Yard', notes: freedNote },
        { status: 'PLACED_AT_RAMP', notes: null },
      ],
    });
    const res = await extendDrayageJobEtcTime(db, { ...base, minutesToAdd: 60 });
    expect(res.revertedTo).toBe('PLACED_AT_RAMP');
    expect(res.restoredTruck).toBeNull();
    expect(update()?.params.slice(3)).toEqual(['PLACED_AT_RAMP', null, null, null, null, false]);
  });

  it('round-trips the freed-truck note', () => {
    expect(parseFreedEtcTruck(freedNote)).toEqual({ vehicleId: 'veh-19412', vehiclePlate: '19412', driverId: 'drv-7', driverName: 'Suresh' });
    expect(formatFreedEtcTruckNote({ vehicleId: null })).toBe('');
    expect(parseFreedEtcTruck('Auto-Trigger: First')).toBeNull();
  });
});
