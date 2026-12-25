/**
 * No repair leaves the workshop without passing its quality inspection.
 *
 * Recording a PASS (POST /api/maintenance/[id]/quality-inspection) is the
 * only way from the repair stages to Ready For Service, and every later
 * status follows from there. A repair sent back to the garage after a pass
 * is in the repair stages again, so it needs a new inspection. Requests
 * already past the inspection are left alone.
 */
import { statusKey } from './approval-rules';

/** Finished repairs: the service is done and dated. */
const FINISHED = new Set(['Maintenance Completed', 'Completed', 'Pending Invoice', 'Invoice Submitted', 'Closed'].map(statusKey));
const READY = new Set(['Ready For Service', 'Ready For Operation'].map(statusKey));

export const isFinished = (status: unknown): boolean => FINISHED.has(statusKey(status));
/** Whether the vehicle has been cleared for use after its repair. */
export const isCleared = (status: unknown): boolean => isFinished(status) || READY.has(statusKey(status));

export const INSPECTION_REQUIRED =
  'This repair must pass its quality inspection first. Record the inspection on the work order, then complete it.';

/** Whether a status change would skip the quality inspection. */
export const skipsInspection = (from: unknown, to: unknown): boolean => isCleared(to) && !isCleared(from);

/**
 * The completion date to store with a status change, or undefined to leave
 * it as it is. It is the day the service was finished: set when the repair
 * is completed, kept through invoicing and closing (those screens send the
 * current time), and cleared when a finished repair is reopened. The next
 * preventive service is counted from it.
 */
export function completionDateFor(
  before: { status: unknown; completionDate: Date | null }, to: unknown, sent: Date | null | undefined, now = new Date(),
): Date | null | undefined {
  if (isFinished(to)) return isFinished(before.status) && before.completionDate ? before.completionDate : sent ?? now;
  return isFinished(before.status) ? null : sent;
}
