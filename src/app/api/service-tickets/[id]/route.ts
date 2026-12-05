export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/[id]    — fetch a single ticket
 * PATCH  /api/service-tickets/[id]    — update fields (status, assignedTo,
 *                                       priority, description, due_date, history,
 *                                       attachments, comments). History is
 *                                       always appended, never overwritten.
 * DELETE /api/service-tickets/[id]    — soft-delete (sets deleted_at).
 *
 * All responses are tenant-scoped — a request from tenant A can't read
 * or mutate tenant B's ticket even with a guessed UUID.
 */

import { NextRequest, NextResponse } from 'next/server';
import { resolveHistoryActors } from '@/lib/service-tickets/history-actors';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { isTicketPriority, type TicketType, type TicketPriority } from '@/types/service-tickets';
import { loadServiceConfig } from '@/lib/service-config/load';
import {
  resolveTicketSlaMatrixBatch, pickSlaHours, type SlaMatrix,
} from '@/lib/service-config/resolvers';
import {
  computeAutoStatusOnUpdate,
  dispatchTicketAutomationNotifications,
  resolveAutomationRules,
} from '@/lib/service-tickets/automation-engine';
import {
  resolveTicketCustomerEmails,
  sendTicketAssignmentAlertEmail,
} from '@/lib/service-tickets/email-alerts';
import {
  resolveTechnicianAlertTarget,
  sendTicketAssignmentInstantAlerts,
} from '@/lib/service-tickets/dispatch-notifications';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import {
  COMPLETED_JOB_LOCK_MESSAGE,
  formatCompletedJobAuditNote,
  isFsmTicketCompleted,
  isTenantAdminOverrideRole,
  validateCompletedJobEditReason,
} from '@/lib/auth/completed-job-lock';
import { logAudit } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { isCriticalPriority, ungroundIfClear } from '@/lib/fleet/grounding-blocks';
import { captureException } from '@/lib/sentry';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
export const runtime = 'nodejs';

interface RouteParams { params: Promise<{ id: string }>; }

interface Row {
  id: string; tenant_id: string; ticket_type: string; readable_id: string | null;
  requestor_id: string; requestor_name: string | null;
  vehicle_id: string | null; related_driver_id: string | null;
  title: string; description: string | null;
  priority: string; status: string; due_date: string | null;
  assigned_to: string | null; maintenance_request_id: string | null;
  primary_technician_id?: string | null; assigned_team_id?: string | null; territory_id?: string | null;
  customer_id?: string | null; customer_site_id?: string | null; asset_id?: string | null;
  entitlement_type?: string | null; contract_id?: string | null; entitlement_resolution?: unknown;
  history: unknown; attachments: unknown; comments: unknown; custom_fields: unknown;
  created_at: string; updated_at: string;
}

function rowToApi(r: Row, matrix?: SlaMatrix) {
  const priority = r.priority as TicketPriority;
  const customFields = (r.custom_fields && typeof r.custom_fields === 'object') ? r.custom_fields as Record<string, unknown> : {};
  const assignedDepartment = (typeof customFields.assignedDepartment === 'string' && customFields.assignedDepartment) || 'OPERATIONS_TRIAGE';
  const source = (typeof customFields.source === 'string' && customFields.source) || 'WEB';
  return {
    id: r.id, tenantId: r.tenant_id, ticketType: r.ticket_type, readableId: r.readable_id,
    requestorId: r.requestor_id, requestorName: r.requestor_name,
    vehicleId: r.vehicle_id, relatedDriverId: r.related_driver_id,
    title: r.title, description: r.description, priority: r.priority, status: r.status,
    dueDate: r.due_date, assignedTo: r.assigned_to,
    maintenanceRequestId: r.maintenance_request_id,
    primaryTechnicianId: r.primary_technician_id ?? null,
    assignedTeamId: r.assigned_team_id ?? null,
    territoryId: r.territory_id ?? null,
    customerId: r.customer_id ?? null,
    customerSiteId: r.customer_site_id ?? null,
    assetId: r.asset_id ?? null,
    entitlementType: r.entitlement_type ?? null,
    contractId: r.contract_id ?? null,
    entitlementResolution:
      r.entitlement_resolution && typeof r.entitlement_resolution === 'object'
        ? (r.entitlement_resolution as Record<string, unknown>)
        : null,
    assignedDepartment,
    source,
    history:     Array.isArray(r.history)     ? r.history     : [],
    attachments: Array.isArray(r.attachments) ? r.attachments : [],
    comments:    Array.isArray(r.comments)    ? r.comments    : [],
    customFields,
    createdAt: r.created_at, updatedAt: r.updated_at,
    slaTargetHours: matrix ? pickSlaHours(matrix, priority) : undefined,
  };
}

/** Resolve the SLA matrix for one ticket's type — used by GET / PATCH. */
async function matrixFor(tenantId: string, ticketType: string): Promise<SlaMatrix | undefined> {
  const m = await resolveTicketSlaMatrixBatch(tenantId, [ticketType as TicketType]);
  return m.get(ticketType as TicketType);
}

const SELECT_COLS = `id::text, tenant_id, ticket_type, readable_id, requestor_id, requestor_name,
  vehicle_id, related_driver_id, title, description, priority, status, due_date::text,
  assigned_to, maintenance_request_id,
  to_jsonb(service_tickets) ->> 'primary_technician_id' AS primary_technician_id,
  to_jsonb(service_tickets) ->> 'assigned_team_id' AS assigned_team_id,
  to_jsonb(service_tickets) ->> 'territory_id' AS territory_id,
  to_jsonb(service_tickets) ->> 'customer_id' AS customer_id,
  to_jsonb(service_tickets) ->> 'customer_site_id' AS customer_site_id,
  to_jsonb(service_tickets) ->> 'asset_id' AS asset_id,
  to_jsonb(service_tickets) ->> 'entitlement_type' AS entitlement_type,
  to_jsonb(service_tickets) ->> 'contract_id' AS contract_id,
  to_jsonb(service_tickets) ->  'entitlement_resolution' AS entitlement_resolution,
  history, attachments, comments, custom_fields,
  created_at::text, updated_at::text`;

async function loadTicket(tenantId: string, id: string): Promise<Row | null> {
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT ${SELECT_COLS}
     FROM service_tickets
     WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
    id, tenantId,
  ).catch(() => []);
  return rows[0] ?? null;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId } = authz;
  const { id } = await params;

  const row = await loadTicket(tenantId, id);
  if (!row) return NextResponse.json({ ok: false, error: 'Ticket not found' }, { status: 404 });
  const matrix = await matrixFor(tenantId, row.ticket_type);
  const [ticket] = await withTenantRls(prisma, tenantId, (tx) => resolveHistoryActors(tx, [rowToApi(row, matrix)]));
  return NextResponse.json({ ok: true, ticket });
}

export async function PATCH(req: NextRequest, { params }: RouteParams) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId, userId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    const { id } = await params;

      let body: Record<string, unknown>;
      try { const bodyRaw = await req.json(); body = stripTenantOwnershipFields(bodyRaw); } catch { return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 }); }

      const existing = await loadTicket(tenantId, id);
      if (!existing) return NextResponse.json({ ok: false, error: 'Ticket not found' }, { status: 404 });

      // Completed-job lock: only TENANT_ADMIN / SUPER_ADMIN may edit or reopen a completed/closed ticket,
      // and every post-completion admin override requires a mandatory audit edit reason.
      const callerRole = authz.role || req.headers.get('x-user-role') || '';
      const isExistingCompleted = isFsmTicketCompleted(existing.status);
      let completedOverrideReason: string | null = null;
      if (isExistingCompleted) {
        if (!isTenantAdminOverrideRole(callerRole)) {
          return NextResponse.json({ ok: false, error: COMPLETED_JOB_LOCK_MESSAGE }, { status: 403 });
        }
        const reasonCheck = validateCompletedJobEditReason(
          body.editReason ?? body.completedJobEditReason,
        );
        if (!reasonCheck.ok) {
          return NextResponse.json({ ok: false, error: reasonCheck.error }, { status: 400 });
        }
        completedOverrideReason = reasonCheck.reason;
      }

      // P0 Governance: Segregation of Duties & Approval Authorization
      if (body.status === 'Approved' || body.status === 'Rejected') {
        // 1. Requesters cannot approve/reject their own tickets
        if (userId && existing.requestor_id && userId === existing.requestor_id) {
          return NextResponse.json(
            { ok: false, error: 'Requesters cannot approve or reject their own service tickets (segregation of duties).' },
            { status: 403 }
          );
        }

        // 2. Caller must have an approval role.
        // x-user-role is set unconditionally by middleware from the trusted session
        // (src/middleware.ts) and cannot be forged by the client. Do not also trust
        // an x-user-permissions header here — middleware never sets one, so it would
        // pass through client input verbatim and let any caller grant themselves
        // approver status.
        const userRole = req.headers.get('x-user-role') || '';
        const isApprover = ['TENANT_ADMIN', 'FLEET_MANAGER', 'OPERATIONS_MANAGER', 'SUPER_ADMIN'].includes(userRole);

        if (!isApprover) {
          return NextResponse.json(
            { ok: false, error: 'You do not have authorization to approve or reject service tickets.' },
            { status: 403 }
          );
        }

        // 3. State transition validity check
        const validSourceStatuses = ['Pending', 'Awaiting Approval', 'Escalated', 'Open'];
        if (!validSourceStatuses.includes(existing.status)) {
          return NextResponse.json(
            { ok: false, error: `Invalid state transition: ticket in '${existing.status}' cannot be transitioned to '${body.status}'.` },
            { status: 400 }
          );
        }
      }

      // P0 Governance: Operations Triage can route a ticket (Forward) but has
      // no authority to action it. Mirrors the client-side gate in
      // src/app/(app)/service-tickets/page.tsx (canProgress) — enforced here too so
      // a direct API call can't bypass the button-level UI restriction.
      const PROGRESSION_STATUSES = ['Acknowledged', 'Assigned', 'Escalated', 'Resolved'];
      if (PROGRESSION_STATUSES.includes(body.status as string)) {
        const existingCustomFields = (existing.custom_fields && typeof existing.custom_fields === 'object')
          ? (existing.custom_fields as Record<string, unknown>)
          : {};
        const assignedDepartment = (existingCustomFields.assignedDepartment as string) || 'OPERATIONS_TRIAGE';
        if (assignedDepartment === 'OPERATIONS_TRIAGE') {
          return NextResponse.json(
            { ok: false, error: 'This ticket is still in Operations Triage — forward it to the owning department before taking further action.' },
            { status: 403 }
          );
        }
      }

      // P0 Safety: closing a ticket that grounded its vehicle may release
      // the vehicle — but only when nothing else still holds it (another
      // critical ticket, an open workshop job, expired documents). Closing
      // an ordinary ticket never touches the vehicle's grounding.
      const existingFields = (existing.custom_fields && typeof existing.custom_fields === 'object')
        ? (existing.custom_fields as Record<string, unknown>)
        : {};
      const ticketGroundsVehicle = isCriticalPriority(existing.priority)
        || existingFields.isGrounded === true
        || existingFields.hasCriticalDefect === true;
      // 'Rejected' deliberately does not release: rejecting a defect report
      // is not a workshop sign-off.
      if (['Resolved', 'Completed', 'Closed'].includes(body.status as string)
          && existing.vehicle_id && ticketGroundsVehicle) {
        // Best effort in a savepoint: if the check fails the vehicle simply
        // stays grounded (the safe outcome) and the ticket update still saves.
        const outcome = await bestEffortInTx(tx, 'service-tickets.unground', () =>
          ungroundIfClear(tx, tenantId, existing.vehicle_id as string, { excludeTicketId: id }),
        );
        if (outcome && !outcome.released && outcome.blocks.length > 0) {
          console.info(`[service-tickets] vehicle ${existing.vehicle_id} stays grounded:`, outcome.blocks.map((b) => b.reason));
        }
      }

      // Validate & link optional FSM technician / team / territory references.
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      let resolvedAssignedTo: string | null | undefined =
        typeof body.assignedTo === 'string'
          ? body.assignedTo
          : body.assignedTo === null
            ? null
            : undefined;
      let validatedTechId: string | null | undefined = undefined;
      let validatedTechName: string | null = null;
      let validatedTeamId: string | null | undefined = undefined;
      let validatedTerritoryId: string | null | undefined = undefined;

      if (body.primaryTechnicianId !== undefined) {
        if (body.primaryTechnicianId === null || body.primaryTechnicianId === '') {
          validatedTechId = null;
        } else if (typeof body.primaryTechnicianId === 'string' && UUID_RE.test(body.primaryTechnicianId)) {
          const [techRow] = await tx.$queryRawUnsafe<Array<{ id: string; email: string; full_name: string | null }>>(
            `SELECT id::text, email, full_name FROM fsm_technicians WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
            body.primaryTechnicianId, tenantId,
          );
          if (!techRow) {
            return NextResponse.json({ ok: false, error: 'Technician not found for this tenant.' }, { status: 404 });
          }
          validatedTechId = techRow.id;
          validatedTechName = techRow.full_name;
          if (!resolvedAssignedTo) resolvedAssignedTo = techRow.email;
        } else {
          return NextResponse.json({ ok: false, error: 'Invalid primaryTechnicianId.' }, { status: 400 });
        }
      }

      if (body.assignedTeamId !== undefined) {
        if (body.assignedTeamId === null || body.assignedTeamId === '') {
          validatedTeamId = null;
        } else if (typeof body.assignedTeamId === 'string' && UUID_RE.test(body.assignedTeamId)) {
          const [teamRow] = await tx.$queryRawUnsafe<Array<{ id: string; territory_id: string | null; lead_email: string | null }>>(
            `SELECT tm.id::text, tm.territory_id::text, lt.email AS lead_email
               FROM fsm_teams tm
               LEFT JOIN fsm_technicians lt ON lt.id = tm.lead_technician_id AND lt.deleted_at IS NULL
              WHERE tm.id = $1::uuid AND tm.tenant_id = $2 AND tm.deleted_at IS NULL`,
            body.assignedTeamId, tenantId,
          );
          if (!teamRow) {
            return NextResponse.json({ ok: false, error: 'Team not found for this tenant.' }, { status: 404 });
          }
          validatedTeamId = teamRow.id;
          if (!resolvedAssignedTo && teamRow.lead_email) resolvedAssignedTo = teamRow.lead_email;
          if (body.territoryId === undefined && teamRow.territory_id) validatedTerritoryId = teamRow.territory_id;
        } else {
          return NextResponse.json({ ok: false, error: 'Invalid assignedTeamId.' }, { status: 400 });
        }
      }

      if (body.territoryId !== undefined) {
        if (body.territoryId === null || body.territoryId === '') {
          validatedTerritoryId = null;
        } else if (typeof body.territoryId === 'string' && UUID_RE.test(body.territoryId)) {
          const [terrRow] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id::text FROM fsm_territories WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
            body.territoryId, tenantId,
          );
          if (!terrRow) {
            return NextResponse.json({ ok: false, error: 'Territory not found for this tenant.' }, { status: 404 });
          }
          validatedTerritoryId = terrRow.id;
        } else {
          return NextResponse.json({ ok: false, error: 'Invalid territoryId.' }, { status: 400 });
        }
      }

      // Enforce granular FSM RBAC when assigning a technician/team or escalating
      if (validatedTechId !== undefined || validatedTeamId !== undefined) {
        const platformRole = req.headers.get('x-user-role') || '';
        const fsmScopes =
          (await bestEffortInTx(tx, 'service-tickets.fsm-scopes', () =>
            getUserFsmScopes(tx, tenantId, userId ?? ''),
          )) ?? [];
        const perm = checkFsmPermission({
          platformRole,
          fsmScopes,
          action: 'dispatch:assign',
          targetTerritoryId: validatedTerritoryId ?? null,
          targetTeamId: validatedTeamId ?? null,
        });
        if (!perm.allowed) {
          return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
        }
      }

      // Load service config upfront so Automation rules (autoStatusUpdate & notifications)
      // apply cleanly without an extra round-trip.
      const cfg = await loadServiceConfig(tenantId, existing.ticket_type as TicketType);
      const automationRules = resolveAutomationRules(cfg?.rules.automation);
      const nextAssignedTo =
        typeof resolvedAssignedTo === 'string'
          ? (resolvedAssignedTo.trim() || null)
          : resolvedAssignedTo === null
            ? null
            : existing.assigned_to;
      const effectiveStatus = computeAutoStatusOnUpdate({
        currentStatus: existing.status,
        requestedStatus: typeof body.status === 'string' ? body.status : undefined,
        prevAssignedTo: existing.assigned_to,
        nextAssignedTo,
        assignedDepartment: (existingFields.assignedDepartment as string) || 'OPERATIONS_TRIAGE',
        autoStatusUpdate: automationRules.autoStatusUpdate,
      });

      // Build dynamic UPDATE
      const sets: string[] = [];
      const params2: unknown[] = [];
      let p = 1;

      const setIf = (col: string, value: unknown, cast = '') => {
        if (value === undefined) return;
        sets.push(`${col} = $${p}${cast}`);
        params2.push(value);
        p++;
      };

      if (body.priority !== undefined && !isTicketPriority(body.priority)) {
        return NextResponse.json({ ok: false, error: 'priority must be Low, Medium, High or Critical.' }, { status: 400 });
      }
      setIf('status',                 effectiveStatus);
      setIf('priority',               body.priority);
      setIf('title',                  body.title);
      setIf('description',            body.description);
      setIf('due_date',               body.dueDate, '::date');
      setIf('assigned_to',            resolvedAssignedTo);
      setIf('primary_technician_id',  validatedTechId, '::uuid');
      setIf('assigned_team_id',       validatedTeamId, '::uuid');
      setIf('territory_id',           validatedTerritoryId, '::uuid');
      setIf('vehicle_id',             body.vehicleId);
      setIf('related_driver_id',      body.relatedDriverId);
      setIf('maintenance_request_id', body.maintenanceRequestId);
      if (body.history      !== undefined) { sets.push(`history = $${p}::jsonb`);       params2.push(JSON.stringify(body.history));      p++; }
      else if (completedOverrideReason) {
        const existingHistory = Array.isArray(existing.history) ? existing.history : [];
        const changedFields: string[] = [];
        if (effectiveStatus && effectiveStatus !== existing.status) {
          changedFields.push(`status (${existing.status} → ${effectiveStatus})`);
        }
        if (typeof body.title === 'string' && body.title !== existing.title) changedFields.push('title');
        if (typeof body.priority === 'string' && body.priority !== existing.priority) changedFields.push('priority');
        if (typeof body.description === 'string' && body.description !== (existing.description ?? '')) changedFields.push('description');
        if (body.dueDate !== undefined) changedFields.push('dueDate');
        if (resolvedAssignedTo !== undefined && resolvedAssignedTo !== existing.assigned_to) changedFields.push('assignedTo');
        if (body.reopenVisits === true) changedFields.push('reopened latest visit');

        const isReopen = Boolean(effectiveStatus && !isFsmTicketCompleted(effectiveStatus));
        const overrideEntry = {
          date: new Date().toISOString(),
          status: effectiveStatus ?? existing.status,
          actor: userId || callerRole || 'Tenant Admin',
          note: formatCompletedJobAuditNote({
            actionLabel: isReopen ? 'REOPENED COMPLETED JOB' : 'EDITED COMPLETED JOB',
            editReason: completedOverrideReason,
            changedFields,
          }),
          overrideType: isReopen ? 'COMPLETED_JOB_REOPEN' : 'COMPLETED_JOB_EDIT',
          editReason: completedOverrideReason,
          changedFields,
        };
        sets.push(`history = $${p}::jsonb`);
        params2.push(JSON.stringify([...existingHistory, overrideEntry]));
        p++;
      }
      if (body.attachments  !== undefined) { sets.push(`attachments = $${p}::jsonb`);   params2.push(JSON.stringify(body.attachments));  p++; }
      if (body.comments     !== undefined) { sets.push(`comments = $${p}::jsonb`);      params2.push(JSON.stringify(body.comments));     p++; }
      if (body.customFields !== undefined) { sets.push(`custom_fields = $${p}::jsonb`); params2.push(JSON.stringify(body.customFields)); p++; }

      if (sets.length === 0) {
        return NextResponse.json({ ok: false, error: 'No updatable fields in body' }, { status: 400 });
      }
      sets.push(`updated_at = NOW()`);

      params2.push(id, tenantId);

      try {
        const updated = await tx.$queryRawUnsafe<Row[]>(
          `UPDATE service_tickets
             SET ${sets.join(', ')}
           WHERE id = $${p}::uuid AND tenant_id = $${p + 1} AND deleted_at IS NULL
           RETURNING ${SELECT_COLS}`,
          ...params2,
        );
        const ticket = updated[0];
        if (!ticket) return NextResponse.json({ ok: false, error: 'Update affected no rows' }, { status: 404 });

        // When Tenant Admin explicitly reopens a completed ticket AND requests reopening field execution,
        // reopen the latest COMPLETED visit back to IN_PROGRESS so the assigned technician can resume work.
        if (
          completedOverrideReason &&
          body.reopenVisits === true &&
          !isFsmTicketCompleted(ticket.status)
        ) {
          await tx
            .$executeRawUnsafe(
              `UPDATE fsm_work_visits
                  SET status = 'IN_PROGRESS',
                      completed_at = NULL,
                      updated_at = NOW()
                WHERE id = (
                  SELECT id
                    FROM fsm_work_visits
                   WHERE ticket_id = $1::uuid
                     AND tenant_id = $2
                     AND status = 'COMPLETED'
                   ORDER BY visit_number DESC
                   LIMIT 1
                )
                  AND tenant_id = $2`,
              ticket.id,
              tenantId,
            )
            .catch(() => {});
        }

        const isCompletedReopen = Boolean(
          completedOverrideReason && !isFsmTicketCompleted(ticket.status),
        );
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: callerRole || undefined,
          entityType: 'ServiceTicket',
          entityId: ticket.id,
          entityName: ticket.readable_id ?? ticket.id,
          action: isCompletedReopen ? 'REOPEN' : 'UPDATE',
          details: completedOverrideReason
            ? formatCompletedJobAuditNote({
                actionLabel: isCompletedReopen ? 'REOPENED COMPLETED JOB' : 'EDITED COMPLETED JOB',
                editReason: completedOverrideReason,
                changedFields: Object.keys(body).filter(
                  (k) =>
                    k !== 'history' &&
                    k !== 'attachments' &&
                    k !== 'comments' &&
                    k !== 'editReason' &&
                    k !== 'completedJobEditReason',
                ),
              })
            : `${cfg?.type.name ?? 'Ticket'} ${ticket.readable_id ?? ticket.id}: ${
                Object.keys(body).filter(k => k !== 'history' && k !== 'attachments' && k !== 'comments').join(', ') || 'updated'
              } → ${ticket.status}`,
        });

        const statusChanged = ticket.status !== existing.status;
        const assigneeChanged = (ticket.assigned_to ?? null) !== (existing.assigned_to ?? null);
        const cf = (ticket.custom_fields && typeof ticket.custom_fields === 'object')
          ? (ticket.custom_fields as Record<string, unknown>)
          : {};
        const ticketContactEmails = [
          typeof cf.contactEmail === 'string' ? cf.contactEmail : null,
          typeof cf.inboundEmailFrom === 'string' ? cf.inboundEmailFrom : null,
        ];

        if (assigneeChanged && ticket.assigned_to && cfg?.mapping?.notificationEngineEnabled !== false) {
          const customerEmails = await resolveTicketCustomerEmails(tx, tenantId, ticket.id);
          const techTarget = await resolveTechnicianAlertTarget(tx, tenantId, {
            technicianId: ticket.primary_technician_id ?? null,
            email: ticket.assigned_to,
          });
          void sendTicketAssignmentAlertEmail({
            readableId: ticket.readable_id ?? ticket.id.slice(0, 8),
            title: ticket.title,
            serviceTypeName: cfg?.type.name ?? ticket.ticket_type,
            priority: ticket.priority,
            status: ticket.status,
            assignedDepartment: typeof cf.assignedDepartment === 'string' ? cf.assignedDepartment : null,
            assigneeEmail: ticket.assigned_to,
            assigneeName: validatedTechName ?? techTarget?.fullName ?? null,
            customerEmails: [...ticketContactEmails, ...customerEmails],
          });
          if (techTarget) {
            void sendTicketAssignmentInstantAlerts({
              tenantId,
              ticketId: ticket.id,
              readableId: ticket.readable_id ?? ticket.id.slice(0, 8),
              title: ticket.title,
              serviceTypeName: cfg?.type.name ?? ticket.ticket_type,
              priority: ticket.priority,
              status: ticket.status,
              assigneeName: techTarget.fullName,
              assigneeMobile: techTarget.mobile,
              pushTokens: techTarget.tokens,
            });
          }
        }

        if (
          (statusChanged || assigneeChanged) &&
          (automationRules.emailNotifications || automationRules.whatsappNotifications || automationRules.smsNotifications)
        ) {
          void dispatchTicketAutomationNotifications({
            event: statusChanged ? 'STATUS_CHANGED' : 'ASSIGNED',
            rules: assigneeChanged && !statusChanged
              ? { ...automationRules, emailNotifications: false }
              : automationRules,
            notificationEngineEnabled: cfg?.mapping?.notificationEngineEnabled,
            readableId: ticket.readable_id ?? ticket.id.slice(0, 8),
            title: ticket.title,
            status: ticket.status,
            priority: ticket.priority,
            serviceTypeName: cfg?.type.name ?? ticket.ticket_type,
            assignedDepartment: typeof cf.assignedDepartment === 'string' ? cf.assignedDepartment : null,
            assignedTo: ticket.assigned_to,
            recipientEmails: ticketContactEmails,
            recipientPhone: typeof cf.contactMobile === 'string' ? cf.contactMobile : null,
          });
        }

        const matrix = await matrixFor(tenantId, ticket.ticket_type);
        return NextResponse.json({ ok: true, ticket: rowToApi(ticket, matrix) });
        } catch (err) {
        captureException(err, { context: 'service-tickets.update', tags: { tenantId, id } });
        return NextResponse.json({ ok: false, error: 'Update failed' }, { status: 500 });
      }
  });
}


export async function DELETE(req: NextRequest, { params }: RouteParams) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId, userId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    const { id } = await params;

      const result = await tx.$executeRawUnsafe(
        `UPDATE service_tickets SET deleted_at = NOW() WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
        id, tenantId,
      );

      void logAudit({
        tenantId, userId: userId ?? undefined, entityType: 'ServiceTicket', entityId: id,
        action: 'DELETE', details: 'Soft-deleted ticket',
      });

      return NextResponse.json({ ok: true, changed: result });
  });
}

