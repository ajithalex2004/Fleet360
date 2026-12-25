/**
 * Driver app SOS: find the best location quickly, then send the SOS.
 * Used by src/components/driver/DriverSosButton.tsx.
 *
 * The SOS always goes out. Location is a bonus: we wait a few seconds for it
 * at most, and send without it when it is denied, slow or unknown.
 */

export type SosEmergencyType = 'GENERAL_EMERGENCY' | 'MEDICAL_EMERGENCY';

export interface SosFix {
  lat: number;
  lng: number;
  speedKmh?: number | null;
  updatedAt: number;
}

/** Outcome of one attempt. `signedOut`: the server refused the driver's session. */
export type SosResult = { ok: true; incidentNo: string | null } | { ok: false; signedOut: boolean };

/** A fix this recent is used as is, without asking the device again. */
export const SOS_FRESH_FIX_MS = 15_000;
/** Longest the SOS waits for the device to report a location. */
export const SOS_LOCATION_WAIT_MS = 3_000;
/** Beyond this age the last known position is more misleading than useful. */
export const SOS_MAX_FIX_AGE_MS = 30 * 60_000;
/** From this age the control room is told how old the position is, and the speed is left out. */
export const SOS_STALE_FIX_MS = 2 * 60_000;
export const SOS_REQUEST_TIMEOUT_MS = 15_000;

/** Reads a stored or native position; null unless it is a usable one. */
export function parseSosFix(raw: unknown): SosFix | null {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const { lat, lng, speedKmh, updatedAt } = value as Record<string, unknown>;
  if (typeof lat !== 'number' || typeof lng !== 'number' || typeof updatedAt !== 'number') return null;
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0)) return null;
  return {
    lat,
    lng,
    speedKmh: typeof speedKmh === 'number' && speedKmh >= 0 ? speedKmh : null,
    updatedAt,
  };
}

/** Asks the browser / WebView for the current position; null when denied or unavailable. */
export function requestDeviceFix(): Promise<SosFix | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) =>
          resolve(
            parseSosFix({
              lat: coords.latitude,
              lng: coords.longitude,
              speedKmh: coords.speed != null ? Math.round(coords.speed * 3.6) : null,
              updatedAt: Date.now(),
            }),
          ),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: SOS_LOCATION_WAIT_MS, maximumAge: SOS_FRESH_FIX_MS },
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * The best position available within SOS_LOCATION_WAIT_MS: a fresh known one,
 * else a new one from the device, else the last known one. Never rejects.
 */
export async function locateForSos(
  known: Array<SosFix | null>,
  requestFix: () => Promise<SosFix | null> = requestDeviceFix,
): Promise<SosFix | null> {
  const latest = known.reduce<SosFix | null>(
    (best, fix) => (fix && (!best || fix.updatedAt > best.updatedAt) ? fix : best),
    null,
  );
  if (latest && Date.now() - latest.updatedAt <= SOS_FRESH_FIX_MS) return latest;

  let timer: ReturnType<typeof setTimeout> | undefined;
  // The device's own timeout does not run while the permission prompt is open, so we keep our own.
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SOS_LOCATION_WAIT_MS);
  });
  const current = await Promise.race([requestFix().catch(() => null), timeout]);
  clearTimeout(timer);
  if (current) return current;
  return latest && Date.now() - latest.updatedAt <= SOS_MAX_FIX_AGE_MS ? latest : null;
}

/** Request body. Unknown values are left out: the endpoint would read a null latitude as 0. */
export function buildSosBody(emergencyType: SosEmergencyType, fix: SosFix | null, now = Date.now()) {
  if (!fix) {
    return { emergencyType, notes: 'Immediate assistance requested. Location not available from the phone' };
  }
  const ageMs = now - fix.updatedAt;
  const point = { emergencyType, lat: fix.lat, lng: fix.lng };
  if (ageMs >= SOS_STALE_FIX_MS) {
    return {
      ...point,
      notes: `Immediate assistance requested. Location is the last known position, ${Math.round(ageMs / 60_000)} min old`,
    };
  }
  return fix.speedKmh != null ? { ...point, speedKmh: fix.speedKmh } : point;
}

/** Posts the SOS. Success only when the server itself confirms it (`ok: true`). Never rejects. */
export async function sendSos(
  url: string,
  headers: Record<string, string>,
  body: ReturnType<typeof buildSosBody>,
): Promise<SosResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SOS_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok === true) {
      return { ok: true, incidentNo: data.incidentNo ? String(data.incidentNo) : null };
    }
    return { ok: false, signedOut: res.status === 401 };
  } catch {
    return { ok: false, signedOut: false };
  } finally {
    clearTimeout(timer);
  }
}
