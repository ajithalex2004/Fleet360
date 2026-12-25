/**
 * How a maintenance request's status shows on the work order screens, and
 * the changes the work order screen may make to it. Statuses are compared
 * through statusKey: some callers store INVOICE_SUBMITTED, others
 * 'Invoice Submitted'.
 */
import { MaintenanceStatus as M, WorkOrderStatus as W } from '@/types/maintenance';
import { statusKey } from './approval-rules';
import { isCleared } from './quality-gate';

const SHOWN_AS = new Map<string, W>([
  [M.UNDER_MAINTENANCE, W.IN_PROGRESS],
  ['In Progress', W.IN_PROGRESS],
  [M.REPAIR_COMPLETED, W.IN_PROGRESS],
  [M.INSPECTION_FAILED, W.IN_PROGRESS], // back with the garage
  [M.QUALITY_INSPECTION, W.QUALITY_CHECK],
  [M.READY_FOR_SERVICE, W.QUALITY_CHECK], // passed; the work order can be completed
  [M.MAINTENANCE_COMPLETED, W.COMPLETED],
  [M.COMPLETED, W.COMPLETED],
  [M.PENDING_INVOICE, W.COMPLETED], // waiting for the garage's invoice
  [M.INVOICE_SUBMITTED, W.SUBMIT_INVOICE],
  [M.CLOSED, W.COMPLETED],
].map(([status, shown]) => [statusKey(status), shown as W]));

export const toWorkOrderStatus = (status: unknown): W => SHOWN_AS.get(statusKey(status)) ?? W.NOT_STARTED;

/** Whether the request has reached the work order stage (is listed as a work order). */
export const isWorkOrder = (status: unknown): boolean => SHOWN_AS.has(statusKey(status));

/** The request status each work order status is saved as. */
export const SAVED_AS: Partial<Record<W, M>> = {
  [W.IN_PROGRESS]: M.UNDER_MAINTENANCE,
  [W.QUALITY_CHECK]: M.QUALITY_INSPECTION,
  [W.COMPLETED]: M.MAINTENANCE_COMPLETED,
  [W.SUBMIT_INVOICE]: M.INVOICE_SUBMITTED,
};

// Work starts once the estimate is approved: earlier it would skip the approval.
const CAN_START = new Set([M.ESTIMATION_APPROVED, 'Approved', 'Work Order Created'].map(statusKey));

/** Work order statuses the screen offers from this request status. */
export function nextStatuses(status: unknown): W[] {
  const key = statusKey(status);
  if (key === statusKey(M.CLOSED)) return []; // invoiced and paid: resubmitting would bill it again
  switch (toWorkOrderStatus(status)) {
    case W.NOT_STARTED: return CAN_START.has(key) ? [W.IN_PROGRESS] : [];
    // Completing needs a passed inspection, which sets Ready For Service.
    case W.IN_PROGRESS: return [W.QUALITY_CHECK];
    case W.QUALITY_CHECK: return isCleared(status) ? [W.IN_PROGRESS, W.COMPLETED] : [W.IN_PROGRESS];
    case W.COMPLETED: return [W.SUBMIT_INVOICE];
    default: return [];
  }
}
