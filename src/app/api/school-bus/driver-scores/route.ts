export const dynamic = 'force-dynamic';

/**
 * GET  /api/school-bus/driver-scores?period=YYYY-MM
 *   Returns the RAG (Red/Amber/Green) safety scores for all school bus drivers
 *   for the given month. Aggregates from school_bus_trip_events.
 *
 * POST /api/school-bus/driver-scores
 *   Manually upserts a driver score record (for seeding or manual overrides).
 *
 * RAG thresholds (configurable, stored in DB):
 *   GREEN (safe)  : score >= 80
 *   AMBER (watch) : score 60–79
 *   RED (action)  : score < 60
 *
 * Score components (100 points total):
 *   Speeding events    : -5 per event  (max -25)
 *   Harsh braking      : -3 per event  (max -15)
 *   Geofence exits     : -10 per exit  (max -30)
 *   Incidents          : -15 per event (no cap)
 *   On-time departure  : +0 / -5 per late departure
 *   Trip completion    : +0 / -10 if trip not completed
 *   Base score         : 100
 *
 * Table: school_bus_driver_scores
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import type { TxClient } from '@/lib/rls';
type Row = Record<string, unknown>;

function calcRAG(score: number): string {
  if (score >= 80) return 'GREEN';
  if (score >= 60) return 'AMBER';
  return 'RED';
}

function calcScore(data: {
  speedingEvents: number; harshBraking: number; geofenceExits: number;
  incidents: number; lateDepartures: number; tripsTotal: number; tripsCompleted: number;
}): number {
  let score = 100;
  score -= Math.min(data.speedingEvents * 5, 25);
  score -= Math.min(data.harshBraking * 3, 15);
  score -= Math.min(data.geofenceExits * 10, 30);
  score -= data.incidents * 15;
  score -= data.lateDepartures * 5;
  const incompletionRate = data.tripsTotal > 0
    ? (data.tripsTotal - data.tripsCompleted) / data.tripsTotal : 0;
  score -= Math.round(incompletionRate * 10);
  return Math.max(0, Math.min(100, score));
}

function serialize(rows: Row[]): Row[] {
  return rows.map(r => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) {
      out[k] = v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v;
    }
    return out;
  });
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

interface ScoreInput {
  driverId: string | null; driverName: string; period: string;
  tripsTotal: number; tripsCompleted: number; totalDistanceKm: number; totalStudents: number;
  speedingEvents: number; harshBraking: number; geofenceExits: number;
  incidents: number; lateDepartures: number;
}
interface ManualFields { manualOverride: boolean; overrideReason: unknown; overrideBy: unknown; notes: unknown }

/**
 * One row per driver and month. The unique index covers rows with a driver_id
 * only (WHERE driver_id IS NOT NULL, which ON CONFLICT must repeat), so a
 * driver known by name alone is looked up first; otherwise each page load would
 * add another row. Without `manual` (computed from trips) a row a manager
 * has overridden is left as it is.
 */
async function saveScore(tx: TxClient, tenantId: string, s: ScoreInput, manual?: ManualFields): Promise<Row | undefined> {
  const score = calcScore(s);
  let existingId: string | null = null;
  if (!s.driverId) {
    const [existing] = await tx.$queryRawUnsafe<Array<{ id: string }>>(`
      SELECT id::text AS id FROM school_bus_driver_scores
       WHERE tenant_id = $1 AND period = $2 AND driver_id IS NULL AND driver_name = $3
       ORDER BY created_at LIMIT 1
    `, tenantId, s.period, s.driverName);
    existingId = existing?.id ?? null;
  }

  const [row] = await tx.$queryRawUnsafe<Row[]>(`
    INSERT INTO school_bus_driver_scores
      (id, tenant_id, driver_id, driver_name, period,
       trips_total, trips_completed, total_distance_km, total_students,
       speeding_events, harsh_braking, geofence_exits, incidents, late_departures,
       raw_score, rag_status, manual_override, override_reason, override_by, notes)
    VALUES (COALESCE($1::uuid, gen_random_uuid()),$2,$3,$4,$5,$6::int,$7::int,$8::float8,$9::int,
            $10::int,$11::int,$12::int,$13::int,$14::int,$15::int,$16,$17::boolean,$18,$19,$20)
    ON CONFLICT ${s.driverId ? '(driver_id, period, tenant_id) WHERE driver_id IS NOT NULL' : '(id)'} DO UPDATE SET
      driver_name       = EXCLUDED.driver_name,
      trips_total       = EXCLUDED.trips_total,
      trips_completed   = EXCLUDED.trips_completed,
      total_distance_km = EXCLUDED.total_distance_km,
      total_students    = EXCLUDED.total_students,
      speeding_events   = EXCLUDED.speeding_events,
      harsh_braking     = EXCLUDED.harsh_braking,
      geofence_exits    = EXCLUDED.geofence_exits,
      incidents         = EXCLUDED.incidents,
      late_departures   = EXCLUDED.late_departures,
      raw_score         = EXCLUDED.raw_score,
      rag_status        = EXCLUDED.rag_status,
      ${manual ? `manual_override   = EXCLUDED.manual_override,
      override_reason   = EXCLUDED.override_reason,
      override_by       = EXCLUDED.override_by,
      notes             = EXCLUDED.notes,` : ''}
      computed_at       = NOW(),
      updated_at        = NOW()
    ${manual ? '' : 'WHERE NOT school_bus_driver_scores.manual_override'}
    RETURNING *
  `,
    existingId, tenantId, s.driverId, s.driverName, s.period,
    s.tripsTotal, s.tripsCompleted, s.totalDistanceKm, s.totalStudents,
    s.speedingEvents, s.harshBraking, s.geofenceExits, s.incidents, s.lateDepartures,
    score, calcRAG(score), manual?.manualOverride ?? false,
    manual?.overrideReason ?? null, manual?.overrideBy ?? null, manual?.notes ?? null,
  );
  return row;
}

/** Two requests scoring the same tenant at once would both add a name-only driver. */
async function lockScores(tx: TxClient, tenantId: string): Promise<void> {
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, `driver-scores:${tenantId}`);
}

export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const sp       = new URL(req.url).searchParams;
        const period   = sp.get('period')   || new Date().toISOString().slice(0, 7);
        const ragStatus= sp.get('ragStatus') ?? '';

        if (!PERIOD.test(period)) {
          return NextResponse.json({ error: 'period must be YYYY-MM' }, { status: 400 });
        }

        // Auto-compute from trip telemetry for this period. Incidents are counted
        // per trip first: joining the events would repeat the trip's own totals.
        const tripAgg = await tx.$queryRawUnsafe<Row[]>(`
          SELECT
            t.driver_id,
            MAX(t.driver_name)                                    AS driver_name,
            COUNT(t.id)                                           AS trips_total,
            SUM(CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END) AS trips_completed,
            COALESCE(SUM(t.distance_km), 0)                       AS total_distance_km,
            COALESCE(SUM(t.students_total), 0)                    AS total_students,
            COALESCE(SUM(t.speeding_events), 0)                   AS speeding_events,
            COALESCE(SUM(t.harsh_braking), 0)                     AS harsh_braking,
            COALESCE(SUM(t.geofence_exits), 0)                    AS geofence_exits,
            COALESCE(SUM(e.incidents), 0)                         AS incidents
          FROM school_bus_trips t
          LEFT JOIN LATERAL (
            SELECT COUNT(*) AS incidents FROM school_bus_trip_events ev
             WHERE ev.trip_id = t.id AND ev.event_type = 'INCIDENT'
          ) e ON true
          WHERE t.tenant_id = $1
            AND t.scheduled_date >= $2::date
            AND t.scheduled_date < $2::date + INTERVAL '1 month'
            AND t.driver_name IS NOT NULL
          GROUP BY t.driver_id, CASE WHEN t.driver_id IS NULL THEN t.driver_name END
        `, tenantId, `${period}-01`);

        // Errors are not swallowed: these queries share one transaction, so
        // after a failed one the rest fail too.
        if (tripAgg.length > 0) await lockScores(tx, tenantId);
        for (const row of tripAgg) {
          await saveScore(tx, tenantId, {
            driverId:        row.driver_id ? String(row.driver_id) : null,
            driverName:      String(row.driver_name),
            period,
            tripsTotal:      Number(row.trips_total ?? 0),
            tripsCompleted:  Number(row.trips_completed ?? 0),
            totalDistanceKm: Number(row.total_distance_km ?? 0),
            totalStudents:   Number(row.total_students ?? 0),
            speedingEvents:  Number(row.speeding_events ?? 0),
            harshBraking:    Number(row.harsh_braking ?? 0),
            geofenceExits:   Number(row.geofence_exits ?? 0),
            incidents:       Number(row.incidents ?? 0),
            lateDepartures:  0,
          });
        }

        // Fetch final records
        const conds: string[] = ['tenant_id = $1', 'period = $2'];
        const vals: unknown[] = [tenantId, period];
        if (ragStatus) { vals.push(ragStatus); conds.push(`rag_status = $${vals.length}`); }

        const scores = await tx.$queryRawUnsafe<Row[]>(`
          SELECT * FROM school_bus_driver_scores
          WHERE ${conds.join(' AND ')}
          ORDER BY raw_score ASC, driver_name ASC
        `, ...vals);

        const data = serialize(scores);
        const summary = {
          total:  data.length,
          green:  data.filter(d => d.rag_status === 'GREEN').length,
          amber:  data.filter(d => d.rag_status === 'AMBER').length,
          red:    data.filter(d => d.rag_status === 'RED').length,
          avgScore: data.length > 0 ? Math.round(data.reduce((s, d) => s + Number(d.raw_score), 0) / data.length) : 0,
        };

        return NextResponse.json({ scores: data, summary, period });
        } catch (err) {
        console.error('[driver-scores GET]', err);
        return NextResponse.json({ error: String(err) }, { status: 500 });
      }
  });
}


export async function POST(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const driverName = typeof body.driverName === 'string' ? body.driverName.trim() : '';
        if (!driverName) return NextResponse.json({ error: 'driverName is required' }, { status: 400 });
        const period = body.period || new Date().toISOString().slice(0, 7);
        if (!PERIOD.test(period)) {
          return NextResponse.json({ error: 'period must be YYYY-MM' }, { status: 400 });
        }
        const count = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));

        await lockScores(tx, tenantId);
        const row = await saveScore(tx, tenantId, {
          driverId:        body.driverId ? String(body.driverId) : null,
          driverName, period,
          tripsTotal:      count(body.tripsTotal),
          tripsCompleted:  count(body.tripsCompleted),
          totalDistanceKm: Number(body.totalDistanceKm) || 0,
          totalStudents:   count(body.totalStudents),
          speedingEvents:  count(body.speedingEvents),
          harshBraking:    count(body.harshBraking),
          geofenceExits:   count(body.geofenceExits),
          incidents:       count(body.incidents),
          lateDepartures:  count(body.lateDepartures),
        }, {
          manualOverride: body.manualOverride === true,
          overrideReason: body.overrideReason, overrideBy: body.overrideBy, notes: body.notes,
        });
        if (!row) throw new Error('Driver score was not saved');

        return NextResponse.json({ ok: true, score: serialize([row])[0] }, { status: 201 });
        } catch (err) {
        console.error('[driver-scores POST]', err);
        return NextResponse.json({ error: String(err) }, { status: 500 });
      }
  });
}

