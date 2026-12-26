/**
 * Port & Drayage — Small shared helpers used across the drayage areas (schema no-op, status log, dispatch chat, shipping line).
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient } from './types';

/**
 * The drayage tables are created by prisma/migrations/20261103090000_logistics_drayage_tables.
 * This used to run CREATE/ALTER TABLE at runtime (blocked by the runtime-DDL
 * guard), which in production failed silently: the app role has no DDL rights.
 * Kept as a no-op so existing callers need no change.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function ensureDrayageSchema(_db: DrayageDbClient): Promise<void> {}


export function detectShippingLine(containerNumber?: string | null, explicitLine?: string | null): string {
  if (explicitLine && explicitLine.trim()) return explicitLine.trim().toUpperCase();
  if (!containerNumber) return 'CARRIER_DEFAULT';
  const prefix = containerNumber.trim().toUpperCase().slice(0, 4);
  if (prefix.startsWith('MSC') || prefix.startsWith('MED')) return 'MSC';
  if (prefix.startsWith('MAE') || prefix.startsWith('MSK')) return 'MAERSK';
  if (prefix.startsWith('HLC') || prefix.startsWith('HLX')) return 'HAPAG-LLOYD';
  if (prefix.startsWith('CMA')) return 'CMA CGM';
  if (prefix.startsWith('ONE')) return 'ONE';
  if (prefix.startsWith('COS')) return 'COSCO';
  if (prefix.startsWith('EGL') || prefix.startsWith('EMC')) return 'EVERGREEN';
  return prefix || 'GENERIC_LINE';
}

export function getWarehouseZoneName(name?: string | null): string {
  const lower = (name || '').toLowerCase();
  if (lower.includes('jafza south') || lower.includes('south')) return 'JAFZA South';
  if (lower.includes('jafza') || lower.includes('jebel ali free zone')) return 'JAFZA North';
  if (lower.includes('nip') || lower.includes('national industries')) return 'National Industries Park (NIP)';
  if (lower.includes('dubai south') || lower.includes('dwc')) return 'Dubai South (DWC)';
  if (lower.includes('al quoz')) return 'Al Quoz Industrial';
  if (lower.includes('kizad') || lower.includes('kezad') || lower.includes('khalifa')) return 'KEZAD Industrial';
  return 'Dubai Logistics Corridor';
}

/** Containers the sample jobs used. Real boxes can have these numbers too, so never delete a record by number. */
const SAMPLE_CONTAINER_NUMBERS = [
  'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
  'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283',
];

/** The fixed ids the old sample seed gave its rows. Records made in the app have random ids. */
export function sampleDrayageRecordIds(tenantId: string) {
  const ids = (...names: string[]) => names.map((name) => `${name}-${tenantId.slice(0, 8)}`);
  return {
    jobs: ids('job-1', 'job-2', 'job-3', 'job-4', 'job-5', 'job-6', 'job-l2-1001', 'job-exp-1001'),
    allowances: ids('alw-1', 'alw-2'),
    statusLogs: ids('log-1', 'log-2', 'log-3', 'log-4', 'log-5', 'log-6'),
    messages: ids('msg-1', 'msg-2', 'msg-3'),
    containers: ids('cnt-1', 'cnt-2', 'cnt-3', 'cnt-4'),
  };
}

/**
 * Removes the sample jobs older versions created, and what belongs to them. Matches only by the sample ids
 * (and L2s created from a sample L1): a job code, container number or driver name can belong to a real job.
 */
export async function purgeLegacySampleDrayageRecords(db: DrayageDbClient, tenantId: string) {
  const sample = sampleDrayageRecordIds(tenantId);
  const sampleJobs = `SELECT id FROM logistics_drayage_jobs
             WHERE tenant_id = $1 AND (id = ANY($2::text[]) OR parent_job_id = ANY($2::text[]))`;

  // What belongs to the jobs goes first, while the L2s can still be found through their L1
  for (const [table, ownIds] of [
    ['logistics_drayage_allowances', sample.allowances],
    ['logistics_drayage_status_logs', sample.statusLogs],
    ['logistics_drayage_messages', sample.messages],
  ] as const) {
    await db.$executeRawUnsafe(
      `DELETE FROM ${table}
        WHERE tenant_id = $1
          AND (id = ANY($3::text[]) OR job_id = ANY($2::text[]) OR job_id IN (${sampleJobs}))`,
      tenantId,
      sample.jobs,
      ownIds,
    ).catch(() => {});
  }

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_jobs
      WHERE tenant_id = $1 AND (id = ANY($2::text[]) OR parent_job_id = ANY($2::text[]))`,
    tenantId,
    sample.jobs,
  ).catch(() => {});

  // A real job for the same container number reuses the sample container's row: keep it then
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_containers c
      WHERE c.tenant_id = $1
        AND c.id = ANY($2::text[])
        AND NOT EXISTS (
          SELECT 1 FROM logistics_drayage_jobs j
           WHERE j.tenant_id = c.tenant_id
             AND (j.container_id = c.id OR j.container_number = c.container_number)
        )`,
    tenantId,
    sample.containers,
  ).catch(() => {});

  // Free trailers still linked to a sample container that no longer exists
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_trailers t
        SET master_status = 'AVAILABLE',
            operational_status = 'EMPTY',
            linked_container_number = NULL,
            updated_at = NOW()
      WHERE t.tenant_id = $1
        AND t.linked_container_number = ANY($2::text[])
        AND NOT EXISTS (
          SELECT 1 FROM logistics_drayage_containers c
           WHERE c.tenant_id = t.tenant_id AND c.container_number = t.linked_container_number
        )
        AND NOT EXISTS (
          SELECT 1 FROM logistics_drayage_jobs j
           WHERE j.tenant_id = t.tenant_id AND j.container_number = t.linked_container_number
        )`,
    tenantId,
    SAMPLE_CONTAINER_NUMBERS,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM drivers
      WHERE tenant_id = $1
        AND (id LIKE 'drv-salim-%' OR id LIKE 'drv-rashid-%' OR id LIKE 'drv-tariq-%' OR id LIKE 'drv-imran-%')`,
    tenantId,
  ).catch(() => {});
}

export async function recordDrayageStatusLog(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    jobCode: string;
    status: string;
    notes: string;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);
  const id = `log-${crypto.randomUUID().slice(0, 12)}`;
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    id,
    args.tenantId,
    args.jobId,
    args.jobCode,
    args.status,
    args.notes,
    args.actor ?? 'Dispatch Console',
  );
  return { ok: true, id };
}

export async function sendDispatchChatMessage(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    senderRole: 'DISPATCHER' | 'DRIVER';
    senderName: string;
    message: string;
    isUrgent?: boolean;
    isBroadcast?: boolean;
  },
) {
  await ensureDrayageSchema(db);
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_messages WHERE tenant_id = $1 AND created_at < NOW() - INTERVAL '12 hours'`,
    args.tenantId,
  ).catch(() => {});
  const isBroadcast = Boolean(args.isBroadcast || args.jobId === 'BROADCAST');
  let jobCode = 'BROADCAST';
  if (!isBroadcast) {
    const jobRows = await db.$queryRawUnsafe<Array<{ job_code: string }>>(
      `SELECT job_code FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      args.jobId,
      args.tenantId,
    );
    jobCode = jobRows[0]?.job_code ? String(jobRows[0].job_code) : 'DRY-JOB';
  }
  const id = `msg-${crypto.randomUUID().slice(0, 12)}`;

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_messages (
      id, tenant_id, job_id, job_code, sender_role, sender_name, message, is_urgent
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    id,
    args.tenantId,
    isBroadcast ? 'BROADCAST' : args.jobId,
    jobCode,
    args.senderRole,
    args.senderName,
    args.message,
    Boolean(args.isUrgent),
  );

  return { ok: true, id, isBroadcast };
}
