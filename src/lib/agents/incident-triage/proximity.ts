/**
 * Where an incident is, and which response unit is closest to it, for the
 * incident-triage agent.
 *
 * The agent used to measure every unit's distance from a fixed point in
 * central Dubai, so the "nearest unit" and its ETA ignored where the
 * incident actually was. The position is resolved in order from:
 *   1. the point captured when the incident was reported (device GPS or a
 *      map pin, operations.incidents.latitude / longitude), then
 *   2. the live GPS position of the vehicle the incident is about
 *      (vehicles.current_lat / current_lng), then
 *   3. the incident's free-text location, through the tenant's geocoder.
 * When neither yields a position, no nearest unit or ETA is reported rather
 * than a made-up one.
 */

export interface LatLng { lat: number; lng: number }

export type PositionSource = 'REPORTED_POINT' | 'VEHICLE_GPS' | 'GEOCODED_LOCATION';

export interface IncidentPosition extends LatLng { source: PositionSource }

export interface ResponseUnit {
  id: string;
  vehicle_code: string;
  current_lat: number | null;
  current_lng: number | null;
}

/** Average response speed used for straight-line ETA estimates. */
export const RESPONSE_SPEED_KMH = 40;

/** Geocoder answers below this confidence are treated as no answer. */
export const MIN_GEOCODE_CONFIDENCE = 0.5;

// Default coordinates seeded or written as placeholders elsewhere in the
// platform (city-centre Dubai, the Jebel Ali yard). A unit or vehicle "at"
// one of them has no real fix.
const PLACEHOLDER_POSITIONS: LatLng[] = [
  { lat: 25.2048, lng: 55.2708 },
  { lat: 25.0112, lng: 55.0612 },
  { lat: 25.0112, lng: 55.0617 },
];

export function isRealPosition(lat: unknown, lng: unknown): boolean {
  if (lat == null || lng == null) return false;
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return false;
  if (la === 0 && ln === 0) return false;
  return !PLACEHOLDER_POSITIONS.some(p => Math.abs(la - p.lat) < 0.0005 && Math.abs(ln - p.lng) < 0.0005);
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export type GeocodeFn = (address: string, tenantId: string) => Promise<{ latitude: number; longitude: number; confidence: number }>;

/**
 * Resolves the incident's position. `geocode` may throw (no provider, no
 * match, API error); that counts as "unknown", never as an agent failure.
 * `geocodeCache` avoids geocoding the same text twice in one run.
 */
export async function resolveIncidentPosition(
  inc: {
    incident_lat?: number | null; incident_lng?: number | null;
    vehicle_lat: number | null; vehicle_lng: number | null; location: string | null;
  },
  tenantId: string,
  geocode: GeocodeFn,
  geocodeCache: Map<string, LatLng | null> = new Map(),
): Promise<IncidentPosition | null> {
  if (isRealPosition(inc.incident_lat, inc.incident_lng)) {
    return { lat: Number(inc.incident_lat), lng: Number(inc.incident_lng), source: 'REPORTED_POINT' };
  }
  if (isRealPosition(inc.vehicle_lat, inc.vehicle_lng)) {
    return { lat: Number(inc.vehicle_lat), lng: Number(inc.vehicle_lng), source: 'VEHICLE_GPS' };
  }

  const text = inc.location?.trim();
  if (!text) return null;
  const key = text.toLowerCase();

  if (!geocodeCache.has(key)) {
    let found: LatLng | null = null;
    try {
      const g = await geocode(text, tenantId);
      if (g.confidence >= MIN_GEOCODE_CONFIDENCE && isRealPosition(g.latitude, g.longitude)) {
        found = { lat: g.latitude, lng: g.longitude };
      }
    } catch { /* unknown position */ }
    geocodeCache.set(key, found);
  }
  const hit = geocodeCache.get(key);
  return hit ? { ...hit, source: 'GEOCODED_LOCATION' } : null;
}

/** Closest unit with a real position, with a straight-line ETA in minutes. */
export function findNearestUnit(
  origin: LatLng | null,
  units: ResponseUnit[],
): { unit: ResponseUnit; distanceKm: number; etaMin: number } | null {
  if (!origin) return null;
  let best: { unit: ResponseUnit; distanceKm: number } | null = null;
  for (const unit of units) {
    if (!isRealPosition(unit.current_lat, unit.current_lng)) continue;
    const d = haversineKm(origin, { lat: Number(unit.current_lat), lng: Number(unit.current_lng) });
    if (!best || d < best.distanceKm) best = { unit, distanceKm: d };
  }
  if (!best) return null;
  return { ...best, etaMin: Math.max(1, Math.round((best.distanceKm / RESPONSE_SPEED_KMH) * 60)) };
}
