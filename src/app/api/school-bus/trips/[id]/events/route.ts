export const dynamic = 'force-dynamic';

/**
 * POST /api/school-bus/trips/[id]/events
 *   Appends a telemetry event to a trip's log.
 *   Called by the on-board device or dispatcher.
 *
 * GET /api/school-bus/trips/[id]/events
 *   Returns the event log for a specific trip.
 *
 * Event types:
 *   DEPARTURE       — bus leaves depot / school
 *   STOP_ARRIVAL    — arrives at a stop
 *   STOP_DEPARTURE  — departs a stop
 *   BOARDING        — student boards the bus
 *   ALIGHTING       — student exits the bus
 *   GEOFENCE_EXIT   — bus exits its designated route corridor
 *   SPEEDING        — speed exceeded threshold (>80 km/h in school zone)
 *   HARSH_BRAKING   — deceleration > 0.5g detected
 *   INCIDENT        — manual incident report by driver/attendant
 *   ARRIVAL         — bus arrives at destination (school or depot)
 *   BREAKDOWN       — vehicle breakdown reported
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { notifyGuardians, type GuardianNotice, type GuardianNotificationKind } from '@/lib/school-bus-notify';
import { busClock } from '@/lib/school-bus-time';
import { isUuid } from '@/lib/school-bus-students';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
type Row = Record<string, unknown>;
const ser = (r: Row): Row => {
  const o: Row = {};
  for (const [k, v] of Object.entries(r)) {
    o[k] = v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v;
  }
  return o;
};

/** What an event changes on its trip. `allowed`: refused (409) when the trip's status does not fit. */
const TRIP_CHANGES: Record<string, { set: string; allowed?: string }> = {
  DEPARTURE: {
    set: `status = 'IN_PROGRESS', actual_start = COALESCE(actual_start, NOW())`,
    allowed: `status NOT IN ('IN_PROGRESS', 'COMPLETED', 'CANCELLED')`,
  },
  ARRIVAL: { set: `status = 'COMPLETED', actual_end = NOW()`, allowed: `status NOT IN ('COMPLETED', 'CANCELLED')` },
  BREAKDOWN: { set: `status = 'BREAKDOWN'`, allowed: `status NOT IN ('COMPLETED', 'CANCELLED')` },
  BOARDING: { set: `students_boarded = students_boarded + 1` },
  ALIGHTING: { set: `students_dropped = students_dropped + 1` },
  STOP_DEPARTURE: { set: `stops_completed = stops_completed + 1` },
  SPEEDING: { set: `speeding_events = speeding_events + 1` },
  HARSH_BRAKING: { set: `harsh_braking = harsh_braking + 1` },
  GEOFENCE_EXIT: { set: `geofence_exits = geofence_exits + 1` },
};

/** Events the guardians hear about: one student's, or everyone's on the route. */
const STUDENT_NOTICES: Record<string, GuardianNotificationKind> = { BOARDING: 'BOARDED', ALIGHTING: 'ALIGHTED' };
const ROUTE_NOTICES: Record<string, GuardianNotificationKind> = { DEPARTURE: 'DEPARTURE', INCIDENT: 'INCIDENT' };

const SAFETY_EVENTS = ['SPEEDING', 'HARSH_BRAKING', 'GEOFENCE_EXIT', 'INCIDENT', 'BREAKDOWN'];

export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const { id } = await params;

        const events = await tx.$queryRawUnsafe<Row[]>(
          `SELECT * FROM school_bus_trip_events WHERE trip_id = $1::uuid ORDER BY event_time ASC`, id,
        );
        return NextResponse.json({ events: events.map(ser), total: events.length });
        } catch (err) {
        return NextResponse.json({ error: String(err) }, { status: 500 });
      }
  });
}


export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  try {
    const { id: tripId } = await params;
    const body = stripTenantOwnershipFields(await req.json());

    // The tenant is the session's (tenantId above); the body's is stripped.
    const {
      eventType,
      lat, lng, speedKmh,
      stopId, stopName,
      studentId, studentName,
      studentsCount,
      description,
      metadata = {},
      eventTime,
    } = body;

    if (!eventType) return NextResponse.json({ error: 'eventType is required' }, { status: 400 });
    if (!isUuid(tripId)) return NextResponse.json({ error: 'Trip not found' }, { status: 404 });
    for (const [name, value] of Object.entries({ stopId, studentId })) {
      if (value && !isUuid(value)) return NextResponse.json({ error: `Invalid ${name}` }, { status: 400 });
    }
    const happenedAt = new Date(eventTime ?? Date.now());
    if (Number.isNaN(happenedAt.getTime())) return NextResponse.json({ error: 'Invalid eventTime' }, { status: 400 });

    const saved = await withTenantRls(prisma, tenantId, async (tx) => {
      const [trip] = await tx.$queryRawUnsafe<Row[]>(
        `SELECT id, status FROM school_bus_trips WHERE id = $1::uuid AND tenant_id = $2`, tripId, tenantId,
      );
      if (!trip) return { error: 'Trip not found', status: 404 } as const;

      const change = Object.hasOwn(TRIP_CHANGES, eventType) ? TRIP_CHANGES[eventType] : null;
      if (change) {
        const updated = await tx.$executeRawUnsafe(
          `UPDATE school_bus_trips SET ${change.set}, updated_at = NOW()
           WHERE id = $1::uuid AND tenant_id = $2${change.allowed ? ` AND ${change.allowed}` : ''}`,
          tripId, tenantId,
        );
        if (!updated) return { error: `Cannot log ${eventType}: the trip is ${trip.status}`, status: 409 } as const;
      }

      const [event] = await tx.$queryRawUnsafe<Row[]>(`
        INSERT INTO school_bus_trip_events
          (tenant_id, trip_id, event_type, event_time, lat, lng, speed_kmh,
           stop_id, stop_name, student_id, student_name, students_count, description, metadata)
        VALUES ($1,$2::uuid,$3,$4::timestamptz,$5,$6,$7,$8::uuid,$9,$10::uuid,$11,$12,$13,$14::jsonb)
        RETURNING *
      `,
        tenantId, tripId, eventType,
        happenedAt.toISOString(),
        lat ?? null, lng ?? null, speedKmh ?? null,
        stopId || null, stopName ?? null,
        studentId || null, studentName ?? null,
        studentsCount ?? null, description ?? null,
        JSON.stringify(metadata),
      );

      let notices: GuardianNotice[] = [];
      if (studentId && STUDENT_NOTICES[eventType]) {
        notices = [{ studentId, stopName: stopName ?? null, time: busClock(happenedAt) }];
      } else if (ROUTE_NOTICES[eventType]) {
        // Everyone on the route, except students excused from this trip's session.
        const students = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT s.id::text AS id FROM school_bus_students s
           JOIN school_bus_trips t ON t.route_id = s.route_id AND t.tenant_id = s.tenant_id
           WHERE t.id = $1::uuid AND t.tenant_id = $2 AND s.deleted_at IS NULL AND s.is_active = true
             AND NOT EXISTS (
               SELECT 1 FROM school_bus_attendance a
               WHERE a.student_id = s.id AND a.date = t.scheduled_date
                 AND a.session_type = t.session AND a.status = 'EXCUSED')`,
          tripId, tenantId,
        );
        notices = students.map((s) => ({ studentId: s.id, details: description ?? null }));
      }
      return { event, notices };
    });
    if ('error' in saved) return NextResponse.json({ error: saved.error }, { status: saved.status });

    // Only once the event is saved. Not awaited, and never throws.
    if (saved.notices.length > 0) {
      void notifyGuardians(tenantId, STUDENT_NOTICES[eventType] ?? ROUTE_NOTICES[eventType], saved.notices);
    }

    return NextResponse.json({
      ok: true,
      event: ser(saved.event),
      isSafetyAlert: SAFETY_EVENTS.includes(eventType),
    }, { status: 201 });
  } catch (err) {
    console.error('[trip-events POST]', err);
    return NextResponse.json({ error: 'The event was not saved. Please try again.' }, { status: 500 });
  }
}
