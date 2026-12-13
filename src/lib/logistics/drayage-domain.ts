import crypto from 'crypto';
import type {
  DrayageDbClient,
  StreetTurnMatch,
  DrayageJob,
  BogiePairCandidate,
  DrayageTrackingPortalRole,
} from './drayage/types';
import {
  DRAYAGE_REMAIN_COUPLED,
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_YARD,
  DRAYAGE_SHUNTING_TO_RAMP,
  DRAYAGE_RETURN_TO_PORT,
  DRAYAGE_TOKEN_MISSING,
  DRAYAGE_AWAITING_TOKEN,
  DRAYAGE_NEXT_JOB_AUTO_CHAINED,
  DRAYAGE_L1_STAGE,
  DRAYAGE_L2_STAGE,
} from './drayage/types';
import {
  isDrayageJobCoupled,
  canReturnCoupledJobToPort,
  resolveCoupledReturnLabel,
  drayageStatusRequiresTruck,
  isDrayageJobWithoutTruck,
  isDrayageReassignStatus,
  getDrayageOperationalStageIndex,
  doesDrayageJobRequireInspection,
  isDrayagePodRequired,
  resolveDirectionalReassignStatus,
  isDrayageL2AwaitingDispatchToken,
  toDrayageCustomerMilestoneStage,
} from './drayage/status-rules';
import {
  resolveOperationalMilestoneLocation,
  resolveUaePlaceNameFromCoords,
  computeHaversineKm,
} from './drayage/locations';
import {
  ensureDrayageSchema,
  sendDispatchChatMessage,
  getWarehouseZoneName,
  detectShippingLine,
} from './drayage/shared';
import { getTenantAutomationConfig, isWithinDispatcherHours } from './drayage/automation-config';
import { getDrayageWorkspaceData } from './drayage/workspace';
import { assignDrayageJob } from './drayage/jobs';
import { getTenantAutoL2DispatchEnabled, activateL2EmptyReturnJob } from './drayage/l2-automation';
import type { ChainL1Candidate, MergeNextL1Candidate } from './drayage/merge-chain-rules';
import {
  evaluateNextL1Row,
  estimateMergeDropAt,
  isMergeableIntoL2,
  isChainableL2,
} from './drayage/merge-chain-rules';
import { releaseDrayageAwaitingTokenGate } from './drayage/pcs-edi';
import {
  dispatchDrayageCustomerMilestoneAlert,
  isRampLinkActive,
  isCustomerOrClientLinkActive,
} from './drayage/public-tracking';
import { COUPLED_PLACEMENT_STATUSES } from './drayage/internal/rules';
import {
  logDrayageStatus,
  releasePlannedNextJob,
  recheckPlannedNextL1,
  pickAutoChainNextL1,
  preAcceptChainedL1,
  loadPlanContext,
  queryPendingL1sAtTerminal,
  loadMergeContext,
} from './drayage/internal/db';

export * from './drayage/types';
export * from './drayage/status-rules';
export * from './drayage/locations';
export * from './drayage/shared';
export * from './drayage/automation-config';
export * from './drayage/workspace';
export * from './drayage/jobs';
export * from './drayage/l2-automation';
export * from './drayage/merge-chain-rules';
export * from './drayage/pcs-edi';
export * from './drayage/allowances';
export * from './drayage/public-tracking';

type DrayageStatusUpdateArgs = {
  tenantId: string;
  jobId: string;
  status: string;
  placementLocation?: 'RAMP' | 'YARD' | null;
  detachTrailer?: boolean;
  etcTime?: string | null;
  notes?: string;
  actor?: string;
  latitude?: number | null;
  longitude?: number | null;
  location?: string | null;
  operatorOverride?: boolean;
};

type DrayageStatusUpdateResult = {
  ok: true;
  status: string;
  etcTime: string | null;
  l2JobId?: string;
  l2JobCode?: string;
  /** Return to Port: the planned next L1 that was chained on the same truck. */
  nextL1JobCode?: string;
  /** Return to Port: why the planned next L1 could not be started (it was released instead). */
  plannedNextReleasedReason?: string;
};

const REMAIN_COUPLED_ACTIONS = new Set([
  DRAYAGE_REMAIN_COUPLED,
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_YARD,
  DRAYAGE_SHUNTING_TO_RAMP,
  DRAYAGE_RETURN_TO_PORT,
]);

/** Minutes the truck has been coupled at the customer (null when the coupling time is unknown). */
function minutesCoupledSince(coupledAt: unknown, now: Date = new Date()): number | null {
  if (!coupledAt) return null;
  const t = new Date(String(coupledAt)).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now.getTime() - t) / 60000));
}

/**
 * Remain Coupled actions on an L1 at the customer. Returns null for any other status, which then goes
 * through the regular state machine. Rules (L1 → L2 Workflow with Remain Coupled):
 * - REMAIN_COUPLED: at a placement (Placed @ Ramp / Yard, first or shunted), instead of Trailer Detached.
 *   The status stays; the flag keeps the truck, driver and chassis on the job and the ETC never frees them.
 * - UNLOAD_LOAD_COMPLETE: coupled at the ramp and the customer is done. Waiting time is recorded.
 * - SHUNTING_TO_YARD (Move to Yard): after Unloading/Loading Complete, same driver, a reason is required.
 * - SHUNTING_TO_RAMP (Move to Ramp): coupled at the first yard placement, same driver.
 * - RETURN_TO_PORT: after Unloading/Loading Complete, or coupled at the second yard placement. The job
 *   becomes the L2 on the same truck, already at Container Picked.
 */
async function applyRemainCoupledAction(
  db: DrayageDbClient,
  args: DrayageStatusUpdateArgs,
  job: Record<string, unknown>,
): Promise<DrayageStatusUpdateResult | null> {
  const action = String(args.status || '').trim().toUpperCase();
  if (!REMAIN_COUPLED_ACTIONS.has(action)) return null;

  const jobCode = String(job.job_code || '');
  const isL2 =
    String(job.job_phase || '').toUpperCase() === 'L2' || jobCode.toUpperCase().includes('-L2');
  if (isL2) {
    throw new Error(`${jobCode}: Remain Coupled steps only apply to the L1 delivery to the customer.`);
  }
  const current = String(job.status || '').trim().toUpperCase();
  const coupled = isDrayageJobCoupled(job);
  const isExport = String(job.shipment_type || 'IMPORT').toUpperCase() === 'EXPORT';
  const work = isExport ? 'loading' : 'unloading';
  const actor = args.actor || 'Dispatch Console';
  const etcTime = job.etc_time ? new Date(String(job.etc_time)).toISOString() : null;
  const reason = String(args.notes || '').trim();

  if (action === DRAYAGE_REMAIN_COUPLED) {
    if (!COUPLED_PLACEMENT_STATUSES.has(current)) {
      throw new Error(`${jobCode} can only remain coupled when it has just been placed at the ramp or yard (now ${current}).`);
    }
    if (Boolean(job.trailer_detached)) {
      throw new Error(`${jobCode}: the trailer is already detached, so it can't remain coupled.`);
    }
    if (coupled) return { ok: true, status: current, etcTime };
    const atYard = current === 'PLACED_AT_YARD' || current === 'REASSIGN_PLACED_AT_YARD';
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET remain_coupled = TRUE,
              coupled_at = NOW(),
              trailer_detached = FALSE,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
    );
    if (job.assigned_trailer_id) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_trailers
            SET master_status = 'IN_USE',
                operational_status = $3,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        String(job.assigned_trailer_id),
        args.tenantId,
        atYard ? 'COUPLED_AT_YARD' : 'COUPLED_AT_RAMP',
      );
    }
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: args.jobId,
      jobCode,
      status: DRAYAGE_REMAIN_COUPLED,
      notes: [
        atYard
          ? 'Trailer remains coupled at the yard: truck, driver and chassis stay on this job'
          : `Trailer remains coupled at the ramp (live ${work}): truck, driver and chassis stay on this job`,
        reason,
      ]
        .filter(Boolean)
        .join(' · '),
      actor,
    });
    return { ok: true, status: current, etcTime };
  }

  if (action === DRAYAGE_UNLOAD_LOAD_COMPLETE) {
    if (!coupled || !['PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP'].includes(current)) {
      throw new Error(`${jobCode}: ${isExport ? 'Loading' : 'Unloading'} Complete is only for a container that remains coupled at the ramp.`);
    }
    const waited = minutesCoupledSince(job.coupled_at);
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET status = $3,
              placement_location = 'RAMP',
              unload_complete_at = NOW(),
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
      DRAYAGE_UNLOAD_LOAD_COMPLETE,
    );
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: args.jobId,
      jobCode,
      status: DRAYAGE_UNLOAD_LOAD_COMPLETE,
      notes: [
        `${isExport ? 'Loading' : 'Unloading'} complete while coupled${waited !== null ? ` (waited ${waited} min at the ramp)` : ''}; awaiting return`,
        reason,
      ]
        .filter(Boolean)
        .join(' · '),
      actor,
    });
    return { ok: true, status: DRAYAGE_UNLOAD_LOAD_COMPLETE, etcTime };
  }

  if (action === DRAYAGE_SHUNTING_TO_YARD) {
    if (current !== DRAYAGE_UNLOAD_LOAD_COMPLETE) {
      throw new Error(`${jobCode}: Move to Yard is only available after ${isExport ? 'Loading' : 'Unloading'} Complete.`);
    }
    if (!reason) {
      throw new Error('Give a reason for moving the container to the yard instead of returning it to the port.');
    }
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET status = $3,
              placement_location = 'RAMP',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
      DRAYAGE_SHUNTING_TO_YARD,
    );
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: args.jobId,
      jobCode,
      status: DRAYAGE_SHUNTING_TO_YARD,
      notes: `Move to Yard by the same driver (no reassign) · Reason: ${reason}`,
      actor,
    });
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: job,
      reason: `${jobCode} moved to the yard instead of returning to the port (${reason})`,
      actor,
    });
    return { ok: true, status: DRAYAGE_SHUNTING_TO_YARD, etcTime };
  }

  if (action === DRAYAGE_SHUNTING_TO_RAMP) {
    if (!coupled || current !== 'PLACED_AT_YARD') {
      throw new Error(`${jobCode}: Move to Ramp is only for a container that remains coupled at the yard.`);
    }
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET status = $3,
              placement_location = 'YARD',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
      DRAYAGE_SHUNTING_TO_RAMP,
    );
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: args.jobId,
      jobCode,
      status: DRAYAGE_SHUNTING_TO_RAMP,
      notes: ['Move to Ramp by the same driver (no reassign)', reason].filter(Boolean).join(' · '),
      actor,
    });
    return { ok: true, status: DRAYAGE_SHUNTING_TO_RAMP, etcTime };
  }

  // RETURN_TO_PORT
  const res = await returnCoupledJobToPort(db, { tenantId: args.tenantId, l1JobId: args.jobId, actor });
  return {
    ok: true,
    status: 'COMPLETED',
    etcTime,
    l2JobId: res.l2JobId,
    l2JobCode: res.l2JobCode,
    nextL1JobCode: res.nextL1JobCode,
    plannedNextReleasedReason: res.plannedNextReleasedReason,
  };
}

/**
 * Remain Coupled → Return Empty / FCL to Port: Merge → Port on the job's own truck, driver and chassis.
 * The L1 closes, the L2 is created and assigned to the same truck, and starts at Container Picked because
 * the container is already on the chassis (no separate pickup at the ramp).
 */
export async function returnCoupledJobToPort(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; actor?: string },
) {
  await ensureDrayageSchema(db);
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l1JobId,
    args.tenantId,
  );
  const l1 = rows[0];
  if (!l1) throw new Error('Drayage job not found');
  const l1Code = String(l1.job_code || '');
  if (
    !canReturnCoupledJobToPort({
      jobPhase: l1.job_phase ? String(l1.job_phase) : null,
      status: l1.status ? String(l1.status) : null,
      remainCoupled: Boolean(l1.remain_coupled),
      trailerDetached: Boolean(l1.trailer_detached),
      l2Activated: Boolean(l1.l2_activated),
    })
  ) {
    throw new Error(
      `${l1Code} can't return to the port yet: it must be coupled and ${
        String(l1.shipment_type || '').toUpperCase() === 'EXPORT' ? 'loading' : 'unloading'
      } must be complete (or it must remain coupled at the yard).`,
    );
  }
  if (!l1.assigned_vehicle_id || !l1.assigned_driver_id || !l1.assigned_trailer_id) {
    throw new Error(`${l1Code} has no truck, driver or chassis on it, so it can't return to the port on the same truck.`);
  }
  const actor = args.actor || 'Driver App';

  // Phase 2: re-check the planned next L1 now (still pending and unassigned, DO valid, chassis fits). If it
  // still fits it is chained on this truck after the drop; otherwise it is released for normal dispatch.
  let plannedNextL1Id: string | null = null;
  let plannedNextReleasedReason: string | undefined;
  if (l1.planned_next_l1_id) {
    const check = await recheckPlannedNextL1(db, { tenantId: args.tenantId, sourceJob: l1 });
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: l1,
      reason: check.ok
        ? `${l1Code} is returning to the port: starting the planned next job`
        : `${l1Code} is returning to the port but the planned next job no longer fits: ${check.reason}`,
      actor,
      started: check.ok,
    });
    if (check.ok) plannedNextL1Id = check.nextL1JobId;
    else plannedNextReleasedReason = check.reason;
  }

  // Phase 3: outside dispatcher hours, with auto-chain on and nothing planned (or the plan no longer fits),
  // chain the best clean L1 at the return terminal.
  let autoChained = false;
  let autoChainSkippedReason: string | undefined;
  let offHoursWindow = '';
  if (!plannedNextL1Id) {
    const cfg = await getTenantAutomationConfig(db, args.tenantId);
    offHoursWindow = `${cfg.dispatcherHoursStart}–${cfg.dispatcherHoursEnd}`;
    if (cfg.autoChainOffHours && !isWithinDispatcherHours(cfg)) {
      const pick = await pickAutoChainNextL1(db, { tenantId: args.tenantId, sourceJob: l1 });
      if (pick.ok) {
        plannedNextL1Id = pick.nextL1JobId;
        autoChained = true;
      } else {
        autoChainSkippedReason = pick.reason;
      }
    }
  }

  // Keep the next L1's own booked token (if any) instead of a placeholder
  let nextL1OwnToken = '';
  if (plannedNextL1Id) {
    const nextRows = await db
      .$queryRawUnsafe<Array<{ token_number: string | null; pcs_token_number: string | null }>>(
        `SELECT token_number, pcs_token_number FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        plannedNextL1Id,
        args.tenantId,
      )
      .catch(() => []);
    nextL1OwnToken = String(nextRows[0]?.pcs_token_number || nextRows[0]?.token_number || '').trim();
  }

  const merged = await mergeReassignIntoL2(db, {
    tenantId: args.tenantId,
    l1JobId: args.l1JobId,
    vehicleId: String(l1.assigned_vehicle_id),
    vehiclePlate: String(l1.assigned_vehicle_plate || ''),
    driverId: String(l1.assigned_driver_id),
    driverName: String(l1.assigned_driver_name || ''),
    trailerId: String(l1.assigned_trailer_id),
    trailerPlate: String(l1.assigned_trailer_plate || ''),
    actor,
    coupledReturn: true,
    nextL1JobId: plannedNextL1Id,
    nextL1PreChecked: Boolean(plannedNextL1Id),
    nextL1TokenNumber: nextL1OwnToken || undefined,
  });

  // Nobody typed a port token: flag the new L2 (and a chained L1 without its own token) for dispatch to book
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs SET pcs_token_status = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
    merged.l2JobId,
    args.tenantId,
    DRAYAGE_TOKEN_MISSING,
  );
  if (plannedNextL1Id && merged.nextL1JobCode && !nextL1OwnToken) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET pcs_token_status = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      plannedNextL1Id,
      args.tenantId,
      DRAYAGE_TOKEN_MISSING,
    );
  }

  // The container is already on this truck's chassis, but nobody has booked the port token yet: the L2 waits at
  // Awaiting Token (the driver stays at the customer) until dispatch books it, then moves on to Container Picked.
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = $3,
            trailer_detached = FALSE,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    merged.l2JobId,
    args.tenantId,
    DRAYAGE_AWAITING_TOKEN,
  );
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs SET remain_coupled = FALSE, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
    args.l1JobId,
    args.tenantId,
  );
  // The chained next L1 (planned or automatic) arrives pre-accepted
  if (plannedNextL1Id && merged.nextL1JobCode) {
    await preAcceptChainedL1(db, {
      tenantId: args.tenantId,
      jobId: plannedNextL1Id,
      jobCode: merged.nextL1JobCode,
      reason: `chained after ${merged.l2JobCode} on ${String(l1.assigned_vehicle_plate || 'the same truck')}`,
    });
    if (autoChained) {
      await logDrayageStatus(db, {
        tenantId: args.tenantId,
        jobId: plannedNextL1Id,
        jobCode: merged.nextL1JobCode,
        status: DRAYAGE_NEXT_JOB_AUTO_CHAINED,
        notes: `Auto-chained outside dispatcher hours (${offHoursWindow}) after ${merged.l2JobCode} on ${String(l1.assigned_vehicle_plate || 'the same truck')} (${String(l1.assigned_driver_name || 'driver')}). Undo is possible until Container Picked.`,
        actor: 'System (off-hours auto-chain)',
      });
    }
  } else if (autoChainSkippedReason) {
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: merged.l2JobId,
      jobCode: merged.l2JobCode,
      status: 'NEXT_JOB_NOT_FOUND',
      notes: `Outside dispatcher hours: no next L1 was chained (${autoChainSkippedReason}). The truck is free after its drop.`,
      actor: 'System (off-hours auto-chain)',
    });
  }

  const label = resolveCoupledReturnLabel(l1.shipment_type ? String(l1.shipment_type) : null);
  await logDrayageStatus(db, {
    tenantId: args.tenantId,
    jobId: merged.l2JobId,
    jobCode: merged.l2JobCode,
    status: DRAYAGE_AWAITING_TOKEN,
    notes: `${label} from ${l1Code} (Remain Coupled): container already on the truck. Waiting for dispatch to book the port token`,
    actor,
  });
  return {
    ok: true as const,
    l1JobCode: l1Code,
    l2JobId: merged.l2JobId,
    l2JobCode: merged.l2JobCode,
    nextL1JobCode: merged.nextL1JobCode,
    plannedNextReleasedReason,
    autoChained,
  };
}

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

export async function updateDrayageJobExecutionStatus(
  db: DrayageDbClient,
  args: DrayageStatusUpdateArgs,
): Promise<DrayageStatusUpdateResult> {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const currentStatus = String(job.status || '');
  const currentStatusUpper = currentStatus.toUpperCase();
  const requestedStatusUpper = String(args.status || '').toUpperCase();

  // A job with no truck and no driver can't be assigned, accepted or moving. Setting those statuses by
  // hand made the queue show "ASSIGNED" jobs that no driver had. Re-saving the current status (Edit Job)
  // is still allowed, so a job already in that state can be edited or moved back to PENDING.
  if (
    requestedStatusUpper !== currentStatusUpper &&
    drayageStatusRequiresTruck(requestedStatusUpper) &&
    isDrayageJobWithoutTruck(job)
  ) {
    throw new Error(
      `${String(job.job_code || 'This job')} has no truck or driver. Use Assign Fleet to assign a truck and driver before setting ${args.status}.`,
    );
  }

  // Awaiting Token: only booking the port token (or a dispatcher override) moves the L2 on.
  if (
    currentStatusUpper === DRAYAGE_AWAITING_TOKEN &&
    requestedStatusUpper !== currentStatusUpper &&
    !args.operatorOverride
  ) {
    throw new Error(
      `${String(job.job_code || 'This job')} is waiting for the port token. Stay with the container: the job moves on by itself as soon as dispatch books the token.`,
    );
  }

  let placement = args.placementLocation ?? (job.placement_location ? String(job.placement_location) : null);
  let detached = args.detachTrailer !== undefined ? args.detachTrailer : Boolean(job.trailer_detached);

  // Determine previous origin placement status from status logs (LogiXL-Connect status_helper.go pattern)
  const prevOriginRows = await db
    .$queryRawUnsafe<Array<{ status: string }>>(
      `SELECT status
         FROM logistics_drayage_status_logs
        WHERE job_id = $1 AND tenant_id = $2
          AND status NOT IN (
            'CONTAINER_DETACHED', 'TRAILER_DETACHED', 'REASSIGN_TRAILER_DETACHED',
            'READY_FOR_PICKUP', 'PHOTO_UPLOADED', 'INSPECTION_SKIPPED', 'POD_SKIPPED',
            'INSPECTION_REPORTED', 'TRAILER_ATTACHED', 'ACCEPTED',
            'RE-ASSIGNED', 'ASSIGNED', 'L2_ACTIVATED', 'ETC_EXTENDED',
            'GPS_BREADCRUMB', 'EPOD_SIGNED', 'POD_SIGNED', 'EPOD_CAPTURED',
            'POD_SIGNED / EPOD_CAPTURED', 'RETURN_TERMINAL_CHANGED', 'JOB_EDITED',
            'DRIVER_EXPENSE_RECEIPT', 'REMAIN_COUPLED', 'UNLOAD_LOAD_COMPLETE',
            'SHUNTING_TO_YARD', 'SHUNTING_TO_RAMP', 'COUPLED_TRUCK_OVERDUE',
            'NEXT_JOB_PLANNED', 'NEXT_JOB_RELEASED', 'NEXT_JOB_STARTED',
            'NEXT_JOB_AUTO_CHAINED', 'NEXT_JOB_UNDONE', 'NEXT_JOB_NOT_FOUND', 'TOKEN_BOOKED',
            'AWAITING_TOKEN', 'L2_TOKEN_PREBOOKED'
          )
        ORDER BY created_at DESC
        LIMIT 1`,
      args.jobId,
      args.tenantId,
    )
    .catch(() => []);
  const prevOriginStatus = String(prevOriginRows[0]?.status || currentStatusUpper).toUpperCase();

  // Remain Coupled actions (Remain Coupled, Unloading/Loading Complete, Move to Yard/Ramp, Return to Port)
  // have their own rules and never go through the detach / ETC reassign state machine below.
  const coupledResult = await applyRemainCoupledAction(db, args, job);
  if (coupledResult) return coupledResult;
  const wasCoupled = isDrayageJobCoupled(job);

  const isReassignTransition =
    isDrayageReassignStatus(currentStatusUpper) ||
    isDrayageReassignStatus(requestedStatusUpper) ||
    [
      'FCL_REASSIGN',
      'MT_REASSIGN',
      'RE-ASSIGNED',
      'TRAILER_DETACHED',
      'CONTAINER_DETACHED',
      'REASSIGN_TRAILER_DETACHED',
    ].includes(currentStatusUpper) ||
    requestedStatusUpper.startsWith('REASSIGN_') ||
    requestedStatusUpper === 'TRAILER_ATTACHED' ||
    requestedStatusUpper === 'ACCEPTED';

  const isL2Job =
    String(job.job_phase || '').toUpperCase() === 'L2' ||
    String(job.job_code || '').toUpperCase().includes('-L2');
  const currentStage = getDrayageOperationalStageIndex(
    currentStatus,
    Boolean(job.trailer_detached),
    isL2Job,
  );
  const targetStage = getDrayageOperationalStageIndex(args.status, detached, isL2Job);
  const jobRequiresInspection = doesDrayageJobRequireInspection({
    ...job,
    status: currentStatus,
    jobPhase: job.job_phase ? String(job.job_phase) : null,
    jobCode: job.job_code ? String(job.job_code) : null,
    trailerDetached: Boolean(job.trailer_detached),
  });
  const isGreenChannelInspectionBypass =
    !jobRequiresInspection &&
    ((!isL2Job &&
      currentStage === DRAYAGE_L1_STAGE.CONTAINER_PICKED &&
      targetStage === DRAYAGE_L1_STAGE.EN_ROUTE_WAREHOUSE) ||
      (isL2Job &&
        currentStage === DRAYAGE_L2_STAGE.AT_PORT &&
        targetStage === DRAYAGE_L2_STAGE.DROPPED));
  // POD stage (L2 only, optional): flagged → must capture a POD before leaving the ramp;
  // not flagged → Container Picked may jump straight to En Route Terminal.
  const jobRequiresPod = isL2Job && isDrayagePodRequired(job);
  const podCaptured = Boolean(job.pod_signed_at);
  const isNoPodBypass =
    isL2Job &&
    !jobRequiresPod &&
    currentStage === DRAYAGE_L2_STAGE.CONTAINER_PICKED &&
    targetStage === DRAYAGE_L2_STAGE.EN_ROUTE_TERMINAL;

  if (
    jobRequiresPod &&
    !podCaptured &&
    !args.operatorOverride &&
    currentStage <= DRAYAGE_L2_STAGE.AWAITING_POD &&
    targetStage > DRAYAGE_L2_STAGE.AWAITING_POD &&
    args.status !== currentStatus &&
    !isReassignTransition
  ) {
    throw new Error(
      `POD required: container ${String(job.container_number || '')} is flagged for Proof of Delivery. Capture the POD at the ramp (Awaiting POD) before moving to ${args.status}.`,
    );
  }

  if (args.status !== currentStatus && !isReassignTransition && !args.operatorOverride) {
    if (currentStage >= 1 && targetStage >= 1) {
      if (targetStage < currentStage) {
        throw new Error(
          `Cannot revert job status backward from ${currentStatus} (Stage ${currentStage}) to ${args.status} (Stage ${targetStage}).`,
        );
      }
      const isDispatchConsole = !args.actor || args.actor === 'Dispatch Console';
      if (
        isDispatchConsole &&
        targetStage > currentStage + 1 &&
        !isGreenChannelInspectionBypass &&
        !isNoPodBypass
      ) {
        throw new Error(
          `Sequential stage progression required: cannot skip from Stage ${currentStage} (${currentStatus}) directly to Stage ${targetStage} (${args.status}).`,
        );
      }
    }
  }

  // Directional Reassign & Terminal Completion State Machine:
  // 1. L1 PLACED_AT_YARD + Detach -> FCL_Reassign to Ramp (IMPORT) / MT_Reassign to Ramp (EXPORT)
  // 2. L1 PLACED_AT_RAMP / REASSIGN_PLACED_AT_RAMP + First ETC Alert (<= 15m) -> MT_Reassign to Yard (IMPORT) / FCL_Reassign to Yard (EXPORT)
  // 3. REASSIGN_PLACED_AT_YARD + Detach -> READY_FOR_PICKUP (immediately eligible for L2)
  // 4. CONTAINER_DROPPED / EMPTY_DEPOSITED / CONTAINER_DELIVERED -> COMPLETED
  const jobShipmentType = String(job.shipment_type || 'IMPORT').toUpperCase() === 'EXPORT' ? 'EXPORT' : 'IMPORT';
  let effectiveStatus: string = requestedStatusUpper;
  if (['CONTAINER_DROPPED', 'EMPTY_DEPOSITED', 'CONTAINER_DELIVERED', 'COMPLETED'].includes(requestedStatusUpper)) {
    effectiveStatus = 'COMPLETED';
  } else if (isDrayageReassignStatus(requestedStatusUpper)) {
    if (requestedStatusUpper.includes('TO RAMP') || requestedStatusUpper.includes('TO_RAMP')) {
      effectiveStatus = resolveDirectionalReassignStatus({ originLocation: 'YARD', shipmentType: jobShipmentType });
      placement = 'YARD';
    } else if (requestedStatusUpper.includes('TO YARD') || requestedStatusUpper.includes('TO_YARD')) {
      effectiveStatus = resolveDirectionalReassignStatus({ originLocation: 'RAMP', shipmentType: jobShipmentType });
      placement = 'RAMP';
    } else {
      effectiveStatus = resolveDirectionalReassignStatus({
        originLocation: String(placement || 'RAMP').toUpperCase() === 'YARD' ? 'YARD' : 'RAMP',
        shipmentType: jobShipmentType,
      });
    }
  }
  const isDetachSignal =
    ['CONTAINER_DETACHED', 'TRAILER_DETACHED', 'REASSIGN_TRAILER_DETACHED'].includes(requestedStatusUpper) ||
    (detached && ['PLACED_AT_YARD', 'REASSIGN_PLACED_AT_YARD'].includes(requestedStatusUpper));

  if (isDetachSignal) {
    detached = true;
    const isReassignYardDrop =
      requestedStatusUpper === 'REASSIGN_PLACED_AT_YARD' ||
      prevOriginStatus === 'REASSIGN_PLACED_AT_YARD' ||
      currentStatusUpper === 'REASSIGN_PLACED_AT_YARD' ||
      (requestedStatusUpper === 'REASSIGN_TRAILER_DETACHED' &&
        (String(placement || '').toUpperCase() === 'YARD' || prevOriginStatus === 'REASSIGN_PLACED_AT_YARD'));
    const isInitialYardDrop =
      !isReassignYardDrop &&
      (requestedStatusUpper === 'PLACED_AT_YARD' ||
        prevOriginStatus === 'PLACED_AT_YARD' ||
        currentStatusUpper === 'PLACED_AT_YARD');

    if (isReassignYardDrop) {
      effectiveStatus = 'READY_FOR_PICKUP';
      if (!placement) placement = 'YARD';
    } else if (String(job.job_phase || 'L1') === 'L1' && isInitialYardDrop) {
      effectiveStatus = resolveDirectionalReassignStatus({
        originLocation: 'YARD',
        shipmentType: jobShipmentType,
      });
      placement = 'YARD';
    } else if (requestedStatusUpper === 'REASSIGN_TRAILER_DETACHED') {
      placement = 'RAMP';
    }
  }

  const isRampPlacement =
    effectiveStatus === 'PLACED_AT_RAMP' ||
    effectiveStatus === 'REASSIGN_PLACED_AT_RAMP' ||
    (detached && placement === 'RAMP') ||
    effectiveStatus === 'CONTAINER_DETACHED';

  // Handle ETC (Estimated Time of Completion for container offloading / destuffing)
  let effectiveEtcTime: string | null = null;
  if (args.etcTime) {
    try {
      effectiveEtcTime = new Date(args.etcTime).toISOString();
    } catch {
      effectiveEtcTime = new Date(Date.now() + 3 * 3600000).toISOString();
    }
  } else if (isRampPlacement) {
    // If not explicitly provided by driver, fallback to standard 3-hour destuffing SLA
    effectiveEtcTime = job.etc_time ? new Date(String(job.etc_time)).toISOString() : new Date(Date.now() + 3 * 3600000).toISOString();
  } else if (job.etc_time) {
    effectiveEtcTime = new Date(String(job.etc_time)).toISOString();
  }

  let effectiveEtcAlertStatus: string | null = null;
  if (effectiveEtcTime) {
    const minsLeft = Math.ceil((new Date(effectiveEtcTime).getTime() - Date.now()) / 60000);
    if (minsLeft <= 0) {
      effectiveEtcAlertStatus = 'EXPIRED';
    } else if (minsLeft <= 15) {
      effectiveEtcAlertStatus = 'T15_WARNING';
    } else {
      effectiveEtcAlertStatus = 'NEW';
    }
    // A truck that remains coupled is never freed by the ETC: dispatch gets the coupled-truck alert instead.
    const staysCoupled = wasCoupled && !detached;
    if (
      String(job.job_phase || 'L1') === 'L1' &&
      isRampPlacement &&
      !staysCoupled &&
      minsLeft <= 15 &&
      (detached || minsLeft <= 0)
    ) {
      effectiveStatus = resolveDirectionalReassignStatus({
        originLocation: 'RAMP',
        shipmentType: jobShipmentType,
      });
      placement = 'RAMP';
    }
  }

  // Interpolate GPS coordinates depending on stage (or use live driver GPS coordinates if supplied)
  const existingLat = job.current_lat != null ? Number(job.current_lat) : null;
  const existingLng = job.current_lng != null ? Number(job.current_lng) : null;
  const hasExistingRealCoords =
    existingLat != null &&
    existingLng != null &&
    !isNaN(existingLat) &&
    !isNaN(existingLng) &&
    (existingLat !== 0 || existingLng !== 0) &&
    !(Math.abs(existingLat - 25.0112) < 0.0002 && Math.abs(existingLng - 55.0612) < 0.0002) &&
    !(Math.abs(existingLat - 24.9642) < 0.0002 && Math.abs(existingLng - 55.0915) < 0.0002) &&
    !(Math.abs(existingLat - 24.9850) < 0.0002 && Math.abs(existingLng - 55.0760) < 0.0002);

  const hasLiveCoords =
    args.latitude != null &&
    args.longitude != null &&
    !isNaN(Number(args.latitude)) &&
    !isNaN(Number(args.longitude)) &&
    (Number(args.latitude) !== 0 || Number(args.longitude) !== 0);

  let lat = existingLat ?? 25.0112;
  let lng = existingLng ?? 55.0612;

  if (hasLiveCoords) {
    lat = Number(args.latitude);
    lng = Number(args.longitude);
  } else if (hasExistingRealCoords) {
    lat = existingLat!;
    lng = existingLng!;
  } else if (['IN_TRANSIT', 'EN_ROUTE_WAREHOUSE', 'EN_ROUTE_TERMINAL'].includes(effectiveStatus)) {
    lat = 24.9850;
    lng = 55.0760;
  } else if (
    isDrayageReassignStatus(effectiveStatus) ||
    [
      'PLACED_AT_RAMP',
      'REASSIGN_PLACED_AT_RAMP',
      'PLACED_AT_YARD',
      'REASSIGN_PLACED_AT_YARD',
      'CONTAINER_DETACHED',
      'TRAILER_DETACHED',
      'REASSIGN_TRAILER_DETACHED',
      'FCL_REASSIGN',
      'MT_REASSIGN',
      'READY_FOR_PICKUP',
      'CONTAINER_OFFLOADED',
      'WAITING_MT_RETURN',
    ].includes(effectiveStatus)
  ) {
    lat = 24.9642;
    lng = 55.0915;
  } else if (['EMPTY_AT_PORT', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'COMPLETED'].includes(effectiveStatus)) {
    lat = isL2Job ? 25.0112 : 24.9642;
    lng = isL2Job ? 55.0612 : 55.0915;
  }

  const isExitingInspectionStage =
    currentStatusUpper === 'UNDER_INSPECTION' &&
    targetStage >= (isL2Job ? DRAYAGE_L2_STAGE.DROPPED : DRAYAGE_L1_STAGE.EN_ROUTE_WAREHOUSE);

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = $3,
            placement_location = $4,
            trailer_detached = $5,
            current_lat = $6,
            current_lng = $7,
            etc_time = $8::timestamptz,
            etc_alert_status = COALESCE($10, CASE WHEN $8 IS NOT NULL THEN 'NEW' ELSE etc_alert_status END),
            notes = CASE WHEN $9::text IS NOT NULL AND $9::text != '' THEN $9::text ELSE notes END,
            inspection_status = CASE WHEN $11::boolean THEN 'CLEARED' ELSE inspection_status END,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    effectiveStatus,
    placement,
    detached,
    lat,
    lng,
    effectiveEtcTime,
    args.notes ? String(args.notes) : null,
    effectiveEtcAlertStatus,
    isExitingInspectionStage,
  );

  // Phase 2: a detach, a Reassign or a completion other than Return to Port releases the planned next job.
  if (
    job.planned_next_l1_id &&
    (detached ||
      isDrayageReassignStatus(effectiveStatus) ||
      ['READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED'].includes(effectiveStatus))
  ) {
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: job,
      reason: `${String(job.job_code)} ${detached ? 'was detached' : `moved to ${effectiveStatus}`} instead of returning to the port`,
      actor: args.actor || 'Dispatch Console',
    });
  }

  // Placing after a coupled shunt, detaching, or completing ends the coupling. Only touched when the job
  // was coupled, so jobs keep updating on databases where the Remain Coupled migration isn't applied yet.
  const keepsCoupling = wasCoupled && !detached && effectiveStatus === currentStatusUpper;
  if ((wasCoupled || Boolean(job.remain_coupled)) && !keepsCoupling) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET remain_coupled = FALSE, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
    );
  }

  if (hasLiveCoords && job.assigned_vehicle_id) {
    const vId = String(job.assigned_vehicle_id);
    await db
      .$executeRawUnsafe(
        `UPDATE vehicles
            SET current_lat = $3,
                current_lng = $4,
                updated_at = NOW()
          WHERE id::text = $1 AND tenant_id::text = $2`,
        vId,
        args.tenantId,
        lat,
        lng,
      )
      .catch(() => {});

    const isDummyDubai = Math.abs(lat - 25.2048) < 0.0005 && Math.abs(lng - 55.2708) < 0.0005;
    if (!isDummyDubai) {
      await db
        .$executeRawUnsafe(
          `DELETE FROM fleet.bus_gps_pings
            WHERE vehicle_id = $1
              AND tenant_id = $2
              AND ABS(latitude - 25.2048) < 0.0005
              AND ABS(longitude - 55.2708) < 0.0005`,
          vId,
          args.tenantId,
        )
        .catch(() => {});
      await db
        .$executeRawUnsafe(
          `INSERT INTO fleet.bus_gps_pings (
             id, created_at, tenant_id, vehicle_id, latitude, longitude,
             speed_kmh, heading_deg, accuracy_m, occurred_at, source
           ) VALUES ($1, NOW(), $2, $3, $4, $5, 0, 0, 5, NOW(), 'DRIVER_APP')`,
          crypto.randomUUID(),
          args.tenantId,
          vId,
          lat,
          lng,
        )
        .catch(() => {});
    }
  }

  // Sync container status & related parent jobs:
  // When L2 is completed (or CONTAINER_DROPPED / EMPTY_DEPOSITED), mark any related jobs for the same container as COMPLETED
  const isCompletedL2 =
    (String(job.job_phase) === 'L2' || String(job.job_code || '').includes('-L2')) &&
    (effectiveStatus === 'COMPLETED' || effectiveStatus === 'EMPTY_DEPOSITED' || requestedStatusUpper === 'CONTAINER_DROPPED');

  if (job.container_id) {
    if (isCompletedL2) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET status = 'COMPLETED',
                updated_at = NOW()
          WHERE container_id = $1 AND tenant_id = $2 AND status != 'COMPLETED'`,
        String(job.container_id),
        args.tenantId,
      ).catch(() => {});
    }
    let cntStatus = effectiveStatus;
    if (
      isRampPlacement ||
      effectiveStatus === 'WAITING_MT_RETURN' ||
      effectiveStatus === 'READY_FOR_PICKUP' ||
      effectiveStatus === 'CONTAINER_OFFLOADED'
    ) {
      cntStatus = 'WAITING_MT_RETURN';
    }
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET status = $3,
               empty_return_date = CASE WHEN $4::boolean THEN NOW() ELSE empty_return_date END,
               linked_trailer_plate = CASE WHEN $4::boolean THEN NULL ELSE linked_trailer_plate END,
               inspection_status = CASE WHEN $5::boolean THEN 'CLEARED' ELSE inspection_status END,
               inspection_cleared_at = CASE WHEN $5::boolean THEN COALESCE(inspection_cleared_at, NOW()) ELSE inspection_cleared_at END,
               updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(job.container_id),
      args.tenantId,
      cntStatus,
      isCompletedL2,
      isExitingInspectionStage,
    );
  }

  // Sync trailer status
  if (job.assigned_trailer_id) {
    let trMaster = 'IN_USE';
    let trOp = 'LOADED_FCL';
    if (
      effectiveStatus === 'PLACED_AT_RAMP' ||
      effectiveStatus === 'REASSIGN_PLACED_AT_RAMP' ||
      (detached && placement === 'RAMP')
    ) {
      trOp = 'DETACHED_AT_RAMP';
    } else if (
      effectiveStatus === 'PLACED_AT_YARD' ||
      effectiveStatus === 'REASSIGN_PLACED_AT_YARD' ||
      effectiveStatus === 'FCL_REASSIGN' ||
      effectiveStatus === 'MT_REASSIGN' ||
      (detached && placement === 'YARD')
    ) {
      trOp = 'DETACHED_AT_YARD';
    } else if (isCompletedL2 || effectiveStatus === 'COMPLETED') {
      trMaster = 'AVAILABLE';
      trOp = 'EMPTY';
    }
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_trailers
          SET master_status = $3,
              operational_status = $4,
              linked_container_number = CASE WHEN $3 = 'AVAILABLE' THEN NULL ELSE linked_container_number END,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(job.assigned_trailer_id),
      args.tenantId,
      trMaster,
      trOp,
    );
  }

  const logActor = args.actor || 'Dispatch Console';
  const capturedLocation = resolveOperationalMilestoneLocation({
    status: effectiveStatus,
    explicitLocation: args.location ?? null,
    lat: hasLiveCoords ? Number(args.latitude) : hasExistingRealCoords ? existingLat : null,
    lng: hasLiveCoords ? Number(args.longitude) : hasExistingRealCoords ? existingLng : null,
    jobPhase: job.job_phase ? String(job.job_phase) : null,
    jobCode: job.job_code ? String(job.job_code) : null,
    terminalName: job.terminal_name ? String(job.terminal_name) : null,
    warehouseName: job.warehouse_name ? String(job.warehouse_name) : null,
  });

  const stageDetails = [
    capturedLocation ? `[LOC:${capturedLocation}]` : '',
    args.notes ? String(args.notes).trim() : '',
  ]
    .filter(Boolean)
    .join(' · ');

  if (isGreenChannelInspectionBypass && currentStatusUpper !== 'UNDER_INSPECTION') {
    const skipDetails = [
      capturedLocation ? `[LOC:${capturedLocation}]` : '',
      'Green Channel — No regulatory inspection clearance flags enabled; Under Inspection bypassed',
    ]
      .filter(Boolean)
      .join(' · ');
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, 'INSPECTION_SKIPPED', $5, $6)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      args.jobId,
      String(job.job_code),
      skipDetails,
      logActor,
    );
  }

  if (isNoPodBypass && currentStatusUpper !== 'AWAITING_POD') {
    const podSkipDetails = [
      capturedLocation ? `[LOC:${capturedLocation}]` : '',
      'POD not required for this container; Awaiting POD bypassed',
    ]
      .filter(Boolean)
      .join(' · ');
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, 'POD_SKIPPED', $5, $6)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      args.jobId,
      String(job.job_code),
      podSkipDetails,
      logActor,
    );
  }

  if (requestedStatusUpper !== effectiveStatus && ['CONTAINER_DROPPED', 'EMPTY_DEPOSITED', 'CONTAINER_DELIVERED'].includes(requestedStatusUpper)) {
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      args.jobId,
      String(job.job_code),
      requestedStatusUpper,
      stageDetails,
      logActor,
    );
  }

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    effectiveStatus,
    stageDetails,
    logActor,
  );

  // LogiXL-Connect Automatic L2 Activation upon READY_FOR_PICKUP / CONTAINER_OFFLOADED / L1 Completion:
  // If READY_FOR_PICKUP comes from PLACED_AT_RAMP or REASSIGN_PLACED_AT_RAMP and etc_time is still in the future,
  // wait until etc_time expires (handled by checkAndAutoActivateExpiredEtcJobs). Otherwise activate L2 immediately!
  let l2ActivationResult: { l2JobId?: string; l2JobCode?: string } | null = null;
  if (
    String(job.job_phase || 'L1') === 'L1' &&
    !job.l2_activated &&
    ['READY_FOR_PICKUP', 'CONTAINER_OFFLOADED', 'COMPLETED', 'CONTAINER_DELIVERED', 'CONTAINER_DROPPED'].includes(
      effectiveStatus,
    )
  ) {
    const isFromRamp =
      prevOriginStatus === 'PLACED_AT_RAMP' ||
      prevOriginStatus === 'REASSIGN_PLACED_AT_RAMP' ||
      (placement === 'RAMP' &&
        !['REASSIGN_PLACED_AT_YARD', 'REASSIGN_TRAILER_DETACHED'].includes(requestedStatusUpper));
    const shouldWaitForEtc =
      effectiveStatus === 'READY_FOR_PICKUP' &&
      isFromRamp &&
      Boolean(effectiveEtcTime) &&
      new Date(effectiveEtcTime!).getTime() > Date.now();

    if (!shouldWaitForEtc) {
      try {
        const autoPreAssign = await getTenantAutoL2DispatchEnabled(db, args.tenantId);
        const actRes = await activateL2EmptyReturnJob(db, {
          tenantId: args.tenantId,
          l1JobId: args.jobId,
          preAssignTractor: autoPreAssign,
          triggerSource: 'MANUAL',
          awaitDispatchToken: String(placement || '').toUpperCase() === 'YARD',
        });
        l2ActivationResult = { l2JobId: actRes.l2JobId, l2JobCode: actRes.l2JobCode };
        effectiveStatus = 'COMPLETED';
      } catch (l2Err) {
        console.warn('[updateDrayageJobExecutionStatus] Auto L2 activation warning:', l2Err);
      }
    }
  }

  // Automatically trigger WhatsApp & Email Customer Milestone Alert + Driver App Sync Notice when stage advances
  if (effectiveStatus !== currentStatus) {
    if (args.operatorOverride) {
      await sendDispatchChatMessage(db, {
        tenantId: args.tenantId,
        jobId: args.jobId,
        senderRole: 'DISPATCHER',
        senderName: `${logActor} (Operations Sync)`,
        message: `⚡ Operations Team updated job status to ${effectiveStatus.replace(/_/g, ' ')}${
          placement ? ` (${placement})` : ''
        } on your behalf.`,
        isUrgent: false,
      }).catch(() => {});
    }

    await dispatchDrayageCustomerMilestoneAlert(db, {
      tenantId: args.tenantId,
      jobId: args.jobId,
      milestoneStatus: effectiveStatus,
      etcTime: effectiveEtcTime,
      triggerSource: 'AUTO_STAGE_TRANSITION',
    }).catch((err) => {
      console.warn('[updateDrayageJobExecutionStatus] milestone alert warning:', err);
    });
  }

  return {
    ok: true,
    status: effectiveStatus,
    etcTime: effectiveEtcTime,
    ...(l2ActivationResult ?? {}),
  };
}

/**
 * Records an immediate Login GPS coordinate and continuous 1-minute background GPS
 * breadcrumb pings from the Driver Mobile App starting from Driver Login (including
 * idle logged-in tractors, ASSIGNED / RE-ASSIGNED jobs, and ACCEPTED -> COMPLETED jobs),
 * updating live coordinates on both the assigned tractor vehicle (`vehicles`) and any
 * active/assigned drayage jobs (`logistics_drayage_jobs`), and storing breadcrumb points
 * for the Corridor Telematics Radar Map route path.
 */
export async function recordDrayageDriverLocationPing(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    latitude: number;
    longitude: number;
    speedKmh?: number | null;
    heading?: number | null;
    location?: string | null;
    actor?: string;
    driverId?: string | null;
    driverName?: string | null;
    vehicleId?: string | null;
    vehiclePlate?: string | null;
  },
) {
  await ensureDrayageSchema(db);
  const lat = Number(args.latitude);
  const lng = Number(args.longitude);
  if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) {
    return { ok: false, skipped: true };
  }

  const isSessionLevelPing =
    !args.jobId ||
    args.jobId === 'DRIVER_TELEMETRY' ||
    args.jobId === 'LOGIN_PING' ||
    args.jobId === 'BROADCAST';

  const cleanDriverId = args.driverId ? String(args.driverId).trim() : '';
  const cleanDriverName = (args.driverName || args.actor || '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
  const cleanVehicleId = args.vehicleId ? String(args.vehicleId).trim() : '';
  const cleanVehiclePlate = args.vehiclePlate ? String(args.vehiclePlate).trim() : '';

  // 1. Update live GPS coordinates on the logged-in driver's vehicle in `vehicles` right from Login
  const vehicleIdSet = new Set<string>();
  if (cleanVehicleId) vehicleIdSet.add(cleanVehicleId);

  if (cleanVehicleId || cleanVehiclePlate || cleanDriverId) {
    const matchedVehicles = await db
      .$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text AS id
           FROM vehicles
          WHERE tenant_id::text = $1
            AND deleted_at IS NULL
            AND (
              ($2 <> '' AND id::text = $2)
              OR ($3 <> '' AND (
                UPPER(COALESCE(license_plate, '')) = UPPER($3)
                OR UPPER(COALESCE(plate_number, '')) = UPPER($3)
                OR UPPER(COALESCE(vehicle_code, '')) = UPPER($3)
                OR UPPER(COALESCE(registration_no, '')) = UPPER($3)
              ))
              OR ($4 <> '' AND assigned_driver_id::text = $4)
            )
          LIMIT 5`,
        args.tenantId,
        cleanVehicleId,
        cleanVehiclePlate,
        cleanDriverId,
      )
      .catch(() => []);
    for (const v of matchedVehicles) {
      if (v.id) vehicleIdSet.add(String(v.id));
    }
  }

  // 2. Find target active/assigned drayage jobs (including ASSIGNED & RE-ASSIGNED right after Login)
  const targetJobs: Array<Record<string, unknown>> = [];
  const seenJobIds = new Set<string>();

  if (!isSessionLevelPing) {
    const directRows = await db
      .$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT id, job_code, status, job_phase, terminal_name, warehouse_name, assigned_vehicle_id, assigned_vehicle_plate
           FROM logistics_drayage_jobs
          WHERE id = $1 AND tenant_id = $2
          LIMIT 1`,
        args.jobId,
        args.tenantId,
      )
      .catch(() => []);
    if (directRows[0]) {
      targetJobs.push(directRows[0]);
      seenJobIds.add(String(directRows[0].id));
      if (directRows[0].assigned_vehicle_id) {
        vehicleIdSet.add(String(directRows[0].assigned_vehicle_id));
      }
    }
  }

  if (isSessionLevelPing || targetJobs.length === 0) {
    if (cleanDriverId || cleanDriverName || cleanVehicleId || cleanVehiclePlate) {
      const driverJobRows = await db
        .$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT id, job_code, status, job_phase, terminal_name, warehouse_name, assigned_vehicle_id, assigned_vehicle_plate
             FROM logistics_drayage_jobs
            WHERE tenant_id = $1
              AND COALESCE(trailer_detached, FALSE) = FALSE
              AND UPPER(COALESCE(status, '')) NOT IN (
                'PENDING', 'UNASSIGNED', 'CANCELLED', 'COMPLETED',
                'EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'CONTAINER_DELIVERED',
                'TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED',
                'READY_FOR_PICKUP', 'FCL_REASSIGN', 'MT_REASSIGN',
                'MT_REASSIGN TO YARD', 'FCL_REASSIGN TO YARD',
                'FCL_REASSIGN TO RAMP', 'MT_REASSIGN TO RAMP'
              )
              AND (
                ($2 <> '' AND assigned_driver_id = $2)
                OR ($3 <> '' AND LOWER(TRIM(COALESCE(assigned_driver_name, ''))) = LOWER($3))
                OR ($4 <> '' AND assigned_vehicle_id = $4)
                OR ($5 <> '' AND UPPER(TRIM(COALESCE(assigned_vehicle_plate, ''))) = UPPER($5))
              )
            ORDER BY updated_at DESC
            LIMIT 10`,
          args.tenantId,
          cleanDriverId,
          cleanDriverName,
          cleanVehicleId,
          cleanVehiclePlate,
        )
        .catch(() => []);
      for (const r of driverJobRows) {
        const jId = String(r.id);
        if (!seenJobIds.has(jId)) {
          seenJobIds.add(jId);
          targetJobs.push(r);
        }
        if (r.assigned_vehicle_id) {
          vehicleIdSet.add(String(r.assigned_vehicle_id));
        }
      }
    }
  }

  const speedVal =
    args.speedKmh != null && !isNaN(Number(args.speedKmh)) && Number(args.speedKmh) >= 0
      ? Math.round(Number(args.speedKmh))
      : null;
  const headingVal =
    args.heading != null && !isNaN(Number(args.heading)) ? Math.round(Number(args.heading)) : 0;
  const isDummyDubai = Math.abs(lat - 25.2048) < 0.0005 && Math.abs(lng - 55.2708) < 0.0005;

  for (const vId of vehicleIdSet) {
    if (!isDummyDubai) {
      await db
        .$executeRawUnsafe(
          `UPDATE vehicles
              SET current_lat = $3,
                  current_lng = $4,
                  updated_at = NOW()
            WHERE id::text = $1 AND tenant_id::text = $2`,
          vId,
          args.tenantId,
          lat,
          lng,
        )
        .catch(() => {});

      await db
        .$executeRawUnsafe(
          `DELETE FROM fleet.bus_gps_pings
            WHERE vehicle_id = $1
              AND tenant_id = $2
              AND ABS(latitude - 25.2048) < 0.0005
              AND ABS(longitude - 55.2708) < 0.0005`,
          vId,
          args.tenantId,
        )
        .catch(() => {});

      await db
        .$executeRawUnsafe(
          `INSERT INTO fleet.bus_gps_pings (
             id, created_at, tenant_id, vehicle_id, latitude, longitude,
             speed_kmh, heading_deg, accuracy_m, occurred_at, source
           ) VALUES ($1, NOW(), $2, $3, $4, $5, $6, $7, 5, NOW(), 'DRIVER_APP')`,
          crypto.randomUUID(),
          args.tenantId,
          vId,
          lat,
          lng,
          speedVal ?? 0,
          headingVal,
        )
        .catch(() => {});
    }
  }

  let primaryResolvedLoc =
    args.location && String(args.location).trim()
      ? String(args.location).trim()
      : `${resolveUaePlaceNameFromCoords(lat, lng)} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;

  for (const job of targetJobs) {
    const jId = String(job.id);
    const jCode = String(job.job_code);

    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET current_lat = $3,
              current_lng = $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      jId,
      args.tenantId,
      lat,
      lng,
    );

    const resolvedLoc = resolveOperationalMilestoneLocation({
      status: String(job.status || 'IN_TRANSIT'),
      explicitLocation: args.location ?? null,
      lat,
      lng,
      jobPhase: job.job_phase ? String(job.job_phase) : null,
      jobCode: jCode,
      terminalName: job.terminal_name ? String(job.terminal_name) : null,
      warehouseName: job.warehouse_name ? String(job.warehouse_name) : null,
    });
    if (resolvedLoc) {
      primaryResolvedLoc = resolvedLoc;
    }

    const noteParts = [
      resolvedLoc ? `[LOC:${resolvedLoc}]` : '',
      speedVal !== null ? `[SPD:${speedVal}]` : '',
    ].filter(Boolean);

    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
       VALUES ($1, $2, $3, $4, 'GPS_BREADCRUMB', $5, $6)`,
      `log-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      jId,
      jCode,
      noteParts.join(' · '),
      args.actor || 'Driver Mobile GPS',
    );

    // Keep only the latest 180 GPS_BREADCRUMB pings per job (3 hours at 1-minute interval)
    await db
      .$executeRawUnsafe(
        `DELETE FROM logistics_drayage_status_logs
          WHERE tenant_id = $1
            AND job_id = $2
            AND status = 'GPS_BREADCRUMB'
            AND id NOT IN (
              SELECT id FROM logistics_drayage_status_logs
               WHERE tenant_id = $1 AND job_id = $2 AND status = 'GPS_BREADCRUMB'
               ORDER BY created_at DESC
               LIMIT 180
            )`,
        args.tenantId,
        jId,
      )
      .catch(() => {});
  }

  return {
    ok: true,
    jobId: targetJobs[0] ? String(targetJobs[0].id) : args.jobId,
    jobCode: targetJobs[0] ? String(targetJobs[0].job_code) : 'DRIVER_TELEMETRY',
    updatedJobsCount: targetJobs.length,
    updatedVehiclesCount: vehicleIdSet.size,
    latitude: lat,
    longitude: lng,
    location: primaryResolvedLoc,
    recordedAt: new Date().toISOString(),
  };
}

/**
 * Mark a Driver as immediately Online from the exact moment of login
 * (password login, biometric login, or vehicle check-in).
 *
 * Opens or refreshes an ACTIVE `driver_shifts` row so Telematics & Dispatch
 * immediately show the driver as Online (never Switched Off) even before the
 * handset finishes acquiring a satellite GPS fix, and also records an initial
 * GPS heartbeat ping when real coordinates are available.
 */
export async function recordDrayageDriverLogin(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    driverId?: string | null;
    driverName?: string | null;
    vehicleId?: string | null;
    vehiclePlate?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    speedKmh?: number | null;
    heading?: number | null;
  },
) {
  await ensureDrayageSchema(db);
  const cleanDriverId = args.driverId ? String(args.driverId).trim() : '';
  const cleanVehicleId = args.vehicleId ? String(args.vehicleId).trim() : '';
  const cleanVehiclePlate = args.vehiclePlate ? String(args.vehiclePlate).trim() : '';

  const vehicleIdSet = new Set<string>();
  if (cleanVehicleId) vehicleIdSet.add(cleanVehicleId);

  if (cleanDriverId) {
    // Look up driver's assigned_vehicle_id from `drivers`
    const driverRows = await db
      .$queryRawUnsafe<Array<{ assigned_vehicle_id: string | null }>>(
        `SELECT assigned_vehicle_id::text AS assigned_vehicle_id
           FROM drivers
          WHERE tenant_id::text = $1
            AND deleted_at IS NULL
            AND (id::text = $2 OR user_id::text = $2)
          LIMIT 1`,
        args.tenantId,
        cleanDriverId,
      )
      .catch(() => []);
    if (driverRows[0]?.assigned_vehicle_id) {
      vehicleIdSet.add(String(driverRows[0].assigned_vehicle_id));
    }

    // Also resolve vehicle from any active drayage job assigned to this driver
    const jobVehicles = await db
      .$queryRawUnsafe<Array<{ assigned_vehicle_id: string | null }>>(
        `SELECT assigned_vehicle_id::text AS assigned_vehicle_id
           FROM logistics_drayage_jobs
          WHERE tenant_id = $1
            AND assigned_driver_id = $2
            AND assigned_vehicle_id IS NOT NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CLOSED', 'EMPTY_DEPOSITED')
          ORDER BY updated_at DESC
          LIMIT 3`,
        args.tenantId,
        cleanDriverId,
      )
      .catch(() => []);
    for (const jv of jobVehicles) {
      if (jv.assigned_vehicle_id) vehicleIdSet.add(String(jv.assigned_vehicle_id));
    }
  }

  if (cleanVehicleId || cleanVehiclePlate || cleanDriverId) {
    const matchedVehicles = await db
      .$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text AS id
           FROM vehicles
          WHERE tenant_id::text = $1
            AND deleted_at IS NULL
            AND (
              ($2 <> '' AND id::text = $2)
              OR ($3 <> '' AND (
                UPPER(COALESCE(license_plate, '')) = UPPER($3)
                OR UPPER(COALESCE(plate_number, '')) = UPPER($3)
                OR UPPER(COALESCE(vehicle_code, '')) = UPPER($3)
                OR UPPER(COALESCE(registration_no, '')) = UPPER($3)
              ))
              OR ($4 <> '' AND assigned_driver_id::text = $4)
            )
          LIMIT 5`,
        args.tenantId,
        cleanVehicleId,
        cleanVehiclePlate,
        cleanDriverId,
      )
      .catch(() => []);
    for (const v of matchedVehicles) {
      if (v.id) vehicleIdSet.add(String(v.id));
    }
  }

  const primaryVehicleId = cleanVehicleId || [...vehicleIdSet][0] || null;

  // Ensure an ACTIVE shift row exists so Telematics & Dispatch immediately show Online
  if (cleanDriverId) {
    const existingShifts = await db
      .$queryRawUnsafe<Array<{ id: string; vehicle_id: string | null }>>(
        `SELECT id, vehicle_id
           FROM driver_shifts
          WHERE tenant_id = $1
            AND driver_id = $2
            AND status = 'ACTIVE'
          ORDER BY start_time DESC
          LIMIT 1`,
        args.tenantId,
        cleanDriverId,
      )
      .catch(() => []);

    if (existingShifts[0]) {
      if (primaryVehicleId && existingShifts[0].vehicle_id !== primaryVehicleId) {
        await db
          .$executeRawUnsafe(
            `UPDATE driver_shifts
                SET vehicle_id = $3
              WHERE id = $1 AND tenant_id = $2`,
            existingShifts[0].id,
            args.tenantId,
            primaryVehicleId,
          )
          .catch(() => {});
      }
    } else {
      await db
        .$executeRawUnsafe(
          `INSERT INTO driver_shifts (
             id, tenant_id, driver_id, shift_date, start_time, status, vehicle_id, notes
           ) VALUES ($1, $2, $3, NOW(), NOW(), 'ACTIVE', $4, 'Auto-started on driver login')`,
          crypto.randomUUID(),
          args.tenantId,
          cleanDriverId,
          primaryVehicleId,
        )
        .catch(() => {});
    }

    // Ensure driver status is ACTIVE (online) rather than OFF_DUTY / OFFLINE
    await db
      .$executeRawUnsafe(
        `UPDATE drivers
            SET status = 'ACTIVE'
          WHERE tenant_id::text = $1
            AND deleted_at IS NULL
            AND (id::text = $2 OR user_id::text = $2)
            AND UPPER(COALESCE(status, '')) IN ('', 'OFF_DUTY', 'OFFLINE', 'INACTIVE')`,
        args.tenantId,
        cleanDriverId,
      )
      .catch(() => {});
  }

  // If valid live coordinates were supplied at login, immediately write the first GPS heartbeat
  const rawLat = args.latitude != null ? Number(args.latitude) : NaN;
  const rawLng = args.longitude != null ? Number(args.longitude) : NaN;
  const isDummyDubai =
    !Number.isNaN(rawLat) &&
    !Number.isNaN(rawLng) &&
    Math.abs(rawLat - 25.2048) < 0.0005 &&
    Math.abs(rawLng - 55.2708) < 0.0005;

  if (!Number.isNaN(rawLat) && !Number.isNaN(rawLng) && (rawLat !== 0 || rawLng !== 0) && !isDummyDubai) {
    await recordDrayageDriverLocationPing(db, {
      tenantId: args.tenantId,
      jobId: 'LOGIN_PING',
      latitude: rawLat,
      longitude: rawLng,
      speedKmh: args.speedKmh ?? 0,
      heading: args.heading ?? 0,
      actor: args.driverName || 'Driver Login',
      driverId: cleanDriverId || null,
      driverName: args.driverName || null,
      vehicleId: primaryVehicleId,
      vehiclePlate: cleanVehiclePlate || null,
    }).catch(() => {});
  }

  return {
    ok: true,
    online: true,
    driverId: cleanDriverId || null,
    vehicleId: primaryVehicleId,
    onlineVehiclesCount: vehicleIdSet.size,
    onlineAt: new Date().toISOString(),
  };
}

export async function recordDrayageDriverLogout(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    driverId?: string | null;
    driverName?: string | null;
    vehicleId?: string | null;
    vehiclePlate?: string | null;
  },
) {
  await ensureDrayageSchema(db);
  const cleanDriverId = args.driverId ? String(args.driverId).trim() : '';
  const cleanVehicleId = args.vehicleId ? String(args.vehicleId).trim() : '';
  const cleanVehiclePlate = args.vehiclePlate ? String(args.vehiclePlate).trim() : '';

  const vehicleIdSet = new Set<string>();
  if (cleanVehicleId) vehicleIdSet.add(cleanVehicleId);

  if (cleanVehicleId || cleanVehiclePlate || cleanDriverId) {
    const matchedVehicles = await db
      .$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text AS id
           FROM vehicles
          WHERE tenant_id::text = $1
            AND deleted_at IS NULL
            AND (
              ($2 <> '' AND id::text = $2)
              OR ($3 <> '' AND (
                UPPER(COALESCE(license_plate, '')) = UPPER($3)
                OR UPPER(COALESCE(plate_number, '')) = UPPER($3)
                OR UPPER(COALESCE(vehicle_code, '')) = UPPER($3)
                OR UPPER(COALESCE(registration_no, '')) = UPPER($3)
              ))
              OR ($4 <> '' AND assigned_driver_id::text = $4)
            )
          LIMIT 5`,
        args.tenantId,
        cleanVehicleId,
        cleanVehiclePlate,
        cleanDriverId,
      )
      .catch(() => []);
    for (const v of matchedVehicles) {
      if (v.id) vehicleIdSet.add(String(v.id));
    }
  }

  for (const vId of vehicleIdSet) {
    await db
      .$executeRawUnsafe(
        `DELETE FROM fleet.bus_gps_pings
          WHERE tenant_id = $1
            AND vehicle_id = $2
            AND COALESCE(source, 'DRIVER_APP') = 'DRIVER_APP'
            AND occurred_at >= NOW() - INTERVAL '2 hours'`,
        args.tenantId,
        vId,
      )
      .catch(() => {});

    await db
      .$executeRawUnsafe(
        `UPDATE driver_shifts
            SET status = 'COMPLETED',
                end_time = NOW()
          WHERE tenant_id = $1
            AND vehicle_id = $2
            AND status = 'ACTIVE'`,
        args.tenantId,
        vId,
      )
      .catch(() => {});
  }

  if (cleanDriverId) {
    await db
      .$executeRawUnsafe(
        `UPDATE driver_shifts
            SET status = 'COMPLETED',
                end_time = NOW()
          WHERE tenant_id = $1
            AND driver_id = $2
            AND status = 'ACTIVE'`,
        args.tenantId,
        cleanDriverId,
      )
      .catch(() => {});
  }

  return {
    ok: true,
    loggedOutVehiclesCount: vehicleIdSet.size,
    loggedOutAt: new Date().toISOString(),
  };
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

// =========================================================================
// CONSIGNEE & SHIPPER SELF-SERVICE TRACKING PORTAL DOMAIN FUNCTIONS
// =========================================================================

export async function consigneeConfirmEmptyReady(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    receiverName: string;
    bayNotes?: string;
    photoUrl?: string | null;
    operationType?: 'DESTUFFING' | 'STUFFING';
    newSealNumber?: string | null;
    grossWeightKg?: number | null;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Shipment job not found');

  const currentStatus = String(job.status || '').toUpperCase();
  const rampActive = isRampLinkActive({
    status: currentStatus,
    placementLocation: job.placement_location ? String(job.placement_location) : 'RAMP',
    trailerDetached: Boolean(job.trailer_detached),
  });
  if (!rampActive) {
    throw new Error(
      `Ramp Stuffing/Destuffing completion can only be submitted once the container is in PLACED_AT_RAMP status (current status: ${currentStatus}).`,
    );
  }

  const shipmentType = String(job.shipment_type || 'IMPORT').toUpperCase();
  const isStuffing =
    args.operationType === 'STUFFING' || (!args.operationType && shipmentType === 'EXPORT');
  const receiver = (args.receiverName || 'Warehouse Ramp Supervisor').trim();
  const nowIso = new Date().toISOString();
  const cleanSeal = args.newSealNumber ? String(args.newSealNumber).trim().toUpperCase() : null;
  const cleanWeight =
    args.grossWeightKg != null && Number(args.grossWeightKg) > 0
      ? Math.round(Number(args.grossWeightKg))
      : null;

  const noteSummary = isStuffing
    ? `Ramp Export Stuffing Completed by ${receiver}${cleanSeal ? ` · New Seal: ${cleanSeal}` : ''}${cleanWeight ? ` · Gross Weight: ${cleanWeight} kg` : ''}${args.bayNotes ? `: ${args.bayNotes}` : ''}`
    : `Ramp Destuffing / Empty Release signed by ${receiver}${args.bayNotes ? `: ${args.bayNotes}` : ''}`;

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'READY_FOR_PICKUP',
            pod_signature_name = $3,
            pod_signed_at = NOW(),
            pod_photo_url = COALESCE($4, pod_photo_url),
            etc_time = NOW(),
            etc_alert_status = 'TRIGGERED',
            notes = COALESCE(notes || ' | ', '') || $5,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    receiver,
    args.photoUrl ? String(args.photoUrl) : null,
    noteSummary,
  );

  // If Export Stuffing provided a new seal number or gross weight, update the container record
  if (job.container_id && (cleanSeal || cleanWeight)) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET seal_number = COALESCE($3, seal_number),
              weight_kg = COALESCE($4, weight_kg),
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(job.container_id),
      args.tenantId,
      cleanSeal,
      cleanWeight,
    );
  }

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    isStuffing ? 'RAMP_STUFFING_COMPLETE' : 'CONSIGNEE_EMPTY_RELEASE',
    isStuffing
      ? `Ramp (${receiver}) confirmed container ${job.container_number} export stuffing complete & sealed${cleanSeal ? ` (Seal: ${cleanSeal})` : ''}${cleanWeight ? ` · Weight: ${cleanWeight} kg` : ''}. Ready for Port Terminal haulage.${args.bayNotes ? ` Dock Note: ${args.bayNotes}` : ''}`
      : `Ramp (${receiver}) confirmed container ${job.container_number} destuffing complete & empty ready for L2 pickup.${args.bayNotes ? ` Dock Note: ${args.bayNotes}` : ''}`,
    `${receiver} (Ramp Portal)`,
  );

  // If L1 job and L2 has not yet been activated, dynamically activate Leg 2 immediately
  let l2Result: { l2JobId?: string; l2JobCode?: string } = {};
  if (String(job.job_phase) === 'L1' && !job.l2_activated) {
    const act = await activateL2EmptyReturnJob(db, {
      tenantId: args.tenantId,
      l1JobId: args.jobId,
    });
    l2Result = { l2JobId: act.l2JobId, l2JobCode: act.l2JobCode };
  }

  return {
    ok: true,
    jobId: args.jobId,
    jobCode: String(job.job_code),
    containerNumber: String(job.container_number),
    operationType: isStuffing ? 'STUFFING' : 'DESTUFFING',
    newSealNumber: cleanSeal,
    grossWeightKg: cleanWeight,
    receiverName: receiver,
    signedAt: nowIso,
    l2Activated: true,
    ...l2Result,
  };
}

export async function submitJobPodEvidence(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    receiverName: string;
    photoUrl?: string | null;
    notes?: string;
    actor?: string;
    latitude?: number | null;
    longitude?: number | null;
    location?: string | null;
    eventStatus?: string;
    captureMethod?: 'SIGN_ON_GLASS' | 'UPLOADED_POD' | 'BOTH' | string;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const receiver = (args.receiverName || 'Warehouse Bay Supervisor').trim();
  const signedAtIso = new Date().toISOString();

  const hasLivePodCoords =
    args.latitude != null &&
    args.longitude != null &&
    !isNaN(Number(args.latitude)) &&
    !isNaN(Number(args.longitude)) &&
    (Number(args.latitude) !== 0 || Number(args.longitude) !== 0);

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET pod_signature_name = $3,
            pod_signed_at = NOW(),
            pod_photo_url = COALESCE($4, pod_photo_url),
            current_lat = COALESCE($5::double precision, current_lat),
            current_lng = COALESCE($6::double precision, current_lng),
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    receiver,
    args.photoUrl ? String(args.photoUrl) : null,
    hasLivePodCoords ? Number(args.latitude) : null,
    hasLivePodCoords ? Number(args.longitude) : null,
  );

  const epodLat = hasLivePodCoords
    ? Number(args.latitude)
    : job.current_lat != null
    ? Number(job.current_lat)
    : null;
  const epodLng = hasLivePodCoords
    ? Number(args.longitude)
    : job.current_lng != null
    ? Number(job.current_lng)
    : null;

  const lifecycleEventStatus = (args.eventStatus || 'POD_SIGNED / EPOD_CAPTURED').trim();

  const epodLocation = resolveOperationalMilestoneLocation({
    status: 'EPOD_SIGNED',
    explicitLocation: args.location ?? null,
    lat: epodLat,
    lng: epodLng,
    jobPhase: job.job_phase ? String(job.job_phase) : null,
    jobCode: job.job_code ? String(job.job_code) : null,
    terminalName: job.terminal_name ? String(job.terminal_name) : null,
    warehouseName: job.warehouse_name ? String(job.warehouse_name) : null,
  });

  const methodLabel =
    args.captureMethod === 'UPLOADED_POD'
      ? 'Signed POD Document Uploaded'
      : args.captureMethod === 'BOTH'
      ? 'Sign-on-Glass + Signed POD Uploaded'
      : 'Sign-on-Glass ePOD';

  const epodNotes = [
    epodLocation ? `[LOC:${epodLocation}]` : '',
    `Signed by: ${receiver} (${methodLabel})`,
    args.notes ? String(args.notes).trim() : '',
  ]
    .filter(Boolean)
    .join(' · ');

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    lifecycleEventStatus,
    epodNotes,
    args.actor || `${receiver} (Consignee Portal)`,
  );

  return {
    ok: true,
    jobId: args.jobId,
    receiverName: receiver,
    eventStatus: lifecycleEventStatus,
    signedAt: signedAtIso,
    photoUrl: args.photoUrl ?? null,
  };
}

/**
 * Resolves the role-scoped tracking portal payload for a verified token.
 * Enforces activation gating:
 *  - CUSTOMER & CLIENT links only activate upon Vehicle & Driver Assignment (ASSIGNED status or later).
 *  - RAMP link only activates upon PLACED_AT_RAMP status.
 */
export async function getPublicCustomerTrackingByToken(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobCode: string;
    containerNumber?: string;
    rawToken: string;
    role?: DrayageTrackingPortalRole;
  },
) {
  const workspace = await getDrayageWorkspaceData(db, args.tenantId);
  const matchedJob =
    workspace.jobs.find(
      (j) =>
        j.jobCode.toUpperCase() === args.jobCode.toUpperCase() ||
        (args.containerNumber && j.containerNumber.toUpperCase() === args.containerNumber.toUpperCase()),
    ) || workspace.jobs[0];

  if (!matchedJob) {
    throw new Error('Tracking reference not found');
  }

  const portalRole: DrayageTrackingPortalRole = args.role || 'CUSTOMER';
  const custClientActive = isCustomerOrClientLinkActive({
    status: matchedJob.status,
    assignedVehicleId: matchedJob.assignedVehicleId,
    assignedDriverId: matchedJob.assignedDriverId,
    assignedVehiclePlate: matchedJob.assignedVehiclePlate,
    assignedDriverName: matchedJob.assignedDriverName,
  });
  const rampActive = isRampLinkActive({
    status: matchedJob.status,
    placementLocation: matchedJob.placementLocation,
    trailerDetached: matchedJob.trailerDetached,
  });

  const linkActive = portalRole === 'RAMP' ? rampActive : custClientActive;
  const activationRequirement =
    portalRole === 'RAMP'
      ? 'Ramp Link only activates once the container reaches PLACED_AT_RAMP status at the destination facility.'
      : `${portalRole === 'CLIENT' ? 'Client' : 'Customer'} Link only activates upon Vehicle & Driver Assignment (ASSIGNED status).`;

  const currentStage = toDrayageCustomerMilestoneStage(
    getDrayageOperationalStageIndex(matchedJob.status, matchedJob.trailerDetached),
  );
  const jobLogs = workspace.statusLogs.filter(
    (l) => l.jobId === matchedJob.id || l.jobCode === matchedJob.jobCode,
  );

  const matchedContainer = workspace.containers.find(
    (c) =>
      c.id === matchedJob.containerId ||
      c.containerNumber.toUpperCase() === matchedJob.containerNumber.toUpperCase(),
  );
  const resolvedSealNumber = matchedContainer?.sealNumber || null;
  const resolvedWeightKg = matchedContainer?.weightKg || null;

  const stageDefinitions = [
    {
      stageNum: 1,
      code: 'AT_PORT',
      title: 'Gate-In',
      subtitle: `${matchedJob.terminalName} · Token ${matchedJob.tokenNumber || matchedJob.pcsTokenNumber || 'Verified'}`,
    },
    {
      stageNum: 2,
      code: 'LOADED',
      title: 'Loaded at Terminal',
      subtitle: `Container ${matchedJob.containerNumber} (${matchedJob.containerSize} ${matchedJob.containerType}) mounted on chassis`,
    },
    {
      stageNum: 3,
      code: 'CUSTOMS_CLEARED',
      title: 'Customs Cleared',
      subtitle: `Port Customs & Inspection Cleared${resolvedSealNumber ? ` · Seal ${resolvedSealNumber}` : ''}`,
    },
    {
      stageNum: 4,
      code: 'IN_TRANSIT',
      title: 'En Route',
      subtitle: `${matchedJob.portSlotPrediction?.corridorName || 'E11 / E311 Freight Corridor'} → ${matchedJob.warehouseName}`,
    },
    {
      stageNum: 5,
      code: 'PLACED_AT_RAMP',
      title: 'At Warehouse',
      subtitle: `Positioned at ${matchedJob.warehouseName} (${matchedJob.placementLocation || 'RAMP'}) · Offloading / Destuffing`,
    },
    {
      stageNum: 6,
      code: 'EPOD_SIGNED',
      title: 'ePOD Signed',
      subtitle: matchedJob.podSignatureName
        ? `Signed by ${matchedJob.podSignatureName} · Delivery & Seal Verified`
        : `Electronic Proof of Delivery (ePOD) & Seal Verification at ${matchedJob.warehouseName}`,
    },
  ];

  const milestones = stageDefinitions.map((st) => {
    const isCompleted = currentStage > st.stageNum || currentStage === 6;
    const isCurrent = currentStage === st.stageNum && currentStage < 6;
    const matchingLog = jobLogs.find((l) =>
      l.status.toUpperCase().includes(st.code) ||
      (st.stageNum === 2 && l.status.toUpperCase().includes('SCAN')) ||
      (st.stageNum === 4 && l.status.toUpperCase().includes('RAMP')),
    );
    return {
      ...st,
      state: isCompleted ? ('COMPLETED' as const) : isCurrent ? ('CURRENT' as const) : ('UPCOMING' as const),
      timestamp: matchingLog?.timestamp || (isCompleted || isCurrent ? matchedJob.updatedAt : null),
      notes: matchingLog?.notes || null,
    };
  });

  const alertLogs = jobLogs.filter((l) => l.actor.includes('Customer Alert Engine'));

  // Filter vehicles to only the assigned tractor (or corridor context) for privacy
  const relevantVehicles = workspace.vehicles.filter(
    (v) =>
      v.plateNumber === matchedJob.assignedVehiclePlate ||
      v.activeJobCode === matchedJob.jobCode,
  );

  return {
    portalReadOnly: portalRole === 'CUSTOMER',
    portalRole,
    linkActive,
    activationRequirement,
    verifiedToken: args.rawToken,
    refreshedAt: new Date().toISOString(),
    job: {
      id: matchedJob.id,
      jobCode: matchedJob.jobCode,
      jobPhase: matchedJob.jobPhase,
      shipmentType: matchedJob.shipmentType,
      status: matchedJob.status,
      priority: matchedJob.priority,
      customerName: matchedJob.customerName,
      terminalName: matchedJob.terminalName,
      warehouseName: matchedJob.warehouseName,
      containerNumber: matchedJob.containerNumber,
      containerSize: matchedJob.containerSize,
      containerType: matchedJob.containerType,
      shippingLine: matchedJob.shippingLine || 'Ocean Carrier',
      tokenNumber: matchedJob.tokenNumber || matchedJob.pcsTokenNumber,
      assignedVehiclePlate: matchedJob.assignedVehiclePlate,
      assignedDriverName: matchedJob.assignedDriverName,
      assignedTrailerPlate: matchedJob.assignedTrailerPlate,
      placementLocation: matchedJob.placementLocation,
      trailerDetached: matchedJob.trailerDetached,
      l2Activated: matchedJob.l2Activated,
      etcTime: matchedJob.etcTime,
      currentLat: matchedJob.currentLat,
      currentLng: matchedJob.currentLng,
      routePath: matchedJob.routePath || [],
      sealNumber: resolvedSealNumber,
      weightKg: resolvedWeightKg,
      inspectionStatus: matchedJob.inspectionStatus || 'CLEARED',
      podSignatureName: matchedJob.podSignatureName,
      podSignedAt: matchedJob.podSignedAt,
      podPhotoUrl: matchedJob.podPhotoUrl,
      portSlotPrediction: matchedJob.portSlotPrediction,
      customerPortal: matchedJob.customerPortal,
      createdAt: matchedJob.createdAt,
      updatedAt: matchedJob.updatedAt,
    },
    currentStageIndex: currentStage,
    milestones,
    statusLogs: jobLogs.slice(0, 25),
    alertLogs: alertLogs.slice(0, 15),
    corridorMap: {
      terminals: workspace.terminals,
      warehouses: workspace.warehouses,
      geofences: workspace.geofences,
      vehicles: relevantVehicles.length > 0 ? relevantVehicles : workspace.vehicles.slice(0, 3),
    },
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
    l2Activated: Boolean(l1.l2_activated),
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
    // Merge + Next L1 by dispatch: the chained L1 arrives pre-accepted (Return to Port does this itself)
    if (!args.coupledReturn && nextL1JobCode) {
      await preAcceptChainedL1(db, {
        tenantId: args.tenantId,
        jobId: args.nextL1JobId,
        jobCode: nextL1JobCode,
        reason: `chained by dispatch after ${l2JobCode} on ${args.vehiclePlate || 'the same truck'}`,
      });
    }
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

  await preAcceptChainedL1(db, {
    tenantId: args.tenantId,
    jobId: args.l1JobId,
    jobCode: pick.jobCode,
    reason: `chained by dispatch after ${l2JobCode} on ${truck.vehiclePlate || 'the same truck'}`,
  });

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

// =============================================================================
// DRIVER REJECT: a driver declines a newly assigned job (only if the company allows it)
// =============================================================================

const DRIVER_REJECTABLE_STATUSES = new Set(['ASSIGNED']);

/**
 * The driver declines a job they haven't started (status ASSIGNED). Allowed only when the company's
 * drayage settings have driverJobRejectEnabled = true. The job goes back to PENDING with no truck,
 * driver or trailer, so dispatch can reassign it; the reason is logged and posted to the job chat.
 */
export async function rejectDrayageJobByDriver(
  db: DrayageDbClient,
  args: { tenantId: string; jobId: string; reason?: string | null; actor?: string },
) {
  await ensureDrayageSchema(db);
  const config = await getTenantAutomationConfig(db, args.tenantId);
  if (!config.driverJobRejectEnabled) {
    throw new Error('Rejecting jobs is turned off for your company. Please accept the job or contact dispatch.');
  }
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = rows[0];
  if (!job) throw new Error('Drayage job not found');
  const status = String(job.status || '').trim().toUpperCase();
  if (!DRIVER_REJECTABLE_STATUSES.has(status)) {
    throw new Error(`Only a newly assigned job can be rejected (current status: ${String(job.status)}).`);
  }
  const reason = String(args.reason || '').trim().slice(0, 300);
  const actor = args.actor || String(job.assigned_driver_name || 'Driver');
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'PENDING',
            assigned_vehicle_id = NULL,
            assigned_vehicle_plate = NULL,
            assigned_driver_id = NULL,
            assigned_driver_name = NULL,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
  );
  const note = `Rejected by ${actor}${reason ? `: ${reason}` : ''}. Job returned to the queue for reassignment.`;
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'DRIVER_REJECTED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    note,
    actor,
  );
  await sendDispatchChatMessage(db, {
    tenantId: args.tenantId,
    jobId: args.jobId,
    senderRole: 'DRIVER',
    senderName: actor,
    message: `❌ Job rejected${reason ? `: ${reason}` : ''}`,
    isUrgent: true,
  }).catch(() => {});
  return { ok: true, jobId: args.jobId, jobCode: String(job.job_code), status: 'PENDING' };
}
