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
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { prisma } from '@/lib/prisma';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { nextIncidentNumber } from '@/lib/dispatch/ambulance-sync';
import { publishEvent } from '@/lib/agents/orchestrator';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
type Row = Record<string, unknown>;
const ser = (r: Row): Row => {
  const o: Row = {};
  for (const [k, v] of Object.entries(r)) {
    o[k] = v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v;
  }
  return o;
};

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

  const { response, mirroredIncident } = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const { id: tripId } = await params;
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);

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

        if (!eventType) {
          return {
            response: NextResponse.json({ error: 'eventType is required' }, { status: 400 }),
            mirroredIncident: null,
          };
        }

        // Validate trip exists & pull vehicle/driver/route references for incident mirroring
        const [trip] = await tx.$queryRawUnsafe<Row[]>(
          `SELECT id, status, route_id, vehicle_id, driver_id FROM school_bus_trips WHERE id = $1::uuid AND tenant_id = $2`,
          tripId,
          tenantId,
        );
        if (!trip) {
          return {
            response: NextResponse.json({ error: 'Trip not found' }, { status: 404 }),
            mirroredIncident: null,
          };
        }

        // Insert the event
        const [event] = await tx.$queryRawUnsafe<Row[]>(`
          INSERT INTO school_bus_trip_events
            (tenant_id, trip_id, event_type, event_time, lat, lng, speed_kmh,
             stop_id, stop_name, student_id, student_name, students_count, description, metadata)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
          RETURNING *
        `,
          tenantId, tripId, eventType,
          eventTime ?? new Date().toISOString(),
          lat ?? null, lng ?? null, speedKmh ?? null,
          stopId ?? null, stopName ?? null,
          studentId ?? null, studentName ?? null,
          studentsCount ?? null, description ?? null,
          JSON.stringify(metadata),
        );

        // Side-effects: update trip counters based on event type
        const updates: string[] = [];
        if (eventType === 'DEPARTURE')    updates.push(`status = 'IN_PROGRESS', actual_start = NOW()`);
        if (eventType === 'ARRIVAL')      updates.push(`status = 'COMPLETED', actual_end = NOW()`);
        if (eventType === 'BREAKDOWN')    updates.push(`status = 'BREAKDOWN'`);
        if (eventType === 'BOARDING')     updates.push(`students_boarded = students_boarded + 1`);
        if (eventType === 'ALIGHTING')    updates.push(`students_dropped = students_dropped + 1`);
        if (eventType === 'STOP_DEPARTURE') updates.push(`stops_completed = stops_completed + 1`);
        if (eventType === 'SPEEDING')     updates.push(`speeding_events = speeding_events + 1`);
        if (eventType === 'HARSH_BRAKING') updates.push(`harsh_braking = harsh_braking + 1`);
        if (eventType === 'GEOFENCE_EXIT') updates.push(`geofence_exits = geofence_exits + 1`);

        if (updates.length > 0) {
          await tx.$executeRawUnsafe(
            `UPDATE school_bus_trips SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $1::uuid`,
            tripId,
          ).catch(() => {});
        }

        // ── Guardian notifications ─────────────────────────────────────────
        // Fire-and-forget. Never blocks event creation. Only events that
        // map to guardian-meaningful messages.
        if (studentId && ['BOARDING', 'ALIGHTING'].includes(eventType)) {
          const { notifyGuardians } = await import('@/lib/school-bus-notify');
          void notifyGuardians(tenantId, eventType === 'BOARDING' ? 'BOARDED' : 'ALIGHTED', [{
            studentId,
            stopName: stopName ?? null,
            time: new Date(eventTime ?? Date.now()).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
          }]);
        }
        // Bus-wide events without a single student: notify ALL guardians of
        // students on the route. Used for DEPARTURE and INCIDENT.
        if (['DEPARTURE', 'INCIDENT'].includes(eventType)) {
          const { notifyGuardians } = await import('@/lib/school-bus-notify');
          const studentsOnRoute = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT s.id::text AS id FROM school_bus_students s
             JOIN school_bus_trips t ON t.route_id = s.route_id
             WHERE t.id = $1::uuid AND s.deleted_at IS NULL AND s.is_active = true`,
            tripId,
          ).catch(() => [] as Array<{ id: string }>);
          // Also skip students marked EXCUSED today (parent-recorded absence).
          const todayDate = new Date().toISOString().slice(0, 10);
          const excused = await tx.$queryRawUnsafe<Array<{ student_id: string }>>(
            `SELECT student_id::text FROM school_bus_attendance
             WHERE date = $1::date AND status = 'EXCUSED'`,
            todayDate,
          ).catch(() => [] as Array<{ student_id: string }>);
          const excusedSet = new Set(excused.map(e => e.student_id));
          void notifyGuardians(
            tenantId,
            eventType === 'DEPARTURE' ? 'DEPARTURE' : 'INCIDENT',
            studentsOnRoute
              .filter(row => !excusedSet.has(row.id))
              .map(row => ({ studentId: row.id, details: description ?? null })),
          );
        }

        // ── Mirror INCIDENT & BREAKDOWN events into unified operations.incidents ──
        let createdMirror: { id: string; incidentNo: string; incidentType: string; severity: string } | null = null;
        if (eventType === 'INCIDENT' || eventType === 'BREAKDOWN') {
          const metaObj = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
          const rawSev = typeof metaObj.severity === 'string' ? metaObj.severity.toUpperCase() : 'HIGH';
          const effSev = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(rawSev) ? rawSev : 'HIGH';
          const mappedType = eventType === 'BREAKDOWN' ? 'BREAKDOWN' : 'ACCIDENT';
          const incNo = await nextIncidentNumber(tx);
          const numLat = lat != null && Number.isFinite(Number(lat)) ? Number(lat) : null;
          const numLng = lng != null && Number.isFinite(Number(lng)) ? Number(lng) : null;
          const locLabel = stopName ? `School Bus Stop: ${stopName}` : `School Bus Trip ${tripId.slice(0, 8)}`;

          const mirrored =
            (await bestEffortInTx(tx, 'schoolBus.mirrorIncidentFull', () =>
              tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
                `INSERT INTO operations.incidents (
                   id, tenant_id, incident_no, schedule_id, route_id, vehicle_id, driver_id,
                   incident_date, incident_type, severity, status, location, description,
                   module_source, lat, lng, created_at, updated_at
                 ) VALUES (
                   gen_random_uuid(), $1, $2, $3, $4, $5, $6,
                   $7::timestamptz, $8, $9, 'OPEN', $10, $11,
                   'SCHOOL_BUS', $12, $13, NOW(), NOW()
                 )
                 RETURNING id::text, incident_no`,
                tenantId,
                incNo,
                tripId,
                trip.route_id ? String(trip.route_id) : null,
                trip.vehicle_id ? String(trip.vehicle_id) : null,
                trip.driver_id ? String(trip.driver_id) : null,
                eventTime ?? new Date().toISOString(),
                mappedType,
                effSev,
                locLabel,
                description ?? `School bus ${eventType.toLowerCase()} reported`,
                numLat,
                numLng,
              ),
            )) ??
            (await bestEffortInTx(tx, 'schoolBus.mirrorIncidentBasic', () =>
              tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
                `INSERT INTO operations.incidents (
                   id, tenant_id, incident_no, schedule_id, route_id, vehicle_id, driver_id,
                   incident_date, incident_type, severity, status, location, description,
                   module_source, created_at, updated_at
                 ) VALUES (
                   gen_random_uuid(), $1, $2, $3, $4, $5, $6,
                   $7::timestamptz, $8, $9, 'OPEN', $10, $11,
                   'SCHOOL_BUS', NOW(), NOW()
                 )
                 RETURNING id::text, incident_no`,
                tenantId,
                incNo,
                tripId,
                trip.route_id ? String(trip.route_id) : null,
                trip.vehicle_id ? String(trip.vehicle_id) : null,
                trip.driver_id ? String(trip.driver_id) : null,
                eventTime ?? new Date().toISOString(),
                mappedType,
                effSev,
                locLabel,
                description ?? `School bus ${eventType.toLowerCase()} reported`,
              ),
            ));

          if (mirrored?.[0]) {
            createdMirror = {
              id: mirrored[0].id,
              incidentNo: mirrored[0].incident_no,
              incidentType: mappedType,
              severity: effSev,
            };
          }
        }

        return {
          response: NextResponse.json({
            ok: true,
            event: ser(event),
            isSafetyAlert: SAFETY_EVENTS.includes(eventType),
            incidentId: createdMirror?.id ?? null,
            incidentNo: createdMirror?.incidentNo ?? null,
          }, { status: 201 }),
          mirroredIncident: createdMirror,
        };
        } catch (err) {
        console.error('[trip-events POST]', err);
        return {
          response: NextResponse.json({ error: String(err) }, { status: 500 }),
          mirroredIncident: null,
        };
      }
  });

  if (mirroredIncident) {
    const inc = mirroredIncident;
    void runOutsideRlsScope(() =>
      publishEvent({
        tenant_id:  tenantId,
        agent_id:   'incident-triage',
        event_type: 'incident.created',
        entity_id:  inc.id,
        payload:    {
          incidentId:   inc.id,
          incidentNo:   inc.incidentNo,
          incidentType: inc.incidentType,
          severity:     inc.severity,
          source:       'school-bus',
        },
      }),
    ).catch((err) => console.warn('[school-bus/events] incident.created publish failed:', err));
  }

  return response;
}

