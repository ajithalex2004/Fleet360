/**
 * Traffic-Aware Emergency Road-Network Routing & ETA Service (P1 CAD Parity)
 * --------------------------------------------------------------------------
 * Replaces straight-line Haversine / fixed 70 km/h with real road-network routing:
 *   1. Primary:  Google Routes API v2 `computeRouteMatrix` / `computeRoutes`
 *                (`routingPreference: 'TRAFFIC_AWARE'`) when GOOGLE_CLOUD_SA_KEY is configured,
 *                guarded by a strict timeout so emergency dispatch never stalls.
 *   2. Fallback: Fleet360 `RoutingIntelligenceService` (`TRAFFIC_DYNAMIC` 15m L1/L2 cache
 *                with GCC 1.3× urban road detour & lights-and-sirens speed profile).
 */
import { computeRouteMatrix, computeRoutes } from '@/lib/planning/fleet-routing/google-client';
import { decodePolyline } from '@/lib/planning/fleet-routing/polyline';
import {
  RoutingIntelligenceService,
  haversineKm as detourHaversineKm,
} from '@/lib/routing/intelligence-service';
import type { GeoPoint } from './types';

export interface RoadEtaEstimate {
  distanceKm: number;
  etaMinutes: number;
  provider: 'google_traffic' | 'routing_matrix_cache' | 'road_detour_fallback';
}

export interface RoadRoutePreview extends RoadEtaEstimate {
  polyline: Array<{ lat: number; lng: number }>;
}

const routingIntel = new RoutingIntelligenceService();

function parseGoogleDurationSeconds(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^(\d+(?:\.\d+)?)s$/i.exec(raw.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Compute traffic-aware emergency ETA multiplier:
 * EMERGENCY / P1 lights-and-sirens travel ~15% faster than civilian traffic,
 * capped at a realistic minimum of 1 minute.
 */
export function applyEmergencySpeedFactor(
  civilianMinutes: number,
  isEmergencyLightsAndSirens: boolean,
): number {
  const adjusted = isEmergencyLightsAndSirens ? civilianMinutes * 0.85 : civilianMinutes;
  return Math.max(1, Math.round(adjusted));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`routing_timeout_${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Batch-compute road-network distances & traffic-aware ETAs from N ambulance
 * unit origins to 1 emergency scene destination.
 */
export async function computeEmergencyRoadEtaMatrix(
  origins: GeoPoint[],
  destination: GeoPoint,
  opts: {
    emergencyPriority?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<RoadEtaEstimate[]> {
  if (origins.length === 0) return [];
  const isEmergency = opts.emergencyPriority ?? true;
  const timeoutMs = opts.timeoutMs ?? 2_500;

  // ── 1. Primary: Google Routes API v2 TRAFFIC_AWARE matrix ───────────────
  if (process.env.GOOGLE_CLOUD_SA_KEY) {
    try {
      const elements = await withTimeout(
        computeRouteMatrix({
          origins: origins.map((o) => ({
            waypoint: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
          })),
          destinations: [
            { waypoint: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } } },
          ],
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
        }),
        timeoutMs,
      );

      const byOrigin = new Map<number, RoadEtaEstimate>();
      for (const el of elements) {
        if (el.destinationIndex !== 0) continue;
        const distM = el.distanceMeters;
        const durSec = parseGoogleDurationSeconds(el.duration);
        if (distM != null && durSec != null) {
          byOrigin.set(el.originIndex, {
            distanceKm: Number((distM / 1000).toFixed(2)),
            etaMinutes: applyEmergencySpeedFactor(durSec / 60, isEmergency),
            provider: 'google_traffic',
          });
        }
      }

      if (byOrigin.size > 0) {
        return origins.map((o, idx) => {
          const hit = byOrigin.get(idx);
          if (hit) return hit;
          const fallbackKm = detourHaversineKm(o.lat, o.lng, destination.lat, destination.lng, 1.3);
          const speedKmh = isEmergency ? 58 : 45;
          return {
            distanceKm: fallbackKm,
            etaMinutes: Math.max(1, Math.round((fallbackKm / speedKmh) * 60)),
            provider: 'road_detour_fallback',
          };
        });
      }
    } catch {
      // Fall through seamlessly to cached RoutingIntelligenceService
    }
  }

  // ── 2. Secondary: Fleet360 RoutingIntelligenceService (L1/L2 traffic cache) ─
  try {
    const speedKmh = isEmergency ? 58 : 45;
    const matrix = await withTimeout(
      routingIntel.getMatrix(
        origins.map((o) => ({ latitude: o.lat, longitude: o.lng })),
        [{ latitude: destination.lat, longitude: destination.lng }],
        { tier: 'TRAFFIC_DYNAMIC', avgSpeedKmh: speedKmh, detourFactor: 1.3 },
      ),
      timeoutMs,
    );
    return origins.map((_, idx) => ({
      distanceKm: Number((matrix.distances[idx]?.[0] ?? 0).toFixed(2)),
      etaMinutes: Math.max(1, Math.round(matrix.durations[idx]?.[0] ?? 1)),
      provider: matrix.cacheHits > 0 ? 'routing_matrix_cache' : 'road_detour_fallback',
    }));
  } catch {
    // ── 3. Deterministic GCC road-detour (1.3×) fallback ──────────────────
    const speedKmh = isEmergency ? 58 : 45;
    return origins.map((o) => {
      const distKm = detourHaversineKm(o.lat, o.lng, destination.lat, destination.lng, 1.3);
      return {
        distanceKm: distKm,
        etaMinutes: Math.max(1, Math.round((distKm / speedKmh) * 60)),
        provider: 'road_detour_fallback',
      };
    });
  }
}

/**
 * Compute a single road-network route preview with encoded polyline decoded
 * for Live CAD Map visualization (Ambulance -> Scene or Scene -> Hospital).
 */
export async function computeEmergencyRoutePreview(
  origin: GeoPoint,
  destination: GeoPoint,
  opts: { emergencyPriority?: boolean; timeoutMs?: number } = {},
): Promise<RoadRoutePreview> {
  const isEmergency = opts.emergencyPriority ?? true;
  const timeoutMs = opts.timeoutMs ?? 3_000;

  if (process.env.GOOGLE_CLOUD_SA_KEY) {
    try {
      const res = await withTimeout(
        computeRoutes({
          origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
          destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
        }),
        timeoutMs,
      );
      const route = res.routes?.[0];
      if (route) {
        const durSec = parseGoogleDurationSeconds(route.duration) ?? 60;
        const distKm = Number(((route.distanceMeters ?? 0) / 1000).toFixed(2));
        const pts = route.polyline?.encodedPolyline
          ? decodePolyline(route.polyline.encodedPolyline)
          : [origin, destination];
        return {
          distanceKm: distKm,
          etaMinutes: applyEmergencySpeedFactor(durSec / 60, isEmergency),
          provider: 'google_traffic',
          polyline: pts,
        };
      }
    } catch {
      /* fallback below */
    }
  }

  const [est] = await computeEmergencyRoadEtaMatrix([origin], destination, {
    emergencyPriority: isEmergency,
    timeoutMs,
  });
  return {
    ...(est ?? { distanceKm: 0, etaMinutes: 1, provider: 'road_detour_fallback' as const }),
    polyline: [origin, destination],
  };
}
