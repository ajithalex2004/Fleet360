/**
 * Incident coordinates (operations.incidents.latitude / longitude /
 * location_accuracy_m / location_source, migration
 * 20261222090000_incident_coordinates).
 *
 * Also the Emergency Calls pickup point (public.ambulance_calls
 * pickup_* columns). Migrations are applied to production by hand, so code
 * that reads or writes these columns first asks hasIncidentCoordinateColumns()
 * / hasAmbulancePickupCoordinateColumns(); until the columns exist, records
 * are created and read exactly as before.
 */

/** GPS: the device's location. MAP: a pin dropped on a map. GEOFENCE: a saved geofence or zone was picked. TYPED: latitude and longitude were typed in. */
export const LOCATION_SOURCES = ['GPS', 'MAP', 'GEOFENCE', 'TYPED'] as const;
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

interface ColumnSet { schema: string; table: string; columns: readonly string[] }

/** operations.incidents — migration 20261222090000_incident_coordinates. */
export const INCIDENT_COORDINATE_COLUMNS: ColumnSet = {
  schema: 'operations', table: 'incidents',
  columns: ['latitude', 'longitude', 'location_accuracy_m', 'location_source'],
};
/** public.ambulance_calls — migration 20261222090100_ambulance_call_pickup_coordinates. */
export const AMBULANCE_PICKUP_COORDINATE_COLUMNS: ColumnSet = {
  schema: 'public', table: 'ambulance_calls',
  columns: ['pickup_latitude', 'pickup_longitude', 'pickup_accuracy_m', 'pickup_location_source'],
};

const cache = new Map<string, { present: boolean; checkedAt: number }>();

/** True once every column of the set exists. Cached; errors count as missing. */
export async function hasColumns(db: RawQueryable, set: ColumnSet): Promise<boolean> {
  // Keyed by the column set, not just the table: several migrations add
  // different columns to operations.incidents, and one not having run must
  // not make the others look missing.
  const key = `${set.schema}.${set.table}:${[...set.columns].sort().join(',')}`;
  const hit = cache.get(key);
  if (hit?.present) return true;
  if (hit && Date.now() - hit.checkedAt < RECHECK_MISSING_MS) return false;
  let present = false;
  try {
    const rows = await db.$queryRawUnsafe<Array<{ n: bigint | number }>>(
      `SELECT COUNT(*) AS n FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 AND column_name = ANY($3::text[])`,
      set.schema, set.table, [...set.columns],
    );
    present = Number(rows[0]?.n ?? 0) === set.columns.length;
  } catch {
    present = false;
  }
  cache.set(key, { present, checkedAt: Date.now() });
  return present;
}

export function hasIncidentCoordinateColumns(db: RawQueryable): Promise<boolean> {
  return hasColumns(db, INCIDENT_COORDINATE_COLUMNS);
}

export function hasAmbulancePickupCoordinateColumns(db: RawQueryable): Promise<boolean> {
  return hasColumns(db, AMBULANCE_PICKUP_COORDINATE_COLUMNS);
}

/** ambulance_calls.incident_id — migration 20261229090000_ambulance_call_incident_link. */
export function hasAmbulanceIncidentColumn(db: RawQueryable): Promise<boolean> {
  return hasColumns(db, { schema: 'public', table: 'ambulance_calls', columns: ['incident_id'] });
}

export function _resetIncidentCoordinateColumnsCacheForTests(): void {
  cache.clear();
}
