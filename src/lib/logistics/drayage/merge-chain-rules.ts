/**
 * Port & Drayage — Pure merge / chain rules: mergeable L2s, drop-time estimate, chassis fit, next-L1 row evaluation.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import { DRAYAGE_L2_STAGE } from './types';
import { isDrayageL2Code } from './job-code';
import { isDrayageJobCoupled, getDrayageOperationalStageIndex } from './status-rules';

// =============================================================================
// MERGE JOBS: fold an L1's MT/FCL "Reassign to Yard" shunt into its L2 (ramp -> port in one movement),
// optionally followed by the next L1 from the same terminal ("Merge + Next L1"), chained on one truck.
// =============================================================================

const MERGE_FROM_RAMP_STATUSES = new Set([
  'PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_RAMP',
  'MT_REASSIGN TO YARD',
  'FCL_REASSIGN TO YARD',
  'MT_REASSIGN_TO_YARD',
  'FCL_REASSIGN_TO_YARD',
]);
const MERGE_MID_SHUNT_STATUSES = new Set(['RE-ASSIGNED', 'TRAILER_ATTACHED']);
/** Trailer detached at the ramp, waiting for the ETC: the container is still at the ramp, so it can be merged. */
const MERGE_DETACHED_AT_RAMP_STATUSES = new Set(['TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED']);

/**
 * An L1 can be merged into its L2 while its container is still at the warehouse RAMP: placed there, detached there
 * and waiting for the ETC, flagged for the Reassign-to-Yard shunt, or with the shunt truck just coupled at the ramp.
 * Containers already in the yard follow the normal L2 flow, so they aren't offered.
 */
export function isMergeableIntoL2(job: {
  jobPhase?: string | null;
  status?: string | null;
  placementLocation?: string | null;
  l2Activated?: boolean | null;
  remainCoupled?: boolean | null;
  trailerDetached?: boolean | null;
}): boolean {
  if (String(job.jobPhase || '').toUpperCase() !== 'L1' || job.l2Activated) return false;
  // A coupled job leaves on its own truck (driver's Return to Port), never on another truck.
  if (isDrayageJobCoupled(job)) return false;
  const st = String(job.status || '').trim().toUpperCase();
  if (MERGE_FROM_RAMP_STATUSES.has(st)) return true;
  const atRamp = String(job.placementLocation || '').toUpperCase() === 'RAMP';
  // Detached at the ramp: mergeable straight away, so dispatch can plan it before the ETC flips the job to Reassign
  return (MERGE_MID_SHUNT_STATUSES.has(st) || MERGE_DETACHED_AT_RAMP_STATUSES.has(st)) && atRamp;
}

/** Expected drop time at the return terminal for a truck leaving the ramp now (coupling + drive + gate). */
export function estimateMergeDropAt(distanceKm: number, now: Date = new Date()): Date {
  const COUPLING_MIN = 15;
  const GATE_MIN = 20;
  const AVG_SPEED_KMH = 40;
  const driveMin = (Math.max(0, distanceKm) / AVG_SPEED_KMH) * 60;
  return new Date(now.getTime() + (COUPLING_MIN + driveMin + GATE_MIN) * 60_000);
}

/** Can this chassis carry the container? (20FT fits any; 40/40HC needs a 40/45FT chassis; 45 needs 45FT) */
export function chassisFitsContainer(trailerType: string | null | undefined, containerSize: string | null | undefined): boolean {
  const t = String(trailerType || '').toUpperCase();
  const s = String(containerSize || '').toUpperCase();
  if (!t) return true; // unknown chassis type: don't block
  if (s.startsWith('20')) return true;
  if (s.startsWith('45')) return t.includes('45');
  return t.includes('40') || t.includes('45') || (!t.includes('20') && (t.includes('SKELETAL') || t.includes('FLATBED')));
}

export interface MergeNextL1Candidate {
  jobId: string;
  jobCode: string;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  shipmentType: string;
  customerName: string;
  warehouseName: string;
  terminalName: string;
  doExpiryDate: string | null;
  pcsSlotStart: string | null;
  pcsSlotEnd: string | null;
  tokenNumber: string | null;
  score: number;
  reasons: string[];
}

/** A pending L1 that could follow a drop at its terminal: blockers stop it, warnings are timing risks to accept. */
export interface ChainL1Candidate extends MergeNextL1Candidate {
  blockers: string[];
  warnings: string[];
}

/**
 * Scores one pending L1 as the truck's next job after a drop at its terminal.
 * Blockers: the chassis can't carry it, or its DO has already expired.
 * Warnings: its DO expires within an hour of the expected drop, or its booked slot closes before the truck arrives.
 */
export function evaluateNextL1Row(
  r: Record<string, unknown>,
  ctx: { trailerType: string | null; expectedDrop: Date; now: Date; lineCode: string },
): ChainL1Candidate {
  const size = String(r.container_size || '40HC');
  const doExpiry = r.do_expiry_date ? new Date(String(r.do_expiry_date)) : null;
  const slotStart = r.pcs_slot_start ? new Date(String(r.pcs_slot_start)) : null;
  const slotEnd = r.pcs_slot_end ? new Date(String(r.pcs_slot_end)) : null;
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!chassisFitsContainer(ctx.trailerType, size)) blockers.push(`Chassis can't carry a ${size} container`);
  if (doExpiry && doExpiry.getTime() <= ctx.now.getTime()) {
    blockers.push('DO has expired');
  } else if (doExpiry && doExpiry.getTime() <= ctx.expectedDrop.getTime() + 60 * 60_000) {
    warnings.push('DO expires within an hour of the expected drop');
  }
  if (slotEnd && slotEnd.getTime() < ctx.expectedDrop.getTime()) {
    warnings.push('Token slot closes before the truck can get there');
  }

  let score = 50;
  const reasons: string[] = [];
  if (slotStart && slotEnd && slotStart.getTime() <= ctx.expectedDrop.getTime() + 60 * 60_000) {
    score += 25;
    reasons.push('Token slot fits the expected drop time');
  } else if (!slotStart) {
    reasons.push('No token slot booked yet');
  }
  if (doExpiry) {
    const hoursLeft = (doExpiry.getTime() - ctx.now.getTime()) / 3_600_000;
    if (hoursLeft < 24) {
      score += 20;
      reasons.push(`DO expires in ${Math.max(1, Math.round(hoursLeft))}h`);
    } else if (hoursLeft < 72) {
      score += 10;
    }
  }
  if (ctx.lineCode && String(r.container_number || '').slice(0, 4).toUpperCase() === ctx.lineCode) {
    score += 5;
    reasons.push('Same shipping line');
  }
  const priority = String(r.priority || '').toUpperCase();
  if (priority === 'URGENT') score += 15;
  else if (priority === 'HIGH') score += 8;
  return {
    jobId: String(r.id),
    jobCode: String(r.job_code),
    containerNumber: String(r.container_number || ''),
    containerSize: size,
    containerType: String(r.container_type || 'DRY'),
    shipmentType: String(r.shipment_type || 'IMPORT'),
    customerName: String(r.customer_name || ''),
    warehouseName: String(r.warehouse_name || ''),
    terminalName: String(r.terminal_name || ''),
    doExpiryDate: doExpiry ? doExpiry.toISOString() : null,
    pcsSlotStart: slotStart ? slotStart.toISOString() : null,
    pcsSlotEnd: slotEnd ? slotEnd.toISOString() : null,
    tokenNumber: r.pcs_token_number ? String(r.pcs_token_number) : r.token_number ? String(r.token_number) : null,
    score,
    reasons,
    blockers,
    warnings,
  };
}


// =============================================================================
// CHAIN JOBS (manual): the dispatcher picks an L2 and a pending L1 collected at the terminal where that L2
// drops its container; both run on one truck (Port Terminal Reload: drop, then load the import at the same port).
// =============================================================================

/** An L2 can take a chained next L1 until its container is dropped, unless it is already linked to another job. */
export function isChainableL2(job: {
  jobPhase?: string | null;
  jobCode?: string | null;
  status?: string | null;
  streetTurnJobId?: string | null;
  bogieJobId?: string | null;
  trailerDetached?: boolean | null;
}): boolean {
  const isL2 =
    String(job.jobPhase || '').toUpperCase() === 'L2' || isDrayageL2Code(job.jobCode);
  if (!isL2 || job.streetTurnJobId || job.bogieJobId) return false;
  const st = String(job.status || '').trim().toUpperCase();
  if (!st || st === 'CANCELLED' || st === 'REJECTED') return false;
  return getDrayageOperationalStageIndex(st, Boolean(job.trailerDetached), true) < DRAYAGE_L2_STAGE.DROPPED;
}
