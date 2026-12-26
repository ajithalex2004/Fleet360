/**
 * Port & Drayage — Pure status / stage rules: reassign, coupled, awaiting-token, inspection, POD and stage index.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import type { DrayagePodStatus } from './types';
import {
  DIRECTIONAL_REASSIGN_STATUS_UPPER_SET,
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_YARD,
  DRAYAGE_SHUNTING_TO_RAMP,
  DRAYAGE_L2_STAGE,
  DRAYAGE_L1_STAGE,
  DRAYAGE_AWAITING_TOKEN,
  DRAYAGE_TOKEN_MISSING,
} from './types';
import { COUPLED_PLACEMENT_STATUSES } from './internal/rules';

export type DirectionalReassignLabel =
  | 'MT_Reassign to Yard'
  | 'FCL_Reassign to Yard'
  | 'FCL_Reassign to Ramp'
  | 'MT_Reassign to Ramp';

export function isDrayageReassignStatus(status?: string | null): boolean {
  const s = String(status || '').trim().toUpperCase();
  return DIRECTIONAL_REASSIGN_STATUS_UPPER_SET.has(s);
}

const DRAYAGE_FINISHED_STATUSES = new Set([
  'COMPLETED',
  'STREET_TURNED',
  'EMPTY_DEPOSITED',
  'CONTAINER_DROPPED',
  'CANCELLED',
]);

/** SQL list literal for raw queries, e.g. `UPPER(status) NOT IN (${DRAYAGE_FINISHED_SQL})`. */
export const DRAYAGE_FINISHED_SQL = [...DRAYAGE_FINISHED_STATUSES].map((s) => `'${s}'`).join(', ');

/**
 * Is there nothing left to dispatch on this job? Goes by the status alone: activating the L2 completes the L1,
 * so an L1 with l2Activated and any other status was reopened and is being worked again (isDrayageJobReopened).
 */
export function isDrayageJobFinished(job: { status?: string | null }): boolean {
  return DRAYAGE_FINISHED_STATUSES.has(String(job.status || '').trim().toUpperCase());
}

/** An L1 put back to work after it was completed or street-turned: its container may already have a later job. */
export function isDrayageJobReopened(job: {
  jobPhase?: string | null;
  status?: string | null;
  l2Activated?: boolean | null;
}): boolean {
  return String(job.jobPhase || '').toUpperCase() === 'L1' && Boolean(job.l2Activated) && !isDrayageJobFinished(job);
}

/**
 * Statuses that only make sense with a truck and driver on the job: the job has been handed to a driver,
 * or a truck is moving / holding the container. A job with no truck and no driver can't be in any of
 * these, so a dispatcher can't set them by hand; Assign Fleet has to come first. Reassign-to-yard/ramp,
 * detached, ready-for-pickup and closing statuses are left out: those are reached with no truck on the job.
 */
const DRAYAGE_TRUCK_REQUIRED_STATUSES = new Set([
  'ASSIGNED',
  'RE-ASSIGNED',
  'ACCEPTED',
  'AWAITING_CONTAINER',
  'CONTAINER_PICKED',
  'LOADED',
  'UNDER_INSPECTION',
  'IN_TRANSIT',
  'EN_ROUTE_WAREHOUSE',
  'EN_ROUTE_TERMINAL',
  'AT_PORT',
  'ARRIVED_AT_PORT',
  'EMPTY_AT_PORT',
  'AWAITING_POD',
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'TRAILER_ATTACHED',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
  'REMAIN_COUPLED',
  'UNLOAD_LOAD_COMPLETE',
  'SHUNTING_TO_YARD',
  'SHUNTING_TO_RAMP',
  'RETURN_TO_PORT',
  'AWAITING_TOKEN',
]);

export function drayageStatusRequiresTruck(status?: string | null): boolean {
  return DRAYAGE_TRUCK_REQUIRED_STATUSES.has(String(status || '').trim().toUpperCase());
}

/**
 * Statuses that belong to the L1 leg only: placing the container at the customer's ramp or yard, detaching,
 * the ramp <-> yard Reassign shunt, Remain Coupled steps and Ready for Pickup. An L2 (return to port) never
 * passes through them; setting one on an L2 by hand put DRY-L2-8370 "at the ramp" with an ETC.
 */
const DRAYAGE_L1_ONLY_STATUSES = new Set([
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
  'TRAILER_DETACHED',
  'CONTAINER_DETACHED',
  'REASSIGN_TRAILER_DETACHED',
  'READY_FOR_PICKUP',
  'CONTAINER_OFFLOADED',
  'REMAIN_COUPLED',
  'UNLOAD_LOAD_COMPLETE',
  'SHUNTING_TO_YARD',
  'SHUNTING_TO_RAMP',
  'RETURN_TO_PORT',
  ...DIRECTIONAL_REASSIGN_STATUS_UPPER_SET,
]);

export function isDrayageL1OnlyStatus(status?: string | null): boolean {
  return DRAYAGE_L1_ONLY_STATUSES.has(String(status || '').trim().toUpperCase());
}

/** True for an L2 job (camelCase job or raw DB row): phase L2, or a job code containing -L2. */
export function isDrayageL2Job(job: {
  jobPhase?: unknown;
  job_phase?: unknown;
  jobCode?: unknown;
  job_code?: unknown;
}): boolean {
  const phase = String(job.jobPhase ?? job.job_phase ?? '').trim().toUpperCase();
  const code = String(job.jobCode ?? job.job_code ?? '').toUpperCase();
  return phase === 'L2' || code.includes('-L2');
}

/** True when the job has neither a truck nor a driver on it (camelCase job or raw DB row). */
export function isDrayageJobWithoutTruck(job: {
  assignedVehicleId?: unknown;
  assignedDriverId?: unknown;
  assigned_vehicle_id?: unknown;
  assigned_driver_id?: unknown;
}): boolean {
  const vehicle = job.assignedVehicleId ?? job.assigned_vehicle_id;
  const driver = job.assignedDriverId ?? job.assigned_driver_id;
  return !String(vehicle ?? '').trim() && !String(driver ?? '').trim();
}

/**
 * Yard Awaiting Token (dispatcher side): an L2 whose container was left in the customer's yard (Reassign to
 * Yard -> Placed @ Yard -> Trailer Detached) and has no port token yet. Nobody is waiting, but no truck may be
 * dispatched to it until the token is booked. Booking the token makes it a normal pending L2 again.
 */
export function isDrayageL2AwaitingDispatchToken(job: {
  jobPhase?: string | null;
  jobCode?: string | null;
  status?: string | null;
  assignedVehicleId?: string | null;
  pcsTokenStatus?: string | null;
  job_phase?: unknown;
  job_code?: unknown;
  assigned_vehicle_id?: unknown;
  pcs_token_status?: unknown;
}): boolean {
  const phase = String(job.jobPhase ?? job.job_phase ?? '').toUpperCase();
  const code = String(job.jobCode ?? job.job_code ?? '').toUpperCase();
  if (phase !== 'L2' && !code.includes('-L2')) return false;
  if (String(job.assignedVehicleId ?? job.assigned_vehicle_id ?? '').trim()) return false;
  if (String(job.status || '').trim().toUpperCase() !== 'PENDING') return false;
  return String(job.pcsTokenStatus ?? job.pcs_token_status ?? '').toUpperCase() === 'MISSING';
}

/** Statuses where a container is on its way to (or just placed at) the customer's yard on a reassign leg. */
const YARD_REASSIGN_LEG_STATUSES = new Set([
  'MT_REASSIGN TO YARD',
  'MT_REASSIGN_TO_YARD',
  'FCL_REASSIGN TO YARD',
  'FCL_REASSIGN_TO_YARD',
  'RE-ASSIGNED',
  'TRAILER_ATTACHED',
  'SHUNTING_TO_YARD',
  'REASSIGN_PLACED_AT_YARD',
]);

/** Can dispatch book this L1's L2 return token early (container heading to / placed at the yard, L2 not yet created)? */
export function canPrebookL2Token(job: {
  jobPhase?: string | null;
  status?: string | null;
  l2Activated?: boolean | null;
  placementLocation?: string | null;
}): boolean {
  if (String(job.jobPhase || '').toUpperCase() !== 'L1' || job.l2Activated) return false;
  const st = String(job.status || '').trim().toUpperCase();
  if (!YARD_REASSIGN_LEG_STATUSES.has(st)) return false;
  // Re-assigned / Trailer Attached are yard-bound only when the container left from the ramp
  if ((st === 'RE-ASSIGNED' || st === 'TRAILER_ATTACHED') && String(job.placementLocation || '').toUpperCase() !== 'RAMP') {
    return false;
  }
  return true;
}
const COUPLED_MOVEMENT_STATUSES = new Set([
  DRAYAGE_UNLOAD_LOAD_COMPLETE,
  DRAYAGE_SHUNTING_TO_YARD,
  DRAYAGE_SHUNTING_TO_RAMP,
]);

/**
 * Is the truck still coupled to this container at the customer? True while the Remain Coupled flag is on
 * at a placement, and during the coupled-only steps (Unloading/Loading Complete, Shunting to Yard/Ramp).
 */
export function isDrayageJobCoupled(job: {
  status?: string | null;
  remainCoupled?: boolean | null;
  remain_coupled?: unknown;
  trailerDetached?: boolean | null;
  trailer_detached?: unknown;
}): boolean {
  const s = String(job.status || '').trim().toUpperCase();
  if (COUPLED_MOVEMENT_STATUSES.has(s)) return true;
  const flag = Boolean(job.remainCoupled ?? job.remain_coupled);
  const detached = Boolean(job.trailerDetached ?? job.trailer_detached);
  return flag && !detached && COUPLED_PLACEMENT_STATUSES.has(s);
}

/** A coupled L1 can't be (re)assigned: its container is on its own truck until the trailer is detached. */
export function assertCoupledJobKeepsTruck(job: Record<string, unknown>): void {
  if (String(job.job_phase || '').toUpperCase() === 'L2' || !isDrayageJobCoupled(job)) return;
  const plate = job.assigned_vehicle_plate ? String(job.assigned_vehicle_plate) : 'its truck';
  throw new Error(
    `${String(job.job_code || 'This job')} is still coupled to ${plate}, so it can't be assigned again. Use Return to Port on the same truck, or detach the trailer first to use another truck.`,
  );
}

/** The truck, driver and chassis a coupled L1 is locked to. Throws when the caller asked for a different one. */
export function resolveCoupledTruck(
  job: Record<string, unknown>,
  requested: { vehicleId?: string; driverId?: string; trailerId?: string },
) {
  const code = String(job.job_code || 'This job');
  if (!job.assigned_vehicle_id || !job.assigned_driver_id || !job.assigned_trailer_id) {
    throw new Error(`${code} has no truck, driver or chassis on it, so it can't be dispatched as a coupled job.`);
  }
  const truck = {
    vehicleId: String(job.assigned_vehicle_id),
    vehiclePlate: String(job.assigned_vehicle_plate || ''),
    driverId: String(job.assigned_driver_id),
    driverName: String(job.assigned_driver_name || ''),
    trailerId: String(job.assigned_trailer_id),
    trailerPlate: String(job.assigned_trailer_plate || ''),
  };
  if (
    (requested.vehicleId && requested.vehicleId !== truck.vehicleId) ||
    (requested.driverId && requested.driverId !== truck.driverId) ||
    (requested.trailerId && requested.trailerId !== truck.trailerId)
  ) {
    throw new Error(
      `${code} is still coupled to ${truck.vehiclePlate || 'its truck'}: it must keep that truck, driver and chassis. Detach the trailer first to use another truck.`,
    );
  }
  return truck;
}

/** Return to Port label for a coupled L1: an import goes back empty, an export goes back full. */
export function resolveCoupledReturnLabel(shipmentType?: string | null): 'Return Empty to Port' | 'Return FCL to Port' {
  return String(shipmentType || 'IMPORT').trim().toUpperCase() === 'EXPORT' ? 'Return FCL to Port' : 'Return Empty to Port';
}

/**
 * Resolves the directional Reassign status label based on origin placement (Ramp vs Yard)
 * and shipmentType (IMPORT vs EXPORT):
 * - Origin = RAMP (Placed at Ramp / Reassign Placed at Ramp):
 *     - IMPORT -> 'MT_Reassign to Yard' (destuffed empty at ramp -> move to yard)
 *     - EXPORT -> 'FCL_Reassign to Yard' (stuffed full at ramp -> move to yard)
 * - Origin = YARD (Placed at Yard):
 *     - IMPORT -> 'FCL_Reassign to Ramp' (staged full at yard -> move to ramp for destuffing)
 *     - EXPORT -> 'MT_Reassign to Ramp' (staged empty at yard -> move to ramp for stuffing)
 */
export function resolveDirectionalReassignStatus(args: {
  originLocation: 'RAMP' | 'YARD' | string | null | undefined;
  shipmentType: 'IMPORT' | 'EXPORT' | string | null | undefined;
}): DirectionalReassignLabel {
  const loc = String(args.originLocation || 'RAMP').trim().toUpperCase();
  const ship = String(args.shipmentType || 'IMPORT').trim().toUpperCase();
  if (loc === 'YARD') {
    return ship === 'EXPORT' ? 'MT_Reassign to Ramp' : 'FCL_Reassign to Ramp';
  }
  return ship === 'EXPORT' ? 'FCL_Reassign to Yard' : 'MT_Reassign to Yard';
}

export interface DispatcherJobReassignEvaluation {
  canReassign: boolean;
  isWaitingForFirstRampAlert: boolean;
  reassignLabel: DirectionalReassignLabel | null;
  displayStatus: string;
  originLocation: 'RAMP' | 'YARD' | null;
  firstAlertReached: boolean;
  minsLeft: number | null;
}

export function evaluateDispatcherJobReassignState(
  job: {
    status?: string | null;
    shipmentType?: 'IMPORT' | 'EXPORT' | string | null;
    placementLocation?: 'RAMP' | 'YARD' | string | null;
    trailerDetached?: boolean;
    remainCoupled?: boolean;
    etcTime?: string | null;
    etcAlertStatus?: string | null;
    jobPhase?: string | null;
    jobCode?: string | null;
  },
  nowMs: number = Date.now(),
): DispatcherJobReassignEvaluation {
  const rawStatus = String(job.status || '').trim();
  const s = rawStatus.toUpperCase();
  const ship = String(job.shipmentType || 'IMPORT').trim().toUpperCase() === 'EXPORT' ? 'EXPORT' : 'IMPORT';
  const locUpper = String(job.placementLocation || '').trim().toUpperCase();

  let minsLeft: number | null = null;
  if (job.etcTime) {
    const etcMs = new Date(job.etcTime).getTime();
    if (!isNaN(etcMs)) {
      minsLeft = Math.ceil((etcMs - nowMs) / 60000);
    }
  }
  const alertUpper = String(job.etcAlertStatus || '').trim().toUpperCase();
  // The ETC itself decides. The stored alert flag is only a fallback for jobs without a readable ETC: an
  // extended ETC can leave an old T15_WARNING / EXPIRED flag behind (e.g. DRY-L1-6222).
  const firstAlertReached =
    minsLeft !== null ? minsLeft <= 15 : alertUpper === 'T15_WARNING' || alertUpper === 'EXPIRED';

  // Reassign (shunt between ramp and yard) is an L1 step only. An L2 job is never shown as MT/FCL Reassign, even
  // when it is stored at a ramp placement with an ETC (e.g. DRY-L2-8370 at PLACED_AT_RAMP).
  const isL2 =
    String(job.jobPhase || '').trim().toUpperCase() === 'L2' ||
    String(job.jobCode || '').toUpperCase().includes('-L2');

  // Remain Coupled: the job's own truck is still on the container, so there is nothing to reassign.
  if (isL2 || isDrayageJobCoupled(job)) {
    return {
      canReassign: false,
      isWaitingForFirstRampAlert: false,
      reassignLabel: null,
      displayStatus: rawStatus,
      originLocation: locUpper === 'YARD' ? 'YARD' : locUpper === 'RAMP' ? 'RAMP' : null,
      firstAlertReached,
      minsLeft,
    };
  }

  if (s === 'MT_REASSIGN TO YARD' || s === 'MT_REASSIGN_TO_YARD') {
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: 'MT_Reassign to Yard',
      displayStatus: 'MT_Reassign to Yard',
      originLocation: 'RAMP',
      firstAlertReached: true,
      minsLeft,
    };
  }
  if (s === 'FCL_REASSIGN TO YARD' || s === 'FCL_REASSIGN_TO_YARD') {
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: 'FCL_Reassign to Yard',
      displayStatus: 'FCL_Reassign to Yard',
      originLocation: 'RAMP',
      firstAlertReached: true,
      minsLeft,
    };
  }
  if (s === 'FCL_REASSIGN TO RAMP' || s === 'FCL_REASSIGN_TO_RAMP') {
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: 'FCL_Reassign to Ramp',
      displayStatus: 'FCL_Reassign to Ramp',
      originLocation: 'YARD',
      firstAlertReached: true,
      minsLeft,
    };
  }
  if (s === 'MT_REASSIGN TO RAMP' || s === 'MT_REASSIGN_TO_RAMP') {
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: 'MT_Reassign to Ramp',
      displayStatus: 'MT_Reassign to Ramp',
      originLocation: 'YARD',
      firstAlertReached: true,
      minsLeft,
    };
  }
  if (s === 'FCL_REASSIGN' || s === 'MT_REASSIGN') {
    const origin: 'RAMP' | 'YARD' = locUpper === 'YARD' ? 'YARD' : 'RAMP';
    const label = resolveDirectionalReassignStatus({ originLocation: origin, shipmentType: ship });
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: label,
      displayStatus: label,
      originLocation: origin,
      firstAlertReached: true,
      minsLeft,
    };
  }

  // Origin = Yard (PLACED_AT_YARD or detached at YARD):
  // Immediately eligible for FCL_Reassign to Ramp (Import) or MT_Reassign to Ramp (Export)
  const isAtInitialYard =
    s === 'PLACED_AT_YARD' ||
    ((s === 'TRAILER_DETACHED' || s === 'CONTAINER_DETACHED') && locUpper === 'YARD');
  if (isAtInitialYard) {
    const label = resolveDirectionalReassignStatus({ originLocation: 'YARD', shipmentType: ship });
    return {
      canReassign: true,
      isWaitingForFirstRampAlert: false,
      reassignLabel: label,
      displayStatus: label,
      originLocation: 'YARD',
      firstAlertReached: true,
      minsLeft,
    };
  }

  // Origin = Ramp (PLACED_AT_RAMP / REASSIGN_PLACED_AT_RAMP or detached at RAMP):
  // Disabled before first alert; enabled and shown as MT_Reassign to Yard (Import) / FCL_Reassign to Yard (Export) upon first alert
  const isAtRamp =
    s === 'PLACED_AT_RAMP' ||
    s === 'REASSIGN_PLACED_AT_RAMP' ||
    ((s === 'TRAILER_DETACHED' || s === 'CONTAINER_DETACHED' || s === 'REASSIGN_TRAILER_DETACHED') &&
      locUpper !== 'YARD');
  if (isAtRamp) {
    const label = resolveDirectionalReassignStatus({ originLocation: 'RAMP', shipmentType: ship });
    if (firstAlertReached) {
      return {
        canReassign: true,
        isWaitingForFirstRampAlert: false,
        reassignLabel: label,
        displayStatus: label,
        originLocation: 'RAMP',
        firstAlertReached: true,
        minsLeft,
      };
    }
    return {
      canReassign: false,
      isWaitingForFirstRampAlert: true,
      reassignLabel: label,
      displayStatus: rawStatus,
      originLocation: 'RAMP',
      firstAlertReached: false,
      minsLeft,
    };
  }

  return {
    canReassign: false,
    isWaitingForFirstRampAlert: false,
    reassignLabel: null,
    displayStatus: rawStatus,
    originLocation: locUpper === 'YARD' ? 'YARD' : locUpper === 'RAMP' ? 'RAMP' : null,
    firstAlertReached,
    minsLeft,
  };
}

/**
 * Determines whether "Change Return Terminal" is unlocked for a job:
 * - Unlocked from CONTAINER_PICKED on L1 (the container has been picked up at the port), through inspection,
 *   En Route, PLACED_AT_RAMP / PLACED_AT_YARD, the Remain Coupled steps, MT_Reassign to Yard / READY_FOR_PICKUP,
 *   and L2 - PENDING (before L2 Vehicle Assignment).
 * - Locked before the container is picked on L1, and locked after L2 - PENDING (once L2 is ASSIGNED or later).
 */
export function canChangeDrayageReturnTerminal(job: {
  jobPhase?: 'L1' | 'L2' | string | null;
  jobCode?: string | null;
  status?: string | null;
  l2Activated?: boolean;
  assignedVehicleId?: string | null;
  assignedVehiclePlate?: string | null;
}): boolean {
  const phase =
    String(job.jobPhase || '').trim().toUpperCase() === 'L2' ||
    String(job.jobCode || '').toUpperCase().includes('-L2')
      ? 'L2'
      : 'L1';
  const st = String(job.status || '').trim().toUpperCase();

  if (phase === 'L2') {
    return (
      (st === 'PENDING' || st === 'WAITING_MT_RETURN') &&
      !job.assignedVehicleId &&
      !job.assignedVehiclePlate
    );
  }

  if (job.l2Activated || ['COMPLETED', 'CANCELLED', 'STREET_TURNED', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED'].includes(st)) {
    return false;
  }

  if (isDrayageReassignStatus(st)) {
    return true;
  }

  const allowedL1Statuses = new Set([
    // From the moment the container is picked up at the port
    'CONTAINER_PICKED',
    'LOADED',
    'UNDER_INSPECTION',
    'INSPECTION_CLEARED',
    'EN_ROUTE_WAREHOUSE',
    'IN_TRANSIT',
    'PLACED_AT_RAMP',
    'REASSIGN_PLACED_AT_RAMP',
    'PLACED_AT_YARD',
    'REASSIGN_PLACED_AT_YARD',
    'CONTAINER_DETACHED',
    'TRAILER_DETACHED',
    'REASSIGN_TRAILER_DETACHED',
    'RE-ASSIGNED',
    'READY_FOR_PICKUP',
    'CONTAINER_OFFLOADED',
    'WAITING_MT_RETURN',
    // Remain Coupled steps at the customer
    'UNLOAD_LOAD_COMPLETE',
    'SHUNTING_TO_YARD',
    'SHUNTING_TO_RAMP',
  ]);

  return allowedL1Statuses.has(st);
}

export function parseReturnTerminalTag(notes?: string | null): {
  returnTerminalId: string | null;
  returnTerminalName: string;
  originTerminalName?: string;
} | null {
  if (!notes) return null;
  const m = String(notes).match(/\[RETURN_TERM:([^|]*)\|([^|\]]+)(?:\|FROM:([^\]]+))?\]/i);
  if (!m) return null;
  const returnTerminalId = m[1]?.trim() ? m[1].trim() : null;
  const returnTerminalName = (m[2] || '').trim();
  const originTerminalName = m[3]?.trim() ? m[3].trim() : undefined;
  if (!returnTerminalName) return null;
  return {
    returnTerminalId,
    returnTerminalName,
    originTerminalName,
  };
}

export interface DrayageInspectionStateInput {
  inspectionStatus?: string | null;
  inspection_status?: unknown;
  customsInspection?: boolean | null;
  municipalityInspection?: boolean | null;
  cpipInspection?: boolean | null;
  mercInspection?: boolean | null;
  boxcareInspection?: boolean | null;
  customs_inspection?: unknown;
  municipality_inspection?: unknown;
  cpip_inspection?: unknown;
  merc_inspection?: unknown;
  boxcare_inspection?: unknown;
  status?: string | null;
  jobPhase?: string | null;
  job_phase?: unknown;
  jobCode?: string | null;
  job_code?: unknown;
  trailerDetached?: boolean | null;
  trailer_detached?: unknown;
  inspectionClearedAt?: string | null;
  inspection_cleared_at?: unknown;
  forceClearWhenNoFlags?: boolean;
}

export function hasAnyDrayageInspectionFlag(input: DrayageInspectionStateInput | null | undefined): boolean {
  if (!input) return false;
  return Boolean(
    input.customsInspection ||
      input.municipalityInspection ||
      input.cpipInspection ||
      input.mercInspection ||
      input.boxcareInspection ||
      input.customs_inspection ||
      input.municipality_inspection ||
      input.cpip_inspection ||
      input.merc_inspection ||
      input.boxcare_inspection,
  );
}

/**
 * Resolves the effective regulatory inspection status for a Drayage job or container.
 * Crucially overrides the legacy SQL column default `'CLEARED'` whenever ANY of the 5
 * Regulatory Inspection Clearance Flags (`customsInspection`, `municipalityInspection`,
 * `cpipInspection`, `mercInspection`, `boxcareInspection`) is enabled and the container
 * has not yet exited the port inspection stage.
 */
export function resolveDrayageInspectionStatus(input: DrayageInspectionStateInput | null | undefined): string {
  if (!input) return 'CLEARED';
  const raw = String(input.inspectionStatus ?? input.inspection_status ?? '')
    .trim()
    .toUpperCase();
  const hasFlag = hasAnyDrayageInspectionFlag(input);

  if (raw === 'INSPECTION_BOOKED' || raw === 'REJECTED') {
    return raw;
  }

  if (hasFlag) {
    const hasExplicitClearTimestamp = Boolean(input.inspectionClearedAt || input.inspection_cleared_at);
    if (hasExplicitClearTimestamp && raw === 'CLEARED') {
      return 'CLEARED';
    }
    const statusStr = String(input.status ?? '').trim().toUpperCase();
    if (statusStr) {
      const phaseStr = String(input.jobPhase ?? input.job_phase ?? '').trim().toUpperCase();
      const codeStr = String(input.jobCode ?? input.job_code ?? '').trim().toUpperCase();
      const isL2 = phaseStr === 'L2' || codeStr.includes('-L2');
      const detached = Boolean(input.trailerDetached ?? input.trailer_detached);
      const stage = getDrayageOperationalStageIndex(statusStr, detached, isL2);
      const postInspectionStage = isL2 ? DRAYAGE_L2_STAGE.DROPPED : DRAYAGE_L1_STAGE.EN_ROUTE_WAREHOUSE;
      if (stage >= postInspectionStage) {
        return 'CLEARED';
      }
      if (
        ['IN_TRANSIT', 'EN_ROUTE_WAREHOUSE', 'WAITING_MT_RETURN', 'EMPTY_RETURNED', 'COMPLETED'].includes(statusStr) &&
        !isL2
      ) {
        return 'CLEARED';
      }
    }
    return 'HOLD_PENDING';
  }

  if (input.forceClearWhenNoFlags) {
    return 'CLEARED';
  }

  if (raw === 'HOLD_PENDING') {
    return 'HOLD_PENDING';
  }

  return 'CLEARED';
}

export function doesDrayageJobRequireInspection(input: DrayageInspectionStateInput | null | undefined): boolean {
  if (!input) return false;
  const resolved = resolveDrayageInspectionStatus(input);
  return hasAnyDrayageInspectionFlag(input) || ['HOLD_PENDING', 'INSPECTION_BOOKED', 'REJECTED'].includes(resolved);
}

export interface DrayagePodStateInput {
  podRequired?: boolean | null;
  pod_required?: unknown;
  podSignedAt?: string | null;
  pod_signed_at?: unknown;
}

/** POD is opt-in: only containers/jobs explicitly flagged `pod_required` get the L2 Awaiting POD stage. */
export function isDrayagePodRequired(input: DrayagePodStateInput | null | undefined): boolean {
  if (!input) return false;
  return Boolean(input.podRequired || input.pod_required);
}

export function resolveDrayagePodStatus(input: DrayagePodStateInput | null | undefined): DrayagePodStatus {
  if (!isDrayagePodRequired(input)) return 'NOT_REQUIRED';
  return input?.podSignedAt || input?.pod_signed_at ? 'CAPTURED' : 'PENDING';
}

export function getDrayageOperationalStageIndex(
  status: string,
  trailerDetached?: boolean,
  isL2?: boolean,
): number {
  const s = (status || '').toUpperCase();
  if (isL2) {
    // L2 stages: 1 Container Picked (ramp) → 2 Awaiting POD (optional) → 3 En Route Terminal
    //            → 4 Arrived at Port → 5 Under Inspection (optional) → 6 Container Dropped
    if (['EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'CONTAINER_DELIVERED', 'COMPLETED', 'STREET_TURNED'].includes(s)) {
      return DRAYAGE_L2_STAGE.DROPPED;
    }
    if (s === 'UNDER_INSPECTION') {
      return DRAYAGE_L2_STAGE.UNDER_INSPECTION;
    }
    if (['AT_PORT', 'ARRIVED_AT_PORT', 'EMPTY_AT_PORT'].includes(s)) {
      return DRAYAGE_L2_STAGE.AT_PORT;
    }
    if (['IN_TRANSIT', 'EN_ROUTE_TERMINAL', 'EN_ROUTE_WAREHOUSE'].includes(s)) {
      return DRAYAGE_L2_STAGE.EN_ROUTE_TERMINAL;
    }
    if (s === 'AWAITING_POD') {
      return DRAYAGE_L2_STAGE.AWAITING_POD;
    }
    if (['LOADED', 'CONTAINER_PICKED', 'TRAILER_ATTACHED', DRAYAGE_AWAITING_TOKEN].includes(s)) {
      return 1;
    }
    return 0;
  }
  if (
    isDrayageReassignStatus(s) ||
    [
      'EMPTY_DEPOSITED',
      'CONTAINER_DROPPED',
      'CONTAINER_DELIVERED',
      'COMPLETED',
      'STREET_TURNED',
      'CONTAINER_DETACHED',
      'TRAILER_DETACHED',
      'REASSIGN_TRAILER_DETACHED',
      'READY_FOR_PICKUP',
      'CONTAINER_OFFLOADED',
      'FCL_REASSIGN',
      'MT_REASSIGN',
      'WAITING_MT_RETURN',
    ].includes(s)
  ) {
    return DRAYAGE_L1_STAGE.DONE;
  }
  if (['PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP', 'PLACED_AT_YARD', 'REASSIGN_PLACED_AT_YARD'].includes(s)) {
    return trailerDetached ? DRAYAGE_L1_STAGE.DONE : DRAYAGE_L1_STAGE.PLACED;
  }
  // Remain Coupled steps happen at the customer, after the placement
  if (COUPLED_MOVEMENT_STATUSES.has(s)) {
    return DRAYAGE_L1_STAGE.PLACED;
  }
  if (['IN_TRANSIT', 'EN_ROUTE_WAREHOUSE', 'EN_ROUTE_TERMINAL', 'EMPTY_AT_PORT'].includes(s)) {
    return DRAYAGE_L1_STAGE.EN_ROUTE_WAREHOUSE;
  }
  if (s === 'UNDER_INSPECTION') {
    return DRAYAGE_L1_STAGE.UNDER_INSPECTION;
  }
  if (['LOADED', 'CONTAINER_PICKED', 'AT_PORT', 'ARRIVED_AT_PORT', 'TRAILER_ATTACHED'].includes(s)) {
    return DRAYAGE_L1_STAGE.CONTAINER_PICKED;
  }
  if (s === 'AWAITING_CONTAINER') {
    return DRAYAGE_L1_STAGE.AWAITING_CONTAINER;
  }
  if (s === 'ACCEPTED') {
    return DRAYAGE_L1_STAGE.ACCEPTED;
  }
  return 0;
}

/**
 * The customer tracking page shows six fixed milestones (Gate-In, Loaded, Customs Cleared,
 * En Route, At Warehouse, ePOD). Awaiting Container is the terminal gate-in, so it shares
 * milestone 1 with Accepted and every later L1 stage maps one step down.
 */
export function toDrayageCustomerMilestoneStage(l1Stage: number): number {
  return l1Stage <= DRAYAGE_L1_STAGE.ACCEPTED ? l1Stage : l1Stage - 1;
}

/** Can this coupled L1 go straight back to the port on its own truck (rows 13 and 27)? */
export function canReturnCoupledJobToPort(job: {
  jobPhase?: string | null;
  status?: string | null;
  remainCoupled?: boolean | null;
  trailerDetached?: boolean | null;
  l2Activated?: boolean | null;
}): boolean {
  if (String(job.jobPhase || '').toUpperCase() !== 'L1' || job.l2Activated) return false;
  const st = String(job.status || '').trim().toUpperCase();
  if (st === DRAYAGE_UNLOAD_LOAD_COMPLETE) return true;
  return st === 'REASSIGN_PLACED_AT_YARD' && isDrayageJobCoupled(job);
}

/** L2 statuses before the truck has done anything with the container: the return can still be (re)assigned. */
const L2_NOT_STARTED_STATUSES = new Set(['', 'PENDING', 'ASSIGNED', 'RE-ASSIGNED', 'ACCEPTED']);

export type ReopenedReturnDecision =
  /** The L2 hasn't started: put it on the L1's truck and carry on from there. */
  | { action: 'CONTINUE_ON_L2' }
  /** The L2 is already waiting for its token or moving on this same truck: only the L1 has to be closed. */
  | { action: 'CLOSE_L1_ONLY' }
  | { action: 'REFUSE'; reason: string };

/**
 * Return to Port on a reopened L1 (l2_activated stays TRUE after a reopen, so its L2 may already exist).
 * Continues on that L2 unless it is finished, missing or in another driver's hands. Takes raw job rows.
 */
export function resolveReopenedReturn(
  l1: Record<string, unknown>,
  l2: Record<string, unknown> | null | undefined,
): ReopenedReturnDecision {
  const l1Code = String(l1.job_code || 'This job');
  if (!l2) {
    return {
      action: 'REFUSE',
      reason: /Inland Street-Turned to/i.test(String(l1.notes || ''))
        ? `${l1Code} was reopened after its container was street-turned to an export job, so it has no return to the port. Contact dispatch.`
        : `${l1Code} was reopened after its return was started, but its return job can't be found. Contact dispatch.`,
    };
  }
  const l2Code = String(l2.job_code || 'its return job');
  const l2Status = String(l2.status || '').trim().toUpperCase();
  if (isDrayageJobFinished({ status: l2Status })) {
    const how =
      l2Status === 'CANCELLED' ? 'was cancelled' : l2Status === 'STREET_TURNED' ? 'was street-turned' : 'is already completed';
    return {
      action: 'REFUSE',
      reason: `${l1Code} was reopened, but its return to the port (${l2Code}) ${how}. Contact dispatch.`,
    };
  }
  const l2Vehicle = String(l2.assigned_vehicle_id || '');
  const l2Driver = String(l2.assigned_driver_id || '');
  if (
    (l2Vehicle && l2Vehicle !== String(l1.assigned_vehicle_id || '')) ||
    (l2Driver && l2Driver !== String(l1.assigned_driver_id || ''))
  ) {
    const holder = [l2.assigned_driver_name, l2.assigned_vehicle_plate].filter(Boolean).join(', ');
    return {
      action: 'REFUSE',
      reason: `The return to the port for ${l1Code} (${l2Code}) is already assigned to another driver or truck${holder ? ` (${holder})` : ''}. Contact dispatch.`,
    };
  }
  if (L2_NOT_STARTED_STATUSES.has(l2Status)) return { action: 'CONTINUE_ON_L2' };
  if (!l2Vehicle || !l2Driver) {
    return {
      action: 'REFUSE',
      reason: `The return to the port for ${l1Code} (${l2Code}) is already under way without a truck and driver on it. Contact dispatch.`,
    };
  }
  return { action: 'CLOSE_L1_ONLY' };
}

/** Has this job a truck but only a placeholder port token (driver's Return to Port or a system chain)? */
export function isDrayageTokenMissing(job: {
  pcsTokenStatus?: string | null;
  assignedVehicleId?: string | null;
  status?: string | null;
}): boolean {
  if (!job.assignedVehicleId) return false;
  if (String(job.pcsTokenStatus || '').toUpperCase() !== DRAYAGE_TOKEN_MISSING) return false;
  const st = String(job.status || '').toUpperCase();
  return !['COMPLETED', 'CANCELLED', 'CONTAINER_DROPPED', 'EMPTY_DEPOSITED', 'STREET_TURNED'].includes(st);
}

/**
 * "Needs next L1": an L2 with a truck, not yet dropped, and not chained to a next job — from the moment it is
 * assigned (e.g. straight after Merge → Port) until the drop. Its truck becomes free at the terminal, so dispatch
 * should chain a pending L1 collected there.
 */
export function needsNextL1(job: {
  jobPhase?: string | null;
  jobCode?: string | null;
  status?: string | null;
  assignedVehicleId?: string | null;
  streetTurnJobId?: string | null;
  bogieJobId?: string | null;
  trailerDetached?: boolean | null;
}): boolean {
  const isL2 = String(job.jobPhase || '').toUpperCase() === 'L2' || String(job.jobCode || '').toUpperCase().includes('-L2');
  if (!isL2 || !job.assignedVehicleId || job.streetTurnJobId || job.bogieJobId) return false;
  const status = String(job.status || '').trim().toUpperCase();
  const stage = getDrayageOperationalStageIndex(status, Boolean(job.trailerDetached), true);
  const assignedNotStarted = ['ASSIGNED', 'RE-ASSIGNED', 'ACCEPTED'].includes(status);
  return (assignedNotStarted || stage >= DRAYAGE_L2_STAGE.CONTAINER_PICKED) && stage < DRAYAGE_L2_STAGE.DROPPED;
}
