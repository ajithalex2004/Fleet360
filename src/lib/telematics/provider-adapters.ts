/**
 * src/lib/telematics/provider-adapters.ts
 *
 * Certified webhook & API ingestion adapters for the 5 turnkey telematics providers:
 *   1. Teltonika (FMB / FMC / FMM Codec 8 / 8E JSON, FOTA WEB / AWS / Azure / Flespi Bridge)
 *   2. Ruptela   (FM-Eco4 / FM-Pro4 / Trace5 / HCV5 TrustTrack JSON Webhook)
 *   3. Wialon    (Gurtam Wialon Hosting / Local IPS JSON, Retranslator & Search Items API)
 *   4. Geotab    (MyGeotab Data Connector / IOX Webhook, LogRecord + StatusData + ExceptionEvent)
 *   5. Samsara   (Samsara Webhooks v2 & Fleet Vehicle Stats REST Feed)
 *
 * Every adapter normalizes vendor-native payloads into `NormalizedTelemetryPing[]`
 * plus an `externalLabels` map (observed unit name / VIN / plate) to power
 * 1-click Live Vehicle Mapping.
 */

import type { NormalizedTelemetryPing } from './gateway-ingest';

export type TelematicsProviderId = 'teltonika' | 'ruptela' | 'wialon' | 'geotab' | 'samsara';

export interface TelematicsProviderMeta {
  id: TelematicsProviderId;
  code: 'TELTONIKA' | 'RUPTELA' | 'WIALON' | 'GEOTAB' | 'SAMSARA';
  name: string;
  tagline: string;
  protocol: string;
  supportsWebhook: boolean;
  supportsApiPoll: boolean;
  defaultApiBaseUrl: string | null;
  allowedApiHosts: readonly string[];
  credentialFields: ReadonlyArray<{
    key: string;
    label: string;
    placeholder: string;
    secret: boolean;
    required?: boolean;
  }>;
  setupSteps: readonly string[];
}

export const TELEMATICS_PROVIDERS: ReadonlyArray<TelematicsProviderMeta> = [
  {
    id: 'teltonika',
    code: 'TELTONIKA',
    name: 'Teltonika Telematics',
    tagline: 'FMB / FMC / FMM Codec 8 & 8E JSON (Flespi, AWS IoT, FOTA WEB)',
    protocol: 'Codec 8/8E AVL JSON',
    supportsWebhook: true,
    supportsApiPoll: false,
    defaultApiBaseUrl: null,
    allowedApiHosts: [],
    credentialFields: [],
    setupSteps: [
      'Click "1-Click Connect" to generate your tenant-scoped Teltonika Webhook URL & API Key.',
      'Point your Teltonika JSON bridge (Flespi stream, Traccar forwarder, or AWS/Azure IoT rule) to POST the Webhook URL with header X-Telematics-Key.',
      'AVL IO elements (239 Ignition, 16 Odometer, 89/84 Fuel, 66/67 Voltage, 253 Green Driving, 236 SOS) normalize automatically.',
    ],
  },
  {
    id: 'ruptela',
    code: 'RUPTELA',
    name: 'Ruptela TrustTrack',
    tagline: 'FM-Eco4 / FM-Pro4 / Trace5 / HCV5 JSON forwarder & TrustTrack webhook',
    protocol: 'Ruptela TrustTrack JSON',
    supportsWebhook: true,
    supportsApiPoll: false,
    defaultApiBaseUrl: null,
    allowedApiHosts: [],
    credentialFields: [],
    setupSteps: [
      'Click "1-Click Connect" to issue a dedicated Ruptela ingestion API key.',
      'In TrustTrack Data Forwarding or your Ruptela HTTP bridge, configure POST to the Webhook URL with header X-Telematics-Key.',
      'Ruptela GPS blocks and IO elements (409 Ignition, 65 Mileage, 207 Fuel, 29 Voltage, harsh braking/accel, panic) normalize automatically.',
    ],
  },
  {
    id: 'wialon',
    code: 'WIALON',
    name: 'Gurtam Wialon',
    tagline: 'Wialon Hosting / Local IPS JSON Retranslator webhook & Remote API sync',
    protocol: 'Wialon IPS / Retranslator + Remote API',
    supportsWebhook: true,
    supportsApiPoll: true,
    defaultApiBaseUrl: 'https://hst-api.wialon.com',
    allowedApiHosts: ['hst-api.wialon.com', 'hst-api.wialon.eu', 'hst-api.wialon.us', 'hst-api.ibs-a.ru'],
    credentialFields: [
      {
        key: 'token',
        label: 'Wialon API Token (optional for Pull Sync)',
        placeholder: '72-char Wialon access token',
        secret: true,
      },
    ],
    setupSteps: [
      'Click "1-Click Connect" for instant push ingestion via Wialon Retranslator / Webhook Notification.',
      'Configure your Wialon Retranslator or Notification Webhook to POST to the Webhook URL with header X-Telematics-Key (or ?key=...).',
      'Optionally add a Wialon API Token to enable 1-click Pull Sync from Wialon Hosting.',
    ],
  },
  {
    id: 'geotab',
    code: 'GEOTAB',
    name: 'Geotab MyGeotab',
    tagline: 'MyGeotab Data Connector / IOX webhook & GetFeed JSON-RPC sync',
    protocol: 'MyGeotab LogRecord / StatusData JSON',
    supportsWebhook: true,
    supportsApiPoll: true,
    defaultApiBaseUrl: 'https://my.geotab.com',
    allowedApiHosts: ['my.geotab.com', 'my1.geotab.com', 'my2.geotab.com', 'my3.geotab.com', 'my4.geotab.com', 'my5.geotab.com'],
    credentialFields: [
      {
        key: 'database',
        label: 'MyGeotab Database (optional for Pull Sync)',
        placeholder: 'e.g. fleet360_uae',
        secret: false,
      },
      {
        key: 'userName',
        label: 'MyGeotab Service User Email',
        placeholder: 'telematics-api@company.ae',
        secret: false,
      },
      {
        key: 'sessionId',
        label: 'MyGeotab Session / Password Token',
        placeholder: 'Session ID or service password',
        secret: true,
      },
    ],
    setupSteps: [
      'Click "1-Click Connect" to issue a per-tenant Geotab ingestion endpoint and key.',
      'Configure your MyGeotab Data Connector / Webhook forwarder to POST LogRecord, StatusData, or ExceptionEvent batches with header X-Telematics-Key.',
      'Optionally enter your MyGeotab database & service credentials to pull DeviceStatusInfo on demand.',
    ],
  },
  {
    id: 'samsara',
    code: 'SAMSARA',
    name: 'Samsara Fleet',
    tagline: 'Samsara Webhooks v2 & Fleet Vehicle Stats REST Feed (mph/m auto-converted)',
    protocol: 'Samsara Webhooks v2 + REST API',
    supportsWebhook: true,
    supportsApiPoll: true,
    defaultApiBaseUrl: 'https://api.samsara.com',
    allowedApiHosts: ['api.samsara.com', 'api.eu.samsara.com'],
    credentialFields: [
      {
        key: 'apiToken',
        label: 'Samsara API Token (optional for Pull Sync)',
        placeholder: 'samsara_api_...',
        secret: true,
      },
    ],
    setupSteps: [
      'Click "1-Click Connect" to provision your tenant-scoped Samsara Webhook URL and API Key.',
      'In Samsara Dashboard › Settings › Webhooks, add the Webhook URL and attach X-Telematics-Key (or ?key=...) for real-time GPS & safety event streaming.',
      'Optionally paste a read-only Samsara API Token to pull live `/fleet/vehicles/stats` directly into Fleet360.',
    ],
  },
];

export const PROVIDER_BY_ID: ReadonlyMap<TelematicsProviderId, TelematicsProviderMeta> = new Map(
  TELEMATICS_PROVIDERS.map((p) => [p.id, p]),
);

export function parseProviderId(raw: unknown): TelematicsProviderId | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (PROVIDER_BY_ID.has(clean as TelematicsProviderId)) {
    return clean as TelematicsProviderId;
  }
  return null;
}

export function isAllowedProviderApiUrl(provider: TelematicsProviderId, rawUrl: string): boolean {
  const meta = PROVIDER_BY_ID.get(provider);
  if (!meta || meta.allowedApiHosts.length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (meta.allowedApiHosts.includes(host)) return true;
    // Allow regional MyGeotab shard hosts like my123.geotab.com
    if (provider === 'geotab' && /^my\d{1,4}\.geotab\.com$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

// ── Shared Parsing Helpers ───────────────────────────────────────────────────

function toNum(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function toBool(v: unknown): boolean | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'on', 'yes', 'running'].includes(s)) return true;
    if (['0', 'false', 'off', 'no', 'stopped'].includes(s)) return false;
  }
  return undefined;
}

function parseTimestamp(v: unknown): Date {
  if (v instanceof Date && !isNaN(v.getTime())) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    return new Date(v < 1e11 ? v * 1000 : v);
  }
  if (typeof v === 'string' && v.trim()) {
    const asNum = Number(v);
    if (Number.isFinite(asNum) && /^\d+(\.\d+)?$/.test(v.trim())) {
      return new Date(asNum < 1e11 ? asNum * 1000 : asNum);
    }
    const parsed = new Date(v);
    if (!isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function validCoords(lat: number | undefined, lng: number | undefined): lat is number {
  if (lat === undefined || lng === undefined) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return true;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function extractItems(raw: unknown, arrayKeys: string[]): Record<string, unknown>[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(asObj).filter((o) => Object.keys(o).length > 0);
  const obj = asObj(raw);
  for (const k of arrayKeys) {
    if (Array.isArray(obj[k])) {
      return (obj[k] as unknown[]).map(asObj).filter((o) => Object.keys(o).length > 0);
    }
  }
  return Object.keys(obj).length > 0 ? [obj] : [];
}

function normalizeVoltage(rawV: number | undefined): number | undefined {
  if (rawV === undefined) return undefined;
  // Many trackers (Teltonika IO 66/67, Ruptela IO 29) report millivolts (e.g. 13850 -> 13.85V)
  return rawV > 100 ? Math.round((rawV / 1000) * 100) / 100 : rawV;
}

function normalizeMetersToKm(rawOdo: number | undefined, assumeMeters: boolean): number | undefined {
  if (rawOdo === undefined || rawOdo < 0) return undefined;
  if (assumeMeters) return Math.round((rawOdo / 1000) * 10) / 10;
  return rawOdo > 10_000_000 ? Math.round((rawOdo / 1000) * 10) / 10 : rawOdo;
}

export interface ProviderNormalizeResult {
  provider: TelematicsProviderId;
  pings: NormalizedTelemetryPing[];
  /** Observed human-friendly unit labels (plate / name / VIN) keyed by external device ID */
  externalLabels: Record<string, string>;
}

// ── 1. Teltonika Adapter (Codec 8 / 8E JSON, AWS/Azure IoT, Flespi Bridge) ──

export function normalizeTeltonikaPayload(rawBody: unknown): ProviderNormalizeResult {
  const externalLabels: Record<string, string> = {};
  const pings: NormalizedTelemetryPing[] = [];

  const root = asObj(rawBody);
  const topImei = String(root.imei ?? root.device_id ?? root.deviceId ?? root.ident ?? '').trim();
  const reported = asObj(asObj(root.state).reported);
  const items =
    Object.keys(reported).length > 0
      ? [{ ...reported, imei: reported.imei ?? topImei }]
      : extractItems(rawBody, ['records', 'avl_records', 'data', 'pings']);

  for (const item of items) {
    const gps = asObj(item.gps ?? item.position ?? item.location);
    const io = asObj(item.io ?? item.io_elements ?? item.attributes ?? item.params);

    const imei = String(
      item.imei ?? item.ident ?? item.deviceId ?? item.device_id ?? topImei ?? '',
    ).trim();
    if (!imei) continue;

    const label = String(item.vehicle_name ?? item.plate ?? item.name ?? '').trim();
    if (label) externalLabels[imei] = label;

    // Teltonika AWS IoT Bridge sends latlng: "25.204800,55.270800"
    let lat = toNum(
      item.latitude ?? item.lat ?? item['position.latitude'] ?? gps.latitude ?? gps.lat,
    );
    let lng = toNum(
      item.longitude ?? item.lng ?? item.lon ?? item['position.longitude'] ?? gps.longitude ?? gps.lng ?? gps.lon,
    );
    if ((lat === undefined || lng === undefined) && typeof item.latlng === 'string') {
      const parts = item.latlng.split(',').map((s) => Number(s.trim()));
      if (parts.length === 2) {
        lat = parts[0];
        lng = parts[1];
      }
    }
    if (!validCoords(lat, lng)) continue;

    const speedKmh =
      toNum(item.speed ?? item.speedKmh ?? item['position.speed'] ?? gps.speed ?? io['24'] ?? io.speed) ?? 0;
    const headingDeg =
      toNum(item.angle ?? item.heading ?? item.headingDeg ?? item['position.direction'] ?? gps.angle ?? gps.heading) ?? 0;
    const altitudeM = toNum(item.altitude ?? item['position.altitude'] ?? gps.altitude);
    const satellites = toNum(item.satellites ?? item['position.satellites'] ?? gps.satellites);
    const occurredAt = parseTimestamp(item.timestamp ?? item.ts ?? item.occurredAt ?? item.time);

    // Teltonika AVL IO IDs: 239=Ignition, 16=Total Odometer (m), 89/84=Fuel, 66=Ext V (mV), 67=Batt V (mV), 36=RPM, 115=Coolant, 253=Green Driving, 236=Alarm
    const ignition = toBool(item.ignition ?? item['engine.ignition.status'] ?? io['239'] ?? io.ignition);
    const rawOdo16 = toNum(io['16']);
    const odometerKm =
      rawOdo16 !== undefined
        ? normalizeMetersToKm(rawOdo16, true)
        : normalizeMetersToKm(
            toNum(item.odometerKm ?? item.odometer ?? item['can.vehicle.mileage'] ?? io.odometer ?? io.total_odometer),
            false,
          );
    const fuelLevelPercent = toNum(
      item.fuelLevelPercent ?? item.fuel_level ?? item['can.fuel.level'] ?? io['89'] ?? io['84'] ?? io.fuel_level,
    );
    const batteryVoltage = normalizeVoltage(
      toNum(item.batteryVoltage ?? item['battery.voltage'] ?? io['66'] ?? io['67'] ?? io.external_voltage),
    );
    const engineRpm = toNum(item.engineRpm ?? item['can.engine.rpm'] ?? io['36'] ?? io.rpm);
    const coolantTempC = toNum(
      item.coolantTempC ?? item['can.engine.coolant.temperature'] ?? io['115'] ?? io.coolant_temp,
    );
    const greenDriving = toNum(io['253']);
    const harshAcceleration = Boolean(
      toBool(item.harshAcceleration ?? item.harsh_acceleration ?? io.harsh_acceleration) || greenDriving === 1,
    );
    const harshBraking = Boolean(
      toBool(item.harshBraking ?? item.harsh_braking ?? io.harsh_braking) || greenDriving === 2,
    );
    const sosPanic = Boolean(
      toBool(item.sosPanic ?? item.sos ?? item.panic ?? io['236'] ?? io.sos ?? io.alarm) ||
        item.alarm === 'sos',
    );

    pings.push({
      imei,
      occurredAt,
      latitude: lat,
      longitude: lng!,
      speedKmh: Math.max(0, speedKmh),
      headingDeg: Math.max(0, Math.min(360, headingDeg)),
      altitudeM,
      satellites,
      ignition,
      odometerKm,
      fuelLevelPercent:
        fuelLevelPercent !== undefined ? Math.min(100, Math.max(0, fuelLevelPercent)) : undefined,
      batteryVoltage,
      engineRpm,
      coolantTempC,
      sosPanic,
      harshBraking,
      harshAcceleration,
      rawPayload: item,
    });
  }

  return { provider: 'teltonika', pings, externalLabels };
}

// ── 2. Ruptela Adapter (FM-Eco4 / FM-Pro4 / Trace5 / HCV5 TrustTrack JSON) ──

export function normalizeRuptelaPayload(rawBody: unknown): ProviderNormalizeResult {
  const externalLabels: Record<string, string> = {};
  const pings: NormalizedTelemetryPing[] = [];

  const root = asObj(rawBody);
  const topImei = String(
    root.imei ?? root.device_imei ?? root.object_id ?? root.deviceId ?? '',
  ).trim();
  const topLabel = String(root.object_name ?? root.vehicle_name ?? root.plate ?? '').trim();
  if (topImei && topLabel) externalLabels[topImei] = topLabel;

  const items = extractItems(rawBody, ['records', 'events', 'data', 'packets']);

  for (const item of items) {
    const gps = asObj(item.gps ?? item.position ?? item.coordinates);
    const io = asObj(item.io ?? item.io_elements ?? item.sensors ?? item.parameters);

    const imei = String(
      item.imei ?? item.device_imei ?? item.object_id ?? item.deviceId ?? topImei ?? '',
    ).trim();
    if (!imei) continue;

    const label = String(item.object_name ?? item.vehicle_name ?? item.plate ?? '').trim();
    if (label) externalLabels[imei] = label;

    const lat = toNum(item.latitude ?? item.lat ?? gps.latitude ?? gps.lat);
    const lng = toNum(item.longitude ?? item.lng ?? item.lon ?? gps.longitude ?? gps.lng ?? gps.lon);
    if (!validCoords(lat, lng)) continue;

    const speedKmh = toNum(item.speed ?? item.speed_kmh ?? gps.speed ?? io['5'] ?? 0) ?? 0;
    const headingDeg = toNum(item.heading ?? item.angle ?? item.course ?? gps.heading ?? gps.angle ?? 0) ?? 0;
    const altitudeM = toNum(item.altitude ?? gps.altitude);
    const satellites = toNum(item.satellites ?? gps.satellites);
    const occurredAt = parseTimestamp(item.timestamp ?? item.datetime ?? item.event_time ?? item.time);

    // Ruptela IO IDs: 409=Ignition, 65=Total Mileage (m), 207/96=Fuel %, 29=Power Supply (mV), 197=RPM, 201=Coolant Temp
    const ignition = toBool(item.ignition ?? io['409'] ?? io.ignition ?? io.din1);
    const rawMileage65 = toNum(io['65']);
    const odometerKm =
      rawMileage65 !== undefined
        ? normalizeMetersToKm(rawMileage65, true)
        : normalizeMetersToKm(
            toNum(item.odometer_km ?? item.odometerKm ?? item.mileage ?? io.mileage ?? io.odometer),
            item.mileage !== undefined && Number(item.mileage) > 100_000,
          );
    const fuelLevelPercent = toNum(
      item.fuel_level ?? item.fuelLevelPercent ?? io['207'] ?? io['96'] ?? io.fuel_level ?? io.fuel,
    );
    const batteryVoltage = normalizeVoltage(
      toNum(item.battery_voltage ?? item.external_voltage ?? io['29'] ?? io['30'] ?? io.power_voltage),
    );
    const engineRpm = toNum(item.engine_rpm ?? io['197'] ?? io.rpm);
    const coolantTempC = toNum(item.coolant_temp ?? io['201'] ?? io.coolant_temp);
    const eventName = String(item.event_type ?? item.event ?? '').toLowerCase();
    const harshBraking = Boolean(
      toBool(item.harsh_braking ?? io.harsh_braking ?? io['136']) || eventName.includes('harsh_brak'),
    );
    const harshAcceleration = Boolean(
      toBool(item.harsh_acceleration ?? io.harsh_acceleration ?? io['135']) || eventName.includes('harsh_accel'),
    );
    const sosPanic = Boolean(
      toBool(item.panic ?? item.sos ?? io.panic ?? io.sos ?? io['200']) || eventName.includes('panic') || eventName === 'sos',
    );

    pings.push({
      imei,
      occurredAt,
      latitude: lat,
      longitude: lng!,
      speedKmh: Math.max(0, speedKmh),
      headingDeg: Math.max(0, Math.min(360, headingDeg)),
      altitudeM,
      satellites,
      ignition,
      odometerKm,
      fuelLevelPercent:
        fuelLevelPercent !== undefined ? Math.min(100, Math.max(0, fuelLevelPercent)) : undefined,
      batteryVoltage,
      engineRpm,
      coolantTempC,
      sosPanic,
      harshBraking,
      harshAcceleration,
      rawPayload: item,
    });
  }

  return { provider: 'ruptela', pings, externalLabels };
}

// ── 3. Wialon Adapter (IPS JSON, Retranslator Webhook, Remote API items) ─────

export function normalizeWialonPayload(rawBody: unknown): ProviderNormalizeResult {
  const externalLabels: Record<string, string> = {};
  const pings: NormalizedTelemetryPing[] = [];

  const items = extractItems(rawBody, ['items', 'units', 'messages', 'data']);

  for (const item of items) {
    // Wialon Remote API `core/search_items` puts latest message in `item.lmsg`, position in `item.pos`
    const lmsg = asObj(item.lmsg);
    const pos = asObj(item.pos ?? lmsg.pos ?? item.position);
    const params = asObj(item.p ?? lmsg.p ?? item.params ?? item.prms);

    const imei = String(
      item.uid ?? item.imei ?? item.unit_id ?? item.id ?? '',
    ).trim();
    if (!imei) continue;

    const label = String(item.nm ?? item.unit_name ?? item.name ?? '').trim();
    if (label) externalLabels[imei] = label;

    // Wialon convention: pos.y = latitude, pos.x = longitude, pos.s = speed (km/h), pos.c = course, pos.z = altitude, pos.sc = satellites
    const lat = toNum(pos.y ?? item.lat ?? item.latitude);
    const lng = toNum(pos.x ?? item.lon ?? item.lng ?? item.longitude);
    if (!validCoords(lat, lng)) continue;

    const speedKmh = toNum(pos.s ?? item.speed ?? 0) ?? 0;
    const headingDeg = toNum(pos.c ?? item.course ?? item.heading ?? 0) ?? 0;
    const altitudeM = toNum(pos.z ?? item.altitude);
    const satellites = toNum(pos.sc ?? item.satellites);
    const occurredAt = parseTimestamp(pos.t ?? item.t ?? lmsg.t ?? item.timestamp);

    const paramVal = (k: string): unknown => {
      const entry = params[k];
      if (entry && typeof entry === 'object' && 'v' in (entry as Record<string, unknown>)) {
        return (entry as Record<string, unknown>).v;
      }
      return entry;
    };

    const ignition = toBool(paramVal('ign') ?? paramVal('acc') ?? paramVal('ignition') ?? item.ignition);
    const rawOdo = toNum(
      paramVal('odo') ?? paramVal('odometer') ?? paramVal('mileage') ?? item.cnm ?? item.odometer,
    );
    const odometerKm = normalizeMetersToKm(rawOdo, false);
    const fuelLevelPercent = toNum(
      paramVal('fuel_lvl') ?? paramVal('fuel_level') ?? paramVal('fuel') ?? item.fuel_level,
    );
    const batteryVoltage = normalizeVoltage(
      toNum(paramVal('pwr_ext') ?? paramVal('pwr_int') ?? paramVal('battery_voltage')),
    );
    const engineRpm = toNum(paramVal('rpm') ?? paramVal('engine_rpm'));
    const coolantTempC = toNum(paramVal('coolant_temp') ?? paramVal('temp_coolant'));
    const sosPanic = Boolean(toBool(paramVal('sos') ?? paramVal('alarm') ?? item.sos));
    const harshBraking = Boolean(toBool(paramVal('harsh_braking') ?? paramVal('eco_braking')));
    const harshAcceleration = Boolean(toBool(paramVal('harsh_accel') ?? paramVal('eco_accel')));

    pings.push({
      imei,
      occurredAt,
      latitude: lat,
      longitude: lng!,
      speedKmh: Math.max(0, speedKmh),
      headingDeg: Math.max(0, Math.min(360, headingDeg)),
      altitudeM,
      satellites,
      ignition,
      odometerKm,
      fuelLevelPercent:
        fuelLevelPercent !== undefined ? Math.min(100, Math.max(0, fuelLevelPercent)) : undefined,
      batteryVoltage,
      engineRpm,
      coolantTempC,
      sosPanic,
      harshBraking,
      harshAcceleration,
      rawPayload: item,
    });
  }

  return { provider: 'wialon', pings, externalLabels };
}

// ── 4. Geotab Adapter (MyGeotab Data Connector, LogRecord, StatusData, ExceptionEvent)

export function normalizeGeotabPayload(rawBody: unknown): ProviderNormalizeResult {
  const externalLabels: Record<string, string> = {};
  const pings: NormalizedTelemetryPing[] = [];

  const root = asObj(rawBody);
  // Geotab webhooks/feeds can send { logRecords: [...], statusData: [...], exceptionEvents: [...] } OR { result: [...] } OR array
  const statusByDevice = new Map<
    string,
    { odometerKm?: number; fuelLevelPercent?: number; ignition?: boolean; engineRpm?: number; coolantTempC?: number }
  >();
  const exceptionsByDevice = new Map<string, { harshBraking?: boolean; harshAcceleration?: boolean; sosPanic?: boolean }>();

  const statusList = Array.isArray(root.statusData) ? root.statusData.map(asObj) : [];
  for (const s of statusList) {
    const dev = asObj(s.device);
    const devId = String(dev.serialNumber ?? dev.id ?? s.deviceId ?? '').trim();
    if (!devId) continue;
    const diagId = String(asObj(s.diagnostic).id ?? s.diagnosticId ?? '').toLowerCase();
    const val = toNum(s.data ?? s.value);
    if (val === undefined) continue;
    const cur = statusByDevice.get(devId) ?? {};
    if (diagId.includes('odometer')) cur.odometerKm = normalizeMetersToKm(val, true);
    else if (diagId.includes('fuellevel') || diagId.includes('fuelunits')) cur.fuelLevelPercent = val;
    else if (diagId.includes('ignition')) cur.ignition = val !== 0;
    else if (diagId.includes('enginespeed') || diagId.includes('rpm')) cur.engineRpm = val;
    else if (diagId.includes('coolant')) cur.coolantTempC = val;
    statusByDevice.set(devId, cur);
  }

  const excList = Array.isArray(root.exceptionEvents) ? root.exceptionEvents.map(asObj) : [];
  for (const ex of excList) {
    const dev = asObj(ex.device);
    const devId = String(dev.serialNumber ?? dev.id ?? ex.deviceId ?? '').trim();
    if (!devId) continue;
    const ruleId = String(asObj(ex.rule).id ?? asObj(ex.rule).name ?? ex.ruleId ?? '').toLowerCase();
    const cur = exceptionsByDevice.get(devId) ?? {};
    if (ruleId.includes('harshbrak') || ruleId.includes('hardbrak')) cur.harshBraking = true;
    if (ruleId.includes('harshaccel') || ruleId.includes('hardaccel')) cur.harshAcceleration = true;
    if (ruleId.includes('panic') || ruleId.includes('sos')) cur.sosPanic = true;
    exceptionsByDevice.set(devId, cur);
  }

  const items = extractItems(rawBody, ['logRecords', 'deviceStatusInfo', 'result', 'data', 'records']);

  for (const item of items) {
    const dev = asObj(item.device);
    const imei = String(
      dev.serialNumber ?? item.serialNumber ?? dev.id ?? item.deviceId ?? item.id ?? '',
    ).trim();
    if (!imei) continue;

    const label = String(dev.name ?? dev.licensePlate ?? item.vehicleName ?? item.name ?? '').trim();
    if (label) externalLabels[imei] = label;

    const lat = toNum(item.latitude ?? item.lat);
    const lng = toNum(item.longitude ?? item.lng ?? item.lon);
    if (!validCoords(lat, lng)) continue;

    const speedKmh = toNum(item.speed ?? item.speedKmh ?? 0) ?? 0;
    const headingDeg = toNum(item.bearing ?? item.heading ?? item.headingDeg ?? 0) ?? 0;
    const occurredAt = parseTimestamp(item.dateTime ?? item.timestamp ?? item.time);

    const statusExtra = statusByDevice.get(imei) ?? statusByDevice.get(String(dev.id ?? '')) ?? {};
    const excExtra = exceptionsByDevice.get(imei) ?? exceptionsByDevice.get(String(dev.id ?? '')) ?? {};

    const rawOdo = toNum(item.odometer);
    const odometerKm =
      statusExtra.odometerKm ??
      (rawOdo !== undefined ? normalizeMetersToKm(rawOdo, rawOdo > 500_000) : undefined);
    const fuelLevelPercent = statusExtra.fuelLevelPercent ?? toNum(item.fuelLevel ?? item.fuelLevelPercent);
    const ignition = statusExtra.ignition ?? toBool(item.ignition ?? item.isDriving);

    pings.push({
      imei,
      occurredAt,
      latitude: lat,
      longitude: lng!,
      speedKmh: Math.max(0, speedKmh),
      headingDeg: Math.max(0, Math.min(360, headingDeg)),
      ignition,
      odometerKm,
      fuelLevelPercent:
        fuelLevelPercent !== undefined ? Math.min(100, Math.max(0, fuelLevelPercent)) : undefined,
      engineRpm: statusExtra.engineRpm ?? toNum(item.engineRpm),
      coolantTempC: statusExtra.coolantTempC ?? toNum(item.coolantTempC),
      sosPanic: Boolean(excExtra.sosPanic || toBool(item.sosPanic)),
      harshBraking: Boolean(excExtra.harshBraking || toBool(item.harshBraking)),
      harshAcceleration: Boolean(excExtra.harshAcceleration || toBool(item.harshAcceleration)),
      rawPayload: item,
    });
  }

  return { provider: 'geotab', pings, externalLabels };
}

// ── 5. Samsara Adapter (Webhooks v2 & Fleet Vehicle Stats Feed) ──────────────

export function normalizeSamsaraPayload(rawBody: unknown): ProviderNormalizeResult {
  const externalLabels: Record<string, string> = {};
  const pings: NormalizedTelemetryPing[] = [];

  const root = asObj(rawBody);
  const topEventType = String(root.eventType ?? '').toLowerCase();

  // Samsara sends either:
  // A) REST `/fleet/vehicles/stats`: { data: [ { id, name, vin, gps: {...}, obdOdometerMeters: {...}, fuelPercent: {...}, engineStates: {...} } ] }
  // B) Webhook v2 envelope: { eventId, eventType, eventTime, data: { vehicle: { id, name, vin, externalIds }, gps: {...}, ... } }
  let items: Record<string, unknown>[];
  if (Array.isArray(root.data)) {
    items = root.data.map(asObj);
  } else if (root.data && typeof root.data === 'object') {
    items = [asObj(root.data)];
  } else {
    items = extractItems(rawBody, ['vehicles', 'records', 'events']);
  }

  for (const item of items) {
    const vehicle = asObj(item.vehicle);
    const externalIds = asObj(vehicle.externalIds ?? item.externalIds);
    const gps = asObj(item.gps ?? item.location ?? asObj(item.safetyEvent).location);

    const imei = String(
      externalIds['samsara.serial'] ??
        externalIds.imei ??
        vehicle.serial ??
        item.serial ??
        vehicle.id ??
        item.id ??
        item.vehicleId ??
        '',
    ).trim();
    if (!imei) continue;

    const label = String(
      vehicle.name ?? item.name ?? vehicle.licensePlate ?? vehicle.vin ?? item.vin ?? '',
    ).trim();
    if (label) externalLabels[imei] = label;

    const lat = toNum(gps.latitude ?? item.latitude ?? item.lat);
    const lng = toNum(gps.longitude ?? item.longitude ?? item.lng ?? item.lon);
    if (!validCoords(lat, lng)) continue;

    // Samsara reports speedMilesPerHour — convert to km/h (1 mph = 1.60934 km/h)
    const speedMph = toNum(gps.speedMilesPerHour ?? item.speedMilesPerHour);
    const speedKmh =
      speedMph !== undefined
        ? Math.round(speedMph * 1.60934 * 10) / 10
        : toNum(gps.speedKmh ?? item.speedKmh ?? item.speed ?? 0) ?? 0;

    const headingDeg = toNum(gps.headingDegrees ?? gps.heading ?? item.headingDegrees ?? item.heading ?? 0) ?? 0;
    const occurredAt = parseTimestamp(gps.time ?? item.time ?? root.eventTime ?? item.timestamp);

    // obdOdometerMeters / gpsOdometerMeters can be `{ value: 142500000, time: ... }` or plain number
    const odoObj = asObj(item.obdOdometerMeters ?? item.gpsOdometerMeters);
    const rawOdoMeters = toNum(odoObj.value ?? item.obdOdometerMeters ?? item.gpsOdometerMeters);
    const odometerKm = rawOdoMeters !== undefined ? normalizeMetersToKm(rawOdoMeters, true) : toNum(item.odometerKm);

    const fuelObj = asObj(item.fuelPercent ?? item.fuelPercents);
    const fuelLevelPercent = toNum(fuelObj.value ?? item.fuelPercent ?? item.fuelLevelPercent);

    const engineObj = asObj(item.engineStates ?? item.engineState);
    const engineStateVal = engineObj.value ?? item.engineState ?? item.ignition;
    const ignition =
      typeof engineStateVal === 'string'
        ? engineStateVal.toLowerCase() === 'on' || engineStateVal.toLowerCase() === 'idle'
        : toBool(engineStateVal);

    const battObj = asObj(item.batteryMilliVolts);
    const batteryVoltage = normalizeVoltage(toNum(battObj.value ?? item.batteryMilliVolts));

    const rpmObj = asObj(item.engineRpm);
    const engineRpm = toNum(rpmObj.value ?? item.engineRpm);

    const coolantObj = asObj(item.engineCoolantTemperatureMilliC);
    const rawCoolantMilli = toNum(coolantObj.value ?? item.engineCoolantTemperatureMilliC);
    const coolantTempC =
      rawCoolantMilli !== undefined ? Math.round((rawCoolantMilli / 1000) * 10) / 10 : toNum(item.coolantTempC);

    const safetyBehavior = String(
      asObj(item.safetyEvent).behaviorLabel ?? item.behaviorLabel ?? topEventType ?? '',
    ).toLowerCase();
    const harshBraking = Boolean(
      toBool(item.harshBraking) || safetyBehavior.includes('braking') || safetyBehavior.includes('harshbrake'),
    );
    const harshAcceleration = Boolean(
      toBool(item.harshAcceleration) || safetyBehavior.includes('accel'),
    );
    const sosPanic = Boolean(
      toBool(item.sosPanic) || safetyBehavior.includes('panic') || safetyBehavior.includes('crash'),
    );

    pings.push({
      imei,
      occurredAt,
      latitude: lat,
      longitude: lng!,
      speedKmh: Math.max(0, speedKmh),
      headingDeg: Math.max(0, Math.min(360, headingDeg)),
      ignition,
      odometerKm,
      fuelLevelPercent:
        fuelLevelPercent !== undefined ? Math.min(100, Math.max(0, fuelLevelPercent)) : undefined,
      batteryVoltage,
      engineRpm,
      coolantTempC,
      sosPanic,
      harshBraking,
      harshAcceleration,
      rawPayload: item,
    });
  }

  return { provider: 'samsara', pings, externalLabels };
}

// ── Unified Dispatcher ───────────────────────────────────────────────────────

export function normalizeProviderPayload(
  provider: TelematicsProviderId,
  rawBody: unknown,
): ProviderNormalizeResult {
  switch (provider) {
    case 'teltonika':
      return normalizeTeltonikaPayload(rawBody);
    case 'ruptela':
      return normalizeRuptelaPayload(rawBody);
    case 'wialon':
      return normalizeWialonPayload(rawBody);
    case 'geotab':
      return normalizeGeotabPayload(rawBody);
    case 'samsara':
      return normalizeSamsaraPayload(rawBody);
  }
}

/**
 * Generates a realistic, certified sample payload for any of the 5 providers
 * (used by 1-click Live Test Ping and the Webhook Simulator).
 */
export function samplePayloadForProvider(
  provider: TelematicsProviderId,
  externalDeviceId = '864201047281920',
  label = 'DXB-FLEET-01',
): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();

  switch (provider) {
    case 'teltonika':
      return {
        imei: externalDeviceId,
        vehicle_name: label,
        timestamp: nowSec * 1000,
        latlng: '25.041820,55.140210',
        speed: 68,
        angle: 142,
        altitude: 18,
        satellites: 11,
        io: {
          '239': 1,        // Ignition ON
          '16': 148250000, // 148,250 km total odometer (meters)
          '89': 76,        // 76% fuel level
          '66': 13850,     // 13.85V external voltage (mV)
          '36': 1950,      // 1950 RPM
          '115': 88,       // 88°C coolant
        },
      };
    case 'ruptela':
      return {
        imei: externalDeviceId,
        object_name: label,
        records: [
          {
            timestamp: nowSec,
            gps: { latitude: 25.0984, longitude: 55.1742, speed: 62, heading: 95, satellites: 10 },
            io_elements: {
              '409': 1,        // Ignition ON
              '65': 92410000,  // 92,410 km mileage (meters)
              '207': 82,       // 82% fuel
              '29': 27400,     // 27.4V heavy truck supply (mV)
            },
          },
        ],
      };
    case 'wialon':
      return {
        uid: externalDeviceId,
        nm: label,
        t: nowSec,
        pos: { y: 25.1972, x: 55.2744, s: 54, c: 215, z: 12, sc: 12 },
        p: {
          ign: 1,
          odo: 118420,
          fuel_lvl: 69,
          pwr_ext: 14.1,
          rpm: 1620,
        },
      };
    case 'geotab':
      return {
        logRecords: [
          {
            device: { id: externalDeviceId, serialNumber: externalDeviceId, name: label },
            dateTime: nowIso,
            latitude: 24.9964,
            longitude: 55.0612,
            speed: 74,
            bearing: 310,
          },
        ],
        statusData: [
          { device: { id: externalDeviceId, serialNumber: externalDeviceId }, diagnostic: { id: 'DiagnosticOdometerId' }, data: 204500000 },
          { device: { id: externalDeviceId, serialNumber: externalDeviceId }, diagnostic: { id: 'DiagnosticFuelLevelId' }, data: 64 },
          { device: { id: externalDeviceId, serialNumber: externalDeviceId }, diagnostic: { id: 'DiagnosticIgnitionId' }, data: 1 },
        ],
      };
    case 'samsara':
      return {
        eventId: `evt_${nowSec}`,
        eventType: 'VehicleStatsUpdated',
        eventTime: nowIso,
        data: {
          vehicle: {
            id: externalDeviceId,
            name: label,
            externalIds: { 'samsara.serial': externalDeviceId },
          },
          gps: {
            latitude: 25.1124,
            longitude: 55.2005,
            speedMilesPerHour: 45, // ~72.4 km/h
            headingDegrees: 188,
            time: nowIso,
          },
          obdOdometerMeters: { value: 164800000, time: nowIso },
          fuelPercent: { value: 71, time: nowIso },
          engineStates: { value: 'On', time: nowIso },
          batteryMilliVolts: { value: 13900, time: nowIso },
        },
      };
  }
}
