/**
 * Port & Drayage — Execution: job status updates, Remain Coupled actions, driver login/logout, GPS pings, driver rejection.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient } from './types';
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
} from './types';
import {
  isDrayageJobCoupled,
  canReturnCoupledJobToPort,
  resolveCoupledReturnLabel,
  resolveReopenedReturn,
  drayageStatusRequiresTruck,
  isDrayageJobWithoutTruck,
  isDrayageL1OnlyStatus,
  isDrayageL2Job,
  isDrayageReassignStatus,
  getDrayageOperationalStageIndex,
  doesDrayageJobRequireInspection,
  isDrayagePodRequired,
  resolveDirectionalReassignStatus,
} from './status-rules';
import { resolveOperationalMilestoneLocation, resolveUaePlaceNameFromCoords } from './locations';
import { ensureDrayageSchema, sendDispatchChatMessage } from './shared';
import { getTenantAutomationConfig, isWithinDispatcherHours } from './automation-config';
import { getTenantAutoL2DispatchEnabled, activateL2EmptyReturnJob, findExistingL2ForL1 } from './l2-automation';
import { mergeReassignIntoL2 } from './smart-optimizers';
import { releaseDrayageAwaitingTokenGate } from './pcs-edi';
import { dispatchDrayageCustomerMilestoneAlert } from './public-tracking';
import { COUPLED_PLACEMENT_STATUSES } from './internal/rules';
import {
  logDrayageStatus,
  releasePlannedNextJob,
  recheckPlannedNextL1,
  pickAutoChainNextL1,
  acceptChainedL1AfterL2,
} from './internal/db';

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
 * An L1 reopened after its L2 was created continues on that same L2 (see resolveReopenedReturn).
 */
export async function returnCoupledJobToPort(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    l1JobId: string;
    actor?: string;
    /** Job code of the next L1 dispatch picked in Smart Analysis: the caller chains it, so no plan / auto-chain here. */
    nextJobChosenByDispatch?: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
  },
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
      // A reopened L1 keeps l2_activated: whether it can go is decided on its L2, below
      l2Activated: false,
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

  // Reopened L1: its L2 already exists. Decided before anything is written.
  let existingL2: Record<string, unknown> | null = null;
  if (l1.l2_activated) {
    existingL2 = await findExistingL2ForL1(db, { tenantId: args.tenantId, l1JobId: args.l1JobId, l1JobCode: l1Code });
    const decision = resolveReopenedReturn(l1, existingL2);
    if (decision.action === 'REFUSE') throw new Error(decision.reason);
    if (decision.action === 'CLOSE_L1_ONLY' && existingL2) {
      return closeReopenedL1OntoRunningL2(db, { tenantId: args.tenantId, l1, l2: existingL2, actor });
    }
  }
  // Keep what dispatch already did on that L2: its booked port token and the next job chained behind it
  const existingL2Token =
    String(existingL2?.pcs_token_status || '').toUpperCase() === 'BOOKED'
      ? String(existingL2?.pcs_token_number || existingL2?.token_number || '').trim()
      : '';
  const existingL2HasNextJob = Boolean(existingL2?.street_turn_job_id);

  // Phase 2: re-check the planned next L1 now (still pending and unassigned, DO valid, chassis fits). If it
  // still fits it is chained on this truck after the drop; otherwise it is released for normal dispatch.
  let plannedNextL1Id: string | null = null;
  let plannedNextReleasedReason: string | undefined;
  if (args.nextJobChosenByDispatch) {
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: l1,
      reason: `dispatch sent ${l1Code} to the port with ${args.nextJobChosenByDispatch} as its next job`,
      actor,
    });
  } else if (l1.planned_next_l1_id && existingL2HasNextJob) {
    plannedNextReleasedReason = `${String(existingL2?.job_code || 'the L2')} already has a next job`;
    await releasePlannedNextJob(db, { tenantId: args.tenantId, sourceJob: l1, reason: plannedNextReleasedReason, actor });
  } else if (l1.planned_next_l1_id) {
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
  if (!plannedNextL1Id && !args.nextJobChosenByDispatch && !existingL2HasNextJob) {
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

  // An unassigned L2 flagged "token missing" refuses a truck until dispatch books one. Here the container is
  // already on the truck, so it is assigned now and waits at Awaiting Token instead (flag set again below).
  if (existingL2 && !existingL2Token) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET pcs_token_status = NULL, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      String(existingL2.id),
      args.tenantId,
    );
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
    reopenedL2Checked: Boolean(existingL2),
    tokenNumber: existingL2Token || undefined,
    nextL1JobId: plannedNextL1Id,
    nextL1PreChecked: Boolean(plannedNextL1Id),
    nextL1TokenNumber: nextL1OwnToken || undefined,
    pcsSlotStart: args.pcsSlotStart ?? null,
    pcsSlotEnd: args.pcsSlotEnd ?? null,
  });

  // Nobody typed a port token: flag the new L2 (and a chained L1 without its own token) for dispatch to book
  if (!existingL2Token) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET pcs_token_status = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      merged.l2JobId,
      args.tenantId,
      DRAYAGE_TOKEN_MISSING,
    );
  }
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
  // The chained next L1 (planned or automatic) stays ASSIGNED behind the L2; it is accepted for the driver when
  // the L2 completes (acceptChainedL1AfterL2 in updateDrayageJobExecutionStatus).
  if (plannedNextL1Id && merged.nextL1JobCode) {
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
    notes: `${label} from ${l1Code} (Remain Coupled): container already on the truck. ${
      existingL2Token ? 'The port token is already booked' : 'Waiting for dispatch to book the port token'
    }`,
    actor,
  });
  // The reopened L1's L2 already had its token: nothing to wait for, so it moves on to Container Picked
  if (existingL2Token) {
    await releaseDrayageAwaitingTokenGate(db, {
      tenantId: args.tenantId,
      jobId: merged.l2JobId,
      tokenNumber: existingL2Token,
      actor,
    });
  }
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

/** Return to Port on a reopened L1 whose L2 is already running on the same truck: close the L1, leave the L2 as it is. */
async function closeReopenedL1OntoRunningL2(
  db: DrayageDbClient,
  args: { tenantId: string; l1: Record<string, unknown>; l2: Record<string, unknown>; actor: string },
) {
  const l1Code = String(args.l1.job_code || '');
  const l2Code = String(args.l2.job_code || '');
  let plannedNextReleasedReason: string | undefined;
  if (args.l1.planned_next_l1_id) {
    plannedNextReleasedReason = `${l2Code} is already under way`;
    await releasePlannedNextJob(db, {
      tenantId: args.tenantId,
      sourceJob: args.l1,
      reason: plannedNextReleasedReason,
      actor: args.actor,
    });
  }
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'COMPLETED', trailer_detached = TRUE, remain_coupled = FALSE, updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    String(args.l1.id),
    args.tenantId,
  );
  await logDrayageStatus(db, {
    tenantId: args.tenantId,
    jobId: String(args.l1.id),
    jobCode: l1Code,
    status: 'COMPLETED',
    notes: `Reopened job closed again: its return to the port continues as ${l2Code}, already under way on the same truck`,
    actor: args.actor,
  });
  return {
    ok: true as const,
    l1JobCode: l1Code,
    l2JobId: String(args.l2.id),
    l2JobCode: l2Code,
    nextL1JobCode: undefined,
    plannedNextReleasedReason,
    autoChained: false,
  };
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

  // An L2 (return to port) never goes through the L1's ramp / yard / detach / Reassign steps. Setting one by
  // hand put DRY-L2-8370 at PLACED_AT_RAMP with an ETC, so it then showed as MT_Reassign to Yard.
  if (
    requestedStatusUpper !== currentStatusUpper &&
    isDrayageL2Job(job) &&
    isDrayageL1OnlyStatus(requestedStatusUpper) &&
    // Remain Coupled steps refuse an L2 themselves, with their own message
    !REMAIN_COUPLED_ACTIONS.has(requestedStatusUpper)
  ) {
    throw new Error(
      `${String(job.job_code || 'This job')} is an L2 (return to port): ${args.status} is an L1 step and can't be set on it.`,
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

  // The truck is free of the L2: the L1 chained behind it (Port Terminal Reload) is now its job. Accept it for
  // the driver, so their next step is Reached @ Terminal - Awaiting Container.
  if (isCompletedL2) {
    try {
      await acceptChainedL1AfterL2(db, { tenantId: args.tenantId, l2Job: job });
    } catch (chainErr) {
      console.warn('[updateDrayageJobExecutionStatus] Chained L1 accept warning:', chainErr);
    }
  }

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
