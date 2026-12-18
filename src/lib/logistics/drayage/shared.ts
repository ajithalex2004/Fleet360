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

export async function purgeLegacySampleDrayageRecords(db: DrayageDbClient, tenantId: string) {
  // Purge sample allowances, including Rashid Al-Marri / Salim Al Harthi / Biju Trexla sample rows and any allowance whose job or driver was deleted
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_allowances
      WHERE tenant_id = $1
        AND (
          id LIKE 'alw-1-%'
          OR id LIKE 'alw-2-%'
          OR driver_name ILIKE '%Rashid Al-Marri%'
          OR driver_name ILIKE '%Salim Al Harthi%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  // Purge sample jobs and any L2 child jobs generated from them
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_jobs
      WHERE tenant_id = $1
        AND (
          id LIKE 'job-1-%' OR id LIKE 'job-2-%' OR id LIKE 'job-3-%'
          OR id LIKE 'job-4-%' OR id LIKE 'job-5-%' OR id LIKE 'job-6-%'
          OR id LIKE 'job-l2-1001-%' OR id LIKE 'job-exp-1001-%'
          OR assigned_driver_name ILIKE '%Rashid Al-Marri%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  // Purge sample containers from Container Master
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_containers
      WHERE tenant_id = $1
        AND (
          id LIKE 'cnt-1-%' OR id LIKE 'cnt-2-%' OR id LIKE 'cnt-3-%' OR id LIKE 'cnt-4-%'
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  // Purge sample seeded drivers (Rashid Al-Marri, etc.) so removed drivers never reappear
  await db.$executeRawUnsafe(
    `DELETE FROM drivers
      WHERE tenant_id = $1
        AND (
          id LIKE 'drv-salim-%'
          OR id LIKE 'drv-rashid-%'
          OR id LIKE 'drv-tariq-%'
          OR id LIKE 'drv-imran-%'
          OR name ILIKE 'Rashid Al-Marri'
        )`,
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
