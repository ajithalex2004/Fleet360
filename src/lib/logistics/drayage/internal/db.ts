/**
 * Port & Drayage — Internal (not re-exported by the barrel): DB helpers shared across drayage modules.
 * Only for other ./drayage modules; callers import from @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient } from '../types';
import { DRAYAGE_UNLOAD_LOAD_COMPLETE } from '../types';
import { computeHaversineKm } from '../locations';
import { estimateMergeDropAt, evaluateNextL1Row } from '../merge-chain-rules';

export async function logDrayageStatus(
  db: DrayageDbClient,
  args: { tenantId: string; jobId: string; jobCode: string; status: string; notes: string; actor: string },
) {
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    args.jobCode,
    args.status,
    args.notes,
    args.actor,
  );
}

/** Clears a job's planned next L1 and the reservation on that L1. No-op when nothing is planned. */
export async function releasePlannedNextJob(
  db: DrayageDbClient,
  args: { tenantId: string; sourceJob: Record<string, unknown>; reason: string; actor: string; started?: boolean },
) {
  const nextId = args.sourceJob.planned_next_l1_id ? String(args.sourceJob.planned_next_l1_id) : '';
  if (!nextId) return;
  const sourceId = String(args.sourceJob.id);
  const nextRows = await db
    .$queryRawUnsafe<Array<{ job_code: string }>>(
      `SELECT job_code FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      nextId,
      args.tenantId,
    )
    .catch(() => []);
  const nextCode = String(nextRows[0]?.job_code || nextId);
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET reserved_for_job_id = NULL, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND reserved_for_job_id = $3`,
    nextId,
    args.tenantId,
    sourceId,
  );
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET planned_next_l1_id = NULL, planned_next_set_at = NULL, planned_next_set_by = NULL, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    sourceId,
    args.tenantId,
  );
  const status = args.started ? 'NEXT_JOB_STARTED' : 'NEXT_JOB_RELEASED';
  const notes = args.started ? args.reason : `Planned next job ${nextCode} released: ${args.reason}`;
  for (const [jobId, jobCode] of [
    [sourceId, String(args.sourceJob.job_code || '')],
    [nextId, nextCode],
  ] as Array<[string, string]>) {
    await logDrayageStatus(db, { tenantId: args.tenantId, jobId, jobCode, status, notes, actor: args.actor });
  }
}

/** Planned-next-job context: return terminal, chassis and the expected drop time (after the ETC if later). */
export async function loadPlanContext(db: DrayageDbClient, tenantId: string, sourceJobId: string, now: Date) {
  const ctx = await loadMergeContext(db, tenantId, sourceJobId);
  // Unloading / loading already complete: the truck leaves now, whatever the ETC said
  const doneAtCustomer = String(ctx.l1.status || '').toUpperCase() === DRAYAGE_UNLOAD_LOAD_COMPLETE;
  const etcMs = !doneAtCustomer && ctx.l1.etc_time ? new Date(String(ctx.l1.etc_time)).getTime() : NaN;
  const leaveAt = Number.isFinite(etcMs) && etcMs > now.getTime() ? new Date(etcMs) : now;
  const expectedDrop = estimateMergeDropAt(ctx.distanceKm, leaveAt);
  return { ...ctx, expectedDrop };
}

/**
 * Re-check the planned next L1 when the driver taps Return to Port: still pending, unassigned and unlinked at
 * the return terminal, reserved for this job, DO not expired and the chassis fits. Timing warnings don't block
 * (they were accepted when the plan was made).
 */
export async function recheckPlannedNextL1(
  db: DrayageDbClient,
  args: { tenantId: string; sourceJob: Record<string, unknown>; now?: Date },
): Promise<{ ok: true; nextL1JobId: string } | { ok: false; reason: string }> {
  const nextId = String(args.sourceJob.planned_next_l1_id || '');
  const sourceId = String(args.sourceJob.id);
  const now = args.now ?? new Date();
  const ctx = await loadPlanContext(db, args.tenantId, sourceId, now);
  const rows = await queryPendingL1sAtTerminal(
    db,
    args.tenantId,
    sourceId,
    ctx.returnTerminalId,
    ctx.returnTerminalName,
    sourceId,
  );
  const row = rows.find((r) => String(r.id) === nextId);
  if (!row) {
    return {
      ok: false,
      reason: `it is no longer a pending, unassigned L1 at ${ctx.returnTerminalName} (assigned, linked, cancelled or moved)`,
    };
  }
  const lineCode = String(args.sourceJob.container_number || '').slice(0, 4).toUpperCase();
  const c = evaluateNextL1Row(row, {
    trailerType: ctx.trailerType,
    expectedDrop: estimateMergeDropAt(ctx.distanceKm, now),
    now,
    lineCode,
  });
  if (c.blockers.length > 0) return { ok: false, reason: c.blockers.join('; ') };
  return { ok: true, nextL1JobId: nextId };
}

/**
 * Best L1 to auto-chain after a coupled job returns to the port: pending, unassigned, unlinked and unreserved at
 * the return terminal, with no blockers AND no timing warnings (nobody is on duty to accept a risk).
 */
export async function pickAutoChainNextL1(
  db: DrayageDbClient,
  args: { tenantId: string; sourceJob: Record<string, unknown>; now?: Date },
): Promise<{ ok: true; nextL1JobId: string; nextL1JobCode: string } | { ok: false; reason: string }> {
  const now = args.now ?? new Date();
  const sourceId = String(args.sourceJob.id);
  const ctx = await loadPlanContext(db, args.tenantId, sourceId, now);
  const rows = await queryPendingL1sAtTerminal(db, args.tenantId, sourceId, ctx.returnTerminalId, ctx.returnTerminalName);
  const lineCode = String(args.sourceJob.container_number || '').slice(0, 4).toUpperCase();
  const expectedDrop = estimateMergeDropAt(ctx.distanceKm, now);
  const clean = rows
    .map((r) => evaluateNextL1Row(r, { trailerType: ctx.trailerType, expectedDrop, now, lineCode }))
    .filter((c) => c.blockers.length === 0 && c.warnings.length === 0)
    .sort((a, b) => b.score - a.score);
  if (clean.length === 0) {
    return {
      ok: false,
      reason:
        rows.length === 0
          ? `no pending L1 is waiting at ${ctx.returnTerminalName}`
          : `no pending L1 at ${ctx.returnTerminalName} fits without a blocker or timing risk`,
    };
  }
  return { ok: true, nextL1JobId: clean[0].jobId, nextL1JobCode: clean[0].jobCode };
}

/**
 * Accept a chained next L1 on the driver's behalf, so the driver's next step is Reached @ Terminal - Awaiting
 * Container. Only call this once the L2 it is chained behind is done: until then the truck is still on the L2,
 * and an ACCEPTED L1 reads "Accepted & Moving to Container Location" in Job Assignment.
 */
export async function preAcceptChainedL1(
  db: DrayageDbClient,
  args: { tenantId: string; jobId: string; jobCode: string; reason: string },
) {
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'ACCEPTED', updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND status = 'ASSIGNED'`,
    args.jobId,
    args.tenantId,
  );
  await logDrayageStatus(db, {
    tenantId: args.tenantId,
    jobId: args.jobId,
    jobCode: args.jobCode,
    status: 'ACCEPTED',
    notes: `Pre-accepted: ${args.reason}`,
    actor: 'System (chained next job)',
  });
}

/**
 * An L2 is done (empty dropped at the port): the L1 chained behind it on the same truck (Port Terminal Reload,
 * linked both ways by street_turn_job_id) moves from ASSIGNED to ACCEPTED. No-op when nothing is chained, the
 * link is one-sided, or the L1 has already moved on (e.g. undone back to PENDING).
 */
export async function acceptChainedL1AfterL2(
  db: DrayageDbClient,
  args: { tenantId: string; l2Job: Record<string, unknown> },
): Promise<{ accepted: true; jobId: string; jobCode: string } | { accepted: false }> {
  const l2Id = String(args.l2Job.id || '');
  const l1Id = args.l2Job.street_turn_job_id ? String(args.l2Job.street_turn_job_id) : '';
  if (!l2Id || !l1Id) return { accepted: false };
  const rows = await db.$queryRawUnsafe<Array<{ id: string; job_code: string }>>(
    `SELECT id, job_code
       FROM logistics_drayage_jobs
      WHERE id = $1
        AND tenant_id = $2
        AND street_turn_job_id = $3
        AND UPPER(COALESCE(status, '')) = 'ASSIGNED'
        AND UPPER(COALESCE(job_phase, 'L1')) <> 'L2'
        AND COALESCE(job_code, '') NOT LIKE 'DRY-L2%'
      LIMIT 1`,
    l1Id,
    args.tenantId,
    l2Id,
  );
  const l1 = rows[0];
  if (!l1) return { accepted: false };
  const l2Code = String(args.l2Job.job_code || 'the L2');
  const plate = args.l2Job.assigned_vehicle_plate ? String(args.l2Job.assigned_vehicle_plate) : 'the same truck';
  await preAcceptChainedL1(db, {
    tenantId: args.tenantId,
    jobId: String(l1.id),
    jobCode: String(l1.job_code),
    reason: `${l2Code} completed on ${plate}; chained next job`,
  });
  return { accepted: true, jobId: String(l1.id), jobCode: String(l1.job_code) };
}

/** Pending, unassigned, unlinked L1s collected at a terminal (by id, or by name when the id is unknown). */
export async function queryPendingL1sAtTerminal(
  db: DrayageDbClient,
  tenantId: string,
  excludeJobId: string,
  terminalId: string | null,
  terminalName: string,
  /** Also return L1s reserved as the planned next job of this job (all other reserved L1s are hidden). */
  reservedForJobId?: string | null,
) {
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs
      WHERE tenant_id = $1
        AND id <> $2
        AND job_phase = 'L1'
        AND status = 'PENDING'
        AND assigned_vehicle_id IS NULL
        AND street_turn_job_id IS NULL
        AND bogie_job_id IS NULL
        AND COALESCE(l2_activated, FALSE) = FALSE
        AND (($3::text IS NOT NULL AND terminal_id = $3::text) OR LOWER(TRIM(terminal_name)) = LOWER($4))
      ORDER BY created_at ASC
      LIMIT 100`,
    tenantId,
    excludeJobId,
    terminalId,
    terminalName,
  );
  // SELECT * so this works before the planned-next-job migration (reserved_for_job_id simply absent)
  return rows.filter((r) => !r.reserved_for_job_id || String(r.reserved_for_job_id) === String(reservedForJobId || ''));
}

export async function loadMergeContext(db: DrayageDbClient, tenantId: string, l1JobId: string, trailerId?: string | null) {
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    l1JobId,
    tenantId,
  );
  const l1 = rows[0];
  if (!l1) throw new Error('Job not found');
  const returnTerminalName = String(l1.return_terminal_name || l1.terminal_name || '').trim();
  const returnTerminalId = l1.return_terminal_id
    ? String(l1.return_terminal_id)
    : l1.terminal_id
      ? String(l1.terminal_id)
      : null;

  const termRows = await db
    .$queryRawUnsafe<Array<{ lat: number | null; lng: number | null }>>(
      `SELECT lat, lng FROM logistics_drayage_terminals
        WHERE tenant_id = $1 AND (($2::text IS NOT NULL AND id = $2::text) OR LOWER(TRIM(name)) = LOWER($3))
        LIMIT 1`,
      tenantId,
      returnTerminalId,
      returnTerminalName,
    )
    .catch(() => []);
  const rampLat = l1.current_lat != null ? Number(l1.current_lat) : NaN;
  const rampLng = l1.current_lng != null ? Number(l1.current_lng) : NaN;
  const tLat = termRows[0]?.lat != null ? Number(termRows[0].lat) : NaN;
  const tLng = termRows[0]?.lng != null ? Number(termRows[0].lng) : NaN;
  const distanceKm = [rampLat, rampLng, tLat, tLng].every((n) => Number.isFinite(n))
    ? computeHaversineKm(rampLat, rampLng, tLat, tLng) * 1.25
    : 25; // road-distance fallback inside the Jebel Ali / JAFZA corridor

  const effectiveTrailerId = trailerId || (l1.assigned_trailer_id ? String(l1.assigned_trailer_id) : null);
  let trailerType: string | null = null;
  if (effectiveTrailerId) {
    const trRows = await db
      .$queryRawUnsafe<Array<{ trailer_type: string | null }>>(
        `SELECT trailer_type FROM logistics_drayage_trailers WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        effectiveTrailerId,
        tenantId,
      )
      .catch(() => []);
    trailerType = trRows[0]?.trailer_type ?? null;
  }
  return { l1, returnTerminalName, returnTerminalId, distanceKm, trailerType };
}
