/**
 * Customer Portal — the customer's view of their Field Service requests.
 *
 * Only requests with this customer_id are ever read, and they are mapped to
 * a narrow shape: the request, its site and asset, priority and SLA, the
 * lifecycle as stage / time / who, live ETA tracking link, latest field visit
 * summary, and signed Field Service Reports (FSR) with portal-scoped PDF links.
 * Staff notes, comments, routing and costs are never exposed.
 */

import { prisma } from '@/lib/prisma';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { resolveHistoryActors } from '@/lib/service-tickets/history-actors';
import { resolveTechnician, type TechnicianContact } from '@/lib/service-tickets/customer-context';
import { haversineKm } from '@/lib/service-tickets/workforce';
import { FSM_REQUEST_COLS, TICKET_BASE_COLS, ticketRowToApi, type TicketRow } from '@/lib/service-tickets/ticket-row';

export const ACTIVE_STATUSES = ['Pending', 'Awaiting Approval', 'Acknowledged', 'Assigned', 'Escalated', 'In Progress'];

export interface CustomerServiceReportSummary {
  id: string;
  reportNumber: string;
  visitId: string | null;
  workPerformed: string;
  customerSignerName: string | null;
  signedAt: string | null;
  createdAt: string;
  pdfUrl: string;
}

export interface CustomerLatestVisitSummary {
  id: string;
  visitNumber: number;
  status: string;
  scheduledStartAt: string;
  scheduledEndAt: string;
  arrivalWindowStart: string | null;
  arrivalWindowEnd: string | null;
  enRouteAt: string | null;
  arrivedAt: string | null;
  completedAt: string | null;
  leadTechnicianName: string | null;
  distanceKm: number | null;
  liveEtaMinutes: number | null;
  lastLocationAt: string | null;
}

export interface CustomerRequest {
  id: string;
  readableId: string | null;
  title: string;
  description: string | null;
  ticketType: string;
  priority: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  serviceNeededAt: string | null;
  entitlementType: string | null;
  requestChannel: string | null;
  siteId: string | null;
  siteName: string | null;
  assetNo: string | null;
  assetName: string | null;
  serialNumber: string | null;
  sla: { responseHours: number | null; onSiteHours: number | null; resolutionHours: number | null } | null;
  photos: number;
  lifecycle: Array<{ status: string; at: string; by: string }>;
  trackingToken: string | null;
  trackingUrl: string | null;
  serviceReports: CustomerServiceReportSummary[];
  latestVisit?: CustomerLatestVisitSummary | null;
  technician?: TechnicianContact | null;
}

const VALID_TRACKING_TOKEN_RE = /^[a-f0-9]{24,64}$/i;

function extractTrackingToken(cf: Record<string, unknown>): string | null {
  const raw = typeof cf.trackingToken === 'string' ? cf.trackingToken.trim() : '';
  return VALID_TRACKING_TOKEN_RE.test(raw) ? raw : null;
}

function toCustomerRequest(
  t: ReturnType<typeof ticketRowToApi> & { history: Array<Record<string, unknown>> },
  reports: CustomerServiceReportSummary[] = [],
): CustomerRequest {
  const cf = t.customFields as Record<string, unknown>;
  const str = (k: string) => (typeof cf[k] === 'string' ? (cf[k] as string) : null);
  const trackingToken = extractTrackingToken(cf);
  return {
    id: t.id, readableId: t.readableId, title: t.title, description: t.description, ticketType: t.ticketType,
    priority: t.priority, status: t.status, createdAt: t.createdAt, updatedAt: t.updatedAt,
    serviceNeededAt: t.serviceNeededAt, entitlementType: t.entitlementType, requestChannel: t.requestChannel,
    siteId: t.customerSiteId, siteName: str('siteName'), assetNo: str('assetNo'), assetName: str('assetName'),
    serialNumber: str('serialNumber'),
    sla: (cf.sla && typeof cf.sla === 'object') ? cf.sla as CustomerRequest['sla'] : null,
    photos: (t.attachments as Array<{ type?: string }>).filter((a) => a?.type === 'PHOTO').length,
    lifecycle: t.history.map((h) => ({
      status: String(h.status ?? ''),
      at: String(h.date ?? ''),
      by: String(h.actorName ?? h.actor ?? 'Service desk'),
    })),
    trackingToken,
    trackingUrl: trackingToken ? `/track-ticket/${trackingToken}` : null,
    serviceReports: reports,
  };
}

async function readTickets(tx: TxClient, tenantId: string, where: string, params: unknown[]) {
  const rows = await tx.$queryRawUnsafe<TicketRow[]>(
    `SELECT ${TICKET_BASE_COLS}, ${FSM_REQUEST_COLS}
       FROM service_tickets
      WHERE tenant_id = $1 AND deleted_at IS NULL AND (to_jsonb(service_tickets) ->> 'customer_id') = $2 ${where}
      ORDER BY created_at DESC
      LIMIT 500`,
    tenantId, ...params,
  );
  const tickets = await resolveHistoryActors(tx, rows.map((r) => ticketRowToApi(r)));
  return tickets as Array<ReturnType<typeof ticketRowToApi> & { history: Array<Record<string, unknown>> }>;
}

async function loadReportsForTickets(
  tx: TxClient,
  tenantId: string,
  ticketIds: string[],
): Promise<Map<string, CustomerServiceReportSummary[]>> {
  const map = new Map<string, CustomerServiceReportSummary[]>();
  if (ticketIds.length === 0) return map;
  const rows = await bestEffortInTx(tx, 'customer-portal.fsm.reports', () =>
    tx.$queryRawUnsafe<
      Array<{
        id: string;
        ticket_id: string;
        visit_id: string | null;
        report_number: string;
        work_performed: string;
        customer_signer_name: string | null;
        signed_at: string | null;
        created_at: string;
      }>
    >(
      `SELECT r.id::text, r.ticket_id::text, r.visit_id::text, r.report_number,
              r.work_performed, r.customer_signer_name, r.signed_at::text, r.created_at::text
         FROM fsm_service_reports r
        WHERE r.tenant_id = $1 AND r.ticket_id = ANY($2::uuid[])
        ORDER BY r.created_at DESC`,
      tenantId,
      ticketIds,
    ),
  );
  for (const r of rows ?? []) {
    const list = map.get(r.ticket_id) ?? [];
    list.push({
      id: r.id,
      reportNumber: r.report_number,
      visitId: r.visit_id,
      workPerformed: r.work_performed,
      customerSignerName: r.customer_signer_name,
      signedAt: r.signed_at,
      createdAt: r.created_at,
      pdfUrl: `/api/customer-portal/fsm/reports/${r.id}/pdf`,
    });
    map.set(r.ticket_id, list);
  }
  return map;
}

async function loadLatestVisitForTicket(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
): Promise<CustomerLatestVisitSummary | null> {
  const row = await bestEffortInTx(tx, 'customer-portal.fsm.latest-visit', async () => {
    const [r] = await tx.$queryRawUnsafe<
      Array<{
        id: string;
        visit_number: number;
        status: string;
        scheduled_start_at: string;
        scheduled_end_at: string;
        arrival_window_start: string | null;
        arrival_window_end: string | null;
        en_route_at: string | null;
        arrived_at: string | null;
        completed_at: string | null;
        site_lat: string | number | null;
        site_lng: string | number | null;
        lead_tech_name: string | null;
        tech_lat: string | number | null;
        tech_lng: string | number | null;
        tech_loc_at: string | null;
      }>
    >(
      `SELECT v.id::text, v.visit_number, v.status,
              v.scheduled_start_at::text, v.scheduled_end_at::text,
              v.arrival_window_start::text, v.arrival_window_end::text,
              v.en_route_at::text, v.arrived_at::text, v.completed_at::text,
              cs.latitude AS site_lat, cs.longitude AS site_lng,
              lead.full_name AS lead_tech_name,
              loc.latitude AS tech_lat, loc.longitude AS tech_lng,
              loc.recorded_at::text AS tech_loc_at
         FROM fsm_work_visits v
         JOIN service_tickets st ON st.id = v.ticket_id AND st.tenant_id = v.tenant_id
         LEFT JOIN customer_sites cs ON cs.id = st.customer_site_id AND cs.deleted_at IS NULL
         LEFT JOIN LATERAL (
           SELECT ft.id, ft.full_name
             FROM fsm_visit_crew c
             JOIN fsm_technicians ft ON ft.id = c.technician_id AND ft.deleted_at IS NULL
            WHERE c.tenant_id = v.tenant_id AND c.visit_id = v.id
            ORDER BY CASE c.role WHEN 'LEAD' THEN 0 WHEN 'SUPERVISOR' THEN 1 ELSE 2 END, ft.full_name ASC
            LIMIT 1
         ) lead ON TRUE
         LEFT JOIN fsm_technician_locations loc
           ON loc.tenant_id = v.tenant_id AND loc.technician_id = lead.id
        WHERE v.tenant_id = $1
          AND v.ticket_id = $2::uuid
          AND v.status <> 'CANCELLED'
        ORDER BY v.visit_number DESC, v.created_at DESC
        LIMIT 1`,
      tenantId,
      ticketId,
    );
    return r ?? null;
  });

  if (!row) return null;

  let distanceKm: number | null = null;
  let liveEtaMinutes: number | null = null;
  const siteLat = row.site_lat != null ? Number(row.site_lat) : null;
  const siteLng = row.site_lng != null ? Number(row.site_lng) : null;
  const techLat = row.tech_lat != null ? Number(row.tech_lat) : null;
  const techLng = row.tech_lng != null ? Number(row.tech_lng) : null;
  const locAgeMs = row.tech_loc_at ? Date.now() - new Date(row.tech_loc_at).getTime() : Infinity;

  if (
    (row.status === 'EN_ROUTE' || row.status === 'DISPATCHED') &&
    siteLat !== null && siteLng !== null && techLat !== null && techLng !== null &&
    Number.isFinite(siteLat) && Number.isFinite(siteLng) &&
    Number.isFinite(techLat) && Number.isFinite(techLng) &&
    locAgeMs <= 45 * 60_000
  ) {
    const rawKm = haversineKm(techLat, techLng, siteLat, siteLng);
    distanceKm = Math.round(rawKm * 10) / 10;
    // Urban road factor ~1.35x straight-line @ ~35 km/h average speed (min 3 mins)
    liveEtaMinutes = Math.max(3, Math.round(((rawKm * 1.35) / 35) * 60));
  }

  return {
    id: row.id,
    visitNumber: Number(row.visit_number),
    status: row.status,
    scheduledStartAt: row.scheduled_start_at,
    scheduledEndAt: row.scheduled_end_at,
    arrivalWindowStart: row.arrival_window_start,
    arrivalWindowEnd: row.arrival_window_end,
    enRouteAt: row.en_route_at,
    arrivedAt: row.arrived_at,
    completedAt: row.completed_at,
    leadTechnicianName: row.lead_tech_name,
    distanceKm,
    liveEtaMinutes,
    lastLocationAt: row.tech_loc_at,
  };
}

export async function listCustomerRequests(
  tenantId: string, customerId: string, filter: { scope?: string; status?: string; siteId?: string; from?: string; to?: string },
): Promise<CustomerRequest[]> {
  const cond: string[] = [];
  const params: unknown[] = [customerId];
  let p = 3;
  if (filter.scope === 'active') { cond.push(`status = ANY($${p++}::text[])`); params.push(ACTIVE_STATUSES); }
  if (filter.status) { cond.push(`status = $${p++}`); params.push(filter.status); }
  if (filter.siteId) { cond.push(`(to_jsonb(service_tickets) ->> 'customer_site_id') = $${p++}`); params.push(filter.siteId); }
  if (filter.from && !Number.isNaN(Date.parse(filter.from))) { cond.push(`created_at >= $${p++}::timestamptz`); params.push(filter.from); }
  if (filter.to && !Number.isNaN(Date.parse(filter.to))) { cond.push(`created_at <= $${p++}::timestamptz`); params.push(filter.to); }
  const where = cond.length ? `AND ${cond.join(' AND ')}` : '';
  return withTenantRls(prisma, tenantId, async (tx) => {
    const tickets = await readTickets(tx, tenantId, where, params);
    const reportsByTicket = await loadReportsForTickets(tx, tenantId, tickets.map((t) => t.id));
    return tickets.map((t) => toCustomerRequest(t, reportsByTicket.get(t.id) ?? []));
  });
}

export async function getCustomerRequest(tenantId: string, customerId: string, id: string): Promise<CustomerRequest | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return withTenantRls(prisma, tenantId, async (tx) => {
    const [t] = await readTickets(tx, tenantId, 'AND id = $3::uuid', [customerId, id]);
    if (!t) return null;
    // Run savepoint-guarded enrichment queries sequentially on the shared tx
    const technician = await resolveTechnician(tx, t.assignedTo ?? null);
    const reportsByTicket = await loadReportsForTickets(tx, tenantId, [t.id]);
    const latestVisit = await loadLatestVisitForTicket(tx, tenantId, t.id);
    return {
      ...toCustomerRequest(t, reportsByTicket.get(t.id) ?? []),
      latestVisit,
      technician,
    };
  });
}
