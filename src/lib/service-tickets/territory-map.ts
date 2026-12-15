/**
 * Pure helpers for plotting Field Service Management (FSM) Territories
 * on Google Maps — zero DB schema changes required (operates directly on
 * `centerLat`, `centerLng`, `radiusKm`, and `city` of `fsm_territories`).
 */

import type { GMapsGeocoderResult } from '@/lib/google-maps-loader';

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
