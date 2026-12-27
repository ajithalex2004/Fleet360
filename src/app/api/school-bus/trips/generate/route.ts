export const dynamic = 'force-dynamic';

/**
 * POST /api/school-bus/trips/generate
 *
 * Bulk-generates trip records from active school bus routes for a given date.
 * Idempotent — skips routes that already have a trip on that date.
 * Each trip keeps its route_id: the manifest, attendance and guardian messages
 * find the trip's students through it.
 *
 * Body:
 *   date      string   — YYYY-MM-DD (defaults to today)
 *   routeIds  string[] — optional filter; omit to generate for ALL active routes
 *
 * Returns:
 *   { ok, generated, skipped, trips: [{ id, tripCode, routeName, status }] }
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { DRIVER_NAME_SQL, VEHICLE_LABEL_SQL } from '@/lib/school-bus-route-sql';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
type Row = Record<string, unknown>;

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  try {
    await ensureDispatchSchema();

    const body     = stripTenantOwnershipFields(await req.json().catch(() => ({})));
    const date     = body.date     ?? new Date().toISOString().slice(0, 10);
    const routeIds = Array.isArray(body.routeIds) && body.routeIds.length > 0
      ? body.routeIds as string[]
      : null;

    const day = new Date(`${date}T00:00:00Z`);
    if (typeof date !== 'string' || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
      return NextResponse.json({ ok: false, error: 'date must be a valid YYYY-MM-DD' }, { status: 400 });
    }

    const { total, generated } = await withTenantRls(prisma, tenantId, async (tx) => {
      const wanted = `r.tenant_id = $1 AND r.is_active = TRUE
        AND r.status NOT IN ('DELETED', 'CANCELLED', 'INACTIVE')
        AND ($2::text[] IS NULL OR r.id::text = ANY($2::text[]))`;
      const [count] = await tx.$queryRawUnsafe<{ total: number }[]>(
        `SELECT COUNT(*)::int AS total FROM school_bus_routes r WHERE ${wanted}`, tenantId, routeIds,
      );
      const rows = await tx.$queryRawUnsafe<Row[]>(`
        INSERT INTO school_bus_trips (
          tenant_id, trip_code, route_id, route_name, route_code,
          vehicle_id, vehicle_plate, driver_id, driver_name,
          direction, session, scheduled_date, scheduled_start,
          students_total, stops_total, status
        )
        SELECT r.tenant_id, COALESCE(NULLIF(r.route_code, ''), LEFT(r.id::text, 8)) || '-' || $3,
               r.id, r.route_name, r.route_code,
               v.id, ${VEHICLE_LABEL_SQL}, d.id, ${DRIVER_NAME_SQL},
               r.direction, r.session, $3::date, r.departure_time,
               COALESCE(r.student_count, 0),
               CASE WHEN jsonb_typeof(r.stop_sequence) = 'array' THEN jsonb_array_length(r.stop_sequence) ELSE 0 END,
               'SCHEDULED'
          FROM school_bus_routes r
          LEFT JOIN vehicles v ON v.id::text = r.assigned_vehicle_id AND v.deleted_at IS NULL
          LEFT JOIN drivers  d ON d.id::text = r.assigned_driver_id  AND d.deleted_at IS NULL
         WHERE ${wanted}
           AND NOT EXISTS (
             SELECT 1 FROM school_bus_trips t
              WHERE t.tenant_id = $1 AND t.route_id = r.id AND t.scheduled_date = $3::date)
         ORDER BY r.departure_time
        ON CONFLICT DO NOTHING
        RETURNING id::text AS id, trip_code, route_name, status
      `, tenantId, routeIds, date);
      return { total: Number(count?.total ?? 0), generated: rows };
    });

    if (total === 0) {
      return NextResponse.json({
        ok: false,
        error: 'No active routes found. Create and activate routes first.',
      }, { status: 404 });
    }
    const skipped = total - generated.length;

    return NextResponse.json({
      ok: true,
      generated: generated.length,
      skipped,
      total,
      trips: generated,
      message: `Generated ${generated.length} trip(s) for ${date}. ${skipped} already existed.`,
    }, { status: 201 });
    } catch (err) {
    console.error('[school-bus/trips/generate POST]', err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
