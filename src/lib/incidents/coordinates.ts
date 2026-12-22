/**
 * Incident coordinates (operations.incidents.latitude / longitude /
 * location_accuracy_m / location_source, migration
 * 20261222090000_incident_coordinates).
 *
 * The migration is applied to production by hand, so code that reads or
 * writes these columns first asks hasIncidentCoordinateColumns(); until the
 * columns exist, incidents are created and read exactly as before.
 */

export const LOCATION_SOURCES = ['GPS', 'MAP'] as const;
export type LocationSource = typeof LOCATION_SOURCES[number];

export interface IncidentCoordinates {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: LocationSource;
}

export type CoordinatesResult =
  | { ok: true; value: IncidentCoordinates | null }
  | { ok: false; error: string };

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Reads { latitude, longitude, locationAccuracyM, locationSource } from a
 * request body. No coordinates at all is fine (typed location only); half a
 * pair, out-of-range values or an unknown source are rejected.
 */
export function parseIncidentCoordinates(body: Record<string, unknown>): CoordinatesResult {
  const lat = num(body.latitude);
  const lng = num(body.longitude);
  if (lat === null && lng === null) return { ok: true, value: null };
  if (lat === null || lng === null) return { ok: false, error: 'latitude and longitude must be given together' };
  if (Number.isNaN(lat) || lat < -90 || lat > 90) return { ok: false, error: 'latitude must be between -90 and 90' };
  if (Number.isNaN(lng) || lng < -180 || lng > 180) return { ok: false, error: 'longitude must be between -180 and 180' };
  if (lat === 0 && lng === 0) return { ok: false, error: 'latitude/longitude 0,0 is not a real location' };

  const source = typeof body.locationSource === 'string' ? body.locationSource.toUpperCase() : 'MAP';
  if (!(LOCATION_SOURCES as readonly string[]).includes(source)) {
    return { ok: false, error: `locationSource must be one of ${LOCATION_SOURCES.join(', ')}` };
  }

  const acc = num(body.locationAccuracyM);
  if (Number.isNaN(acc) || (acc !== null && acc < 0)) {
    return { ok: false, error: 'locationAccuracyM must be a positive number of metres' };
  }

  return {
    ok: true,
    value: {
      latitude: lat,
      longitude: lng,
      accuracyM: acc === null ? null : Math.round(acc * 10) / 10,
      source: source as LocationSource,
    },
  };
}

// ── Column presence ─────────────────────────────────────────────────────────

type RawQueryable = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };

/** A "missing" answer is re-checked after this long, so applying the migration takes effect without a redeploy. */
const RECHECK_MISSING_MS = 5 * 60 * 1000;
let present = false;
let checkedAt = 0;

export async function hasIncidentCoordinateColumns(db: RawQueryable): Promise<boolean> {
  if (present) return true;
  if (checkedAt && Date.now() - checkedAt < RECHECK_MISSING_MS) return false;
  try {
    const rows = await db.$queryRawUnsafe<Array<{ n: bigint | number }>>(
      `SELECT COUNT(*) AS n FROM information_schema.columns
        WHERE table_schema = 'operations' AND table_name = 'incidents'
          AND column_name IN ('latitude', 'longitude', 'location_accuracy_m', 'location_source')`,
    );
    present = Number(rows[0]?.n ?? 0) === 4;
  } catch {
    present = false;
  }
  checkedAt = Date.now();
  return present;
}

export function _resetIncidentCoordinateColumnsCacheForTests(): void {
  present = false;
  checkedAt = 0;
}
