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
      WHERE tenant_id::text = $1 AND type = 'OPERATIONAL_ZONE' AND active = TRUE AND deleted_at IS NULL`,
    tenantId,
  );
  const placeId = zoneContaining(point, zones);
  return { inZone: placeId !== null, placeId };
}

export async function incidentZoneColumnsExist(tx: Tx): Promise<boolean> {
  return hasColumns(tx, INCIDENT_ZONE_COLUMNS);
}
