/**
 * The sample-data cleanup runs on every drayage page load. It must remove the
 * old sample rows and leave a real job alone, even one that shares a sample's
 * code, container number or driver name.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { purgeLegacySampleDrayageRecords, sampleDrayageRecordIds } from '@/lib/logistics/drayage/shared';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const tenant = crypto.randomUUID();
const real = { job: `job-${crypto.randomUUID().slice(0, 12)}`, cnt: `cnt-${crypto.randomUUID().slice(0, 12)}`, alw: `alw-${crypto.randomUUID().slice(0, 12)}`, log: `log-${crypto.randomUUID().slice(0, 12)}`, driver: crypto.randomUUID(), trailer: `tr-${crypto.randomUUID()}` };
const sample = sampleDrayageRecordIds(tenant);
const childL2 = `job-l2-${crypto.randomUUID().slice(0, 10)}`;
const childLog = `log-${crypto.randomUUID().slice(0, 12)}`;
const sampleTrailer = `tr-${crypto.randomUUID()}`;
const TABLES = ['allowances', 'status_logs', 'jobs', 'containers', 'trailers'];

describe.skipIf(!hasDb)('drayage sample cleanup', () => {
  beforeAll(async () => {
    await withPlatformAdmin(prisma, (tx) => tx.tenant.create({ data: { id: tenant, name: `DSC ${tenant}`, code: `DSC${tenant.slice(0, 8)}`, domain: `${tenant}.example.com`, isActive: true } }));
  }, 60_000);

  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      for (const t of TABLES) await tx.$executeRawUnsafe(`DELETE FROM logistics_drayage_${t} WHERE tenant_id = $1`, tenant);
      await tx.$executeRawUnsafe(`DELETE FROM drivers WHERE tenant_id = $1`, tenant);
      await tx.tenant.deleteMany({ where: { id: tenant } });
    });
  });

  it('removes sample rows and keeps real ones that look like them', async () => {
    const left = await withTenantRls(prisma, tenant, async (tx) => {
      const run = (sql: string, ...v: unknown[]) => tx.$executeRawUnsafe(sql, ...v);
      const cnt = (id: string, no: string) => run(`INSERT INTO logistics_drayage_containers (id, tenant_id, container_number, customer_name, terminal_name, warehouse_name) VALUES ($1,$2,$3,'C','T','W')`, id, tenant, no);
      const job = (id: string, code: string, cntId: string, no: string, parent: string | null = null) => run(
        `INSERT INTO logistics_drayage_jobs (id, tenant_id, job_code, container_id, container_number, parent_job_id, assigned_driver_name, customer_name, terminal_name, warehouse_name) VALUES ($1,$2,$3,$4,$5,$6,'Rashid Al-Marri','C','T','W')`, id, tenant, code, cntId, no, parent);
      const log = (id: string, jobId: string, code: string) => run(`INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status) VALUES ($1,$2,$3,$4,'PENDING')`, id, tenant, jobId, code);
      const alw = (id: string, jobId: string, code: string, no: string) => run(
        `INSERT INTO logistics_drayage_allowances (id, tenant_id, job_id, job_code, driver_id, driver_name, container_number, trip_phase, route_summary) VALUES ($1,$2,$3,$4,$5,'Rashid Al-Marri',$6,'L1','A to B')`, id, tenant, jobId, code, real.driver, no);
      const trailer = (id: string, plate: string, no: string) => run(`INSERT INTO logistics_drayage_trailers (id, tenant_id, plate_number, operational_status, linked_container_number) VALUES ($1,$2,$3,'LOADED',$4)`, id, tenant, plate, no);

      await cnt(real.cnt, 'MSCU8492014');
      await job(real.job, 'DRY-L1-1001', real.cnt, 'MSCU8492014');
      await log(real.log, real.job, 'DRY-L1-1001');
      await alw(real.alw, real.job, 'DRY-L1-1001', 'MSCU8492014');
      await trailer(real.trailer, 'REAL-1', 'MSCU8492014');
      await run(`INSERT INTO drivers (id, tenant_id, name, status, updated_at) VALUES ($1,$2,'Rashid Al-Marri','ACTIVE',NOW())`, real.driver, tenant);

      await cnt(sample.containers[0], 'MSCU3918204');
      await job(sample.jobs[0], 'DRY-L1-1002', sample.containers[0], 'MSCU3918204');
      await job(childL2, 'DRY-L2-1002', sample.containers[0], 'MSCU3918204', sample.jobs[0]);
      await log(childLog, childL2, 'DRY-L2-1002');
      await alw(sample.allowances[0], sample.jobs[0], 'DRY-L1-1002', 'MSCU3918204');
      await trailer(sampleTrailer, 'SAMPLE-1', 'MSCU3918204');

      await purgeLegacySampleDrayageRecords(tx as never, tenant);

      const out: Record<string, unknown> = {};
      for (const t of TABLES) out[t] = (await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM logistics_drayage_${t} WHERE tenant_id = $1 ORDER BY id`, tenant)).map((r) => r.id);
      out.drivers = (await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM drivers WHERE tenant_id = $1`, tenant)).map((r) => r.id);
      out.links = Object.fromEntries((await tx.$queryRawUnsafe<Array<{ id: string; n: string | null }>>(`SELECT id, linked_container_number AS n FROM logistics_drayage_trailers WHERE tenant_id = $1`, tenant)).map((r) => [r.id, r.n]));
      return out;
    });
    expect(left).toEqual({
      jobs: [real.job], status_logs: [real.log], allowances: [real.alw], containers: [real.cnt], drivers: [real.driver],
      trailers: [real.trailer, sampleTrailer].sort(),
      links: { [real.trailer]: 'MSCU8492014', [sampleTrailer]: null },
    });
  });
});
