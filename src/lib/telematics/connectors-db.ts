/**
 * src/lib/telematics/connectors-db.ts
 *
 * Tenant-isolated PostgreSQL repository, cryptographic API-key management,
 * AES-256-GCM credential encryption, live vehicle mapping, and SSRF-safe
 * provider pull sync for Turnkey Telematics Connectors.
 */

import crypto from 'crypto';
import type { TxClient } from '@/lib/rls';
import {
  isAllowedProviderApiUrl,
  normalizeProviderPayload,
  PROVIDER_BY_ID,
  type TelematicsProviderId,
} from './provider-adapters';
import type { NormalizedTelemetryPing } from './gateway-ingest';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TelematicsConnectorError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'TelematicsConnectorError';
  }
}

export function assertUuid(v: unknown, label: string): string {
  const s = String(v ?? '').trim();
  if (!UUID_RE.test(s)) throw new TelematicsConnectorError(`Invalid ${label} ID.`, 400);
  return s;
}

export function hashTelematicsKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
}

export function generateTelematicsApiKey(provider: TelematicsProviderId): {
  rawKey: string;
  keyHash: string;
  keyPrefix: string;
} {
  const shortProv = provider.slice(0, 4).toLowerCase();
  const token = crypto.randomBytes(24).toString('base64url');
  const rawKey = `fl360_tel_${shortProv}_${token}`;
  return {
    rawKey,
    keyHash: hashTelematicsKey(rawKey),
    keyPrefix: rawKey.slice(0, 19),
  };
}

function deriveEncryptionKey(): Buffer {
  const secret =
    process.env.TELEMATICS_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    '';
  if (!secret || secret.length < 16) {
    throw new TelematicsConnectorError(
      'Server encryption key is not configured for storing outbound pull credentials.',
      500,
    );
  }
  return crypto.createHash('sha256').update(`fleet360:telematics-cred:${secret}`).digest();
}

export function encryptConnectorCredentials(
  creds: Record<string, string> | null | undefined,
): string | null {
  if (!creds) return null;
  const cleaned = Object.fromEntries(
    Object.entries(creds)
      .map(([k, v]) => [k.trim(), String(v ?? '').trim()])
      .filter(([k, v]) => k.length > 0 && v.length > 0),
  );
  if (Object.keys(cleaned).length === 0) return null;

  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(cleaned), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptConnectorCredentials(
  ciphertext: string | null | undefined,
): Record<string, string> | null {
  if (!ciphertext || !ciphertext.startsWith('v1:')) return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 4) return null;
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(plain) as Record<string, string>;
}

// ── DTOs ─────────────────────────────────────────────────────────────────────

export interface TelematicsConnectorRecord {
  id: string;
  tenantId: string;
  provider: TelematicsProviderId;
  providerCode: string;
  displayName: string;
  keyPrefix: string;
  ingestionMode: 'WEBHOOK' | 'API_POLL' | 'HYBRID';
  apiBaseUrl: string | null;
  hasPullCredentials: boolean;
  isActive: boolean;
  lastIngestedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  totalPingsIngested: number;
  createdBy: string | null;
  createdAt: string;
  webhookPath: string;
}

export interface TelematicsDeviceMappingRecord {
  id: string;
  connectorId: string | null;
  provider: TelematicsProviderId;
  externalDeviceId: string;
  externalLabel: string | null;
  vehicleId: string | null;
  vehicleCode: string | null;
  licensePlate: string | null;
  vehicleMakeModel: string | null;
  mappingStatus: 'MAPPED' | 'UNMAPPED' | 'IGNORED';
  lastLat: number | null;
  lastLng: number | null;
  lastSpeedKmh: number | null;
  lastOdometerKm: number | null;
  lastFuelPct: number | null;
  lastIgnition: boolean | null;
  lastSeenAt: string | null;
  pingCount: number;
}

type RawConnectorRow = {
  id: string;
  tenant_id: string;
  provider: string;
  display_name: string;
  key_prefix: string;
  ingestion_mode: string;
  api_base_url: string | null;
  api_credentials_encrypted: string | null;
  is_active: boolean;
  last_ingested_at: Date | string | null;
  last_synced_at: Date | string | null;
  last_error: string | null;
  total_pings_ingested: bigint | number | string;
  created_by: string | null;
  created_at: Date | string;
};

function toIso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : String(d);
}

function mapConnectorRow(r: RawConnectorRow): TelematicsConnectorRecord {
  const provider = r.provider.toLowerCase() as TelematicsProviderId;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    provider,
    providerCode: r.provider.toUpperCase(),
    displayName: r.display_name,
    keyPrefix: r.key_prefix,
    ingestionMode: (r.ingestion_mode || 'WEBHOOK') as TelematicsConnectorRecord['ingestionMode'],
    apiBaseUrl: r.api_base_url ?? null,
    hasPullCredentials: Boolean(r.api_credentials_encrypted),
    isActive: Boolean(r.is_active),
    lastIngestedAt: toIso(r.last_ingested_at),
    lastSyncedAt: toIso(r.last_synced_at),
    lastError: r.last_error ?? null,
    totalPingsIngested: Number(r.total_pings_ingested ?? 0),
    createdBy: r.created_by ?? null,
    createdAt: toIso(r.created_at) ?? new Date().toISOString(),
    webhookPath: `/api/telematics/ingest/${provider}`,
  };
}

// ── Connector CRUD ───────────────────────────────────────────────────────────

export async function listConnectors(
  tx: TxClient,
  tenantId: string,
): Promise<TelematicsConnectorRecord[]> {
  const rows = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `SELECT id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
            api_base_url, api_credentials_encrypted, is_active,
            last_ingested_at, last_synced_at, last_error,
            total_pings_ingested, created_by, created_at
       FROM public.telematics_connectors
      WHERE tenant_id = $1
        AND deleted_at IS NULL
      ORDER BY created_at DESC`,
    tenantId,
  );
  return rows.map(mapConnectorRow);
}

export async function createConnector(
  tx: TxClient,
  tenantId: string,
  input: {
    provider: TelematicsProviderId;
    displayName?: string;
    ingestionMode?: 'WEBHOOK' | 'API_POLL' | 'HYBRID';
    apiBaseUrl?: string | null;
    apiCredentials?: Record<string, string> | null;
    actorId?: string | null;
  },
): Promise<{ connector: TelematicsConnectorRecord; rawApiKey: string }> {
  const meta = PROVIDER_BY_ID.get(input.provider);
  if (!meta) throw new TelematicsConnectorError('Unsupported telematics provider.', 400);

  const displayName = (input.displayName || `${meta.name} Production`).trim().slice(0, 120);
  const encryptedCreds = encryptConnectorCredentials(input.apiCredentials);
  const resolvedBaseUrl = input.apiBaseUrl?.trim() || (encryptedCreds ? meta.defaultApiBaseUrl : null);

  if (resolvedBaseUrl && !isAllowedProviderApiUrl(input.provider, resolvedBaseUrl)) {
    throw new TelematicsConnectorError(
      `API base URL must be an official HTTPS ${meta.name} host.`,
      400,
    );
  }

  const ingestionMode: 'WEBHOOK' | 'API_POLL' | 'HYBRID' =
    input.ingestionMode && ['WEBHOOK', 'API_POLL', 'HYBRID'].includes(input.ingestionMode)
      ? input.ingestionMode
      : encryptedCreds
        ? 'HYBRID'
        : 'WEBHOOK';

  const { rawKey, keyHash, keyPrefix } = generateTelematicsApiKey(input.provider);

  const [row] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `INSERT INTO public.telematics_connectors (
       tenant_id, provider, display_name, key_hash, key_prefix,
       ingestion_mode, api_base_url, api_credentials_encrypted, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
               api_base_url, api_credentials_encrypted, is_active,
               last_ingested_at, last_synced_at, last_error,
               total_pings_ingested, created_by, created_at`,
    tenantId,
    meta.code,
    displayName,
    keyHash,
    keyPrefix,
    ingestionMode,
    resolvedBaseUrl,
    encryptedCreds,
    input.actorId ?? null,
  );

  return { connector: mapConnectorRow(row), rawApiKey: rawKey };
}

export async function rotateConnectorKey(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
): Promise<{ connector: TelematicsConnectorRecord; rawApiKey: string }> {
  const id = assertUuid(connectorId, 'connector');
  const [existing] = await tx.$queryRawUnsafe<Array<{ provider: string }>>(
    `SELECT provider FROM public.telematics_connectors
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
      LIMIT 1`,
    tenantId,
    id,
  );
  if (!existing) throw new TelematicsConnectorError('Telematics connector not found.', 404);

  const provider = existing.provider.toLowerCase() as TelematicsProviderId;
  const { rawKey, keyHash, keyPrefix } = generateTelematicsApiKey(provider);

  const [row] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `UPDATE public.telematics_connectors
        SET key_hash = $3,
            key_prefix = $4,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
     RETURNING id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
               api_base_url, api_credentials_encrypted, is_active,
               last_ingested_at, last_synced_at, last_error,
               total_pings_ingested, created_by, created_at`,
    tenantId,
    id,
    keyHash,
    keyPrefix,
  );
  if (!row) throw new TelematicsConnectorError('Telematics connector not found.', 404);
  return { connector: mapConnectorRow(row), rawApiKey: rawKey };
}

export async function updateConnector(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
  patch: {
    displayName?: string;
    isActive?: boolean;
    apiBaseUrl?: string | null;
    apiCredentials?: Record<string, string> | null;
    clearPullCredentials?: boolean;
  },
): Promise<TelematicsConnectorRecord> {
  const id = assertUuid(connectorId, 'connector');
  const [existing] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `SELECT id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
            api_base_url, api_credentials_encrypted, is_active,
            last_ingested_at, last_synced_at, last_error,
            total_pings_ingested, created_by, created_at
       FROM public.telematics_connectors
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
      LIMIT 1`,
    tenantId,
    id,
  );
  if (!existing) throw new TelematicsConnectorError('Telematics connector not found.', 404);

  const provider = existing.provider.toLowerCase() as TelematicsProviderId;
  const nextName =
    patch.displayName !== undefined && patch.displayName.trim()
      ? patch.displayName.trim().slice(0, 120)
      : existing.display_name;
  const nextActive = patch.isActive !== undefined ? Boolean(patch.isActive) : existing.is_active;

  let nextCreds = existing.api_credentials_encrypted;
  if (patch.clearPullCredentials) {
    nextCreds = null;
  } else if (patch.apiCredentials) {
    const enc = encryptConnectorCredentials(patch.apiCredentials);
    if (enc) nextCreds = enc;
  }

  const meta = PROVIDER_BY_ID.get(provider);
  const nextBaseUrl =
    patch.apiBaseUrl !== undefined
      ? patch.apiBaseUrl?.trim() || null
      : existing.api_base_url ?? (nextCreds ? meta?.defaultApiBaseUrl ?? null : null);

  if (nextBaseUrl && !isAllowedProviderApiUrl(provider, nextBaseUrl)) {
    throw new TelematicsConnectorError(
      `API base URL must be an official HTTPS ${meta?.name ?? provider} host.`,
      400,
    );
  }

  const nextMode = nextCreds ? 'HYBRID' : 'WEBHOOK';

  const [row] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `UPDATE public.telematics_connectors
        SET display_name = $3,
            is_active = $4,
            api_base_url = $5,
            api_credentials_encrypted = $6,
            ingestion_mode = $7,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
     RETURNING id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
               api_base_url, api_credentials_encrypted, is_active,
               last_ingested_at, last_synced_at, last_error,
               total_pings_ingested, created_by, created_at`,
    tenantId,
    id,
    nextName,
    nextActive,
    nextBaseUrl,
    nextCreds,
    nextMode,
  );
  return mapConnectorRow(row);
}

export async function deleteConnector(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
): Promise<void> {
  const id = assertUuid(connectorId, 'connector');
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `UPDATE public.telematics_connectors
        SET is_active = FALSE, deleted_at = NOW(), updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
     RETURNING id::text`,
    tenantId,
    id,
  );
  if (rows.length === 0) throw new TelematicsConnectorError('Telematics connector not found.', 404);
}

// ── Live Vehicle Mapping CRUD ────────────────────────────────────────────────

export async function listDeviceMappings(
  tx: TxClient,
  tenantId: string,
): Promise<TelematicsDeviceMappingRecord[]> {
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      connector_id: string | null;
      provider: string;
      external_device_id: string;
      external_label: string | null;
      vehicle_id: string | null;
      vehicle_code: string | null;
      license_plate: string | null;
      make: string | null;
      model: string | null;
      mapping_status: string;
      last_lat: number | null;
      last_lng: number | null;
      last_speed_kmh: number | null;
      last_odometer_km: number | null;
      last_fuel_pct: number | null;
      last_ignition: boolean | null;
      last_seen_at: Date | string | null;
      ping_count: bigint | number | string;
    }>
  >(
    `SELECT m.id::text, m.connector_id::text, m.provider, m.external_device_id, m.external_label,
            m.vehicle_id, v.vehicle_code, v.license_plate, v.make, v.model,
            m.mapping_status, m.last_lat, m.last_lng, m.last_speed_kmh,
            m.last_odometer_km, m.last_fuel_pct, m.last_ignition,
            m.last_seen_at, m.ping_count
       FROM public.telematics_device_mappings m
       LEFT JOIN public.vehicles v
         ON v.id = m.vehicle_id AND v.tenant_id = m.tenant_id AND v.deleted_at IS NULL
      WHERE m.tenant_id = $1
      ORDER BY
        CASE m.mapping_status WHEN 'UNMAPPED' THEN 0 WHEN 'MAPPED' THEN 1 ELSE 2 END,
        m.last_seen_at DESC NULLS LAST,
        m.updated_at DESC`,
    tenantId,
  );

  return rows.map((r) => ({
    id: r.id,
    connectorId: r.connector_id ?? null,
    provider: r.provider.toLowerCase() as TelematicsProviderId,
    externalDeviceId: r.external_device_id,
    externalLabel: r.external_label ?? null,
    vehicleId: r.vehicle_id ?? null,
    vehicleCode: r.vehicle_code ?? null,
    licensePlate: r.license_plate ?? null,
    vehicleMakeModel: [r.make, r.model].filter(Boolean).join(' ') || null,
    mappingStatus: (r.mapping_status || 'UNMAPPED') as TelematicsDeviceMappingRecord['mappingStatus'],
    lastLat: r.last_lat !== null ? Number(r.last_lat) : null,
    lastLng: r.last_lng !== null ? Number(r.last_lng) : null,
    lastSpeedKmh: r.last_speed_kmh !== null ? Number(r.last_speed_kmh) : null,
    lastOdometerKm: r.last_odometer_km !== null ? Number(r.last_odometer_km) : null,
    lastFuelPct: r.last_fuel_pct !== null ? Number(r.last_fuel_pct) : null,
    lastIgnition: r.last_ignition ?? null,
    lastSeenAt: toIso(r.last_seen_at),
    pingCount: Number(r.ping_count ?? 0),
  }));
}

export async function upsertDeviceMapping(
  tx: TxClient,
  tenantId: string,
  input: {
    provider: TelematicsProviderId;
    externalDeviceId: string;
    vehicleId?: string | null;
    externalLabel?: string | null;
    connectorId?: string | null;
    mappingStatus?: 'MAPPED' | 'UNMAPPED' | 'IGNORED';
  },
): Promise<TelematicsDeviceMappingRecord> {
  const meta = PROVIDER_BY_ID.get(input.provider);
  if (!meta) throw new TelematicsConnectorError('Unsupported telematics provider.', 400);

  const extId = String(input.externalDeviceId ?? '').trim();
  if (!extId || extId.length > 120) {
    throw new TelematicsConnectorError('externalDeviceId is required (max 120 chars).', 400);
  }

  let vehicleId: string | null = input.vehicleId ? String(input.vehicleId).trim() : null;
  if (vehicleId) {
    const [veh] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM public.vehicles
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        LIMIT 1`,
      tenantId,
      vehicleId,
    );
    if (!veh) throw new TelematicsConnectorError('Target vehicle not found in this tenant.', 404);

    // Keep vehicles.device_id synced for legacy /api/telematics/devices & live map compatibility
    await tx.$executeRawUnsafe(
      `UPDATE public.vehicles
          SET device_id = $3, updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
      tenantId,
      vehicleId,
      extId,
    );
  } else {
    vehicleId = null;
  }

  const status: 'MAPPED' | 'UNMAPPED' | 'IGNORED' =
    input.mappingStatus === 'IGNORED'
      ? 'IGNORED'
      : vehicleId
        ? 'MAPPED'
        : 'UNMAPPED';

  const connectorUuid =
    input.connectorId && UUID_RE.test(input.connectorId) ? input.connectorId : null;

  await tx.$executeRawUnsafe(
    `INSERT INTO public.telematics_device_mappings (
       tenant_id, connector_id, provider, external_device_id, external_label,
       vehicle_id, mapping_status, updated_at
     ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (tenant_id, provider, external_device_id) DO UPDATE SET
       connector_id = COALESCE(EXCLUDED.connector_id, telematics_device_mappings.connector_id),
       external_label = COALESCE(EXCLUDED.external_label, telematics_device_mappings.external_label),
       vehicle_id = EXCLUDED.vehicle_id,
       mapping_status = EXCLUDED.mapping_status,
       updated_at = NOW()`,
    tenantId,
    connectorUuid,
    meta.code,
    extId,
    input.externalLabel?.trim() || null,
    vehicleId,
    status,
  );

  const all = await listDeviceMappings(tx, tenantId);
  const saved = all.find(
    (m) => m.provider === input.provider && m.externalDeviceId === extId,
  );
  if (!saved) throw new TelematicsConnectorError('Failed to persist device mapping.', 500);
  return saved;
}

/**
 * Resolves explicit `telematics_device_mappings` links + records live discovered
 * devices (coords, speed, odometer, fuel, ping_count) on every inbound batch.
 */
export async function syncMappingsAndRewritePings(
  tx: TxClient,
  tenantId: string,
  connectorId: string | null,
  provider: TelematicsProviderId,
  pings: NormalizedTelemetryPing[],
  externalLabels: Record<string, string>,
): Promise<{
  resolvedPings: NormalizedTelemetryPing[];
  autoDiscoveredCount: number;
  mappedCount: number;
}> {
  if (pings.length === 0) {
    return { resolvedPings: [], autoDiscoveredCount: 0, mappedCount: 0 };
  }

  const providerCode = provider.toUpperCase();
  const extIds = Array.from(new Set(pings.map((p) => p.imei)));

  // 1. Load existing explicit mappings + tenant vehicles sequentially (single-connection tx)
  const existingMappings = await tx.$queryRawUnsafe<
    Array<{ external_device_id: string; vehicle_id: string | null; mapping_status: string }>
  >(
    `SELECT external_device_id, vehicle_id, mapping_status
       FROM public.telematics_device_mappings
      WHERE tenant_id = $1 AND provider = $2 AND external_device_id = ANY($3::text[])`,
    tenantId,
    providerCode,
    extIds,
  );

  const tenantVehicles = await tx.$queryRawUnsafe<
    Array<{ id: string; device_id: string | null; vehicle_code: string | null; license_plate: string | null; vin: string | null }>
  >(
    `SELECT id, device_id, vehicle_code, license_plate, vin
       FROM public.vehicles
      WHERE tenant_id = $1 AND deleted_at IS NULL`,
    tenantId,
  );

  const vehicleById = new Map(tenantVehicles.map((v) => [v.id, v]));
  const vehicleByIdentity = new Map<string, (typeof tenantVehicles)[number]>();
  for (const v of tenantVehicles) {
    for (const k of [v.device_id, v.vin, v.license_plate, v.vehicle_code]) {
      if (k && k.trim()) vehicleByIdentity.set(k.trim().toLowerCase(), v);
    }
  }

  const mappingByExt = new Map(existingMappings.map((m) => [m.external_device_id, m]));

  // Aggregate latest telemetry per external device ID
  const latestByExt = new Map<string, { ping: NormalizedTelemetryPing; count: number }>();
  for (const p of pings) {
    const prev = latestByExt.get(p.imei);
    if (!prev) {
      latestByExt.set(p.imei, { ping: p, count: 1 });
    } else {
      prev.count += 1;
      if (p.occurredAt.getTime() >= prev.ping.occurredAt.getTime()) {
        prev.ping = p;
      }
    }
  }

  const resolvedVehicleCodeByExt = new Map<string, string>();
  let autoDiscoveredCount = 0;
  let mappedCount = 0;
  const connectorUuid = connectorId && UUID_RE.test(connectorId) ? connectorId : null;

  for (const [extId, { ping, count }] of latestByExt.entries()) {
    const existing = mappingByExt.get(extId);
    const label = externalLabels[extId] || null;

    let linkedVehicleId: string | null = existing?.vehicle_id ?? null;
    if (linkedVehicleId && !vehicleById.has(linkedVehicleId)) {
      linkedVehicleId = null;
    }
    if (!linkedVehicleId) {
      const autoMatch =
        vehicleByIdentity.get(extId.toLowerCase()) ||
        (label ? vehicleByIdentity.get(label.toLowerCase()) : undefined);
      if (autoMatch) linkedVehicleId = autoMatch.id;
    }

    const nextStatus =
      existing?.mapping_status === 'IGNORED'
        ? 'IGNORED'
        : linkedVehicleId
          ? 'MAPPED'
          : 'UNMAPPED';

    if (!existing) autoDiscoveredCount++;
    if (linkedVehicleId) {
      mappedCount++;
      const veh = vehicleById.get(linkedVehicleId);
      const matchKey = veh?.device_id || veh?.vehicle_code || veh?.license_plate;
      if (matchKey) resolvedVehicleCodeByExt.set(extId, matchKey);
    }

    await tx.$executeRawUnsafe(
      `INSERT INTO public.telematics_device_mappings (
         tenant_id, connector_id, provider, external_device_id, external_label,
         vehicle_id, mapping_status, last_lat, last_lng, last_speed_kmh,
         last_odometer_km, last_fuel_pct, last_ignition, last_seen_at, ping_count, updated_at
       ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::timestamptz, $15, NOW())
       ON CONFLICT (tenant_id, provider, external_device_id) DO UPDATE SET
         connector_id = COALESCE(EXCLUDED.connector_id, telematics_device_mappings.connector_id),
         external_label = COALESCE(EXCLUDED.external_label, telematics_device_mappings.external_label),
         vehicle_id = COALESCE(telematics_device_mappings.vehicle_id, EXCLUDED.vehicle_id),
         mapping_status = CASE
           WHEN telematics_device_mappings.mapping_status = 'IGNORED' THEN 'IGNORED'
           WHEN COALESCE(telematics_device_mappings.vehicle_id, EXCLUDED.vehicle_id) IS NOT NULL THEN 'MAPPED'
           ELSE 'UNMAPPED'
         END,
         last_lat = EXCLUDED.last_lat,
         last_lng = EXCLUDED.last_lng,
         last_speed_kmh = EXCLUDED.last_speed_kmh,
         last_odometer_km = COALESCE(EXCLUDED.last_odometer_km, telematics_device_mappings.last_odometer_km),
         last_fuel_pct = COALESCE(EXCLUDED.last_fuel_pct, telematics_device_mappings.last_fuel_pct),
         last_ignition = COALESCE(EXCLUDED.last_ignition, telematics_device_mappings.last_ignition),
         last_seen_at = EXCLUDED.last_seen_at,
         ping_count = telematics_device_mappings.ping_count + EXCLUDED.ping_count,
         updated_at = NOW()`,
      tenantId,
      connectorUuid,
      providerCode,
      extId,
      label,
      linkedVehicleId,
      nextStatus,
      ping.latitude,
      ping.longitude,
      ping.speedKmh,
      ping.odometerKm ?? null,
      ping.fuelLevelPercent ?? null,
      ping.ignition ?? null,
      ping.occurredAt.toISOString(),
      count,
    );
  }

  // Rewrite ping.imei to the matched vehicle's lookup key so `processTelemetryBatch` binds cleanly
  const resolvedPings = pings.map((p) => {
    const mappedKey = resolvedVehicleCodeByExt.get(p.imei);
    return mappedKey ? { ...p, imei: mappedKey } : p;
  });

  return { resolvedPings, autoDiscoveredCount, mappedCount };
}

// ── SSRF-Safe Live Pull Sync (Samsara / Wialon / Geotab) ─────────────────────

export async function getConnectorById(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
): Promise<TelematicsConnectorRecord> {
  const id = assertUuid(connectorId, 'connector');
  const [row] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `SELECT id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
            api_base_url, api_credentials_encrypted, is_active,
            last_ingested_at, last_synced_at, last_error,
            total_pings_ingested, created_by, created_at
       FROM public.telematics_connectors
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
      LIMIT 1`,
    tenantId,
    id,
  );
  if (!row) throw new TelematicsConnectorError('Telematics connector not found.', 404);
  return mapConnectorRow(row);
}

export async function recordConnectorIngestMetrics(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
  opts: {
    pingsCount?: number;
    markIngested?: boolean;
    markSynced?: boolean;
    errorMessage?: string | null;
  },
): Promise<void> {
  const id = assertUuid(connectorId, 'connector');
  const pingsDelta = Math.max(0, Math.floor(opts.pingsCount ?? 0));
  const errMsg = opts.errorMessage ? opts.errorMessage.slice(0, 500) : null;
  await tx.$executeRawUnsafe(
    `UPDATE public.telematics_connectors
        SET last_ingested_at = CASE WHEN $3 THEN NOW() ELSE last_ingested_at END,
            last_synced_at = CASE WHEN $4 THEN NOW() ELSE last_synced_at END,
            total_pings_ingested = total_pings_ingested + $5,
            last_error = $6,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    id,
    Boolean(opts.markIngested),
    Boolean(opts.markSynced),
    pingsDelta,
    errMsg,
  );
}

export interface ConnectorPullConfig {
  id: string;
  provider: TelematicsProviderId;
  baseUrl: string;
  creds: Record<string, string>;
}

export async function getConnectorPullConfig(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
): Promise<ConnectorPullConfig> {
  const id = assertUuid(connectorId, 'connector');
  const [row] = await tx.$queryRawUnsafe<RawConnectorRow[]>(
    `SELECT id::text, tenant_id, provider, display_name, key_prefix, ingestion_mode,
            api_base_url, api_credentials_encrypted, is_active,
            last_ingested_at, last_synced_at, last_error,
            total_pings_ingested, created_by, created_at
       FROM public.telematics_connectors
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
      LIMIT 1`,
    tenantId,
    id,
  );
  if (!row) throw new TelematicsConnectorError('Telematics connector not found.', 404);

  const provider = row.provider.toLowerCase() as TelematicsProviderId;
  const meta = PROVIDER_BY_ID.get(provider);
  if (!meta?.supportsApiPoll) {
    throw new TelematicsConnectorError(
      `${meta?.name ?? provider} uses push webhook ingestion. Configure your device/bridge to POST to /api/telematics/ingest/${provider}.`,
      400,
    );
  }

  const creds = decryptConnectorCredentials(row.api_credentials_encrypted);
  if (!creds) {
    throw new TelematicsConnectorError(
      `No outbound API credentials configured for ${meta.name}. Add credentials on the connector to enable live Pull Sync.`,
      400,
    );
  }

  const baseUrl = (row.api_base_url || meta.defaultApiBaseUrl || '').replace(/\/+$/, '');
  if (!isAllowedProviderApiUrl(provider, baseUrl)) {
    throw new TelematicsConnectorError('Connector API host is not on the certified allowlist.', 400);
  }

  return { id, provider, baseUrl, creds };
}

/**
 * Pure SSRF-validated outbound HTTP fetch (runs OUTSIDE any Postgres transaction
 * so DB connections are never held during network I/O).
 */
export async function executeProviderLiveFetch(
  config: ConnectorPullConfig,
): Promise<{
  provider: TelematicsProviderId;
  pings: NormalizedTelemetryPing[];
  externalLabels: Record<string, string>;
}> {
  const { provider, baseUrl, creds } = config;
  if (!isAllowedProviderApiUrl(provider, baseUrl)) {
    throw new TelematicsConnectorError('Connector API host is not on the certified allowlist.', 400);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    let rawJson: unknown;

    if (provider === 'samsara') {
      const token = creds.apiToken;
      if (!token) throw new TelematicsConnectorError('Samsara apiToken is required for Pull Sync.', 400);
      const res = await fetch(
        `${baseUrl}/fleet/vehicles/stats?types=gps,obdOdometerMeters,fuelPercent,engineStates`,
        {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: controller.signal,
        },
      );
      if (!res.ok) throw new TelematicsConnectorError(`Samsara API returned HTTP ${res.status}.`, 502);
      rawJson = await res.json();
    } else if (provider === 'wialon') {
      const token = creds.token;
      if (!token) throw new TelematicsConnectorError('Wialon API token is required for Pull Sync.', 400);
      const loginRes = await fetch(
        `${baseUrl}/wialon/ajax.html?svc=token/login&params=${encodeURIComponent(JSON.stringify({ token }))}`,
        { signal: controller.signal },
      );
      const loginJson = (await loginRes.json()) as { eid?: string; error?: number };
      if (!loginJson.eid) {
        throw new TelematicsConnectorError(`Wialon token login failed (code ${loginJson.error ?? 'unknown'}).`, 502);
      }
      const searchParams = {
        spec: { itemsType: 'avl_unit', propName: 'sys_name', propValueMask: '*', sortType: 'sys_name' },
        force: 1,
        flags: 1025,
        from: 0,
        to: 200,
      };
      const itemsRes = await fetch(
        `${baseUrl}/wialon/ajax.html?svc=core/search_items&sid=${encodeURIComponent(loginJson.eid)}&params=${encodeURIComponent(JSON.stringify(searchParams))}`,
        { signal: controller.signal },
      );
      if (!itemsRes.ok) throw new TelematicsConnectorError(`Wialon search_items returned HTTP ${itemsRes.status}.`, 502);
      rawJson = await itemsRes.json();
    } else if (provider === 'geotab') {
      const { database, userName, sessionId } = creds;
      if (!database || !userName || !sessionId) {
        throw new TelematicsConnectorError('Geotab database, userName, and sessionId are required for Pull Sync.', 400);
      }
      const res = await fetch(`${baseUrl}/apiv1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'Get',
          params: {
            typeName: 'DeviceStatusInfo',
            credentials: { database, userName, sessionId },
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new TelematicsConnectorError(`MyGeotab API returned HTTP ${res.status}.`, 502);
      rawJson = await res.json();
    } else {
      throw new TelematicsConnectorError('Pull sync is not supported for this provider.', 400);
    }

    return normalizeProviderPayload(provider, rawJson);
  } catch (err) {
    if (err instanceof TelematicsConnectorError) throw err;
    const msg = err instanceof Error ? err.message : 'Outbound provider sync failed';
    throw new TelematicsConnectorError(msg, 502);
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchProviderLiveFeed(
  tx: TxClient,
  tenantId: string,
  connectorId: string,
): Promise<{
  provider: TelematicsProviderId;
  pings: NormalizedTelemetryPing[];
  externalLabels: Record<string, string>;
}> {
  const cfg = await getConnectorPullConfig(tx, tenantId, connectorId);
  const normalized = await executeProviderLiveFetch(cfg);
  await recordConnectorIngestMetrics(tx, tenantId, connectorId, {
    markSynced: true,
    errorMessage: null,
  });
  return normalized;
}
