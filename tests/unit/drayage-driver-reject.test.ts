import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DRAYAGE_AUTOMATION_CONFIG,
  rejectDrayageJobByDriver,
  type DrayageDbClient,
} from '@/lib/logistics/drayage-domain';

function mockDb(opts: { rejectEnabled?: boolean; status?: string }) {
  const executed: Array<{ sql: string; params: unknown[] }> = [];
  const db: DrayageDbClient = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      executed.push({ sql, params });
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async <T = unknown>(sql: string) => {
      // Stored company settings (saved as JSON in the engine-config log row)
      if (sql.includes('FROM logistics_drayage_status_logs WHERE id = $1')) {
        return (
          opts.rejectEnabled === undefined
            ? []
            : [{ notes: JSON.stringify({ driverJobRejectEnabled: opts.rejectEnabled }), actor: 'admin', created_at: new Date() }]
        ) as unknown as T;
      }
      if (sql.includes('FROM logistics_drayage_jobs WHERE id = $1')) {
        return [
          {
            id: 'job-1',
            tenant_id: 'tenant-1',
            job_code: 'DRY-L1-5001',
            status: opts.status ?? 'ASSIGNED',
            assigned_driver_name: 'Suresh',
          },
        ] as unknown as T;
      }
      return [] as unknown as T;
    }) as DrayageDbClient['$queryRawUnsafe'],
  };
  return { db, executed };
}

describe('Driver Reject', () => {
  it('is off by default', () => {
    expect(DEFAULT_DRAYAGE_AUTOMATION_CONFIG.driverJobRejectEnabled).toBe(false);
  });

  it('is refused when the company has not enabled it (default), and changes nothing', async () => {
    const { db, executed } = mockDb({});
    await expect(rejectDrayageJobByDriver(db, { tenantId: 'tenant-1', jobId: 'job-1' })).rejects.toThrow(
      /turned off for your company/,
    );
    expect(executed.length).toBe(0);
  });

  it('is refused when the company setting is explicitly off', async () => {
    const { db, executed } = mockDb({ rejectEnabled: false });
    await expect(rejectDrayageJobByDriver(db, { tenantId: 'tenant-1', jobId: 'job-1' })).rejects.toThrow(
      /turned off for your company/,
    );
    expect(executed.length).toBe(0);
  });

  it('when enabled, returns a newly assigned job to the queue unassigned and logs the reason', async () => {
    const { db, executed } = mockDb({ rejectEnabled: true });
    const res = await rejectDrayageJobByDriver(db, { tenantId: 'tenant-1', jobId: 'job-1', reason: 'Truck breakdown' });
    expect(res.status).toBe('PENDING');
    const update = executed.find((q) => q.sql.includes("SET status = 'PENDING'"));
    expect(update?.sql).toContain('assigned_vehicle_id = NULL');
    expect(update?.sql).toContain('assigned_driver_id = NULL');
    const log = executed.find((q) => q.sql.includes("'DRIVER_REJECTED'"));
    expect(String(log?.params[4])).toContain('Truck breakdown');
  });

  it('when enabled, still refuses a job the driver has already started', async () => {
    const { db } = mockDb({ rejectEnabled: true, status: 'ACCEPTED' });
    await expect(rejectDrayageJobByDriver(db, { tenantId: 'tenant-1', jobId: 'job-1' })).rejects.toThrow(
      /Only a newly assigned job/,
    );
  });
});
