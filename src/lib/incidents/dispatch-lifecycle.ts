/**
 * Incident dispatch lifecycle (IMS Operator User Guide, section 1).
 *
 * An incident is created (NEW), response vehicles are dispatched to it, and
 * each dispatched vehicle moves through its own stages:
 *
 *   DISPATCHED → JOB_RECEIVED → ACCEPTED → MOVING → REACHED_LOCATION
 *     → [EXTERNAL_SERVICE_REQUESTED → EXTERNAL_SERVICE_REACHED] → COMPLETED
 *
 * A driver may REJECT the job (the vehicle is free again), an operator may
 * REASSIGN it to another vehicle, and cancelling the incident CANCELS every
 * open dispatch. The incident's status is the furthest stage any of its open
 * dispatches has reached; it is COMPLETED when all of them are.
 *
 * Response time  = MOVING → REACHED_LOCATION
 * Clearance time = REACHED_LOCATION → COMPLETED
 *
 * Pure: no database access, so the API, the driver app and the UI share it.
 */

// ── Dispatch (per vehicle) ──────────────────────────────────────────────────

export const DISPATCH_STAGES = [
  'DISPATCHED',
  'JOB_RECEIVED',
  'ACCEPTED',
  'MOVING',
  'REACHED_LOCATION',
  'EXTERNAL_SERVICE_REQUESTED',
  'EXTERNAL_SERVICE_REACHED',
  'COMPLETED',
] as const;
export type DispatchStage = typeof DISPATCH_STAGES[number];

/** Dispatches that ended without completing the job. */
export const DISPATCH_ENDED = ['REJECTED', 'REASSIGNED', 'CANCELLED'] as const;
export type DispatchEnded = typeof DISPATCH_ENDED[number];

export type DispatchStatus = DispatchStage | DispatchEnded;

/** Still working the incident: not completed, rejected, reassigned or cancelled. */
export function isOpenDispatch(status: string): boolean {
  return (DISPATCH_STAGES as readonly string[]).includes(status) && status !== 'COMPLETED';
}

/** Counts towards the incident (open, or completed). */
export function isLiveDispatch(status: string): boolean {
  return (DISPATCH_STAGES as readonly string[]).includes(status);
}

const STAGE_RANK: Record<string, number> = Object.fromEntries(DISPATCH_STAGES.map((s, i) => [s, i]));

/**
 * Stages a dispatch may move to from `from`. REACHED_LOCATION may go to
 * COMPLETED directly (no external help needed) or ask for external service.
 */
export function nextDispatchStages(from: string): DispatchStage[] {
  switch (from) {
    case 'DISPATCHED':                 return ['JOB_RECEIVED', 'ACCEPTED'];
    case 'JOB_RECEIVED':               return ['ACCEPTED'];
    case 'ACCEPTED':                   return ['MOVING'];
    case 'MOVING':                     return ['REACHED_LOCATION'];
    case 'REACHED_LOCATION':           return ['COMPLETED', 'EXTERNAL_SERVICE_REQUESTED'];
    case 'EXTERNAL_SERVICE_REQUESTED': return ['EXTERNAL_SERVICE_REACHED'];
    case 'EXTERNAL_SERVICE_REACHED':   return ['COMPLETED'];
    default:                           return [];
  }
}

/** The status an operator's "Update Status" preselects (the next step in line). */
export function defaultNextStage(from: string): DispatchStage | null {
  return nextDispatchStages(from)[0] ?? null;
}

/** A driver may reject only before accepting. */
export function canReject(status: string): boolean {
  return status === 'DISPATCHED' || status === 'JOB_RECEIVED';
}

/** A vehicle can be swapped for another until it reaches the incident. */
export function canReassign(status: string): boolean {
  return ['DISPATCHED', 'JOB_RECEIVED', 'ACCEPTED', 'MOVING'].includes(status);
}

/** Timestamp column set when a dispatch enters `stage`. */
export const STAGE_TIMESTAMP: Record<DispatchStatus, string> = {
  DISPATCHED: 'dispatched_at',
  JOB_RECEIVED: 'job_received_at',
  ACCEPTED: 'accepted_at',
  MOVING: 'moving_at',
  REACHED_LOCATION: 'reached_at',
  EXTERNAL_SERVICE_REQUESTED: 'external_requested_at',
  EXTERNAL_SERVICE_REACHED: 'external_reached_at',
  COMPLETED: 'completed_at',
  REJECTED: 'rejected_at',
  REASSIGNED: 'reassigned_at',
  CANCELLED: 'cancelled_at',
};

/**
 * An ambulance call created from the incident (src/lib/ambulance/call-lifecycle.ts)
 * as the dispatch stage it counts as. A call no ambulance has been sent to
 * yet counts as nothing, so it does not hold the incident open.
 */
export function ambulanceCallStage(callStatus: string): DispatchStage | null {
  switch (callStatus) {
    case 'DISPATCHED':   return 'DISPATCHED';
    case 'EN_ROUTE':     return 'MOVING';
    case 'ON_SCENE':
    case 'TRANSPORTING':
    case 'AT_HOSPITAL':  return 'REACHED_LOCATION';
    case 'CLEARED':      return 'COMPLETED';
    default:             return null;
  }
}

// ── Incident ────────────────────────────────────────────────────────────────

export const INCIDENT_STATUSES = ['NEW', ...DISPATCH_STAGES, 'CANCELLED'] as const;
export type IncidentStatus = typeof INCIDENT_STATUSES[number];

/** Incidents still being worked (shown on the live Incident screen). */
export const ACTIVE_INCIDENT_STATUSES: readonly IncidentStatus[] =
  INCIDENT_STATUSES.filter((s) => s !== 'COMPLETED' && s !== 'CANCELLED');

/**
 * Statuses written before the dispatch lifecycle, and by Bus Ops, which
 * keeps its own OPEN / INVESTIGATING / RESOLVED / CLOSED workflow on the
 * same table. Read as the closest lifecycle status; never rewritten.
 */
export const LEGACY_ACTIVE_STATUSES = ['REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED'] as const;
export const LEGACY_DONE_STATUSES = ['RESOLVED', 'CLOSED'] as const;

/** Every stored status that means "still active", for SQL filters. */
export const ACTIVE_STATUS_VALUES: readonly string[] = [...ACTIVE_INCIDENT_STATUSES, ...LEGACY_ACTIVE_STATUSES];
/** Every stored status that means "completed", for SQL filters. */
export const COMPLETED_STATUS_VALUES: readonly string[] = ['COMPLETED', ...LEGACY_DONE_STATUSES];

/** A stored status (lifecycle or legacy) as a lifecycle status. */
export function normalizeIncidentStatus(status: string | null | undefined): IncidentStatus {
  const s = (status ?? '').toUpperCase();
  if ((INCIDENT_STATUSES as readonly string[]).includes(s)) return s as IncidentStatus;
  if ((LEGACY_DONE_STATUSES as readonly string[]).includes(s)) return 'COMPLETED';
  return 'NEW';
}

/** Stored values a lifecycle status filter should match (adds legacy aliases). */
export function storedStatusesFor(status: IncidentStatus): string[] {
  if (status === 'NEW') return ['NEW', ...LEGACY_ACTIVE_STATUSES];
  if (status === 'COMPLETED') return [...COMPLETED_STATUS_VALUES];
  return [status];
}

/**
 * The incident status its dispatches imply: NEW with no open or completed
 * dispatch, COMPLETED when every live dispatch has completed, otherwise the
 * furthest stage reached by an open dispatch. Cancellation is explicit and
 * not derived.
 */
export function deriveIncidentStatus(dispatchStatuses: readonly string[]): IncidentStatus {
  const live = dispatchStatuses.filter(isLiveDispatch);
  if (live.length === 0) return 'NEW';
  const open = live.filter(isOpenDispatch);
  if (open.length === 0) return 'COMPLETED';
  return open.reduce((best, s) => (STAGE_RANK[s] > STAGE_RANK[best] ? s : best), open[0]) as IncidentStatus;
}

/**
 * Cancelling is allowed until a vehicle reaches the incident site (the
 * guide: "only till the vehicle reaches the incident site").
 */
export function canCancelIncident(incidentStatus: string, dispatchStatuses: readonly string[]): boolean {
  const s = normalizeIncidentStatus(incidentStatus);
  if (s === 'COMPLETED' || s === 'CANCELLED') return false;
  return !dispatchStatuses.some((d) => isLiveDispatch(d) && STAGE_RANK[d] >= STAGE_RANK.REACHED_LOCATION);
}

/**
 * Actions the operator console offers for an incident, by status (guide, 1.2.6).
 * `ambulanceStages`: its ambulance calls (ambulanceCallStage); one that has
 * arrived rules out cancelling, as a vehicle does.
 */
export function incidentActions(
  incidentStatus: string, dispatchStatuses: readonly string[], ambulanceStages: readonly string[] = [],
): {
  modify: boolean; dispatch: boolean; additionalDispatch: boolean; cancel: boolean;
} {
  const s = normalizeIncidentStatus(incidentStatus);
  const closed = s === 'COMPLETED' || s === 'CANCELLED';
  const hasOpen = dispatchStatuses.some(isOpenDispatch);
  return {
    modify: s === 'NEW',
    dispatch: !closed && !hasOpen,
    additionalDispatch: !closed && hasOpen,
    cancel: canCancelIncident(incidentStatus, [...dispatchStatuses, ...ambulanceStages]),
  };
}

// ── Times ───────────────────────────────────────────────────────────────────

function minutesBetween(a: string | Date | null | undefined, b: string | Date | null | undefined): number | null {
  if (!a || !b) return null;
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 6000) / 10 : null;
}

/** Response time (moving → reached) and clearance time (reached → completed), in minutes. */
export function dispatchTimes(d: {
  moving_at?: string | Date | null; reached_at?: string | Date | null; completed_at?: string | Date | null;
}): { responseMin: number | null; clearanceMin: number | null } {
  return {
    responseMin: minutesBetween(d.moving_at, d.reached_at),
    clearanceMin: minutesBetween(d.reached_at, d.completed_at),
  };
}

// ── Reasons (pick lists) ────────────────────────────────────────────────────

export const CANCEL_REASONS = [
  'Resolved before arrival',
  'Duplicate report',
  'False report',
  'Requester cancelled',
  'Handled by another agency',
  'Other',
] as const;

export const REJECT_REASONS = [
  'Vehicle not available',
  'Too far from location',
  'Vehicle fault',
  'Driver on break',
  'Other',
] as const;

export const STATUS_UPDATE_REASONS = [
  'Driver unable to update',
  'Driver device offline',
  'Confirmed by phone',
  'Dispatcher correction',
  'Other',
] as const;

export const DELAY_REASONS = [
  'Other party support',
  'Waiting for police',
  'Heavy traffic',
  'Spare parts unavailable',
  'Waiting for external service',
  'Other',
] as const;

export const EXTERNAL_RESOURCES = [
  'Recovery / tow truck',
  'Heavy recovery',
  'Police',
  'Ambulance',
  'Civil defence',
  'Other',
] as const;

/** Vehicle usage that marks a response vehicle (patrol, recovery, tow). */
export const RESPONSE_VEHICLE_USAGE = 'RESPONSE';
