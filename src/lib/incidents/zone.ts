/**
 * Which of the tenant's Operational Zones an incident point falls in, for
 * the inside / outside-zone response KPI (IMS guide 6.6). Zones are
 * spatial.places rows of type OPERATIONAL_ZONE (circle or polygon).
 */
import { hasColumns } from '@/lib/incidents/coordinates';
import { parsePolygonJson, pathTouchesZone, type ZoneShape } from '@/lib/planning/zone';

type Tx = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };

export interface ZoneRow {
  id: string; shape: string; center_lat: number | null; center_lng: number | null;
  radius_m: number | null; polygon: unknown;
}

export const INCIDENT_ZONE_COLUMNS = {
  schema: 'operations', table: 'incidents', columns: ['in_zone', 'zone_place_id'],
} as const;

function shapeOf(z: ZoneRow): ZoneShape | null {
  if (z.shape === 'CIRCLE' && z.center_lat != null && z.center_lng != null && z.radius_m != null) {
    return { shape: 'CIRCLE', centerLat: Number(z.center_lat), centerLng: Number(z.center_lng), radiusM: Number(z.radius_m) };
  }
  if (z.shape === 'POLYGON') {
    let raw = z.polygon;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return null; } }
    // GeoJSON Polygon geometry: { coordinates: [[ [lng, lat], ... ]] }
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { coordinates?: unknown }).coordinates)) {
      raw = ((raw as { coordinates: unknown[] }).coordinates)[0];
    }
    const polygon = parsePolygonJson(raw);
    return polygon ? { shape: 'POLYGON', polygon } : null;
  }
  return null;
}

/** The first zone containing the point, or null. Pure. */
export function zoneContaining(point: { lat: number; lng: number }, zones: readonly ZoneRow[]): string | null {
  for (const z of zones) {
    const shape = shapeOf(z);
    if (shape && pathTouchesZone([point], shape)) return z.id;
  }
  return null;
}

/** Loads the tenant's active operational zones and tests the point. */
export async function findIncidentZone(tx: Tx, tenantId: string, point: { lat: number; lng: number }): Promise<{ inZone: boolean; placeId: string | null }> {
  const zones = await tx.$queryRawUnsafe<ZoneRow[]>(
    `SELECT id::text AS id, shape, center_lat, center_lng, radius_m, polygon
       FROM spatial.places
      WHERE tenant_id::text = $1 AND type = 'OPERATIONAL_ZONE' AND active = TRUE AND deleted_at IS NULL
      ORDER BY name, id`,
    tenantId,
  );
  const placeId = zoneContaining(point, zones);
  return { inZone: placeId !== null, placeId };
}

/** What the operator chose for the zone: worked out from the point, outside every zone, or a named one. */
export const ZONE_AUTO = 'AUTO';
export const ZONE_OUTSIDE = 'OUTSIDE';

/**
 * The zone to store for a request's `zone` (ZONE_AUTO, ZONE_OUTSIDE or an
 * Operational Zone's id; nothing means AUTO). AUTO without a point is "not
 * known": both null. `null` when the id is not one of the tenant's active zones.
 */
export async function resolveIncidentZone(
  tx: Tx, tenantId: string, choice: unknown, point: { latitude: number; longitude: number } | null,
): Promise<{ inZone: boolean | null; placeId: string | null } | null> {
  const c = typeof choice === 'string' && choice.trim() ? choice.trim() : ZONE_AUTO;
  if (c === ZONE_OUTSIDE) return { inZone: false, placeId: null };
  if (c === ZONE_AUTO) {
    return point ? findIncidentZone(tx, tenantId, { lat: point.latitude, lng: point.longitude }) : { inZone: null, placeId: null };
  }
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id::text AS id FROM spatial.places
      WHERE tenant_id::text = $1 AND id::text = $2 AND type = 'OPERATIONAL_ZONE' AND active = TRUE AND deleted_at IS NULL`,
    tenantId, c,
  );
  return rows.length ? { inZone: true, placeId: rows[0].id } : null;
}

export async function incidentZoneColumnsExist(tx: Tx): Promise<boolean> {
  return hasColumns(tx, INCIDENT_ZONE_COLUMNS);
}
