/**
 * Server-side Completed-Job Edit Lock enforcement for Field Service Management (FSM).
 *
 * Blocks any non-admin mutation (asset tags, visit transitions, FSR submissions,
 * photos, e-signatures, tasks, checklists, spare parts, ticket updates, attachments)
 * on an already-completed visit or ticket. Only `TENANT_ADMIN` / `SUPER_ADMIN`
 * callers are permitted to modify completed jobs.
 */

import {
  COMPLETED_JOB_LOCK_MESSAGE,
  isFsmTicketCompleted,
  isFsmVisitCompleted,
  isTenantAdminOverrideRole,
} from '@/lib/auth/completed-job-lock';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';

interface QueryCapableTx {
  $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanUuid(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return UUID_RE.test(s) ? s : null;
}

export interface FsmEditableCheckInput {
  platformRole?: string | null;
  visitId?: unknown;
  ticketId?: unknown;
  taskId?: unknown;
  checklistRunId?: unknown;
  workOrderPartId?: unknown;
}

/**
 * Throws WorkforceError(403) if the referenced visit or ticket is already completed
 * and the caller is NOT a Tenant Admin (or Super Admin).
 */
export async function assertFsmJobEditable(
  tx: QueryCapableTx,
  tenantId: string,
  input: FsmEditableCheckInput,
): Promise<void> {
  if (isTenantAdminOverrideRole(input.platformRole)) {
    return;
  }

  let visitId = cleanUuid(input.visitId);
  let ticketId = cleanUuid(input.ticketId);
  const taskId = cleanUuid(input.taskId);
  const checklistRunId = cleanUuid(input.checklistRunId);
  const workOrderPartId = cleanUuid(input.workOrderPartId);

  if (taskId && (!visitId || !ticketId)) {
    const rows = await tx
      .$queryRawUnsafe<Array<{ visit_id: string | null; ticket_id: string | null }>>(
        `SELECT visit_id::text, ticket_id::text
           FROM fsm_work_tasks
          WHERE id = $1::uuid AND tenant_id = $2
          LIMIT 1`,
        taskId,
        tenantId,
      )
      .catch(() => []);
    if (rows[0]) {
      visitId = visitId ?? cleanUuid(rows[0].visit_id);
      ticketId = ticketId ?? cleanUuid(rows[0].ticket_id);
    }
  }

  if (checklistRunId && (!visitId || !ticketId)) {
    const rows = await tx
      .$queryRawUnsafe<Array<{ visit_id: string | null; ticket_id: string | null }>>(
        `SELECT visit_id::text, ticket_id::text
           FROM fsm_checklist_runs
          WHERE id = $1::uuid AND tenant_id = $2
          LIMIT 1`,
        checklistRunId,
        tenantId,
      )
      .catch(() => []);
    if (rows[0]) {
      visitId = visitId ?? cleanUuid(rows[0].visit_id);
      ticketId = ticketId ?? cleanUuid(rows[0].ticket_id);
    }
  }

  if (workOrderPartId && (!visitId || !ticketId)) {
    const rows = await tx
      .$queryRawUnsafe<Array<{ visit_id: string | null; ticket_id: string | null }>>(
        `SELECT visit_id::text, ticket_id::text
           FROM fsm_work_order_parts
          WHERE id = $1::uuid AND tenant_id = $2
          LIMIT 1`,
        workOrderPartId,
        tenantId,
      )
      .catch(() => []);
    if (rows[0]) {
      visitId = visitId ?? cleanUuid(rows[0].visit_id);
      ticketId = ticketId ?? cleanUuid(rows[0].ticket_id);
    }
  }

  if (visitId) {
    const rows = await tx
      .$queryRawUnsafe<Array<{ status: string | null; ticket_id: string | null }>>(
        `SELECT status, ticket_id::text
           FROM fsm_work_visits
          WHERE id = $1::uuid AND tenant_id = $2
          LIMIT 1`,
        visitId,
        tenantId,
      )
      .catch(() => []);
    if (rows[0]) {
      if (isFsmVisitCompleted(rows[0].status)) {
        throw new WorkforceError(COMPLETED_JOB_LOCK_MESSAGE, 403);
      }
      ticketId = ticketId ?? cleanUuid(rows[0].ticket_id);
    }
  }

  if (ticketId) {
    const rows = await tx
      .$queryRawUnsafe<Array<{ status: string | null }>>(
        `SELECT status
           FROM service_tickets
          WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL
          LIMIT 1`,
        ticketId,
        tenantId,
      )
      .catch(() => []);
    if (rows[0] && isFsmTicketCompleted(rows[0].status)) {
      throw new WorkforceError(COMPLETED_JOB_LOCK_MESSAGE, 403);
    }
  }
}
