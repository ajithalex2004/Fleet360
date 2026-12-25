/**
 * Data for the Incidents map (IMS guide: free-vehicles map, live and
 * history tracking, picking a geofence when creating an incident).
 *
 * Positions come from the same places Telematics reads: the newest
 * fleet.bus_gps_pings row for the vehicle, else vehicles.current_lat /
 * current_lng. Only response vehicles (vehicle usage RESPONSE) are shown,
 * and only they can have their track read through Incidents, so an
 * Incidents operator does not need the Telematics permission.
 */
import { hasColumns, hasIncidentCoordinateColumns } from '@/lib/incidents/coordinates';
import { ACTIVE_STATUS_VALUES, RESPONSE_VEHICLE_USAGE, normalizeIncidentStatus } from '@/lib/incidents/dispatch-lifecycle';
import { isVehicleFree, listResponseVehicles } from '@/lib/incidents/dispatch-db';
import { haversineMeters } from '@/lib/planning/zone';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  // listResponseVehicles shares the dispatch helpers' transaction type.
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

/** A vehicle that has not reported for this long is shown as not communicating. */
export const ONLINE_WINDOW_S = 10 * 60;
/** Longest track window one request may read, and the most pings returned. */
export const MAX_TRACK_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
export const MAX_TRACK_PINGS = 2000;

const VEHICLE_POSITION_COLUMNS = { schema: 'public', table: 'vehicles', columns: ['current_lat', 'current_lng'] } as const;

export interface LatLng { lat: number; lng: number }

export function isRealPoint(lat: unknown, lng: unknown): boolean {
  const a = Number(lat), b = Number(lng);
  return lat != null && lng != null && Number.isFinite(a) && Number.isFinite(b)
    && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
}

// ── Places (geofences and zones) ─────────────────────────────────────────

export interface PlaceRow {
  id: string; name: string; type: string; shape: string; address: string | null;
  center_lat: number | null; center_lng: number | null; radius_m: number | null; polygon: unknown;
}

export interface MapPlace {
  id: string; name: string; type: string; shape: 'POINT' | 'CIRCLE' | 'POLYGON';
  address: string | null; center: LatLng; radiusM: number | null; polygon: LatLng[] | null;
}

/** Polygon vertices from either [{lat,lng}] or a GeoJSON Polygon geometry. */
export function polygonPoints(raw: unknown): LatLng[] | null {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { coordinates?: unknown }).coordinates)) {
    const ring = (v as { coordinates: unknown[] }).coordinates[0];
    if (!Array.isArray(ring)) return null;
    v = ring.map((c) => (Array.isArray(c) ? { lat: c[1], lng: c[0] } : null));
  }
  if (!Array.isArray(v)) return null;
  const pts: LatLng[] = [];
  for (const p of v) {
    const o = p as { lat?: unknown; lng?: unknown } | null;
    if (!o || !isRealPoint(o.lat, o.lng)) return null;
    pts.push({ lat: Number(o.lat), lng: Number(o.lng) });
  }
  return pts.length >= 3 ? pts : null;
}

/** A place ready to draw, with the point an incident at it should use; null when it has no usable geometry. */
export function toMapPlace(r: PlaceRow): MapPlace | null {
  const shape = (r.shape ?? '').toUpperCase();
  if (shape === 'POLYGON') {
    const polygon = polygonPoints(r.polygon);
    if (!polygon) return null;
    // Vertex average: inside for the convex shapes geofences usually are.
    const center = {
      lat: polygon.reduce((s, p) => s + p.lat, 0) / polygon.length,
      lng: polygon.reduce((s, p) => s + p.lng, 0) / polygon.length,
    };
    return { id: r.id, name: r.name, type: r.type, shape: 'POLYGON', address: r.address, center, radiusM: null, polygon };
  }
  if ((shape === 'CIRCLE' || shape === 'POINT') && isRealPoint(r.center_lat, r.center_lng)) {
    const radius = shape === 'CIRCLE' && r.radius_m != null && Number(r.radius_m) > 0 ? Number(r.radius_m) : null;
    return {
      id: r.id, name: r.name, type: r.type, shape: radius ? 'CIRCLE' : 'POINT', address: r.address,
      center: { lat: Number(r.center_lat), lng: Number(r.center_lng) }, radiusM: radius, polygon: null,
    };
  }
  return null;
}

export async function listMapPlaces(tx: Tx, tenantId: string): Promise<MapPlace[]> {
  const rows = await tx.$queryRawUnsafe<PlaceRow[]>(
    `SELECT id::text AS id, name, type, shape, address, center_lat, center_lng, radius_m, polygon
       FROM spatial.places
      WHERE tenant_id::text = $1 AND active = TRUE AND deleted_at IS NULL
      ORDER BY name
      LIMIT 1000`,
    tenantId,
  );
  return rows.map(toMapPlace).filter((p): p is MapPlace => p !== null);
}

// ── Vehicles ─────────────────────────────────────────────────────────────

export type VehicleMapState = 'FREE' | 'BUSY' | 'UNAVAILABLE';

export interface MapVehicle {
  id: string; plate: string | null; code: string | null; vehicleType: string | null;
  driverName: string | null; status: string | null;
  state: VehicleMapState; busyIncidentId: string | null; busyIncidentNo: string | null; busyStatus: string | null;
  position: LatLng | null; speedKmh: number | null; headingDeg: number | null;
  lastSeenAt: string | null; online: boolean;
}

interface PositionRow {
  vehicle_id: string;
  ping_lat: number | null; ping_lng: number | null; speed_kmh: number | null; heading_deg: number | null; occurred_at: Date | null;
  current_lat?: number | null; current_lng?: number | null; updated_at?: Date | null;
}

/** Newest real point for a vehicle: its last GPS ping, else the vehicle's stored position. Pure. */
export function pickPosition(row: PositionRow | undefined, now: number): Pick<MapVehicle, 'position' | 'speedKmh' | 'headingDeg' | 'lastSeenAt' | 'online'> {
  if (row && isRealPoint(row.ping_lat, row.ping_lng) && row.occurred_at) {
    const at = new Date(row.occurred_at);
    return {
      position: { lat: Number(row.ping_lat), lng: Number(row.ping_lng) },
      speedKmh: row.speed_kmh != null ? Number(row.speed_kmh) : null,
      headingDeg: row.heading_deg != null ? Number(row.heading_deg) : null,
      lastSeenAt: at.toISOString(),
      online: now - at.getTime() <= ONLINE_WINDOW_S * 1000,
    };
  }
  if (row && isRealPoint(row.current_lat, row.current_lng)) {
    const at = row.updated_at ? new Date(row.updated_at) : null;
    return {
      position: { lat: Number(row.current_lat), lng: Number(row.current_lng) },
      speedKmh: null, headingDeg: null,
      lastSeenAt: at ? at.toISOString() : null,
      // vehicles.updated_at moves for any edit, so it can't prove the unit is reporting.
      online: false,
    };
  }
  return { position: null, speedKmh: null, headingDeg: null, lastSeenAt: null, online: false };
}

export type VehiclePosition = ReturnType<typeof pickPosition>;

/** The last known position of each vehicle, by vehicle id. */
export async function readVehiclePositions(tx: Tx, tenantId: string, vehicleIds: readonly string[], now = Date.now()): Promise<Map<string, VehiclePosition>> {
  if (vehicleIds.length === 0) return new Map();
  const withStored = await hasColumns(tx, VEHICLE_POSITION_COLUMNS);
  const rows = await tx.$queryRawUnsafe<PositionRow[]>(
    `SELECT v.id::text AS vehicle_id,
            p.latitude AS ping_lat, p.longitude AS ping_lng, p.speed_kmh, p.heading_deg, p.occurred_at
            ${withStored ? ', v.current_lat, v.current_lng, v.updated_at' : ''}
       FROM vehicles v
       LEFT JOIN LATERAL (
         SELECT g.latitude, g.longitude, g.speed_kmh, g.heading_deg, g.occurred_at
           FROM fleet.bus_gps_pings g
          WHERE g.vehicle_id = v.id::text AND g.tenant_id = $1
          ORDER BY g.occurred_at DESC
          LIMIT 1
       ) p ON TRUE
      WHERE v.tenant_id::text = $1 AND v.id::text = ANY($2::text[])`,
    tenantId, [...vehicleIds],
  );
  return new Map(rows.map((r) => [r.vehicle_id, pickPosition(r, now)]));
}

export async function listMapVehicles(tx: Tx, tenantId: string, now = Date.now()): Promise<MapVehicle[]> {
  const vehicles = await listResponseVehicles(tx, tenantId);
  const positions = await readVehiclePositions(tx, tenantId, vehicles.map((v) => v.id), now);
  return vehicles.map((v) => ({
    id: v.id, plate: v.plate_number, code: v.vehicle_code, vehicleType: v.vehicle_type,
    driverName: v.driver_name, status: v.status,
    state: isVehicleFree(v) ? 'FREE' : v.busy_incident_id ? 'BUSY' : 'UNAVAILABLE',
    busyIncidentId: v.busy_incident_id, busyIncidentNo: v.busy_incident_no, busyStatus: v.busy_status,
    ...(positions.get(v.id) ?? pickPosition(undefined, now)),
  }));
}

// ── Incidents ────────────────────────────────────────────────────────────

export interface MapIncident {
  id: string; incidentNo: string | null; type: string | null; severity: string | null;
  status: string; location: string | null; position: LatLng; createdAt: string | null;
}

/** Open incidents that have a point. Empty until the coordinate migration has run. */
export async function listMapIncidents(tx: Tx, tenantId: string): Promise<MapIncident[]> {
  if (!(await hasIncidentCoordinateColumns(tx))) return [];
  const rows = await tx.$queryRawUnsafe<Array<{
    id: string; incident_no: string | null; incident_type: string | null; severity: string | null;
    status: string | null; location: string | null; latitude: number; longitude: number; created_at: Date | null;
  }>>(
    `SELECT id::text AS id, incident_no, incident_type, severity, status, location, latitude, longitude, created_at
       FROM operations.incidents
      WHERE tenant_id::text = $1 AND status = ANY($2::text[])
        AND latitude IS NOT NULL AND longitude IS NOT NULL
      ORDER BY created_at DESC NULLS LAST
      LIMIT 500`,
    tenantId, [...ACTIVE_STATUS_VALUES],
  );
  return rows.filter((r) => isRealPoint(r.latitude, r.longitude)).map((r) => ({
    id: r.id, incidentNo: r.incident_no, type: r.incident_type, severity: r.severity,
    status: normalizeIncidentStatus(r.status), location: r.location,
    position: { lat: Number(r.latitude), lng: Number(r.longitude) },
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
  }));
}

// ── Track history ────────────────────────────────────────────────────────

export interface TrackPing {
  id: string; lat: number; lng: number; speedKmh: number; headingDeg: number; accuracyM: number;
  occurredAt: string; source: string;
}

/** Reads from / to (ISO); defaults to the last 24 hours, rejects reversed or over-long windows. Pure. */
export function parseTrackWindow(from: string | null, to: string | null, now = Date.now()):
  { ok: true; from: Date; to: Date } | { ok: false; error: string } {
  const end = to ? new Date(to) : new Date(now);
  if (Number.isNaN(end.getTime())) return { ok: false, error: 'to must be a date and time' };
  const start = from ? new Date(from) : new Date(end.getTime() - 24 * 60 * 60 * 1000);
  if (Number.isNaN(start.getTime())) return { ok: false, error: 'from must be a date and time' };
  if (start > end) return { ok: false, error: 'from must be before to' };
  if (end.getTime() - start.getTime() > MAX_TRACK_WINDOW_MS) return { ok: false, error: 'The window can be at most 31 days' };
  return { ok: true, from: start, to: end };
}

function haversineKm(a: LatLng, b: LatLng): number {
  return haversineMeters(a.lat, a.lng, b.lat, b.lng) / 1000;
}

/** Same figures as the Telematics history: distance skips GPS jitter (<5 m) and jumps (>50 km). Pure. */
export function trackStats(pings: readonly TrackPing[]) {
  let max = 0, sum = 0, km = 0;
  pings.forEach((p, i) => {
    max = Math.max(max, p.speedKmh);
    sum += p.speedKmh;
    if (i > 0) {
      const d = haversineKm(pings[i - 1], p);
      if (d > 0.005 && d < 50) km += d;
    }
  });
  return {
    totalPings: pings.length,
    maxSpeedKmh: Math.round(max * 10) / 10,
    avgSpeedKmh: pings.length ? Math.round((sum / pings.length) * 10) / 10 : 0,
    totalDistanceKm: Math.round(km * 100) / 100,
    firstPingAt: pings[0]?.occurredAt ?? null,
    lastPingAt: pings[pings.length - 1]?.occurredAt ?? null,
  };
}

export interface TrackVehicle {
  id: string; vehicle_code: string | null; plate_number: string | null; make: string | null; model: string | null;
  assigned_driver_id: string | null; driver_name: string | null; driver_phone: string | null;
}

/** The response vehicle, or null when the id is not one of the tenant's response vehicles. */
export async function findTrackVehicle(tx: Tx, tenantId: string, vehicleId: string): Promise<TrackVehicle | null> {
  const rows = await tx.$queryRawUnsafe<TrackVehicle[]>(
    `SELECT v.id::text AS id, v.vehicle_code, v.plate_number, v.make, v.model,
            v.assigned_driver_id::text AS assigned_driver_id,
            NULLIF(TRIM(CONCAT(dr.first_name, ' ', dr.last_name)), '') AS driver_name,
            dr.contact_number AS driver_phone
       FROM vehicles v
       LEFT JOIN drivers dr ON dr.id::text = v.assigned_driver_id::text
      WHERE v.tenant_id::text = $1 AND v.id::text = $2 AND v.deleted_at IS NULL AND v.vehicle_usage = $3
      LIMIT 1`,
    tenantId, vehicleId, RESPONSE_VEHICLE_USAGE,
  );
  return rows[0] ?? null;
}

export async function readTrack(tx: Tx, tenantId: string, vehicleId: string, from: Date, to: Date): Promise<TrackPing[]> {
  const rows = await tx.$queryRawUnsafe<Array<{
    id: string; latitude: number; longitude: number; speed_kmh: number | null; heading_deg: number | null;
    accuracy_m: number | null; occurred_at: Date; source: string | null;
  }>>(
    `SELECT id::text AS id, latitude, longitude, speed_kmh, heading_deg, accuracy_m, occurred_at, source
       FROM fleet.bus_gps_pings
      WHERE tenant_id = $1 AND vehicle_id = $2 AND occurred_at >= $3 AND occurred_at <= $4
      ORDER BY occurred_at ASC
      LIMIT ${MAX_TRACK_PINGS}`,
    tenantId, vehicleId, from, to,
  );
  return rows.filter((r) => isRealPoint(r.latitude, r.longitude)).map((r) => ({
    id: r.id, lat: Number(r.latitude), lng: Number(r.longitude),
    speedKmh: Number(r.speed_kmh ?? 0), headingDeg: Number(r.heading_deg ?? 0), accuracyM: Number(r.accuracy_m ?? 0),
    occurredAt: new Date(r.occurred_at).toISOString(), source: r.source ?? 'UNKNOWN',
  }));
}

/** The window a dispatch covers: sent until it ended, or until now while it is still open. */
export function dispatchWindow(d: {
  dispatched_at: Date | string | null; completed_at?: Date | string | null; cancelled_at?: Date | string | null;
  rejected_at?: Date | string | null; reassigned_at?: Date | string | null;
}, now = Date.now()): { from: Date; to: Date } | null {
  if (!d.dispatched_at) return null;
  const from = new Date(d.dispatched_at);
  const ends = [d.completed_at, d.cancelled_at, d.rejected_at, d.reassigned_at]
    .filter((x): x is Date | string => x != null).map((x) => new Date(x).getTime());
  const to = new Date(ends.length ? Math.max(...ends) : now);
  return { from, to };
}
