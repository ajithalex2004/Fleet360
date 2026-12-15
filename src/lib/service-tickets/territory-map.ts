/**
 * Pure helpers for plotting Field Service Management (FSM) Territories
 * on Google Maps — zero DB schema changes required (operates directly on
 * `centerLat`, `centerLng`, `radiusKm`, and `city` of `fsm_territories`).
 */

import type { GMapsGeocoderResult } from '@/lib/google-maps-loader';
import type { ZoneLatLng } from '@/lib/service-tickets/workforce';

export const DEFAULT_UAE_CENTER = { lat: 25.2048, lng: 55.2708 } as const; // Dubai
export const DEFAULT_TERRITORY_RADIUS_KM = 15;
export const MIN_TERRITORY_RADIUS_KM = 0.5;
export const MAX_TERRITORY_RADIUS_KM = 250;

export const RADIUS_PRESET_KM = [5, 10, 15, 25, 50] as const;

export const TERRITORY_PALETTE = [
  '#7c3aed', // violet
  '#2563eb', // blue
  '#0d9488', // teal
  '#059669', // emerald
  '#d97706', // amber
  '#db2777', // pink
  '#4f46e5', // indigo
  '#0284c7', // sky
] as const;

/** Pick a deterministic color from the palette for a territory index. */
export function territoryColorAt(index: number): string {
  const safe = Math.abs(Math.floor(index)) % TERRITORY_PALETTE.length;
  return TERRITORY_PALETTE[safe];
}

/** Round a geographic coordinate to 5 decimal places (~1.1 m precision). */
export function roundCoord(value: number): number {
  return Math.round(value * 100000) / 100000;
}

/** Clamp a territory radius in kilometers to [0.5, 250] rounded to 1 decimal. */
export function clampTerritoryRadiusKm(km: number): number {
  if (!Number.isFinite(km) || km <= 0) return DEFAULT_TERRITORY_RADIUS_KM;
  const clamped = Math.min(MAX_TERRITORY_RADIUS_KM, Math.max(MIN_TERRITORY_RADIUS_KM, km));
  return Math.round(clamped * 10) / 10;
}

/** Convert Google Maps Circle radius (meters) into clamped km. */
export function metersToTerritoryKm(meters: number): number {
  if (!Number.isFinite(meters) || meters <= 0) return DEFAULT_TERRITORY_RADIUS_KM;
  return clampTerritoryRadiusKm(meters / 1000);
}

/** Convert km input into Google Maps Circle radius (meters). */
export function territoryKmToMeters(km: number): number {
  return Math.round(clampTerritoryRadiusKm(km) * 1000);
}

/** Compute an appropriate initial zoom level for a territory radius (km). */
export function zoomForRadiusKm(km: number): number {
  const safe = clampTerritoryRadiusKm(km);
  if (safe <= 2) return 14;
  if (safe <= 6) return 12;
  if (safe <= 15) return 11;
  if (safe <= 35) return 10;
  if (safe <= 80) return 9;
  return 8;
}

/**
 * Extract the best City / Emirate name from Google Geocoder results
 * (handles UAE administrative components cleanly: locality -> Emirate -> sublocality).
 */
export function extractCityFromGeocode(results: GMapsGeocoderResult[] | null | undefined): string | null {
  if (!Array.isArray(results) || results.length === 0) return null;

  const preferredTypes = [
    'locality',
    'administrative_area_level_1',
    'postal_town',
    'administrative_area_level_2',
    'sublocality_level_1',
    'sublocality',
  ];

  for (const targetType of preferredTypes) {
    for (const res of results) {
      const comps = res.address_components;
      if (!Array.isArray(comps)) continue;
      const match = comps.find((c) => Array.isArray(c.types) && c.types.includes(targetType) && c.long_name);
      if (match?.long_name) {
        return match.long_name.trim();
      }
    }
  }
  return null;
}

/**
 * Extract a concise neighborhood / district / area name suitable as a
 * suggested Territory Name when the operator hasn't typed one yet.
 */
export function extractAreaNameFromGeocode(results: GMapsGeocoderResult[] | null | undefined): string | null {
  if (!Array.isArray(results) || results.length === 0) return null;

  const areaTypes = [
    'neighborhood',
    'sublocality_level_1',
    'sublocality',
    'locality',
    'administrative_area_level_2',
    'administrative_area_level_1',
  ];

  for (const targetType of areaTypes) {
    for (const res of results) {
      const comps = res.address_components;
      if (!Array.isArray(comps)) continue;
      const match = comps.find((c) => Array.isArray(c.types) && c.types.includes(targetType) && c.long_name);
      if (match?.long_name) {
        const cleaned = match.long_name.trim();
        if (cleaned && !/^\d+$/.test(cleaned)) return cleaned;
      }
    }
  }

  const formatted = results[0]?.formatted_address;
  if (formatted) {
    const first = formatted.split(',')[0]?.trim();
    if (first && !/^\d+$/.test(first)) return first;
  }
  return null;
}

// ── Polygon Zone Helpers (GeoJSON <-> Google Maps LatLng[]) ──────────────────

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

/**
 * Sanitize and convert an open array of `{ lat, lng }` vertices into a
 * closed RFC 7946 GeoJSON Polygon (`[lng, lat]`) stored in `polygon_geojson`.
 */
export function toGeoJsonPolygon(points: readonly ZoneLatLng[] | null | undefined): GeoJsonPolygon | null {
  if (!Array.isArray(points)) return null;
  const cleaned: ZoneLatLng[] = [];
  for (const pt of points) {
    if (!pt || typeof pt.lat !== 'number' || typeof pt.lng !== 'number') continue;
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;
    if (Math.abs(pt.lat) > 90 || Math.abs(pt.lng) > 180) continue;
    cleaned.push({ lat: roundCoord(pt.lat), lng: roundCoord(pt.lng) });
  }
  if (cleaned.length < 3) return null;

  const ring = cleaned.map((p) => [p.lng, p.lat]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

/**
 * Parse a `polygon_geojson` value (GeoJSON Polygon or raw `{ lat, lng }[]`)
 * into a clean open list of `{ lat, lng }` vertices for Google Maps Polygon.
 */
export function fromGeoJsonPolygon(raw: unknown): ZoneLatLng[] | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }

  let points: ZoneLatLng[] = [];
  if (Array.isArray(obj)) {
    points = obj
      .filter((p): p is { lat: number; lng: number } => Boolean(p && typeof p.lat === 'number' && typeof p.lng === 'number'))
      .map((p) => ({ lat: roundCoord(p.lat), lng: roundCoord(p.lng) }));
  } else if (
    obj &&
    typeof obj === 'object' &&
    (obj as { type?: unknown }).type === 'Polygon' &&
    Array.isArray((obj as { coordinates?: unknown }).coordinates)
  ) {
    const ring = (obj as { coordinates: unknown[] }).coordinates[0];
    if (Array.isArray(ring)) {
      for (const pair of ring) {
        if (Array.isArray(pair) && pair.length >= 2) {
          const lng = Number(pair[0]);
          const lat = Number(pair[1]);
          if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            points.push({ lat: roundCoord(lat), lng: roundCoord(lng) });
          }
        }
      }
    }
  }

  // Strip duplicate GeoJSON closing vertex so Google Maps Polygon receives open vertices
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.abs(first.lat - last.lat) < 1e-6 && Math.abs(first.lng - last.lng) < 1e-6) {
      points.pop();
    }
  }

  return points.length >= 3 ? points : null;
}

/** Compute arithmetic centroid of polygon vertices (rounded to 5 decimals). */
export function computePolygonCentroid(points: readonly ZoneLatLng[] | null | undefined): ZoneLatLng | null {
  if (!Array.isArray(points) || points.length === 0) return null;
  let latSum = 0;
  let lngSum = 0;
  let count = 0;
  for (const pt of points) {
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;
    latSum += pt.lat;
    lngSum += pt.lng;
    count++;
  }
  if (count === 0) return null;
  return { lat: roundCoord(latSum / count), lng: roundCoord(lngSum / count) };
}

/**
 * Compute approximate geodesic area of a polygon in square kilometers (km²)
 * using local equirectangular projection + Shoelace formula (accurate within ~0.2%
 * at city/emirate scale).
 */
export function computePolygonAreaKm2(points: readonly ZoneLatLng[] | null | undefined): number {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const centroid = computePolygonCentroid(points);
  if (!centroid) return 0;

  const kmPerDegLat = 110.574;
  const kmPerDegLng = 111.32 * Math.cos((centroid.lat * Math.PI) / 180);

  let area2 = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const x1 = (a.lng - centroid.lng) * kmPerDegLng;
    const y1 = (a.lat - centroid.lat) * kmPerDegLat;
    const x2 = (b.lng - centroid.lng) * kmPerDegLng;
    const y2 = (b.lat - centroid.lat) * kmPerDegLat;
    area2 += x1 * y2 - x2 * y1;
  }
  const area = Math.abs(area2) / 2;
  return Math.round(area * 100) / 100;
}
