/**
 * Port & Drayage — Smart optimizers: plan-next, overnight chain, street-turn triangulation, bogie pairing, merge and chain.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient, StreetTurnMatch, DrayageJob, BogiePairCandidate } from './types';
import {
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_RAMP,
  DRAYAGE_NEXT_JOB_AUTO_CHAINED,
  DRAYAGE_TOKEN_MISSING,
  DRAYAGE_L2_STAGE,
} from './types';
import {
  isDrayageL2AwaitingDispatchToken,
  canReturnCoupledJobToPort,
  getDrayageOperationalStageIndex,
  isDrayageJobCoupled,
  resolveCoupledTruck,
} from './status-rules';
import { computeHaversineKm } from './locations';
import { ensureDrayageSchema, getWarehouseZoneName, detectShippingLine } from './shared';
import { getTenantAutomationConfig } from './automation-config';
import { getDrayageWorkspaceData } from './workspace';
import { assignDrayageJob } from './jobs';
import { activateL2EmptyReturnJob } from './l2-automation';
import type { ChainL1Candidate, MergeNextL1Candidate } from './merge-chain-rules';
import {
  evaluateNextL1Row,
  estimateMergeDropAt,
  isMergeableIntoL2,
  isChainableL2,
} from './merge-chain-rules';
import { releaseDrayageAwaitingTokenGate } from './pcs-edi';
import {
  loadPlanContext,
  queryPendingL1sAtTerminal,
  releasePlannedNextJob,
  logDrayageStatus,
  loadMergeContext,
} from './internal/db';

// =============================================================================
// REMAIN COUPLED, PHASE 2: PLANNED NEXT JOB. The evening before, dispatch plans the L1 the truck takes after
// its coupled job returns to the port. The planned L1 is reserved (nobody else can assign it). At Return to
// Port it is re-checked and chained on the same truck; Move to Yard, a detach or a reassign releases it.
// =============================================================================

const PLAN_NEXT_ELIGIBLE_STATUSES = new Set([
  'EN_ROUTE_WAREHOUSE',
  'IN_TRANSIT',
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_RAMP,
]);

/**
 * Can dispatch plan this L1's next job? It must still be on its truck at (or on the way to) the customer
 * with the trailer coupled, so it can still go straight back to the port with Return to Port.
 */
export function canPlanNextJob(job: {
  jobPhase?: string | null;
  status?: string | null;
  assignedVehicleId?: string | null;
  trailerDetached?: boolean | null;
  l2Activated?: boolean | null;
}): boolean {
  if (String(job.jobPhase || '').toUpperCase() !== 'L1' || job.l2Activated) return false;
  if (!job.assignedVehicleId || job.trailerDetached) return false;
  return PLAN_NEXT_ELIGIBLE_STATUSES.has(String(job.status || '').trim().toUpperCase());
}

/** Candidates for the planned next job (with blockers and warnings), plus the current plan if any. */
export async function findPlannedNextL1Candidates(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; now?: Date },
): Promise<{
  jobCode: string;
  terminalName: string;
  expectedDropAt: string;
  currentPlanJobId: string | null;
  candidates: ChainL1Candidate[];
}> {
  await ensureDrayageSchema(db);
  const now = args.now ?? new Date();
  const ctx = await loadPlanContext(db, args.tenantId, args.l1JobId, now);
  const src = ctx.l1;
  const jobCode = String(src.job_code || '');
  if (
    !canPlanNextJob({
      jobPhase: src.job_phase ? String(src.job_phase) : null,
      status: src.status ? String(src.status) : null,
      assignedVehicleId: src.assigned_vehicle_id ? String(src.assigned_vehicle_id) : null,
      trailerDetached: Boolean(src.trailer_detached),
      l2Activated: Boolean(src.l2_activated),
    })
  ) {
    throw new Error(
      `${jobCode} can't have a planned next job: it must be an L1 on its truck at (or on the way to) the customer with the trailer still coupled.`,
    );
  }
  const rows = await queryPendingL1sAtTerminal(
    db,
    args.tenantId,
    args.l1JobId,
    ctx.returnTerminalId,
    ctx.returnTerminalName,
    args.l1JobId,
  );
  const lineCode = String(src.container_number || '').slice(0, 4).toUpperCase();
  const candidates = rows.map((r) =>
    evaluateNextL1Row(r, { trailerType: ctx.trailerType, expectedDrop: ctx.expectedDrop, now, lineCode }),
  );
  candidates.sort((a, b) => {
    const blockedDiff = Number(a.blockers.length > 0) - Number(b.blockers.length > 0);
    if (blockedDiff !== 0) return blockedDiff;
    const warnDiff = Number(a.warnings.length > 0) - Number(b.warnings.length > 0);
    if (warnDiff !== 0) return warnDiff;
    return b.score - a.score;
  });
  return {
    jobCode,
    terminalName: ctx.returnTerminalName,
    expectedDropAt: ctx.expectedDrop.toISOString(),
    currentPlanJobId: src.planned_next_l1_id ? String(src.planned_next_l1_id) : null,
    candidates,
  };
}

/** Plan (or change) the next L1 for this job's truck and reserve it. Timing warnings must be accepted. */
export async function setPlannedNextL1(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; nextL1JobId: string; acceptRisk?: boolean; actor?: string },
) {
  const actor = args.actor || 'Dispatcher';
  const { jobCode, terminalName, candidates, currentPlanJobId } = await findPlannedNextL1Candidates(db, {
    tenantId: args.tenantId,
    l1JobId: args.l1JobId,
  });
  const pick = candidates.find((c) => c.jobId === args.nextL1JobId);
  if (!pick) {
    throw new Error(
      `That L1 can't be planned after ${jobCode}: it must be a pending, unassigned L1 collected at ${terminalName}, not linked or reserved for another job. Refresh and pick again.`,
    );
  }
  if (pick.blockers.length > 0) throw new Error(`${pick.jobCode} can't be planned: ${pick.blockers.join('; ')}`);
  if (pick.warnings.length > 0 && !args.acceptRisk) {
    throw new Error(`${pick.jobCode} has timing risks (${pick.warnings.join('; ')}). Accept the risk or pick another L1.`);
  }

  if (currentPlanJobId && currentPlanJobId !== args.nextL1JobId) {
    const srcRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      args.l1JobId,
      args.tenantId,
    );
    if (srcRows[0]) {
      await releasePlannedNextJob(db, {
        tenantId: args.tenantId,
        sourceJob: srcRows[0],
        reason: `replaced by ${pick.jobCode}`,
        actor,
      });
    }
  }

  const reserved = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `UPDATE logistics_drayage_jobs
        SET reserved_for_job_id = $3, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2
        AND status = 'PENDING' AND assigned_vehicle_id IS NULL
        AND (reserved_for_job_id IS NULL OR reserved_for_job_id = $3)
      RETURNING id`,
    args.nextL1JobId,
    args.tenantId,
    args.l1JobId,
  );
  if (reserved.length === 0) {
    throw new Error(`${pick.jobCode} was just assigned or reserved by someone else. Refresh and pick again.`);
  }
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET planned_next_l1_id = $3, planned_next_set_at = NOW(), planned_next_set_by = $4, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.l1JobId,
    args.tenantId,
    args.nextL1JobId,
    actor,
  );
  const notes =
    `Planned next job after ${jobCode} returns to ${terminalName}: ${pick.jobCode} (${pick.containerNumber}), reserved for this truck` +
    (pick.warnings.length > 0 ? `. Accepted risks: ${pick.warnings.join('; ')}` : '');
  for (const [jobId, code] of [
    [args.l1JobId, jobCode],
    [args.nextL1JobId, pick.jobCode],
  ] as Array<[string, string]>) {
    await logDrayageStatus(db, { tenantId: args.tenantId, jobId, jobCode: code, status: 'NEXT_JOB_PLANNED', notes, actor });
  }
  return { ok: true as const, jobCode, nextL1JobCode: pick.jobCode, terminalName, warnings: pick.warnings };
}

/** Dispatcher removes the plan: the reserved L1 goes back to normal dispatch. */
export async function clearPlannedNextL1(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; actor?: string; reason?: string },
) {
  await ensureDrayageSchema(db);
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l1JobId,
    args.tenantId,
  );
  const src = rows[0];
  if (!src) throw new Error('Drayage job not found');
  if (!src.planned_next_l1_id) return { ok: true as const, cleared: false };
  await releasePlannedNextJob(db, {
    tenantId: args.tenantId,
    sourceJob: src,
    reason: args.reason?.trim() || 'plan cleared by dispatch',
    actor: args.actor || 'Dispatcher',
  });
  return { ok: true as const, cleared: true };
}
export interface OvernightChainDecision {
  logId: string;
  decidedAt: string;
  notes: string;
  l1JobId: string;
  l1JobCode: string;
  l1Status: string;
  containerNumber: string;
  terminalName: string;
  warehouseName: string;
  l2JobId: string | null;
  l2JobCode: string | null;
  vehiclePlate: string | null;
  driverName: string | null;
  canUndo: boolean;
  undone: boolean;
  /** The chained L1 has no real port token yet. */
  tokenMissing: boolean;
}

/** Automatic chains made outside dispatcher hours in the last `hours` hours, newest first, with undo state. */
export async function listOvernightChainDecisions(
  db: DrayageDbClient,
  args: { tenantId: string; hours?: number },
): Promise<OvernightChainDecision[]> {
  await ensureDrayageSchema(db);
  const hours = Math.min(168, Math.max(1, Math.round(Number(args.hours ?? 24))));
  const logs = await db.$queryRawUnsafe<Array<{ id: string; job_id: string; notes: string | null; created_at: Date | string }>>(
    `SELECT id, job_id, notes, created_at
       FROM logistics_drayage_status_logs
      WHERE tenant_id = $1 AND status = $2 AND created_at >= NOW() - ($3::int * INTERVAL '1 hour')
      ORDER BY created_at DESC
      LIMIT 100`,
    args.tenantId,
    DRAYAGE_NEXT_JOB_AUTO_CHAINED,
    hours,
  );
  if (logs.length === 0) return [];
  const ids = Array.from(new Set(logs.map((l) => String(l.job_id))));
  const jobs = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE tenant_id = $1 AND id = ANY($2::text[])`,
    args.tenantId,
    ids,
  );
  const l2Ids = jobs.map((j) => (j.street_turn_job_id ? String(j.street_turn_job_id) : '')).filter(Boolean);
  const l2Rows = l2Ids.length
    ? await db.$queryRawUnsafe<Array<{ id: string; job_code: string }>>(
        `SELECT id, job_code FROM logistics_drayage_jobs WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        args.tenantId,
        l2Ids,
      )
    : [];
  const undoneRows = await db
    .$queryRawUnsafe<Array<{ job_id: string; created_at: Date | string }>>(
      `SELECT job_id, created_at FROM logistics_drayage_status_logs
        WHERE tenant_id = $1 AND status = 'NEXT_JOB_UNDONE' AND job_id = ANY($2::text[])`,
      args.tenantId,
      ids,
    )
    .catch(() => []);
  return logs.flatMap((log) => {
    const j = jobs.find((row) => String(row.id) === String(log.job_id));
    if (!j) return [];
    const l2Id = j.street_turn_job_id ? String(j.street_turn_job_id) : null;
    const decidedMs = new Date(String(log.created_at)).getTime();
    const undone = undoneRows.some(
      (u) => String(u.job_id) === String(log.job_id) && new Date(String(u.created_at)).getTime() >= decidedMs,
    );
    return [
      {
        logId: String(log.id),
        decidedAt: new Date(decidedMs).toISOString(),
        notes: String(log.notes || ''),
        l1JobId: String(j.id),
        l1JobCode: String(j.job_code || ''),
        l1Status: String(j.status || ''),
        containerNumber: String(j.container_number || ''),
        terminalName: String(j.terminal_name || ''),
        warehouseName: String(j.warehouse_name || ''),
        l2JobId: l2Id,
        l2JobCode: l2Id ? String(l2Rows.find((r) => String(r.id) === l2Id)?.job_code || '') || null : null,
        vehiclePlate: j.assigned_vehicle_plate ? String(j.assigned_vehicle_plate) : null,
        driverName: j.assigned_driver_name ? String(j.assigned_driver_name) : null,
        canUndo:
          !undone &&
          canUndoChainedNextL1({
            jobPhase: j.job_phase ? String(j.job_phase) : null,
            status: j.status ? String(j.status) : null,
            streetTurnJobId: l2Id,
          }),
        undone,
        tokenMissing: String(j.pcs_token_status || '').toUpperCase() === DRAYAGE_TOKEN_MISSING,
      },
    ];
  });
}

/** A chained next L1 can be undone until its container is picked up. */
const CHAIN_UNDOABLE_STATUSES = new Set(['ASSIGNED', 'ACCEPTED', 'AWAITING_CONTAINER']);

/** Can this chained next L1 still be undone (linked, not yet at Container Picked)? */
export function canUndoChainedNextL1(job: {
  jobPhase?: string | null;
  status?: string | null;
  streetTurnJobId?: string | null;
}): boolean {
  return (
    String(job.jobPhase || '').toUpperCase() === 'L1' &&
    Boolean(job.streetTurnJobId) &&
    CHAIN_UNDOABLE_STATUSES.has(String(job.status || '').trim().toUpperCase())
  );
}

/**
 * Undo a chained next L1 (automatic or not) before its container is picked up: the L1 goes back to Pending with no
 * truck, and the link to the L2 is removed so the truck is free after its drop.
 */
export async function undoChainedNextL1(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; actor?: string; reason?: string },
) {
  await ensureDrayageSchema(db);
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l1JobId,
    args.tenantId,
  );
  const l1 = rows[0];
  if (!l1) throw new Error('Drayage job not found');
  const code = String(l1.job_code || '');
  if (
    !canUndoChainedNextL1({
      jobPhase: l1.job_phase ? String(l1.job_phase) : null,
      status: l1.status ? String(l1.status) : null,
      streetTurnJobId: l1.street_turn_job_id ? String(l1.street_turn_job_id) : null,
    })
  ) {
    throw new Error(
      `${code} can't be undone: only a chained L1 that hasn't reached Container Picked can go back to the queue (now ${String(l1.status || '')}).`,
    );
  }
  const l2Id = String(l1.street_turn_job_id);
  const actor = args.actor || 'Dispatcher';
  const reason = args.reason?.trim() || 'undone by dispatch';
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'PENDING',
            street_turn_job_id = NULL,
            assigned_vehicle_id = NULL,
            assigned_vehicle_plate = NULL,
            assigned_driver_id = NULL,
            assigned_driver_name = NULL,
            assigned_trailer_id = NULL,
            assigned_trailer_plate = NULL,
            notes = COALESCE(notes || ' | ', '') || $3,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.l1JobId,
    args.tenantId,
    `[CHAIN_UNDONE] Chained next job undone (${reason}); back to the queue`,
  );
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET street_turn_job_id = NULL, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND street_turn_job_id = $3`,
    l2Id,
    args.tenantId,
    args.l1JobId,
  );
  const l2Rows = await db
    .$queryRawUnsafe<Array<{ job_code: string }>>(
      `SELECT job_code FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      l2Id,
      args.tenantId,
    )
    .catch(() => []);
  const l2Code = String(l2Rows[0]?.job_code || l2Id);
  for (const [jobId, jobCode] of [
    [args.l1JobId, code],
    [l2Id, l2Code],
  ] as Array<[string, string]>) {
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId,
      jobCode,
      status: 'NEXT_JOB_UNDONE',
      notes: `${code} unchained from ${l2Code} (${reason}); ${code} is back in the queue`,
      actor,
    });
  }
  return { ok: true as const, l1JobCode: code, l2JobCode: l2Code };
}



// =========================================================================
// STREET-TURN TRIANGULATION & BOGIE ENGINE DOMAIN FUNCTIONS
// =========================================================================

export async function findStreetTurnCandidates(
  db: DrayageDbClient,
  tenantId: string,
): Promise<StreetTurnMatch[]> {
  const workspace = await getDrayageWorkspaceData(db, tenantId);
  const whCoordsByName = new Map<string, { lat: number; lng: number }>();
  const whAllowanceByName = new Map<string, number>();
  for (const w of workspace.warehouses) {
    whCoordsByName.set(w.name.toLowerCase(), { lat: w.lat, lng: w.lng });
    if (w.driverAllowanceAed && w.driverAllowanceAed > 0) {
      whAllowanceByName.set(w.name.toLowerCase(), w.driverAllowanceAed);
    }
  }
  const termCoordsByKey = new Map<string, { lat: number; lng: number }>();
  for (const t of workspace.terminals) {
    termCoordsByKey.set(t.name.toLowerCase(), { lat: t.lat, lng: t.lng });
    termCoordsByKey.set(t.code.toLowerCase(), { lat: t.lat, lng: t.lng });
  }
  const resolveTerminalCoords = (termName?: string | null): { lat: number; lng: number } => {
    const key = (termName || '').trim().toLowerCase();
    const exact = termCoordsByKey.get(key);
    if (exact) return exact;
    if (key.includes('khalifa') || key.includes('auh')) return { lat: 24.8432, lng: 54.7121 };
    if (key.includes('rashid')) return { lat: 25.2697, lng: 55.2758 };
    if (key.includes('t2')) return { lat: 25.0185, lng: 55.0562 };
    if (key.includes('t3')) return { lat: 24.9982, lng: 55.0458 };
    return { lat: 25.0112, lng: 55.0617 };
  };

  const resolveWarehouseCoords = (job: DrayageJob): { lat: number; lng: number } => {
    const exact = whCoordsByName.get((job.warehouseName || '').toLowerCase());
    if (exact) return exact;
    if (job.currentLat && job.currentLng) return { lat: job.currentLat, lng: job.currentLng };
    const lower = (job.warehouseName || '').toLowerCase();
    if (lower.includes('nip') || lower.includes('national industries')) return { lat: 24.931, lng: 55.075 };
    if (lower.includes('dubai south') || lower.includes('dwc')) return { lat: 24.896, lng: 55.158 };
    if (lower.includes('kezad') || lower.includes('kizad') || lower.includes('khalifa')) return { lat: 24.769, lng: 54.712 };
    return { lat: 24.9642, lng: 55.0915 };
  };

  // Inbound candidates: L1 jobs Placed at Ramp (or detached after Reassign / Ready for Pickup) AND unassigned L2 Empty Return jobs
  // Exclude initial Yard Drops (PLACED_AT_YARD / FCL_REASSIGN / MT_REASSIGN) which are still loaded (FCL) awaiting Yard-to-Ramp shunting
  const inboundRampOrEmptyJobs = workspace.jobs.filter((j) => {
    if (j.status === 'COMPLETED' || j.status === 'CANCELLED' || j.status === 'STREET_TURNED' || j.streetTurnJobId) {
      return false;
    }
    const st = (j.status || '').toUpperCase();
    const isInitialYardDrop =
      ['PLACED_AT_YARD', 'FCL_REASSIGN', 'MT_REASSIGN'].includes(st) ||
      ((j.placementLocation || '').toUpperCase() === 'YARD' &&
        !['READY_FOR_PICKUP', 'CONTAINER_OFFLOADED', 'REASSIGN_TRAILER_DETACHED'].includes(st));
    if (j.jobPhase === 'L1' && isInitialYardDrop) {
      return false;
    }
    const isL1AtRampOrReady =
      j.jobPhase === 'L1' &&
      !j.l2Activated &&
      (Boolean(j.trailerDetached) ||
        [
          'PLACED_AT_RAMP',
          'REASSIGN_PLACED_AT_RAMP',
          'CONTAINER_DETACHED',
          'TRAILER_DETACHED',
          'REASSIGN_TRAILER_DETACHED',
          'READY_FOR_PICKUP',
          'CONTAINER_OFFLOADED',
          'WAITING_MT_RETURN',
        ].includes(st) ||
        j.placementLocation === 'RAMP');
    const isUnassignedL2 =
      !j.assignedVehicleId && (j.jobPhase === 'L2' || st === 'WAITING_MT_RETURN');
    return isL1AtRampOrReady || isUnassignedL2;
  });

  // Outbound candidates: Pending Export L1 bookings OR Pending L1 Import pickups at the same Port Terminal (Port Reload)
  // Exclude jobs already picked up or sitting in Customer Yard (FCL_REASSIGN / MT_REASSIGN / trailerDetached)
  const pendingOutboundJobs = workspace.jobs.filter(
    (j) => !j.assignedVehicleId && j.status === 'PENDING' && !j.trailerDetached,
  );
  const exportJobs = pendingOutboundJobs.filter(
    (j) => j.shipmentType === 'EXPORT' || j.jobCode.startsWith('EXP') || j.jobCode.includes('EXP'),
  );
  const outboundCandidates = exportJobs.length > 0 ? exportJobs : pendingOutboundJobs.filter((j) => j.jobPhase === 'L1');

  if (inboundRampOrEmptyJobs.length === 0 || outboundCandidates.length === 0) return [];

  const candidates: StreetTurnMatch[] = [];

  for (const inbound of inboundRampOrEmptyJobs) {
    for (const exp of outboundCandidates) {
      if (inbound.id === exp.id) continue;

      const isExportOutbound =
        exp.shipmentType === 'EXPORT' || exp.jobCode.startsWith('EXP') || exp.jobCode.includes('EXP');
      const sameTerminalReload =
        !isExportOutbound &&
        (inbound.terminalName || '').trim().toLowerCase() === (exp.terminalName || '').trim().toLowerCase();
      // A pending L1 import (fallback outbound pool) can only pair as a same-terminal Port Reload, never as an
      // inland street-turn (that path reuses the empty box and would overwrite the import's container).
      if (!isExportOutbound && !sameTerminalReload) continue;

      // 1. Super Admin Configurable Radius Haversine Proximity Check (Default <= 15 km)
      //    Note: For a Port Terminal Reload (L2 Drop at T1 -> L1 Pick at T1), the handoff is 0 km
      //    at the port terminal itself, so warehouse-to-warehouse distance is NOT a blocker.
      const maxRadiusKm = workspace.automationConfig?.streetTurnRadiusKm ?? 15.0;
      const strictCarrier = workspace.automationConfig?.streetTurnStrictCarrierMatch ?? true;
      const c1 = resolveWarehouseCoords(inbound);
      const c2 = resolveWarehouseCoords(exp);
      const rawDistKm = computeHaversineKm(c1.lat, c1.lng, c2.lat, c2.lng);
      const zoneL2 = getWarehouseZoneName(inbound.warehouseName);
      const zoneExp = getWarehouseZoneName(exp.warehouseName);
      const sameZone = zoneL2.toLowerCase() === zoneExp.toLowerCase();
      const interDist = sameTerminalReload && !isExportOutbound
        ? 0.0
        : Math.round((rawDistKm < 0.5 ? (sameZone ? 2.8 : 6.4) : rawDistKm) * 10) / 10;

      if (!sameTerminalReload && interDist > maxRadiusKm) continue;

      // 2. Equipment Size (20FT / 40HC / 40FT) & Grade/Type Match (Port Reload on a 40FT chassis supports any standard container)
      const sizeMatch =
        sameTerminalReload ||
        inbound.containerSize === exp.containerSize ||
        (inbound.containerSize.startsWith('40') && exp.containerSize.startsWith('40'));
      if (!sizeMatch) continue;

      const typeMatch =
        sameTerminalReload ||
        (inbound.containerType || 'DRY').toUpperCase() === (exp.containerType || 'DRY').toUpperCase();
      if (!typeMatch) continue;

      // 3. Carrier Line Matching (mandatory for inland box reuse, optional bonus for Port Terminal Reload)
      const l2Line = detectShippingLine(inbound.containerNumber, inbound.shippingLine);
      const expLine = detectShippingLine(exp.containerNumber, exp.shippingLine);
      const isLineMatch = l2Line === expLine || exp.containerNumber.includes('TBD') || !exp.containerNumber;
      if (isExportOutbound && strictCarrier && !isLineMatch && expLine !== 'GENERIC_LINE' && expLine !== 'CARRIER_DEFAULT') {
        continue;
      }

      const tInbound = resolveTerminalCoords(inbound.returnTerminalName || inbound.terminalName);
      const tOutbound = resolveTerminalCoords(exp.terminalName);
      const distInboundWhToTermKm = Math.max(2.0, Math.round(computeHaversineKm(c1.lat, c1.lng, tInbound.lat, tInbound.lng) * 1.25 * 10) / 10);
      const distOutboundTermToWhKm = Math.max(2.0, Math.round(computeHaversineKm(tOutbound.lat, tOutbound.lng, c2.lat, c2.lng) * 1.25 * 10) / 10);
      const interTermKm = sameTerminalReload ? 0 : Math.round(computeHaversineKm(tInbound.lat, tInbound.lng, tOutbound.lat, tOutbound.lng) * 1.25 * 10) / 10;

      const rawDeadheadSavedKm = sameTerminalReload && !isExportOutbound
        ? distInboundWhToTermKm + distOutboundTermToWhKm - interTermKm
        : distInboundWhToTermKm + distOutboundTermToWhKm - interDist;
      const deadheadKmSaved = Math.max(1.0, Math.round(rawDeadheadSavedKm * 10) / 10);
      const co2SavedKg = Math.round(deadheadKmSaved * 0.95 * 10) / 10;
      const inboundAllowAed =
        inbound.driverAllowanceAed ||
        whAllowanceByName.get((inbound.warehouseName || '').toLowerCase()) ||
        150;
      const PORT_GATE_FEE_AED = 35;
      const savedAllowanceAndGateAed = sameTerminalReload && !isExportOutbound
        ? inboundAllowAed + PORT_GATE_FEE_AED
        : inboundAllowAed + 2 * PORT_GATE_FEE_AED;
      const fuelSavingsAed = Math.round(deadheadKmSaved * 3.85 + savedAllowanceAndGateAed);
      const gateDwellSavedHrs = sameTerminalReload && !isExportOutbound ? 1.5 : 2.2;
      const turnaroundHoursSaved = Math.round((deadheadKmSaved / 45 + gateDwellSavedHrs) * 10) / 10;
      const isReefer = (inbound.containerType || 'DRY').toUpperCase().includes('REEFER');
      const containerGrade = sameTerminalReload && !isExportOutbound
        ? `Port Dual-Transaction @ ${exp.terminalName} (0 km Handoff)`
        : isReefer
          ? 'Grade A · PTI Cold-Chain Certified'
          : 'Grade A · Export Seaworthy / CW';

      let score = 90;
      if (sameZone) score += 8;
      if (sameTerminalReload) score += 10;
      if (l2Line === expLine) score += 5;
      if (inbound.jobPhase === 'L1') score += 4;

      candidates.push({
        id: `STREET-${inbound.id}-${exp.id}`,
        l2Job: inbound,
        exportJob: exp,
        sourcePhase: inbound.jobPhase === 'L1' ? 'L1_RAMP' : 'L2_EMPTY',
        shippingLine: l2Line,
        carrierPrefix: inbound.containerNumber.slice(0, 4),
        containerNumber: inbound.containerNumber,
        containerSize: inbound.containerSize,
        containerType: inbound.containerType,
        containerGrade,
        originWarehouse: inbound.warehouseName,
        destWarehouse: exp.warehouseName,
        zone: zoneL2,
        interWarehouseDistanceKm: interDist,
        terminalName: exp.terminalName || inbound.terminalName,
        deadheadKmSaved,
        co2SavedKg,
        fuelSavingsAed,
        turnaroundHoursSaved,
        score: Math.min(100, score),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

export async function executeStreetTurnTriangulation(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    l2JobId: string;
    exportJobId: string;
    leg3JobId?: string;
    holdLeg3?: boolean;
    /** Multi-leg chains: legs 4..N after leg 3, alternating L1 import / L2 empty return, on the same truck. */
    extraLegJobIds?: string[];
    /** Port token for the outbound / next L1 pickup (the L2 drop uses tokenNumber). Defaults to tokenNumber. */
    exportTokenNumber?: string;
    matchMode?: 'INLAND_STREET_TURN' | 'PORT_TERMINAL_RELOAD' | 'DAISY_CHAIN_3LEG' | 'MULTI_LEG_CHAIN';
    /** Port reload only: the L2 already has this truck and is under way, so link it without re-assigning it. */
    skipL2Assign?: boolean;
    vehicleId?: string;
    vehiclePlate?: string;
    driverId?: string;
    driverName?: string;
    trailerId?: string;
    trailerPlate?: string;
    tokenNumber?: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);

  const extraLegIds = (args.extraLegJobIds ?? []).map(String).filter(Boolean);
  if (extraLegIds.length > 0 && (!args.leg3JobId || args.holdLeg3)) {
    throw new Error('Legs 4 and later need leg 3 dispatched on the same truck (not held).');
  }
  const totalLegs = 2 + (args.leg3JobId ? 1 : 0) + extraLegIds.length;
  if (totalLegs > 2) {
    const cfg = await getTenantAutomationConfig(db, args.tenantId);
    if (totalLegs > cfg.smartAnalysisMaxLegs) {
      throw new Error(
        cfg.smartAnalysisMaxLegs <= 2
          ? 'Your company allows only 2-leg chains (L2 + L1). Dispatch the L2 and L1 without the third leg.'
          : `Your company allows chains of up to ${cfg.smartAnalysisMaxLegs} legs; this one has ${totalLegs}.`,
      );
    }
  }
  const lookupIds = [args.l2JobId, args.exportJobId, ...(args.leg3JobId ? [args.leg3JobId] : []), ...extraLegIds];
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = ANY($1::text[]) AND tenant_id = $2`,
    lookupIds,
    args.tenantId,
  );
  const l2 = rows.find((r) => String(r.id) === args.l2JobId);
  const exp = rows.find((r) => String(r.id) === args.exportJobId);
  const leg3 = args.leg3JobId ? rows.find((r) => String(r.id) === args.leg3JobId) : undefined;

  if (!l2) throw new Error(`Source Ramp / Empty Job ${args.l2JobId} not found`);
  if (!exp) throw new Error(`Outbound / Leg-2 Job ${args.exportJobId} not found`);
  if (isDrayageL2AwaitingDispatchToken(l2) && !args.tokenNumber?.trim()) {
    throw new Error(
      `${String(l2.job_code)} is waiting for its port token (container in the customer's yard). Book the token before dispatching it.`,
    );
  }

  const containerNum = String(l2.container_number);
  const containerSize = String(l2.container_size || '40HC');
  const containerType = String(l2.container_type || 'DRY');
  const expShipmentType = String(exp.shipment_type || '').toUpperCase();
  const expJobCode = String(exp.job_code || '');
  const isExportBooking =
    expShipmentType === 'EXPORT' || expJobCode.startsWith('EXP') || String(exp.container_number || '').includes('TBD');
  const isExportBoxReuse =
    args.matchMode === 'INLAND_STREET_TURN' || (args.matchMode === undefined && isExportBooking);
  // Inland street-turn hands the empty box to the outbound job (its container number is replaced). That is only
  // valid for an export booking: an import L1 already has its own full container waiting at the port.
  if (isExportBoxReuse && !isExportBooking) {
    throw new Error(
      `Street-turn (empty reuse) needs an export booking, but ${expJobCode || args.exportJobId} is an import. Pair it as a Port Terminal Reload at the same terminal, or assign the jobs separately.`,
    );
  }

  // Remain Coupled: the container is on the L1's own truck. An inland street-turn may move the empty box on that
  // truck; a port run has to go through Return to Port first (dispatchSmartAnalysisPair).
  if (String(l2.job_phase || '').toUpperCase() !== 'L2' && isDrayageJobCoupled(l2)) {
    const canLeave = canReturnCoupledJobToPort({
      jobPhase: l2.job_phase ? String(l2.job_phase) : null,
      status: l2.status ? String(l2.status) : null,
      remainCoupled: Boolean(l2.remain_coupled),
      trailerDetached: Boolean(l2.trailer_detached),
      l2Activated: Boolean(l2.l2_activated),
    });
    if (!isExportBoxReuse || !canLeave || String(l2.shipment_type || '').toUpperCase() === 'EXPORT') {
      throw new Error(
        `${String(l2.job_code)} is still coupled to its truck: ${
          isExportBoxReuse ? 'only an unloaded import container can be street-turned' : 'use Return to Port on the same truck'
        }.`,
      );
    }
    args = { ...args, ...resolveCoupledTruck(l2, args) };
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: l2,
      reason: `${String(l2.job_code)} was street-turned to ${expJobCode}`,
      actor: args.actor || 'Dispatcher',
    });
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET remain_coupled = FALSE, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      args.l2JobId,
      args.tenantId,
    );
  }

  const extraLegs = extraLegIds.map((id) => {
    const r = rows.find((row) => String(row.id) === id);
    if (!r) throw new Error(`Chain leg job ${id} not found`);
    if (String(r.status || '').toUpperCase() !== 'PENDING' || r.assigned_vehicle_id) {
      throw new Error(`${String(r.job_code)} is no longer pending and unassigned. Refresh Smart Analysis and try again.`);
    }
    return r;
  });

  const streetTurnRef = args.leg3JobId
    ? `DC${totalLegs}-${Math.floor(1000 + Math.random() * 9000)}`
    : isExportBoxReuse
      ? `ST-${Math.floor(1000 + Math.random() * 9000)}`
      : `PR-${Math.floor(1000 + Math.random() * 9000)}`;
  const token = args.tokenNumber || `DPW-ST-${Math.floor(1000 + Math.random() * 9000)}`;

  if (isExportBoxReuse) {
    // 1A. Inland Street-Turn: Reuse the empty container directly for the Export booking
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET status = 'STREET_TURNED',
              l2_activated = TRUE,
              street_turn_job_id = $3,
              notes = COALESCE(notes || ' | ', '') || $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.l2JobId,
      args.tenantId,
      args.exportJobId,
      `Inland Street-Turned to Export Job ${exp.job_code} (${streetTurnRef}) - 52km deadhead avoided`,
    );

    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET container_id = $3,
              container_number = $4,
              container_size = $5,
              container_type = $6,
              street_turn_job_id = $7,
              priority = 'HIGH',
              notes = COALESCE(notes || ' | ', '') || $8,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.exportJobId,
      args.tenantId,
      l2.container_id ? String(l2.container_id) : null,
      containerNum,
      containerSize,
      containerType,
      args.l2JobId,
      `Container ${containerNum} allocated via Inland Street-Turn from ${l2.job_code} (${streetTurnRef})`,
    );

    if (l2.container_id) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_containers
            SET status = 'REALLOCATED_EXPORT',
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        String(l2.container_id),
        args.tenantId,
      );
    }
  } else {
    // 1B. Port Terminal Reload / Daisy-Chain (L2 Empty Return -> T1 -> L1 Import Full from T1)
    // Both jobs keep their own container numbers and execute sequentially on the same tractor/chassis
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET street_turn_job_id = $3,
              priority = 'HIGH',
              notes = COALESCE(notes || ' | ', '') || $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.l2JobId,
      args.tenantId,
      args.exportJobId,
      `Leg #1 of Port Terminal Reload / Daisy-Chain (${streetTurnRef}): Drop Empty ${containerNum} @ ${l2.terminal_name} ➜ Reload ${exp.job_code}`,
    );

    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET street_turn_job_id = $3,
              priority = 'HIGH',
              notes = COALESCE(notes || ' | ', '') || $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.exportJobId,
      args.tenantId,
      args.l2JobId,
      `Leg #2 of Port Terminal Reload / Daisy-Chain (${streetTurnRef}): 0km Port Reload @ ${exp.terminal_name} after ${l2.job_code} ➜ Deliver to ${exp.warehouse_name}`,
    );

    if (!args.skipL2Assign && args.vehicleId && args.driverId && args.trailerId) {
      await assignDrayageJob(db, {
        tenantId: args.tenantId,
        jobId: args.l2JobId,
        vehicleId: args.vehicleId,
        vehiclePlate: args.vehiclePlate || 'DXB-TRACTOR',
        driverId: args.driverId,
        driverName: args.driverName || 'Assigned Driver',
        trailerId: args.trailerId,
        trailerPlate: args.trailerPlate || 'DXB-TR-9901',
        tokenNumber: token,
        pcsSlotStart: args.pcsSlotStart,
        pcsSlotEnd: args.pcsSlotEnd,
      });
    }
  }

  // 2. Dispatch Leg 2 / Export Job if vehicle, driver, and trailer provided
  if (args.vehicleId && args.driverId && args.trailerId) {
    await assignDrayageJob(db, {
      tenantId: args.tenantId,
      jobId: args.exportJobId,
      vehicleId: args.vehicleId,
      vehiclePlate: args.vehiclePlate || 'DXB-TRACTOR',
      driverId: args.driverId,
      driverName: args.driverName || 'Assigned Driver',
      trailerId: args.trailerId,
      trailerPlate: args.trailerPlate || 'DXB-TR-9901',
      tokenNumber: args.exportTokenNumber?.trim() || token,
      pcsSlotStart: args.pcsSlotStart,
      pcsSlotEnd: args.pcsSlotEnd,
    });
  }

  // 3. Handle Optional Leg 3 (3-Leg Daisy-Chain Triangulation: e.g. JAFZA South -> T2)
  if (leg3 && args.leg3JobId) {
    if (args.holdLeg3) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET notes = COALESCE(notes || ' | ', '') || $3,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        args.leg3JobId,
        args.tenantId,
        `[SMART_BACKHAUL_HOLD] Held after ${streetTurnRef} (${exp.warehouse_name} ➜ ${leg3.terminal_name}): Safe DO free time & no outbound L1 backhaul at ${leg3.terminal_name}`,
      );
    } else if (args.vehicleId && args.driverId && args.trailerId) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET street_turn_job_id = $3,
                priority = 'HIGH',
                notes = COALESCE(notes || ' | ', '') || $4,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        args.leg3JobId,
        args.tenantId,
        args.exportJobId,
        `Leg #3 of 3-Leg Daisy-Chain (${streetTurnRef}): Intra-Zone Handoff @ ${leg3.warehouse_name} after ${exp.job_code} ➜ Drop Empty @ ${leg3.terminal_name}`,
      );
      await assignDrayageJob(db, {
        tenantId: args.tenantId,
        jobId: args.leg3JobId,
        vehicleId: args.vehicleId,
        vehiclePlate: args.vehiclePlate || 'DXB-TRACTOR',
        driverId: args.driverId,
        driverName: args.driverName || 'Assigned Driver',
        trailerId: args.trailerId,
        trailerPlate: args.trailerPlate || 'DXB-TR-9901',
        tokenNumber: token,
        pcsSlotStart: args.pcsSlotStart,
        pcsSlotEnd: args.pcsSlotEnd,
      });
    }
  }

  // 3b. Multi-leg chains: legs 4..N each follow the previous leg on the same truck, driver and chassis
  let prevLegId = args.leg3JobId || '';
  let prevLegCode = leg3 ? String(leg3.job_code) : '';
  for (const [i, legRow] of extraLegs.entries()) {
    const legId = String(legRow.id);
    const legNo = 4 + i;
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET street_turn_job_id = $3,
              priority = 'HIGH',
              notes = COALESCE(notes || ' | ', '') || $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      legId,
      args.tenantId,
      prevLegId,
      `Leg #${legNo} of ${totalLegs}-Leg Chain (${streetTurnRef}): after ${prevLegCode} on the same truck ➜ ${String(legRow.job_phase) === 'L2' ? `${legRow.warehouse_name} ➜ ${legRow.return_terminal_name || legRow.terminal_name}` : `${legRow.terminal_name} ➜ ${legRow.warehouse_name}`}`,
    );
    if (args.vehicleId && args.driverId && args.trailerId) {
      await assignDrayageJob(db, {
        tenantId: args.tenantId,
        jobId: legId,
        vehicleId: args.vehicleId,
        vehiclePlate: args.vehiclePlate || 'DXB-TRACTOR',
        driverId: args.driverId,
        driverName: args.driverName || 'Assigned Driver',
        trailerId: args.trailerId,
        trailerPlate: args.trailerPlate || 'DXB-TR-9901',
        tokenNumber: token,
        pcsSlotStart: args.pcsSlotStart,
        pcsSlotEnd: args.pcsSlotEnd,
      });
    }
    prevLegId = legId;
    prevLegCode = String(legRow.job_code);
  }

  // 4. Log status event
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'STREET_TURN_EXECUTED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.exportJobId,
    String(exp.job_code),
    extraLegs.length > 0
      ? `${totalLegs}-Leg Chain (${streetTurnRef}) executed on one truck: ${[l2, exp, leg3, ...extraLegs].map((r) => String(r?.job_code || '')).join(' ➜ ')}.`
      : args.leg3JobId
      ? `3-Leg Daisy-Chain (${streetTurnRef}) executed across ${l2.job_code} ➜ ${exp.job_code} ➜ ${leg3?.job_code || args.leg3JobId} (${args.holdLeg3 ? 'Leg 3 placed on Smart Backhaul Hold' : 'All 3 legs dispatched'}).`
      : isExportBoxReuse
        ? `Triangulation Street-Turn executed with ${l2.job_code}. Container ${containerNum} repositioned inland from ${l2.warehouse_name} to ${exp.warehouse_name}.`
        : `Port Terminal Reload (${streetTurnRef}) executed at ${exp.terminal_name}: ${l2.job_code} (${l2.warehouse_name} ➜ ${l2.terminal_name}) chained with ${exp.job_code} (${exp.terminal_name} ➜ ${exp.warehouse_name}).`,
    args.actor || 'Dispatcher Console',
  );

  // Compute actual dynamic savings from terminal and warehouse records
  const [termRows, whRows] = await Promise.all([
    db.$queryRawUnsafe<Array<{ id: string; name: string; code: string; lat: number; lng: number }>>(
      `SELECT id, name, code, lat, lng FROM logistics_drayage_terminals WHERE tenant_id = $1`,
      args.tenantId,
    ).catch(() => []),
    db.$queryRawUnsafe<Array<{ id: string; name: string; lat: number; lng: number; driver_allowance_aed: number | null }>>(
      `SELECT id, name, lat, lng, driver_allowance_aed FROM logistics_drayage_warehouses WHERE tenant_id = $1`,
      args.tenantId,
    ).catch(() => []),
  ]);
  const resolveWhCoordRow = (r: Record<string, unknown>) => {
    const wId = r.warehouse_id ? String(r.warehouse_id) : '';
    const wName = String(r.warehouse_name || '').toLowerCase();
    const m = whRows.find((w) => w.id === wId || w.name.toLowerCase() === wName);
    if (m && m.lat && m.lng) return { lat: Number(m.lat), lng: Number(m.lng), allowance: Number(m.driver_allowance_aed || 150) };
    return { lat: 24.9602, lng: 55.0615, allowance: 150 };
  };
  const resolveTermCoordRow = (r: Record<string, unknown>) => {
    const tId = String(r.return_terminal_id || r.terminal_id || '');
    const tName = String(r.return_terminal_name || r.terminal_name || '').toLowerCase();
    const m = termRows.find((t) => t.id === tId || t.name.toLowerCase() === tName || t.code.toLowerCase() === tName);
    if (m && m.lat && m.lng) return { lat: Number(m.lat), lng: Number(m.lng) };
    if (tName.includes('t2')) return { lat: 25.0185, lng: 55.0562 };
    return { lat: 25.0112, lng: 55.0617 };
  };
  const wL2 = resolveWhCoordRow(l2);
  const tL2 = resolveTermCoordRow(l2);
  const wExp = resolveWhCoordRow(exp);
  const tExp = resolveTermCoordRow(exp);
  const dWh2Term2 = Math.max(2.0, computeHaversineKm(wL2.lat, wL2.lng, tL2.lat, tL2.lng) * 1.25);
  const dTerm1Wh1 = Math.max(2.0, computeHaversineKm(tExp.lat, tExp.lng, wExp.lat, wExp.lng) * 1.25);
  const dWh2Wh1 = isExportBoxReuse ? computeHaversineKm(wL2.lat, wL2.lng, wExp.lat, wExp.lng) * 1.25 : 0;
  let leg3SavedKm = 0;
  if (leg3 && args.leg3JobId && !args.holdLeg3) {
    const w3 = resolveWhCoordRow(leg3);
    const t3 = resolveTermCoordRow(leg3);
    leg3SavedKm = Math.max(2.0, computeHaversineKm(t3.lat, t3.lng, w3.lat, w3.lng) * 1.25 - computeHaversineKm(wExp.lat, wExp.lng, w3.lat, w3.lng) * 1.25);
  }
  const deadheadKmSaved = Math.max(1.0, Math.round((dWh2Term2 + dTerm1Wh1 - dWh2Wh1 + leg3SavedKm) * 10) / 10);
  const co2SavedKg = Math.round(deadheadKmSaved * 0.95 * 10) / 10;
  const l2AllowAed = Number(l2.driver_allowance_aed || wL2.allowance || 150);
  const l3AllowAed = leg3 && !args.holdLeg3 ? Number(leg3.driver_allowance_aed || 150) : 0;
  const savedAllowAndGate = isExportBoxReuse
    ? l2AllowAed + 70
    : l2AllowAed + 35 + (leg3 && !args.holdLeg3 ? Math.round(l3AllowAed * 0.5) + 35 : 0);
  const fuelSavingsAed = Math.round(deadheadKmSaved * 3.85 + savedAllowAndGate);

  return {
    ok: true,
    streetTurnRef,
    l2JobCode: String(l2.job_code),
    exportJobCode: String(exp.job_code),
    leg3JobCode: leg3 ? String(leg3.job_code) : undefined,
    leg3Held: Boolean(args.holdLeg3),
    extraLegJobCodes: extraLegs.map((r) => String(r.job_code)),
    totalLegs,
    containerNumber: containerNum,
    deadheadKmSaved,
    co2SavedKg,
    fuelSavingsAed,
    tokenNumber: token,
  };
}

export async function findBogiePairCandidates(
  db: DrayageDbClient,
  tenantId: string,
): Promise<BogiePairCandidate[]> {
  const workspace = await getDrayageWorkspaceData(db, tenantId);
  const unassignedJobs = workspace.jobs.filter(
    (j) =>
      !j.assignedVehicleId &&
      j.jobPhase === 'L1' &&
      j.status === 'PENDING' &&
      !j.trailerDetached,
  );
  const twentyFtJobs = unassignedJobs.filter((j) => j.containerSize === '20FT');

  if (twentyFtJobs.length < 2) return [];

  const candidates: BogiePairCandidate[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < twentyFtJobs.length; i++) {
    const j1 = twentyFtJobs[i];
    if (usedIds.has(j1.id)) continue;

    for (let k = i + 1; k < twentyFtJobs.length; k++) {
      const j2 = twentyFtJobs[k];
      if (usedIds.has(j2.id)) continue;

      const sameTerminal =
        j1.terminalName.trim().toLowerCase() === j2.terminalName.trim().toLowerCase();
      if (!sameTerminal) continue;

      const zone1 = getWarehouseZoneName(j1.warehouseName);
      const zone2 = getWarehouseZoneName(j2.warehouseName);
      const sameZone = zone1.toLowerCase() === zone2.toLowerCase();

      // Check Super Admin configurable scheduling / slot window (Default 2.0h) & RTA Payload Limit (Default 36,000 kg)
      const maxWindowHours = workspace.automationConfig?.bogieWindowHours ?? 2.0;
      const t1Ms = new Date(j1.pcsSlotStart || j1.createdAt).getTime();
      const t2Ms = new Date(j2.pcsSlotStart || j2.createdAt).getTime();
      const rawWindowHours = Math.abs(t1Ms - t2Ms) / 3600000;
      const windowDiffHours = Math.round(Math.min(maxWindowHours, rawWindowHours) * 10) / 10;
      if (windowDiffHours > maxWindowHours) continue;

      const box1WeightKg = j1.cargoWeightKg || 14500;
      const box2WeightKg = j2.cargoWeightKg || 16200;
      const totalPayloadKg = box1WeightKg + box2WeightKg;
      const weightLimitKg = workspace.automationConfig?.bogieMaxPayloadKg ?? 36000;
      const isWeightCompliant = totalPayloadKg <= weightLimitKg;
      const weightUtilizationPct = Math.round((totalPayloadKg / weightLimitKg) * 100);

      const drop1 = j1.doExpiryDate && j2.doExpiryDate && j1.doExpiryDate <= j2.doExpiryDate ? j1 : j2;
      const drop2 = drop1.id === j1.id ? j2 : j1;

      const combinedRevenueAed = (j1.rateAmountAed || 1450) + (j2.rateAmountAed || 1450);
      const combinedAllowanceAed = (j1.driverAllowanceAed || 150) + (j2.driverAllowanceAed || 150);

      let score = 82;
      if (sameZone) score += 15;
      if (windowDiffHours <= 2.0) score += 5;
      if (isWeightCompliant) score += 10;
      else score -= 30;

      candidates.push({
        id: `BOGIE-${j1.id}-${j2.id}`,
        job1: drop1,
        job2: drop2,
        commonTerminal: j1.terminalName,
        zone1,
        zone2,
        sameZone,
        windowDiffHours,
        box1WeightKg,
        box2WeightKg,
        totalPayloadKg,
        isWeightCompliant,
        weightLimitKg,
        weightUtilizationPct,
        recommendedTrailerType: '40FT_FLATBED / BOGIE Multi-Axle Chassis',
        combinedRevenueAed,
        combinedAllowanceAed,
        fuelSavingPct: 45,
        tasSlot: '2-Hr TAS Window (Single Gate Pass)',
        score: Math.min(100, score),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

export async function executeBogiePairDispatch(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    job1Id: string;
    job2Id: string;
    vehicleId: string;
    vehiclePlate: string;
    driverId: string;
    driverName: string;
    trailerId: string;
    trailerPlate: string;
    tokenNumber?: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);

  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id IN ($1, $2) AND tenant_id = $3`,
    args.job1Id,
    args.job2Id,
    args.tenantId,
  );
  if (jobRows.length !== 2) throw new Error('Both 20FT jobs must exist for Bogie pairing');

  const j1 = jobRows.find((r) => String(r.id) === args.job1Id);
  const j2 = jobRows.find((r) => String(r.id) === args.job2Id);
  if (!j1 || !j2) throw new Error('Jobs not found');
  const waitingForToken = [j1, j2].find((j) => isDrayageL2AwaitingDispatchToken(j));
  if (waitingForToken) {
    throw new Error(
      `${String(waitingForToken.job_code)} is waiting for its port token (container in the customer's yard). Book the token before dispatching it.`,
    );
  }

  if (String(j1.container_size) !== '20FT' || String(j2.container_size) !== '20FT') {
    throw new Error('A Bogie trip strictly requires two 20FT containers');
  }

  const trailerRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_trailers WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.trailerId,
    args.tenantId,
  );
  const trailer = trailerRows[0];
  if (trailer) {
    const trType = String(trailer.trailer_type || '');
    if (trType.includes('20FT') && !trType.includes('40FT')) {
      throw new Error(`Trailer ${trailer.plate_number} is a 20FT chassis. A Bogie pair requires a 40FT/45FT Skeletal or Bogie trailer.`);
    }
  }

  const w1 = Number(j1.cargo_weight_kg ?? 14500);
  const w2 = Number(j2.cargo_weight_kg ?? 16200);
  const totalPayload = w1 + w2;
  const isWeightCompliant = totalPayload <= 36000;

  const bogieRef = `BOGIE-${Math.floor(1000 + Math.random() * 9000)}`;
  const token = args.tokenNumber || `DPW-BG-${Math.floor(1000 + Math.random() * 9000)}`;

  for (const [idx, job] of [j1, j2].entries()) {
    const otherJobId = job.id === j1.id ? j2.id : j1.id;
    const dropIndex = idx + 1;

    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET bogie_job_id = $3,
              notes = COALESCE(notes || ' | ', '') || $4,
              priority = 'HIGH',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      job.id,
      args.tenantId,
      otherJobId,
      `Paired in 2x20FT Bogie Dispatch (${bogieRef}) - Drop #${dropIndex}`,
    );

    await assignDrayageJob(db, {
      tenantId: args.tenantId,
      jobId: String(job.id),
      vehicleId: args.vehicleId,
      vehiclePlate: args.vehiclePlate,
      driverId: args.driverId,
      driverName: args.driverName,
      trailerId: args.trailerId,
      trailerPlate: args.trailerPlate,
      tokenNumber: token,
      pcsSlotStart: args.pcsSlotStart,
      pcsSlotEnd: args.pcsSlotEnd,
    });
  }

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'BOGIE_DISPATCH_CREATED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    String(j1.id),
    String(j1.job_code),
    `Dual-20FT Bogie Pair dispatched (${bogieRef}). Total payload: ${totalPayload.toLocaleString()} kg (${isWeightCompliant ? 'Road Compliant' : 'Overweight Risk'}). Token: ${token}`,
    args.actor || 'Dispatcher Console',
  );

  return {
    ok: true,
    bogieRef,
    tokenNumber: token,
    job1Code: String(j1.job_code),
    job2Code: String(j2.job_code),
    totalPayloadKg: totalPayload,
    isWeightCompliant,
  };
}

/**
 * Next-L1 candidates for "Merge + Next L1": unassigned, unlinked L1s collected at the merged L2's return
 * terminal, that fit the truck's chassis, whose DO is still valid after the expected drop time, and whose
 * token slot (if booked) doesn't close before the truck can be there. Ranked; the dispatcher picks.
 */
export async function findMergeNextL1Candidates(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; trailerId?: string | null; now?: Date },
): Promise<{ returnTerminalName: string; expectedDropAt: string; candidates: MergeNextL1Candidate[] }> {
  await ensureDrayageSchema(db);
  const ctx = await loadMergeContext(db, args.tenantId, args.l1JobId, args.trailerId);
  const now = args.now ?? new Date();
  const expectedDrop = estimateMergeDropAt(ctx.distanceKm, now);
  const rows = await queryPendingL1sAtTerminal(db, args.tenantId, args.l1JobId, ctx.returnTerminalId, ctx.returnTerminalName);
  const lineCode = String(ctx.l1.container_number || '').slice(0, 4).toUpperCase();
  const candidates: MergeNextL1Candidate[] = [];
  for (const r of rows) {
    const c = evaluateNextL1Row(r, { trailerType: ctx.trailerType, expectedDrop, now, lineCode });
    // Merge + Next L1 only offers clean fits (no blockers and no timing risks)
    if (c.blockers.length > 0 || c.warnings.length > 0) continue;
    const { blockers: _b, warnings: _w, ...candidate } = c;
    void _b;
    void _w;
    candidates.push(candidate);
  }
  candidates.sort((a, b) => b.score - a.score);
  return { returnTerminalName: ctx.returnTerminalName, expectedDropAt: expectedDrop.toISOString(), candidates };
}

/**
 * Merge an L1's Reassign-to-Yard shunt into its L2: the truck collects the container at the ramp and takes it
 * straight to the return terminal (no yard placement). The L1 closes and the L2 is created and assigned in the
 * same step. With nextL1JobId, the chosen next L1 (same terminal) is chained after the drop as a Port Terminal
 * Reload on the same truck/driver/chassis, which also takes both jobs out of Smart Analysis.
 */
export async function mergeReassignIntoL2(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    l1JobId: string;
    vehicleId: string;
    vehiclePlate: string;
    driverId: string;
    driverName: string;
    trailerId: string;
    trailerPlate: string;
    tokenNumber?: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
    nextL1JobId?: string | null;
    actor?: string;
    /** Remain Coupled → Return to Port: the job's own truck takes it from the coupled ramp / second yard placement. */
    coupledReturn?: boolean;
    /** Coupled return of a reopened L1: the caller checked that its existing L2 can be continued. */
    reopenedL2Checked?: boolean;
    /** The next L1 was already re-checked (planned next job): skip the strict Merge + Next L1 list check. */
    nextL1PreChecked?: boolean;
    /** Port token for the next L1's pickup at the terminal (required with nextL1JobId on a dispatcher merge). */
    nextL1TokenNumber?: string;
  },
) {
  await ensureDrayageSchema(db);
  const ctx = await loadMergeContext(db, args.tenantId, args.l1JobId, args.trailerId);
  const l1 = ctx.l1;
  const l1Code = String(l1.job_code);
  const l1Flags = {
    jobPhase: l1.job_phase ? String(l1.job_phase) : null,
    status: l1.status ? String(l1.status) : null,
    placementLocation: l1.placement_location ? String(l1.placement_location) : null,
    l2Activated: Boolean(l1.l2_activated) && !(args.coupledReturn && args.reopenedL2Checked),
    remainCoupled: Boolean(l1.remain_coupled),
    trailerDetached: Boolean(l1.trailer_detached),
  };
  const fromCoupledYard =
    Boolean(args.coupledReturn) && String(l1.status || '').toUpperCase() === 'REASSIGN_PLACED_AT_YARD';
  if (args.coupledReturn ? !canReturnCoupledJobToPort(l1Flags) : !isMergeableIntoL2(l1Flags)) {
    throw new Error(
      `${l1Code} can't be merged: only an L1 whose container is still at the warehouse ramp (placed, or flagged for Reassign to Yard) can go straight to the port.`,
    );
  }

  // Validate the next L1 up front so nothing is written if it's no longer eligible
  if (args.nextL1JobId && !args.nextL1PreChecked) {
    const { candidates } = await findMergeNextL1Candidates(db, {
      tenantId: args.tenantId,
      l1JobId: args.l1JobId,
      trailerId: args.trailerId,
    });
    if (!candidates.some((c) => c.jobId === args.nextL1JobId)) {
      throw new Error(
        'The selected next L1 is no longer eligible (assigned, linked, a different terminal, or a chassis/DO/slot mismatch). Refresh the list and pick again.',
      );
    }
  }

  // A dispatcher merge must book the port tokens: the L2's empty/FCL drop, and the next L1's pickup if chained.
  // (A driver's Return to Port has nobody to type one in; dispatch books it from Needs next L1.)
  if (!args.coupledReturn) {
    if (!args.tokenNumber?.trim()) {
      throw new Error('Enter the port token for the L2 (drop at the return terminal) before merging.');
    }
    if (args.nextL1JobId && !args.nextL1TokenNumber?.trim()) {
      throw new Error('Enter the port token for the next L1 (pickup at the terminal) before merging.');
    }
  }

  const actor = args.actor || 'Dispatch Console';
  // 1. Close the L1 at the ramp (no yard shunt), or at the yard for a coupled second yard placement
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'READY_FOR_PICKUP',
            placement_location = $4,
            trailer_detached = TRUE,
            notes = COALESCE(notes || ' | ', '') || $3,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.l1JobId,
    args.tenantId,
    args.coupledReturn
      ? `[MERGED_DIRECT_TO_PORT] Remain Coupled: container stayed on the truck and went straight from the ${fromCoupledYard ? 'yard' : 'ramp'} to ${ctx.returnTerminalName}`
      : `[MERGED_DIRECT_TO_PORT] Reassign-to-Yard shunt merged into the L2: container collected at the ramp and taken straight to ${ctx.returnTerminalName}`,
    fromCoupledYard ? 'YARD' : 'RAMP',
  );

  // 2. Create the L2 (also closes the L1 as COMPLETED / L2 activated)
  const act = await activateL2EmptyReturnJob(db, {
    tenantId: args.tenantId,
    l1JobId: args.l1JobId,
    preAssignTractor: false,
    triggerSource: 'MANUAL',
  });
  const l2JobId = String(act.l2JobId);
  const l2JobCode = String(act.l2JobCode);
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET notes = COALESCE(notes || ' | ', '') || $3,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    l2JobId,
    args.tenantId,
    `[MERGED_DIRECT_TO_PORT] Merged from ${l1Code}: collect at the ramp, no yard placement`,
  );

  // 3. Assign: alone, or chained with the next L1 (Port Terminal Reload links and assigns both)
  let nextL1JobCode: string | undefined;
  let chainRef: string | undefined;
  if (args.nextL1JobId) {
    const chain = await executeStreetTurnTriangulation(db, {
      tenantId: args.tenantId,
      l2JobId,
      exportJobId: args.nextL1JobId,
      matchMode: 'PORT_TERMINAL_RELOAD',
      vehicleId: args.vehicleId,
      vehiclePlate: args.vehiclePlate,
      driverId: args.driverId,
      driverName: args.driverName,
      trailerId: args.trailerId,
      trailerPlate: args.trailerPlate,
      tokenNumber: args.tokenNumber,
      exportTokenNumber: args.nextL1TokenNumber?.trim() || undefined,
      pcsSlotStart: args.pcsSlotStart ?? null,
      pcsSlotEnd: args.pcsSlotEnd ?? null,
      actor,
    });
    nextL1JobCode = chain.exportJobCode;
    chainRef = chain.streetTurnRef;
    // Merge + Next L1 by dispatch: the chained L1 stays ASSIGNED behind the L2 and is accepted for the driver
    // when the L2 completes (acceptChainedL1AfterL2).
  } else {
    await assignDrayageJob(db, {
      tenantId: args.tenantId,
      jobId: l2JobId,
      vehicleId: args.vehicleId,
      vehiclePlate: args.vehiclePlate,
      driverId: args.driverId,
      driverName: args.driverName,
      trailerId: args.trailerId,
      trailerPlate: args.trailerPlate,
      tokenNumber: args.tokenNumber ?? '',
      pcsSlotStart: args.pcsSlotStart ?? null,
      pcsSlotEnd: args.pcsSlotEnd ?? null,
      actor,
    });
  }

  // 4. Audit trail on both jobs
  const summary = nextL1JobCode
    ? `Merged ${l1Code} Reassign-to-Yard into ${l2JobCode} (ramp to ${ctx.returnTerminalName}), then ${nextL1JobCode} on the same truck (${chainRef})`
    : `Merged ${l1Code} Reassign-to-Yard into ${l2JobCode} (ramp to ${ctx.returnTerminalName}), no yard shunt`;
  const auditTargets: Array<[string, string]> = [
    [args.l1JobId, l1Code],
    [l2JobId, l2JobCode],
  ];
  for (const [jobId, jobCode] of auditTargets) {
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, 'JOB_MERGED', $5, $6)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      jobId,
      jobCode,
      summary,
      actor,
    );
  }

  return {
    ok: true,
    l1JobCode: l1Code,
    l2JobId,
    l2JobCode,
    returnTerminalName: ctx.returnTerminalName,
    nextL1JobId: args.nextL1JobId ?? undefined,
    nextL1JobCode,
    chainRef,
  };
}

function chainFlagsFromRow(r: Record<string, unknown>) {
  return {
    jobPhase: r.job_phase ? String(r.job_phase) : null,
    jobCode: r.job_code ? String(r.job_code) : null,
    status: r.status ? String(r.status) : null,
    streetTurnJobId: r.street_turn_job_id ? String(r.street_turn_job_id) : null,
    bogieJobId: r.bogie_job_id ? String(r.bogie_job_id) : null,
    trailerDetached: Boolean(r.trailer_detached),
  };
}

export interface ChainAssignedTruck {
  vehicleId: string;
  vehiclePlate: string;
  driverId: string;
  driverName: string;
  trailerId: string;
  trailerPlate: string;
}

function truckFromL2Row(l2: Record<string, unknown>): ChainAssignedTruck | null {
  if (!l2.assigned_vehicle_id || !l2.assigned_driver_id || !l2.assigned_trailer_id) return null;
  return {
    vehicleId: String(l2.assigned_vehicle_id),
    vehiclePlate: String(l2.assigned_vehicle_plate || ''),
    driverId: String(l2.assigned_driver_id),
    driverName: String(l2.assigned_driver_name || ''),
    trailerId: String(l2.assigned_trailer_id),
    trailerPlate: String(l2.assigned_trailer_plate || ''),
  };
}

/**
 * Every pending, unassigned, unlinked L1 collected at the terminal where this L2 drops its container, ranked.
 * Each one carries its blockers (can't be chosen) and warnings (timing risks the dispatcher may accept).
 */
export async function findChainL1Candidates(
  db: DrayageDbClient,
  args: { tenantId: string; l2JobId: string; trailerId?: string | null; now?: Date },
): Promise<{
  l2JobCode: string;
  l2ContainerNumber: string;
  terminalName: string;
  expectedDropAt: string;
  assignedTruck: ChainAssignedTruck | null;
  candidates: ChainL1Candidate[];
}> {
  await ensureDrayageSchema(db);
  const ctx = await loadMergeContext(db, args.tenantId, args.l2JobId, args.trailerId);
  const l2 = ctx.l1; // the context helper loads whichever job id it is given
  const l2JobCode = String(l2.job_code || '');
  if (!isChainableL2(chainFlagsFromRow(l2))) {
    throw new Error(
      `${l2JobCode} can't be chained: only an L2 that hasn't dropped its container yet, and isn't already linked to another job, can take a next L1.`,
    );
  }
  const assignedTruck = truckFromL2Row(l2);
  const now = args.now ?? new Date();
  const stage = getDrayageOperationalStageIndex(String(l2.status || ''), Boolean(l2.trailer_detached), true);
  const expectedDrop = estimateMergeDropAt(stage >= DRAYAGE_L2_STAGE.AT_PORT ? 0 : ctx.distanceKm, now);
  // Chassis check uses the chassis chosen in the window, else the L2's own (an assigned L2 keeps its chassis)
  let trailerType = ctx.trailerType;
  if (assignedTruck && assignedTruck.trailerId !== args.trailerId) {
    trailerType = (await loadMergeContext(db, args.tenantId, args.l2JobId, assignedTruck.trailerId)).trailerType;
  }
  const rows = await queryPendingL1sAtTerminal(db, args.tenantId, args.l2JobId, ctx.returnTerminalId, ctx.returnTerminalName);
  const lineCode = String(l2.container_number || '').slice(0, 4).toUpperCase();
  const candidates = rows.map((r) => evaluateNextL1Row(r, { trailerType, expectedDrop, now, lineCode }));
  candidates.sort((a, b) => {
    const blockedDiff = Number(a.blockers.length > 0) - Number(b.blockers.length > 0);
    if (blockedDiff !== 0) return blockedDiff;
    const warnDiff = Number(a.warnings.length > 0) - Number(b.warnings.length > 0);
    if (warnDiff !== 0) return warnDiff;
    return b.score - a.score;
  });
  return {
    l2JobCode,
    l2ContainerNumber: String(l2.container_number || ''),
    terminalName: ctx.returnTerminalName,
    expectedDropAt: expectedDrop.toISOString(),
    assignedTruck,
    candidates,
  };
}

/**
 * Chain a chosen L1 after an L2 on one truck. If the L2 already has a truck it keeps it (and its progress) and
 * the L1 is assigned to that same truck, driver and chassis; otherwise both go to the truck chosen here.
 * Both jobs are linked as a Port Terminal Reload, which also keeps them out of Smart Analysis pairing.
 */
export async function chainL2WithNextL1(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    l2JobId: string;
    l1JobId: string;
    vehicleId?: string;
    vehiclePlate?: string;
    driverId?: string;
    driverName?: string;
    trailerId?: string;
    trailerPlate?: string;
    /** Port token for the chained L1's pickup at the terminal (required). */
    tokenNumber?: string;
    /** Port token for the L2's drop; required unless the L2 already has one. */
    l2TokenNumber?: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);
  const actor = args.actor || 'Dispatcher';
  const l2Rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l2JobId,
    args.tenantId,
  );
  const l2 = l2Rows[0];
  if (!l2) throw new Error('L2 job not found');

  const truckOnL2 = truckFromL2Row(l2);
  const truck: ChainAssignedTruck | null =
    truckOnL2 ??
    (args.vehicleId && args.driverId && args.trailerId
      ? {
          vehicleId: args.vehicleId,
          vehiclePlate: args.vehiclePlate || '',
          driverId: args.driverId,
          driverName: args.driverName || '',
          trailerId: args.trailerId,
          trailerPlate: args.trailerPlate || '',
        }
      : null);
  if (!truck) throw new Error('Choose a prime mover, driver and chassis for the chained jobs');

  const { l2JobCode, terminalName, candidates } = await findChainL1Candidates(db, {
    tenantId: args.tenantId,
    l2JobId: args.l2JobId,
    trailerId: truck.trailerId,
  });
  const pick = candidates.find((c) => c.jobId === args.l1JobId);
  if (!pick) {
    throw new Error(
      `That L1 can't be chained after ${l2JobCode}: it must be a pending, unassigned L1 collected at ${terminalName} and not linked to another job. Refresh and pick again.`,
    );
  }
  if (pick.blockers.length > 0) {
    throw new Error(`${pick.jobCode} can't be chained: ${pick.blockers.join('; ')}`);
  }
  // Both port tokens are mandatory: the L2's drop and the chained L1's pickup
  const l1Token = args.tokenNumber?.trim() || '';
  const l2Token = args.l2TokenNumber?.trim() || String(l2.token_number || l2.pcs_token_number || '').trim();
  if (!l1Token) throw new Error('Enter the port token for the L1 (pickup at the terminal) before chaining.');
  if (!l2Token) throw new Error('Enter the port token for the L2 (drop at the terminal) before chaining.');

  // Record the L2's drop token when dispatch entered or corrected it
  if (args.l2TokenNumber?.trim() && args.l2TokenNumber.trim() !== String(l2.token_number || '').trim()) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET token_number = $3, pcs_token_number = $3, pcs_token_status = 'BOOKED', updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.l2JobId,
      args.tenantId,
      l2Token,
    );
  }

  const chain = await executeStreetTurnTriangulation(db, {
    tenantId: args.tenantId,
    l2JobId: args.l2JobId,
    exportJobId: args.l1JobId,
    matchMode: 'PORT_TERMINAL_RELOAD',
    skipL2Assign: Boolean(truckOnL2),
    vehicleId: truck.vehicleId,
    vehiclePlate: truck.vehiclePlate || undefined,
    driverId: truck.driverId,
    driverName: truck.driverName || undefined,
    trailerId: truck.trailerId,
    trailerPlate: truck.trailerPlate || undefined,
    tokenNumber: l2Token,
    exportTokenNumber: l1Token,
    pcsSlotStart: args.pcsSlotStart ?? pick.pcsSlotStart,
    pcsSlotEnd: args.pcsSlotEnd ?? pick.pcsSlotEnd,
    actor,
  });

  // The chained L1 stays ASSIGNED behind the L2 and is accepted for the driver when the L2 completes
  // (acceptChainedL1AfterL2).

  const summary =
    `Chained ${pick.jobCode} after ${l2JobCode} on ${truck.vehiclePlate || 'the same truck'} ` +
    `(drop at ${terminalName}, then load ${pick.containerNumber}; ${chain.streetTurnRef})` +
    (pick.warnings.length > 0 ? `. Accepted risks: ${pick.warnings.join('; ')}` : '');
  for (const [jobId, jobCode] of [
    [args.l2JobId, l2JobCode],
    [args.l1JobId, pick.jobCode],
  ] as Array<[string, string]>) {
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, 'JOBS_CHAINED', $5, $6)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      jobId,
      jobCode,
      summary,
      actor,
    );
  }

  // An L2 waiting at Awaiting Token now has its drop token: let the driver go, and tell them the next job.
  const tokenGate = await releaseDrayageAwaitingTokenGate(db, {
    tenantId: args.tenantId,
    jobId: args.l2JobId,
    tokenNumber: l2Token,
    actor,
    nextL1JobCode: pick.jobCode,
  });

  return {
    ok: true,
    l2JobCode,
    l1JobCode: pick.jobCode,
    tokenGate,
    terminalName,
    chainRef: chain.streetTurnRef,
    vehiclePlate: truck.vehiclePlate,
    keptExistingTruck: Boolean(truckOnL2),
    warnings: pick.warnings,
  };
}
