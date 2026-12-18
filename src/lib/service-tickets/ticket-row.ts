/**
 * service_tickets row shape and its API mapping, shared by the staff routes
 * (/api/service-tickets) and the Customer Portal routes.
 */

import { pickSlaHours, type SlaMatrix } from '@/lib/service-config/resolvers';
import type { TicketPriority } from '@/types/service-tickets';

export interface TicketRow {
  id: string;
  tenant_id: string;
  ticket_type: string;
  readable_id: string | null;
  requestor_id: string;
  requestor_name: string | null;
  vehicle_id: string | null;
  related_driver_id: string | null;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  due_date: string | null;
  assigned_to: string | null;
  maintenance_request_id: string | null;
  history: unknown;
  attachments: unknown;
  comments: unknown;
  custom_fields: unknown;
  created_at: string;
  updated_at: string;
  // Field Service request fields (migration 20261126100000). Read through
  // to_jsonb(...) so lists keep working before that migration runs.
  customer_id?: string | null;
  customer_site_id?: string | null;
  asset_id?: string | null;
  request_channel?: string | null;
  service_needed_at?: string | null;
  entitlement_type?: string | null;
  primary_technician_id?: string | null;
  assigned_team_id?: string | null;
  territory_id?: string | null;
  parent_ticket_id?: string | null;
  scheduled_start_at?: string | null;
  scheduled_end_at?: string | null;
  first_time_fix?: boolean | string | null;
  contract_id?: string | null;
  entitlement_resolution?: unknown;
  sla_paused_at?: string | null;
  sla_pause_reason?: string | null;
  sla_total_paused_mins?: number | string | null;
  acknowledged_at?: string | null;
  arrived_on_site_at?: string | null;
  resolved_at?: string | null;
}

export const TICKET_BASE_COLS = `id::text, tenant_id, ticket_type, readable_id, requestor_id, requestor_name,
  vehicle_id, related_driver_id, title, description, priority, status,
  due_date::text, assigned_to, maintenance_request_id, history, attachments, comments, custom_fields,
  created_at::text, updated_at::text`;

export const FSM_REQUEST_COLS = `
  to_jsonb(service_tickets) ->> 'customer_id'           AS customer_id,
  to_jsonb(service_tickets) ->> 'customer_site_id'      AS customer_site_id,
  to_jsonb(service_tickets) ->> 'asset_id'              AS asset_id,
  to_jsonb(service_tickets) ->> 'request_channel'       AS request_channel,
  to_jsonb(service_tickets) ->> 'service_needed_at'     AS service_needed_at,
  to_jsonb(service_tickets) ->> 'entitlement_type'      AS entitlement_type,
  to_jsonb(service_tickets) ->> 'primary_technician_id' AS primary_technician_id,
  to_jsonb(service_tickets) ->> 'assigned_team_id'      AS assigned_team_id,
  to_jsonb(service_tickets) ->> 'territory_id'          AS territory_id,
  to_jsonb(service_tickets) ->> 'parent_ticket_id'      AS parent_ticket_id,
  to_jsonb(service_tickets) ->> 'scheduled_start_at'    AS scheduled_start_at,
  to_jsonb(service_tickets) ->> 'scheduled_end_at'      AS scheduled_end_at,
  to_jsonb(service_tickets) ->> 'first_time_fix'        AS first_time_fix,
  to_jsonb(service_tickets) ->> 'contract_id'           AS contract_id,
  to_jsonb(service_tickets) ->  'entitlement_resolution' AS entitlement_resolution,
  to_jsonb(service_tickets) ->> 'sla_paused_at'         AS sla_paused_at,
  to_jsonb(service_tickets) ->> 'sla_pause_reason'      AS sla_pause_reason,
  to_jsonb(service_tickets) ->> 'sla_total_paused_mins' AS sla_total_paused_mins,
  to_jsonb(service_tickets) ->> 'acknowledged_at'       AS acknowledged_at,
  to_jsonb(service_tickets) ->> 'arrived_on_site_at'    AS arrived_on_site_at,
  to_jsonb(service_tickets) ->> 'resolved_at'           AS resolved_at`;

export function ticketRowToApi(r: TicketRow, matrix?: SlaMatrix) {
  const priority = r.priority as TicketPriority;
  const customFields = (r.custom_fields && typeof r.custom_fields === 'object') ? r.custom_fields as Record<string, unknown> : {};
  const assignedDepartment = (customFields.assignedDepartment as string | undefined) || 'OPERATIONS_TRIAGE';
  const source = (customFields.source as string | undefined) || 'WEB';
  return {
    id: r.id,
    tenantId: r.tenant_id,
    ticketType: r.ticket_type,
    readableId: r.readable_id,
    requestorId: r.requestor_id,
    requestorName: r.requestor_name,
    vehicleId: r.vehicle_id,
    relatedDriverId: r.related_driver_id,
    title: r.title,
    description: r.description,
    priority: r.priority,
    status: r.status,
    dueDate: r.due_date,
    assignedTo: r.assigned_to,
    maintenanceRequestId: r.maintenance_request_id,
    assignedDepartment,
    source,
    history: Array.isArray(r.history) ? r.history : [],
    attachments: Array.isArray(r.attachments) ? r.attachments : [],
    comments: Array.isArray(r.comments) ? r.comments : [],
    customFields,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    slaTargetHours: matrix ? pickSlaHours(matrix, priority) : undefined,
    customerId: r.customer_id ?? null,
    customerSiteId: r.customer_site_id ?? null,
    assetId: r.asset_id ?? null,
    requestChannel: r.request_channel ?? null,
    serviceNeededAt: r.service_needed_at ?? null,
    entitlementType: r.entitlement_type ?? null,
    primaryTechnicianId: r.primary_technician_id ?? null,
    assignedTeamId: r.assigned_team_id ?? null,
    territoryId: r.territory_id ?? null,
    parentTicketId: r.parent_ticket_id ?? null,
    scheduledStartAt: r.scheduled_start_at ?? null,
    scheduledEndAt: r.scheduled_end_at ?? null,
    firstTimeFix:
      r.first_time_fix === true || r.first_time_fix === 'true'
        ? true
        : r.first_time_fix === false || r.first_time_fix === 'false'
          ? false
          : null,
    contractId: r.contract_id ?? null,
    entitlementResolution:
      r.entitlement_resolution && typeof r.entitlement_resolution === 'object'
        ? (r.entitlement_resolution as Record<string, unknown>)
        : null,
    slaPausedAt: r.sla_paused_at ?? null,
    slaPauseReason: r.sla_pause_reason ?? null,
    slaTotalPausedMins: Number(r.sla_total_paused_mins ?? 0) || 0,
    acknowledgedAt: r.acknowledged_at ?? null,
    arrivedOnSiteAt: r.arrived_on_site_at ?? null,
    resolvedAt: r.resolved_at ?? null,
  };
}
export type ApiTicket = ReturnType<typeof ticketRowToApi>;
