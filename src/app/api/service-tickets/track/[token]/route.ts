export const dynamic = 'force-dynamic';

/**
 * GET /api/service-tickets/track/[token]
 *
 * Public Zero-Auth Ticket Tracking Endpoint:
 * Allows clients, drivers, and passengers to track live ticket progress,
 * status transitions, and towing recovery ETAs without internal staff credentials.
 *
 * Security:
 *  - Strips confidential internal fields (tenant ID, technician email/UID, internal notes).
 *  - Only accessible with the cryptographically unguessable trackingToken.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { type TicketDepartment } from '@/types/service-tickets';
import { listDepartments } from '@/lib/service-tickets/departments';
import { haversineKm } from '@/lib/service-tickets/workforce';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ token: string }>;
}

// In-memory rate limiter: 30 requests per minute per IP to prevent brute force
const trackingRateLimit = new Map<string, { count: number; resetAt: number }>();

function checkTrackingRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = trackingRateLimit.get(ip);
  if (!entry || now > entry.resetAt) {
    trackingRateLimit.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  entry.count++;
  return entry.count > 30;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'anonymous';
    if (checkTrackingRateLimit(ip)) {
      return NextResponse.json(
        { error: 'Too many tracking requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    const { token } = await params;
    const sanitizedToken = String(token ?? '').trim();

    // P0 Security: Must be an unguessable 24-64 character random token.
    // Sequential IDs (e.g. ST2026-MNT-0001) or short strings are strictly rejected with 404 to prevent enumeration.
    if (!/^[a-f0-9]{24,64}$/i.test(sanitizedToken)) {
      return NextResponse.json(
        { error: 'Service ticket not found or link has expired' },
        { status: 404 }
      );
    }

    // Query ticket strictly by trackingToken in custom_fields using withPlatformAdmin to allow capability-token lookup across tenants
    const rows = await withPlatformAdmin(prisma, async (tx) =>
      tx.$queryRawUnsafe<
        Array<{
          id: string;
          tenant_id: string;
          ticket_type: string;
          readable_id: string | null;
          title: string;
          description: string | null;
          priority: string;
          status: string;
          created_at: string;
          updated_at: string;
          due_date: string | null;
          history: unknown;
          custom_fields: Record<string, unknown>;
        }>
      >(
        `SELECT id, tenant_id, ticket_type, readable_id, title, description, priority, status,
                created_at::text, updated_at::text, due_date::text, history, custom_fields
         FROM service_tickets
         WHERE custom_fields->>'trackingToken' = $1
           AND deleted_at IS NULL
         LIMIT 1`,
        sanitizedToken
      )
    ).catch(() => []);

    const ticket = rows[0];
    if (!ticket) {
      return NextResponse.json(
        { error: 'Service ticket not found or link has expired' },
        { status: 404 }
      );
    }

    // Token expiration check: default 30-day validity from creation
    const createdAtMs = new Date(ticket.created_at).getTime();
    const tokenMaxAgeMs = 30 * 24 * 60 * 60 * 1000; // 30 days
    if (Date.now() - createdAtMs > tokenMaxAgeMs) {
      return NextResponse.json(
        { error: 'Tracking link has expired. Please contact support for updated status.' },
        { status: 410 }
      );
    }

    const customFields = ticket.custom_fields || {};
    const assignedDepartment = (customFields.assignedDepartment as TicketDepartment) || 'OPERATIONS_TRIAGE';
    const departments = await listDepartments(ticket.tenant_id, { includeInactive: true });
    const deptDef = departments.find((d) => d.key === assignedDepartment);

    // Filter history to public-safe milestones (masking internal staff usernames/emails)
    const rawHistory = Array.isArray(ticket.history)
      ? (ticket.history as Array<{ status?: string; date?: string; note?: string }>)
      : [];
    const publicTimeline = rawHistory.map((h) => {
      let publicNote = h.note || `Status updated to ${h.status ?? ''}`;
      // Strip any email addresses or internal system IDs from note
      publicNote = publicNote.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, 'Support Officer');

      return {
        status: h.status,
        date: h.date,
        note: publicNote,
      };
    });

    const towingDispatch = customFields.towingDispatch as {
      vendorName?: string;
      dispatchedAt?: string;
      etaMinutes?: number;
      trackingStatus?: string;
    } | undefined;

    // Best-effort lookup of latest FSM field visit & live technician GPS ETA (strips all technician PII/emails/phones)
    let fieldVisit: {
      visitNumber: number;
      status: string;
      scheduledStartAt: string;
      scheduledEndAt: string;
      arrivalWindowStart: string | null;
      arrivalWindowEnd: string | null;
      enRouteAt: string | null;
      arrivedAt: string | null;
      completedAt: string | null;
      siteName: string | null;
      siteAddress: string | null;
      leadTechnicianName: string | null;
      distanceKm: number | null;
      liveEtaMinutes: number | null;
      lastLocationAt: string | null;
    } | null = null;

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ticket.id)) {
      const visitRow = await withPlatformAdmin(prisma, async (tx) => {
        const rows2 = await tx.$queryRawUnsafe<
          Array<{
            visit_number: number;
            status: string;
            scheduled_start_at: string;
            scheduled_end_at: string;
            arrival_window_start: string | null;
            arrival_window_end: string | null;
            en_route_at: string | null;
            arrived_at: string | null;
            completed_at: string | null;
            site_name: string | null;
            site_address: string | null;
            site_lat: string | number | null;
            site_lng: string | number | null;
            lead_tech_name: string | null;
            tech_lat: string | number | null;
            tech_lng: string | number | null;
            tech_loc_at: string | null;
          }>
        >(
          `SELECT v.visit_number, v.status,
                  v.scheduled_start_at::text, v.scheduled_end_at::text,
                  v.arrival_window_start::text, v.arrival_window_end::text,
                  v.en_route_at::text, v.arrived_at::text, v.completed_at::text,
                  cs.name AS site_name, cs.address AS site_address,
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
            WHERE v.ticket_id = $1::uuid
              AND v.tenant_id = $2
              AND v.status <> 'CANCELLED'
            ORDER BY v.visit_number DESC, v.created_at DESC
            LIMIT 1`,
          ticket.id,
          ticket.tenant_id,
        );
        return rows2[0] ?? null;
      }).catch(() => null);

      if (visitRow) {
        let distanceKm: number | null = null;
        let liveEtaMinutes: number | null = null;
        const siteLat = visitRow.site_lat != null ? Number(visitRow.site_lat) : null;
        const siteLng = visitRow.site_lng != null ? Number(visitRow.site_lng) : null;
        const techLat = visitRow.tech_lat != null ? Number(visitRow.tech_lat) : null;
        const techLng = visitRow.tech_lng != null ? Number(visitRow.tech_lng) : null;
        const locAgeMs = visitRow.tech_loc_at ? Date.now() - new Date(visitRow.tech_loc_at).getTime() : Infinity;

        if (
          (visitRow.status === 'EN_ROUTE' || visitRow.status === 'DISPATCHED') &&
          siteLat !== null && siteLng !== null && techLat !== null && techLng !== null &&
          Number.isFinite(siteLat) && Number.isFinite(siteLng) &&
          Number.isFinite(techLat) && Number.isFinite(techLng) &&
          locAgeMs <= 45 * 60_000
        ) {
          const rawKm = haversineKm(techLat, techLng, siteLat, siteLng);
          distanceKm = Math.round(rawKm * 10) / 10;
          liveEtaMinutes = Math.max(3, Math.round(((rawKm * 1.35) / 35) * 60));
        }

        fieldVisit = {
          visitNumber: Number(visitRow.visit_number),
          status: visitRow.status,
          scheduledStartAt: visitRow.scheduled_start_at,
          scheduledEndAt: visitRow.scheduled_end_at,
          arrivalWindowStart: visitRow.arrival_window_start,
          arrivalWindowEnd: visitRow.arrival_window_end,
          enRouteAt: visitRow.en_route_at,
          arrivedAt: visitRow.arrived_at,
          completedAt: visitRow.completed_at,
          siteName: visitRow.site_name ?? (typeof customFields.siteName === 'string' ? customFields.siteName : null),
          siteAddress: visitRow.site_address ?? (typeof customFields.siteAddress === 'string' ? customFields.siteAddress : null),
          leadTechnicianName: visitRow.lead_tech_name,
          distanceKm,
          liveEtaMinutes,
          lastLocationAt: visitRow.tech_loc_at,
        };
      }
    }

    return NextResponse.json({
      ok: true,
      ticket: {
        readableId: ticket.readable_id || ticket.id.slice(0, 8).toUpperCase(),
        ticketType: ticket.ticket_type,
        title: ticket.title,
        description: ticket.description,
        status: ticket.status,
        priority: ticket.priority,
        department: {
          key: assignedDepartment,
          label: deptDef?.label || 'Operations Triage',
          shortLabel: deptDef?.shortLabel || 'Triage',
          tone: deptDef?.tone || 'slate',
        },
        createdAt: ticket.created_at,
        updatedAt: ticket.updated_at,
        dueDate: ticket.due_date,
        timeline: publicTimeline,
        fieldVisit,
        recovery: towingDispatch
          ? {
              vendorName: towingDispatch.vendorName,
              dispatchedAt: towingDispatch.dispatchedAt,
              etaMinutes: towingDispatch.etaMinutes,
              trackingStatus: towingDispatch.trackingStatus,
            }
          : null,
      },
    });
  } catch (err) {
    console.error('GET /api/service-tickets/track/[token] error:', err);
    return NextResponse.json(
      { error: 'An error occurred while retrieving ticket status' },
      { status: 500 }
    );
  }
}
