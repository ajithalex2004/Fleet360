/**
 * Shared Completed-Job Edit Lock predicates (client-safe + server-safe).
 *
 * Governance rule:
 * Once a Field Service visit/ticket or Driver drayage job is completed, ALL fields
 * (asset tags, sub-tasks, checklists, spare parts, photos, e-signatures, FSRs, ePODs,
 * receipts, and status updates) are locked for editing.
 * ONLY `TENANT_ADMIN` (and platform `SUPER_ADMIN`) have the provision to edit after completion.
 */

export const COMPLETED_JOB_LOCK_MESSAGE =
  'This job is completed and locked for editing. Only a Tenant Admin can modify a completed job.';

const TENANT_ADMIN_OVERRIDE_ROLES = new Set(['TENANT_ADMIN', 'SUPER_ADMIN']);

const FSM_VISIT_LOCKED_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

const FSM_TICKET_LOCKED_STATUSES = new Set(['COMPLETED', 'CLOSED', 'RESOLVED', 'CANCELLED']);

const DRIVER_JOB_COMPLETED_STATUSES = new Set([
  'COMPLETED',
  'JOB_COMPLETED',
  'DELIVERED',
  'FCL_DELIVERED',
  'MT_DELIVERED',
  'EMPTY_DEPOSITED',
  'EMPTY_RETURNED',
  'STREET_TURNED',
  'CLOSED',
  'CANCELLED',
]);

/** Returns true ONLY for Tenant Admin (or Super Admin) who may edit completed jobs. */
export function isTenantAdminOverrideRole(role?: string | null): boolean {
  if (!role) return false;
  return TENANT_ADMIN_OVERRIDE_ROLES.has(role.trim().toUpperCase());
}

/** True when a Field Service work visit is in a completed/terminal status. */
export function isFsmVisitCompleted(status?: string | null): boolean {
  if (!status) return false;
  return FSM_VISIT_LOCKED_STATUSES.has(status.trim().toUpperCase());
}

/** True when a Service Ticket is in a completed/closed/resolved status. */
export function isFsmTicketCompleted(status?: string | null): boolean {
  if (!status) return false;
  return FSM_TICKET_LOCKED_STATUSES.has(status.trim().toUpperCase());
}

/** True when a Driver job is in a completed/terminal status. */
export function isDriverJobCompleted(status?: string | null): boolean {
  if (!status) return false;
  return DRIVER_JOB_COMPLETED_STATUSES.has(status.trim().toUpperCase());
}

/** True when the FSM visit/ticket must be locked for editing for the given caller role. */
export function isFsmVisitLockedForRole(
  visitStatus?: string | null,
  ticketStatus?: string | null,
  role?: string | null,
): boolean {
  if (isTenantAdminOverrideRole(role)) return false;
  return isFsmVisitCompleted(visitStatus) || isFsmTicketCompleted(ticketStatus);
}

/** True when the Driver job must be locked for editing for the given caller role. */
export function isDriverJobLockedForRole(
  jobStatus?: string | null,
  role?: string | null,
): boolean {
  if (isTenantAdminOverrideRole(role)) return false;
  return isDriverJobCompleted(jobStatus);
}
