/**
 * Port & Drayage — Job codes: allocating unused ones, and what counts as a duplicate row.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient, DrayageJob } from './types';

/** DRY-L1-1001 … 1006 were sample jobs; purgeLegacySampleDrayageRecords deletes any row with those codes. */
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
