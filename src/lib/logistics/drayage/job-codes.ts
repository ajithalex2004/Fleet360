/**
 * Port & Drayage — Job codes: allocating unused ones, and what counts as a duplicate row.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient, DrayageJob } from './types';
import {
  DRAYAGE_CNT_SEQUENCE_BASE,
  DRAYAGE_JOB_DOC_TYPE,
  drayageJobCodePrefix,
  drayageJobCodeYear,
  formatCntJobCode,
  usesCntJobCode,
} from './job-code';

/** DRY-L1-1001 … 1006 were sample jobs. New jobs skip those numbers so nobody mistakes them for samples. */
const SAMPLE_CODE_NUMBERS = new Set([1001, 1002, 1003, 1004, 1005, 1006]);
const TRIES_PER_LENGTH = 25;

/**
 * Unused `DRY-L1-…` codes for new jobs of a tenant. A number counts as used when any job has it, L1 or L2:
 * the L2 takes its L1's number. Four digits, growing when they run out.
 * Takes a transaction lock per tenant, so two batches created at once can't pick the same code.
 */
export async function allocateDrayageL1Codes(
  db: DrayageDbClient,
  tenantId: string,
  count: number,
): Promise<string[]> {
  if (count <= 0) return [];
  await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `drayage-job-codes:${tenantId}`);
  const rows = await db.$queryRawUnsafe<Array<{ job_code: string | null }>>(
    `SELECT job_code FROM logistics_drayage_jobs WHERE tenant_id = $1 AND UPPER(job_code) LIKE 'DRY-L%'`,
    tenantId,
  );
  const used = new Set<number>(SAMPLE_CODE_NUMBERS);
  for (const r of rows) {
    const n = /^DRY-L[12]-(\d+)$/i.exec(String(r.job_code ?? '').trim());
    if (n) used.add(Number(n[1]));
  }

  const codes: string[] = [];
  let digits = 4;
  let tries = 0;
  while (codes.length < count) {
    const n = crypto.randomInt(10 ** (digits - 1), 10 ** digits);
    if (!used.has(n)) {
      used.add(n);
      codes.push(`DRY-L1-${n}`);
      tries = 0;
    } else if (++tries >= TRIES_PER_LENGTH) {
      digits += 1;
      tries = 0;
    }
  }
  return codes;
}

/**
 * `CNT-…` codes for new jobs of a tenant. One counter per tenant and year, whoever the customer is.
 * Reserves all the numbers in one atomic upsert, so batches created at once can't get the same one. Run it in
 * the transaction that inserts the jobs: if that fails, the numbers are given back.
 */
export async function allocateDrayageCntCodes(
  db: DrayageDbClient,
  args: { tenantId: string; customerId?: string | null; customerName: string; count: number; createdAt: Date },
): Promise<string[]> {
  if (args.count <= 0) return [];
  // A job's customer_id is a Customer Master id (customers), not a logistics_drayage_clients one
  const customers = args.customerId
    ? await db.$queryRawUnsafe<Array<{ account_code: string | null }>>(
        `SELECT account_code FROM customers WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        args.customerId,
        args.tenantId,
      )
    : [];
  const prefix = drayageJobCodePrefix(customers[0]?.account_code, args.customerName);
  const year = drayageJobCodeYear(args.createdAt);
  const rows = await db.$queryRawUnsafe<Array<{ current_val: bigint | number | string }>>(
    `INSERT INTO logistics_document_sequences (tenant_id, doc_type, year_key, current_val, updated_at)
     VALUES ($1, $2, $3, $4::bigint + $5::bigint, NOW())
     ON CONFLICT (tenant_id, doc_type, year_key)
     DO UPDATE SET current_val = logistics_document_sequences.current_val + $5::bigint, updated_at = NOW()
     RETURNING current_val`,
    args.tenantId,
    DRAYAGE_JOB_DOC_TYPE,
    year,
    DRAYAGE_CNT_SEQUENCE_BASE,
    args.count,
  );
  const last = Number(rows[0]?.current_val);
  if (!Number.isSafeInteger(last)) throw new Error('Could not reserve a drayage job reference number');
  return Array.from({ length: args.count }, (_, i) => formatCntJobCode(prefix, year, last - args.count + 1 + i));
}

/** Codes for new L1 jobs, in the format in force when they are created. */
export function allocateDrayageJobCodes(
  db: DrayageDbClient,
  args: { tenantId: string; customerId?: string | null; customerName: string; count: number; createdAt?: Date },
): Promise<string[]> {
  const createdAt = args.createdAt ?? new Date();
  return usesCntJobCode(createdAt)
    ? allocateDrayageCntCodes(db, { ...args, createdAt })
    : allocateDrayageL1Codes(db, args.tenantId, args.count);
}

/**
 * Splits off rows created twice by a race: two L2s of the same L1. Sharing a code is not enough, because
 * codes used to be random and two different jobs could get the same one; those are both kept.
 * Only an L2 nobody has been sent on is removed; the row that is furthest along always stays.
 */
export function splitDuplicateDrayageL2s(
  jobs: DrayageJob[],
  progress: (job: DrayageJob) => number,
): { jobs: DrayageJob[]; duplicateIds: string[] } {
  const bestByParent = new Map<string, DrayageJob>();
  const keyOf = (j: DrayageJob) =>
    j.jobPhase === 'L2' && j.parentJobId ? `${j.parentJobId}:${j.jobCode.trim().toUpperCase()}` : null;
  for (const job of jobs) {
    const key = keyOf(job);
    if (!key) continue;
    const best = bestByParent.get(key);
    if (!best || progress(job) > progress(best)) bestByParent.set(key, job);
  }
  const isUntouched = (j: DrayageJob) =>
    j.status.toUpperCase() === 'PENDING' && !j.assignedDriverId && !j.assignedVehicleId;
  const duplicateIds = new Set(
    jobs
      .filter((j) => {
        const key = keyOf(j);
        return key !== null && bestByParent.get(key) !== j && isUntouched(j);
      })
      .map((j) => j.id),
  );
  return { jobs: jobs.filter((j) => !duplicateIds.has(j.id)), duplicateIds: [...duplicateIds] };
}
