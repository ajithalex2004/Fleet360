export const dynamic = 'force-dynamic';

/**
 * Live Geospatial CAD Snapshot API (P1 Parity)
 * --------------------------------------------
 * Returns the complete real-time geospatial picture for the Emergency Command Map:
 *   - Live ambulance positions (`vehicles` + `vehicle_locations` + `ambulance_capabilities` + `driver_availability`)
 *   - Active ambulance calls with GPS, priority, SLA & multi-unit counts
 *   - Active fleet incidents with GPS coordinates
 *   - Emergency medical facilities from `spatial.places` (`HOSPITAL`, `AMBULANCE_STATION`, `OPERATIONAL_ZONE`, `GARAGE`, `DEPOT`)
 *   - Optional traffic-aware road route preview (`?routeFromLat=&routeFromLng=&routeToLat=&routeToLng=`)
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { computeEmergencyRoutePreview } from '@/lib/dispatch/road-routing';
import { requireAuthorizedTenant } from '@/lib/tenant-context';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const sp = new URL(req.url).searchParams;

  const fromLat = sp.get('routeFromLat') ? Number(sp.get('routeFromLat')) : null;
  const fromLng = sp.get('routeFromLng') ? Number(sp.get('routeFromLng')) : null;
  const toLat   = sp.get('routeToLat')   ? Number(sp.get('routeToLat'))   : null;
  const toLng   = sp.get('routeToLng')   ? Number(sp.get('routeToLng'))   : null;

  const snapshot = await withTenantRls(prisma, tenantId, async (tx) => {
    await ensureDispatchSchema();

    type AmbUnitRow = {
      vehicle_id: string;
      plate_number: string | null;
      make: string | null;
      model: string | null;
      vehicle_status: string | null;
      lat: number | null;
      lng: number | null;
      speed_kmh: number | null;
      heading: number | null;
      recorded_at: Date | string | null;
      level: string | null;
      operational_status: string | null;
      paramedic_certified: boolean | null;
      availability_status: string | null;
      driver_name: string | null;
      zone_id: string | null;
    };

    const units =
      (await bestEffortInTx(tx, 'cadSnapshot.units', () =>
        tx.$queryRawUnsafe<AmbUnitRow[]>(
          `SELECT
             v.id::text AS vehicle_id,
             COALESCE(v.plate_number, v.license_plate, v.registration_no) AS plate_number,
             v.make, v.model, v.status AS vehicle_status,
             COALESCE(vl.lat::float8, v.current_lat::float8) AS lat,
             COALESCE(vl.lng::float8, v.current_lng::float8) AS lng,
             vl.speed_kmh::float8 AS speed_kmh,
             vl.heading::float8 AS heading,
             vl.recorded_at,
             COALESCE(ac.level, 'BLS') AS level,
             COALESCE(ac.operational_status, 'OFFLINE') AS operational_status,
             COALESCE(ac.paramedic_certified, FALSE) AS paramedic_certified,
             COALESCE(da.status, v.status) AS availability_status,
             COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name,
             COALESCE(da.zone_id, v.zone_id::text) AS zone_id
           FROM vehicles v
           LEFT JOIN vehicle_locations vl ON vl.vehicle_id = v.id::text AND (vl.tenant_id IS NULL OR vl.tenant_id = $1)
           LEFT JOIN ambulance_capabilities ac ON ac.vehicle_id = v.id::text AND (ac.tenant_id IS NULL OR ac.tenant_id = $1)
           LEFT JOIN driver_availability da ON da.vehicle_id = v.id::text AND (da.tenant_id IS NULL OR da.tenant_id = $1)
           LEFT JOIN drivers d ON d.id::text = COALESCE(da.driver_id, ac.paramedic_id, v.assigned_driver_id::text)
                              AND d.tenant_id::text = $1 AND d.deleted_at IS NULL
           WHERE v.tenant_id::text = $1
             AND v.deleted_at IS NULL
             AND (v.vehicle_usage = 'AMBULANCE' OR UPPER(COALESCE(v.type, '')) LIKE '%AMBULANCE%' OR ac.vehicle_id IS NOT NULL)
           LIMIT 100`,
          tenantId,
        ),
      )) ?? [];

    type CallPinRow = {
      id: string;
      call_no: string;
      status: string;
      priority: string;
      pickup_location: string;
      destination: string | null;
      pickup_lat: number | null;
      pickup_lng: number | null;
      required_level: string | null;
      chief_complaint: string | null;
      call_received_at: Date | string;
      vehicle_plate: string | null;
      eta_minutes: number | null;
      eta_provider: string | null;
      assigned_units_count: number | null;
    };

    const calls =
      (await bestEffortInTx(tx, 'cadSnapshot.calls', () =>
        tx.$queryRawUnsafe<CallPinRow[]>(
          `SELECT
             c.id::text, c.call_no, c.status, c.priority,
             c.pickup_location, c.destination,
             c.pickup_lat::float8, c.pickup_lng::float8,
             c.required_level, c.chief_complaint, c.call_received_at,
             v.plate_number AS vehicle_plate,
             c.eta_minutes, c.eta_provider,
             (SELECT COUNT(*) FROM ambulance_unit_assignments u
                WHERE u.call_id = c.id AND u.tenant_id = $1
                  AND u.status NOT IN ('RELEASED', 'STOOD_DOWN'))::int AS assigned_units_count
           FROM ambulance_calls c
           LEFT JOIN vehicles v ON v.id::text = c.vehicle_id AND v.tenant_id::text = $1
           WHERE c.tenant_id = $1
             AND c.status NOT IN ('CLEARED', 'CANCELLED')
           ORDER BY c.call_received_at DESC
           LIMIT 50`,
          tenantId,
        ),
      )) ?? [];

    type IncPinRow = {
      id: string;
      incident_no: string | null;
      incident_type: string;
      severity: string | null;
      status: string | null;
      location: string | null;
      lat: number | null;
      lng: number | null;
      incident_date: Date | string;
      injuries_reported: boolean | null;
    };

    const incidents =
      (await bestEffortInTx(tx, 'cadSnapshot.incidents', () =>
        tx.$queryRawUnsafe<IncPinRow[]>(
          `SELECT id::text, incident_no, incident_type, severity, status,
                  location, lat::float8, lng::float8, incident_date, injuries_reported
             FROM operations.incidents
            WHERE tenant_id::text = $1
              AND status IN ('REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED')
            ORDER BY incident_date DESC
            LIMIT 50`,
          tenantId,
        ),
      )) ?? [];

    // Emergency facilities from shared spatial.places table
    const places =
      (await bestEffortInTx(tx, 'cadSnapshot.places', () =>
        tx.place.findMany({
          where: {
            tenantId,
            deletedAt: null,
            active: true,
            type: { in: ['HOSPITAL', 'AMBULANCE_STATION', 'OPERATIONAL_ZONE', 'GARAGE', 'DEPOT'] },
          },
          select: {
            id: true,
            name: true,
            code: true,
            type: true,
            shape: true,
            centerLat: true,
            centerLng: true,
            radiusM: true,
            address: true,
          },
          orderBy: [{ type: 'asc' }, { name: 'asc' }],
          take: 100,
        }),
      )) ?? [];

    return {
      units: units.map((u) => ({
        vehicleId: u.vehicle_id,
        plateNumber: u.plate_number ?? u.vehicle_id.slice(0, 8),
        makeModel: [u.make, u.model].filter(Boolean).join(' ') || 'Ambulance',
        status: u.availability_status ?? u.vehicle_status ?? 'OFFLINE',
        level: u.level ?? 'BLS',
        operationalStatus: u.operational_status ?? 'OFFLINE',
        paramedicCertified: Boolean(u.paramedic_certified),
        driverName: u.driver_name,
        zoneId: u.zone_id,
        lat: u.lat != null && Number.isFinite(u.lat) && u.lat !== 0 ? u.lat : null,
        lng: u.lng != null && Number.isFinite(u.lng) && u.lng !== 0 ? u.lng : null,
        speedKmh: u.speed_kmh ?? 0,
        recordedAt: u.recorded_at instanceof Date ? u.recorded_at.toISOString() : u.recorded_at,
      })),
      calls: calls.map((c) => ({
        id: c.id,
        callNo: c.call_no,
        status: c.status,
        priority: c.priority,
        pickupLocation: c.pickup_location,
        destination: c.destination,
        lat: c.pickup_lat != null && Number.isFinite(c.pickup_lat) ? c.pickup_lat : null,
        lng: c.pickup_lng != null && Number.isFinite(c.pickup_lng) ? c.pickup_lng : null,
        requiredLevel: c.required_level ?? 'BLS',
        chiefComplaint: c.chief_complaint,
        callReceivedAt: c.call_received_at instanceof Date ? c.call_received_at.toISOString() : c.call_received_at,
        vehiclePlate: c.vehicle_plate,
        etaMinutes: c.eta_minutes,
        etaProvider: c.eta_provider,
        assignedUnitsCount: c.assigned_units_count ?? 0,
      })),
      incidents: incidents.map((i) => ({
        id: i.id,
        incidentNo: i.incident_no ?? i.id.slice(0, 8),
        incidentType: i.incident_type,
        severity: i.severity ?? 'MEDIUM',
        status: i.status ?? 'OPEN',
        location: i.location,
        lat: i.lat != null && Number.isFinite(i.lat) ? i.lat : null,
        lng: i.lng != null && Number.isFinite(i.lng) ? i.lng : null,
        injuriesReported: Boolean(i.injuries_reported),
        incidentDate: i.incident_date instanceof Date ? i.incident_date.toISOString() : i.incident_date,
      })),
      places: places.map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code,
        type: p.type,
        shape: p.shape,
        lat: p.centerLat != null ? Number(p.centerLat) : null,
        lng: p.centerLng != null ? Number(p.centerLng) : null,
        radiusM: p.radiusM != null ? Number(p.radiusM) : null,
        address: p.address,
      })),
    };
  });

  // Optional live traffic-aware route preview (computed outside DB tx)
  let routePreview = null;
  if (
    fromLat != null && fromLng != null && toLat != null && toLng != null &&
    Number.isFinite(fromLat) && Number.isFinite(fromLng) &&
    Number.isFinite(toLat) && Number.isFinite(toLng)
  ) {
    routePreview = await computeEmergencyRoutePreview(
      { lat: fromLat, lng: fromLng },
      { lat: toLat, lng: toLng },
      { emergencyPriority: true },
    ).catch(() => null);
  }

  return NextResponse.json({ ...snapshot, routePreview });
}
