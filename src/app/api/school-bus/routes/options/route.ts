export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/routes/options
 *
 * Returns dropdown options for route assignment forms:
 *   vehicles   — school bus / minibus / bus vehicles with reg, type, capacity
 *   drivers    — all active drivers with name, phone
 *   attendants — all active female attendants (nannies) with name, employee_id
 *
 * Used by the Routes New/Edit modal and the Reassignment panel.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { DRIVER_NAME_SQL, VEHICLE_LABEL_SQL, VEHICLE_SEATS_SQL } from '@/lib/school-bus-route-sql';

import { requireAuthorizedTenant } from '@/lib/tenant-context';
type Row = Record<string, unknown>;

function serialize(rows: Row[]): Row[] {
  return rows.map(r => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) {
      out[k] = v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v;
    }
    return out;
  });
}

export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        // One after another, and errors are not swallowed: these share one
        // transaction, so a failed query fails the others too. The old
        // .catch(() => []) turned a wrong column name into three empty lists.

        // Vehicles suitable for school bus routes
        const vehicles = await tx.$queryRawUnsafe<Row[]>(`
          SELECT
            v.id::text                              AS id,
            COALESCE(${VEHICLE_LABEL_SQL}, v.id::text) AS reg,
            v.type,
            v.make,
            v.model,
            ${VEHICLE_SEATS_SQL}                    AS capacity,
            v.status,
            COALESCE(v.color, '')                   AS color
          FROM vehicles v
          WHERE v.tenant_id = $1
            AND v.deleted_at IS NULL
            AND (UPPER(v.type) IN ('SCHOOL_BUS','MINIBUS','BUS','VAN','COASTER')
                 OR v.vehicle_usage = 'SCHOOL_BUS')
          ORDER BY reg ASC
          LIMIT 200
        `, tenantId);

        // All drivers on file
        const drivers = await tx.$queryRawUnsafe<Row[]>(`
          SELECT
            d.id::text                       AS id,
            ${DRIVER_NAME_SQL}               AS full_name,
            COALESCE(d.contact_number, '')   AS phone,
            COALESCE(d.license_number, '')   AS licence,
            COALESCE(d.status, 'ACTIVE')     AS status,
            d.id::text                       AS employee_id
          FROM drivers d
          WHERE d.tenant_id = $1
            AND d.deleted_at IS NULL
          ORDER BY full_name ASC
          LIMIT 200
        `, tenantId);

        // School bus attendants (nannies)
        const attendants = await tx.$queryRawUnsafe<Row[]>(`
          SELECT
            id::text                                       AS id,
            first_name || ' ' || last_name                AS full_name,
            employee_id,
            COALESCE(phone, '')                            AS phone,
            status,
            COALESCE(route_name, '')                       AS current_route
          FROM school_bus_attendants
          WHERE tenant_id = $1
            AND is_active = TRUE
          ORDER BY first_name ASC, last_name ASC
          LIMIT 200
        `, tenantId);

        return NextResponse.json({
          vehicles:   serialize(vehicles),
          drivers:    serialize(drivers),
          attendants: serialize(attendants),
        });
        } catch (err) {
        console.error('[school-bus/routes/options GET]', err);
        return NextResponse.json({ error: String(err) }, { status: 500 });
      }
  });
}

