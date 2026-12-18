/**
 * Unified Platform Push Notification Dispatcher (Web Push VAPID + FCM HTTP v1 / Legacy).
 *
 * Powers instant push alerts across ALL Fleet360 modules:
 *   Fleet, Maintenance, Dispatch, Logistics/Drayage, Leasing, Rental,
 *   Finance/Dunning, Approvals, FSM, Bus Ops, School Bus, and Mobile APKs.
 *
 * Persistence: RLS-enforced `user_push_devices` table keyed by `(tenant_id, token)`.
 * Safety:
 *   - Best-effort delivery — never throws into business transactions.
 *   - Enforces staging quarantine (`DISABLE_OUTBOUND_NOTIFICATIONS=true` / `MOCK_NOTIFICATIONS=true`).
 *   - Automatically prunes dead/unregistered endpoints (`404`/`410`/`UNREGISTERED`/`NotRegistered`).
 *   - Honors per-module opt-out preferences stored on each device (`preferences[module] === false`).
 */

import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls, type TxClient } from '@/lib/rls';
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { sendPush, type PushPayload, type SendResult as WebPushSendResult } from '@/lib/push/server';
import { captureException } from '@/lib/sentry';

export type PushDeviceChannel = 'FCM' | 'WEB_PUSH';
export type PushDevicePlatform = 'ANDROID' | 'IOS' | 'WEB';
export type PushAppSurface = 'WEB' | 'DRIVER_APK' | 'TECHNICIAN_APK' | 'MOBILE_PWA';

export const PUSH_MODULE_KEYS = [
  'fleet',
  'maintenance',
  'dispatch',
  'logistics',
  'leasing',
  'rental',
  'finance',
  'approvals',
  'fsm',
  'busOps',
  'schoolBus',
] as const;

export type PushModuleKey = (typeof PUSH_MODULE_KEYS)[number];
export type PushPreferences = Partial<Record<PushModuleKey, boolean>>;

export interface UserPushDevice {
  id: string;
  tenantId: string;
  userId: string;
  channel: PushDeviceChannel;
  platform: PushDevicePlatform;
  appSurface: PushAppSurface;
  token: string;
  p256dh: string | null;
  authSecret: string | null;
  deviceLabel: string | null;
  preferences: PushPreferences;
  isActive: boolean;
  lastSeenAt: string;
  lastSentAt: string | null;
}

export interface GenericPushTarget {
  id: string;
  channel: PushDeviceChannel;
  platform: PushDevicePlatform;
  token: string;
  p256dh: string | null;
  authSecret: string | null;
  preferences?: PushPreferences;
}

export interface PushDispatchSummary {
  attempted: number;
  sent: number;
  failed: number;
  prunedIds: string[];
  deviceIds: string[];
  reason?: string;
}

export interface UnifiedPushDeps {
  sendWebPushFn?: typeof sendPush;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  pruneFn?: (tenantId: string, ids: string[], reason: string) => Promise<void>;
  markSentFn?: (tenantId: string, ids: string[]) => Promise<void>;
}

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface NotificationChannelStatus {
  webPushConfigured: boolean;
  vapidPublicKey: string | null;
  fcmV1Configured: boolean;
  fcmLegacyConfigured: boolean;
  fcmConfigured: boolean;
  whatsappConfigured: boolean;
  smsConfigured: boolean;
  quarantined: boolean;
}

const ANDROID_NOTIFICATION_CHANNEL = 'fleet360_dispatch_alerts_v2';

let fcmTokenCache: { cacheKey: string; accessToken: string; expiresAtMs: number } | null = null;

/** Test seam to reset cached FCM OAuth2 access token between runs. */
export function _resetFcmTokenCacheForTests(): void {
  fcmTokenCache = null;
}

/** Authoritative staging quarantine check shared across notification channels. */
export function isOutboundNotificationQuarantined(): boolean {
  return (
    process.env.DISABLE_OUTBOUND_NOTIFICATIONS === 'true' ||
    process.env.MOCK_NOTIFICATIONS === 'true'
  );
}

/** Parse Firebase service account JSON (raw JSON or base64-encoded JSON) from env. */
export function parseFcmServiceAccount(): FcmServiceAccount | null {
  const raw =
    process.env.FCM_SERVICE_ACCOUNT_JSON?.trim() ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
    '';
  if (!raw) return null;
  try {
    const decoded = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as Partial<FcmServiceAccount>;
    const projectId = (process.env.FCM_PROJECT_ID || parsed.project_id || '').trim();
    const clientEmail = (parsed.client_email || '').trim();
    const privateKey = (parsed.private_key || '').replace(/\\n/g, '\n').trim();
    if (!projectId || !clientEmail || !privateKey) return null;
    return { project_id: projectId, client_email: clientEmail, private_key: privateKey };
  } catch {
    return null;
  }
}

/** Report live readiness across all push & messaging channels (never exposes secrets). */
export function getNotificationChannelStatus(): NotificationChannelStatus {
  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
  const webPushConfigured = Boolean(vapidPublicKey && process.env.VAPID_PRIVATE_KEY?.trim());
  const fcmV1Configured = parseFcmServiceAccount() !== null;
  const fcmLegacyConfigured = Boolean(process.env.FCM_SERVER_KEY?.trim());
  const twilioCredsPresent = Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_ACCOUNT_SID !== 'DISABLED_IN_STAGING' &&
      process.env.TWILIO_AUTH_TOKEN !== 'DISABLED_IN_STAGING',
  );
  const whatsappConfigured = Boolean(twilioCredsPresent && process.env.TWILIO_WHATSAPP_NUMBER);
  const smsConfigured = Boolean(
    twilioCredsPresent && (process.env.TWILIO_SMS_NUMBER || process.env.TWILIO_FROM_NUMBER),
  );
  return {
    webPushConfigured,
    vapidPublicKey,
    fcmV1Configured,
    fcmLegacyConfigured,
    fcmConfigured: fcmV1Configured || fcmLegacyConfigured,
    whatsappConfigured,
    smsConfigured,
    quarantined: isOutboundNotificationQuarantined(),
  };
}

/** Sanitize per-module preferences object to known boolean keys only. */
export function sanitizePushPreferences(raw: unknown): PushPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const out: PushPreferences = {};
  for (const key of PUSH_MODULE_KEYS) {
    if (typeof input[key] === 'boolean') {
      out[key] = input[key] as boolean;
    }
  }
  return out;
}

// ── Repository Helpers (`user_push_devices`) ─────────────────────────────────

interface UserPushDeviceRow {
  id: string;
  tenant_id: string;
  user_id: string;
  channel: string;
  platform: string;
  app_surface: string;
  token: string;
  p256dh: string | null;
  auth_secret: string | null;
  device_label: string | null;
  preferences: unknown;
  is_active: boolean;
  last_seen_at: string;
  last_sent_at: string | null;
}

function mapDeviceRow(r: UserPushDeviceRow): UserPushDevice {
  const surface =
    r.app_surface === 'DRIVER_APK' ||
    r.app_surface === 'TECHNICIAN_APK' ||
    r.app_surface === 'MOBILE_PWA'
      ? r.app_surface
      : 'WEB';
  return {
    id: r.id,
    tenantId: r.tenant_id,
    userId: r.user_id,
    channel: r.channel === 'FCM' ? 'FCM' : 'WEB_PUSH',
    platform: r.platform === 'ANDROID' ? 'ANDROID' : r.platform === 'IOS' ? 'IOS' : 'WEB',
    appSurface: surface,
    token: r.token,
    p256dh: r.p256dh,
    authSecret: r.auth_secret,
    deviceLabel: r.device_label,
    preferences: sanitizePushPreferences(r.preferences),
    isActive: Boolean(r.is_active),
    lastSeenAt: r.last_seen_at,
    lastSentAt: r.last_sent_at,
  };
}

export async function upsertUserPushDevice(
  tx: TxClient,
  tenantId: string,
  input: {
    userId: string;
    channel: PushDeviceChannel;
    platform: PushDevicePlatform;
    appSurface?: PushAppSurface;
    token: string;
    p256dh?: string | null;
    authSecret?: string | null;
    deviceLabel?: string | null;
    preferences?: PushPreferences;
  },
): Promise<UserPushDevice> {
  const surface: PushAppSurface = input.appSurface ?? 'WEB';
  const prefs = sanitizePushPreferences(input.preferences);
  const [row] = await tx.$queryRawUnsafe<UserPushDeviceRow[]>(
    `INSERT INTO user_push_devices (
       tenant_id, user_id, channel, platform, app_surface,
       token, p256dh, auth_secret, device_label, preferences,
       is_active, last_seen_at, last_error, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10::jsonb,
       TRUE, NOW(), NULL, NOW()
     )
     ON CONFLICT (tenant_id, token) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           channel = EXCLUDED.channel,
           platform = EXCLUDED.platform,
           app_surface = EXCLUDED.app_surface,
           p256dh = EXCLUDED.p256dh,
           auth_secret = EXCLUDED.auth_secret,
           device_label = COALESCE(EXCLUDED.device_label, user_push_devices.device_label),
           preferences = CASE
             WHEN EXCLUDED.preferences = '{}'::jsonb THEN user_push_devices.preferences
             ELSE user_push_devices.preferences || EXCLUDED.preferences
           END,
           is_active = TRUE,
           last_seen_at = NOW(),
           last_error = NULL,
           updated_at = NOW()
     RETURNING id::text, tenant_id, user_id, channel, platform, app_surface,
               token, p256dh, auth_secret, device_label, preferences,
               is_active, last_seen_at::text, last_sent_at::text`,
    tenantId,
    input.userId,
    input.channel,
    input.platform,
    surface,
    input.token,
    input.p256dh ?? null,
    input.authSecret ?? null,
    input.deviceLabel ? input.deviceLabel.slice(0, 140) : null,
    JSON.stringify(prefs),
  );
  return mapDeviceRow(row);
}

export async function deactivateUserPushDevice(
  tx: TxClient,
  tenantId: string,
  userId: string,
  token: string,
): Promise<number> {
  const changed = await tx.$executeRawUnsafe(
    `UPDATE user_push_devices
        SET is_active = FALSE, updated_at = NOW()
      WHERE tenant_id = $1 AND user_id = $2 AND token = $3 AND is_active = TRUE`,
    tenantId,
    userId,
    token,
  );
  return Number(changed ?? 0);
}

export async function updateUserPushPreferences(
  tx: TxClient,
  tenantId: string,
  userId: string,
  preferences: PushPreferences,
): Promise<number> {
  const clean = sanitizePushPreferences(preferences);
  const changed = await tx.$executeRawUnsafe(
    `UPDATE user_push_devices
        SET preferences = preferences || $3::jsonb,
            updated_at = NOW()
      WHERE tenant_id = $1 AND user_id = $2 AND is_active = TRUE`,
    tenantId,
    userId,
    JSON.stringify(clean),
  );
  return Number(changed ?? 0);
}

export async function listUserPushDevices(
  tx: TxClient,
  tenantId: string,
  userIds: readonly string[],
): Promise<UserPushDevice[]> {
  const uniqueIds = Array.from(new Set(userIds.map((u) => u.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const rows = await bestEffortInTx(tx, 'push.user-devices.list', () =>
    tx.$queryRawUnsafe<UserPushDeviceRow[]>(
      `SELECT id::text, tenant_id, user_id, channel, platform, app_surface,
              token, p256dh, auth_secret, device_label, preferences,
              is_active, last_seen_at::text, last_sent_at::text
         FROM user_push_devices
        WHERE tenant_id = $1
          AND user_id = ANY($2::text[])
          AND is_active = TRUE
        ORDER BY last_seen_at DESC
        LIMIT 100`,
      tenantId,
      uniqueIds,
    ),
  );
  return (rows ?? []).map(mapDeviceRow);
}

// ── FCM HTTP v1 OAuth2 + Legacy Push Delivery ────────────────────────────────

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function getFcmV1AccessToken(
  sa: FcmServiceAccount,
  deps: UnifiedPushDeps,
): Promise<string | null> {
  const now = deps.nowMs ? deps.nowMs() : Date.now();
  const cacheKey = `${sa.project_id}:${sa.client_email}`;
  if (fcmTokenCache && fcmTokenCache.cacheKey === cacheKey && fcmTokenCache.expiresAtMs > now + 60_000) {
    return fcmTokenCache.accessToken;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp,
    }),
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${signingInput}.${signature}`;

  const fetchImpl = deps.fetchFn ?? fetch;
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) return null;
  const ttlMs = Math.min(3300, Math.max(300, Number(json.expires_in ?? 3600) - 300)) * 1000;
  fcmTokenCache = {
    cacheKey,
    accessToken: json.access_token,
    expiresAtMs: now + ttlMs,
  };
  return json.access_token;
}

export type SinglePushOutcome =
  | { ok: true }
  | { ok: false; prune: boolean; reason: string };

export async function sendFcmPush(
  deviceToken: string,
  payload: PushPayload,
  deps: UnifiedPushDeps = {},
): Promise<SinglePushOutcome> {
  if (isOutboundNotificationQuarantined()) {
    return { ok: false, prune: false, reason: 'quarantined_in_staging' };
  }

  const fetchImpl = deps.fetchFn ?? fetch;
  const dataStrings: Record<string, string> = {};
  if (payload.url) dataStrings.url = payload.url;
  if (payload.tag) dataStrings.tag = payload.tag;
  for (const [k, v] of Object.entries(payload.data ?? {})) {
    if (v !== undefined && v !== null) dataStrings[k] = String(v);
  }

  // 1. Prefer modern FCM HTTP v1 API
  const sa = parseFcmServiceAccount();
  if (sa) {
    try {
      const accessToken = await getFcmV1AccessToken(sa, deps);
      if (!accessToken) return { ok: false, prune: false, reason: 'fcm_oauth_failed' };
      const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
      const res = await fetchImpl(url, {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            notification: { title: payload.title, body: payload.body },
            data: dataStrings,
            android: {
              priority: 'HIGH',
              notification: {
                channel_id: ANDROID_NOTIFICATION_CHANNEL,
                sound: 'default',
                tag: payload.tag,
              },
            },
            apns: {
              headers: { 'apns-priority': '10' },
              payload: { aps: { sound: 'default' } },
            },
          },
        }),
      });
      if (res.ok) return { ok: true };
      const errText = await res.text().catch(() => '');
      const isGone =
        res.status === 404 ||
        res.status === 410 ||
        errText.includes('UNREGISTERED') ||
        errText.includes('INVALID_ARGUMENT');
      return { ok: false, prune: isGone, reason: `fcm_v1_${res.status}` };
    } catch (err) {
      captureException(err, { context: 'push.fcm_v1' });
      return { ok: false, prune: false, reason: 'fcm_network_error' };
    }
  }

  // 2. Legacy FCM Server Key fallback
  const legacyKey = process.env.FCM_SERVER_KEY?.trim();
  if (legacyKey) {
    try {
      const res = await fetchImpl('https://fcm.googleapis.com/fcm/send', {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: {
          Authorization: `key=${legacyKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: deviceToken,
          priority: 'high',
          notification: { title: payload.title, body: payload.body, sound: 'default', tag: payload.tag },
          data: dataStrings,
        }),
      });
      if (!res.ok) {
        return { ok: false, prune: res.status === 404 || res.status === 410, reason: `fcm_legacy_${res.status}` };
      }
      const json = (await res.json().catch(() => ({}))) as {
        failure?: number;
        results?: Array<{ error?: string }>;
      };
      const firstErr = json.results?.[0]?.error;
      if (firstErr) {
        const prune = firstErr === 'NotRegistered' || firstErr === 'InvalidRegistration';
        return { ok: false, prune, reason: `fcm_${firstErr}` };
      }
      return { ok: true };
    } catch (err) {
      captureException(err, { context: 'push.fcm_legacy' });
      return { ok: false, prune: false, reason: 'fcm_network_error' };
    }
  }

  return { ok: false, prune: false, reason: 'fcm_not_configured' };
}

async function defaultPruneUserDevices(tenantId: string, ids: string[], reason: string): Promise<void> {
  if (ids.length === 0) return;
  try {
    await runOutsideRlsScope(() =>
      withTenantRls(prisma, tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE user_push_devices
              SET is_active = FALSE, last_error = $3, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          ids,
          reason.slice(0, 200),
        ),
      ),
    );
  } catch {
    // Best-effort cleanup
  }
}

async function defaultMarkUserDevicesSent(tenantId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await runOutsideRlsScope(() =>
      withTenantRls(prisma, tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE user_push_devices
              SET last_sent_at = NOW(), last_error = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          ids,
        ),
      ),
    );
  } catch {
    // Best-effort telemetry
  }
}

/** Fan out a PushPayload across a list of WEB_PUSH and/or FCM device targets. */
export async function dispatchPushToDevices(
  tenantId: string,
  devices: readonly GenericPushTarget[],
  payload: PushPayload,
  opts: { module?: PushModuleKey; deps?: UnifiedPushDeps } = {},
): Promise<PushDispatchSummary> {
  const eligible = opts.module
    ? devices.filter((d) => d.preferences?.[opts.module!] !== false)
    : devices;

  if (eligible.length === 0) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      prunedIds: [],
      deviceIds: [],
      reason: devices.length > 0 ? 'muted_by_preference' : 'no_devices',
    };
  }

  if (isOutboundNotificationQuarantined()) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      prunedIds: [],
      deviceIds: eligible.map((d) => d.id),
      reason: 'quarantined_in_staging',
    };
  }

  const deps = opts.deps ?? {};
  const sendWebPush = deps.sendWebPushFn ?? sendPush;
  const webPushReady = Boolean(deps.sendWebPushFn || (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY));

  let sent = 0;
  let failed = 0;
  const sentIds: string[] = [];
  const prunedIds: string[] = [];
  let lastErrorReason: string | undefined;

  // Deduplicate by token so a dual-registered device never gets double-pinged
  const seenTokens = new Set<string>();
  const deduped: GenericPushTarget[] = [];
  for (const d of eligible) {
    if (!d.token || seenTokens.has(d.token)) continue;
    seenTokens.add(d.token);
    deduped.push(d);
  }

  await Promise.all(
    deduped.map(async (device) => {
      if (device.channel === 'WEB_PUSH') {
        if (!webPushReady || !device.p256dh || !device.authSecret) {
          failed += 1;
          lastErrorReason = webPushReady ? 'invalid_web_push_keys' : 'web_push_not_configured';
          return;
        }
        try {
          const res: WebPushSendResult = await sendWebPush(
            { endpoint: device.token, p256dh: device.p256dh, auth: device.authSecret },
            payload,
          );
          if (res.ok) {
            sent += 1;
            sentIds.push(device.id);
          } else {
            failed += 1;
            lastErrorReason = `web_push_${res.reason}`;
            if (res.reason === 'gone' || res.reason === 'invalid') {
              prunedIds.push(device.id);
            }
          }
        } catch (err) {
          failed += 1;
          lastErrorReason = err instanceof Error ? err.message : 'web_push_error';
        }
        return;
      }

      const res = await sendFcmPush(device.token, payload, deps);
      if (res.ok) {
        sent += 1;
        sentIds.push(device.id);
      } else {
        failed += 1;
        lastErrorReason = res.reason;
        if (res.prune) prunedIds.push(device.id);
      }
    }),
  );

  if (sentIds.length > 0) {
    await (deps.markSentFn ?? defaultMarkUserDevicesSent)(tenantId, sentIds);
  }
  if (prunedIds.length > 0) {
    await (deps.pruneFn ?? defaultPruneUserDevices)(tenantId, prunedIds, lastErrorReason ?? 'unregistered');
  }

  return {
    attempted: deduped.length,
    sent,
    failed,
    prunedIds,
    deviceIds: deduped.map((d) => d.id),
    ...(sent === 0 && lastErrorReason ? { reason: lastErrorReason } : {}),
  };
}

// ── High-Level Cross-Module Push Helpers ─────────────────────────────────────

/** Send a push notification to all active devices owned by one or more users in `tenantId`. */
export async function sendPushToUsers(
  tenantId: string,
  userIds: readonly string[],
  payload: PushPayload,
  opts: { module?: PushModuleKey; deps?: UnifiedPushDeps } = {},
): Promise<PushDispatchSummary> {
  const uniqueIds = Array.from(new Set(userIds.map((u) => u.trim()).filter(Boolean)));
  if (!tenantId || uniqueIds.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'no_users' };
  }
  if (isOutboundNotificationQuarantined()) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'quarantined_in_staging' };
  }
  try {
    const devices = await runOutsideRlsScope(() =>
      withTenantRls(prisma, tenantId, (tx) => listUserPushDevices(tx, tenantId, uniqueIds)),
    );
    return dispatchPushToDevices(tenantId, devices, payload, opts);
  } catch (err) {
    captureException(err, { context: 'push.sendToUsers', tags: { tenantId } });
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      prunedIds: [],
      deviceIds: [],
      reason: err instanceof Error ? err.message : 'lookup_failed',
    };
  }
}

/** Send a push notification to active members of `tenantId` matching the provided email addresses. */
export async function sendPushToEmails(
  tenantId: string,
  emails: readonly string[],
  payload: PushPayload,
  opts: { module?: PushModuleKey; deps?: UnifiedPushDeps } = {},
): Promise<PushDispatchSummary> {
  const cleanEmails = Array.from(
    new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'))),
  );
  if (!tenantId || cleanEmails.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'no_emails' };
  }
  if (isOutboundNotificationQuarantined()) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'quarantined_in_staging' };
  }
  try {
    const rows = await runOutsideRlsScope(() =>
      withPlatformAdmin(prisma, (tx) =>
        tx.userTenant.findMany({
          where: {
            tenantId,
            isActive: { not: false },
            user: { email: { in: cleanEmails, mode: 'insensitive' } },
          },
          select: { userId: true },
          take: 100,
        }),
      ),
    );
    const userIds = rows.map((r) => r.userId);
    return sendPushToUsers(tenantId, userIds, payload, opts);
  } catch (err) {
    captureException(err, { context: 'push.sendToEmails', tags: { tenantId } });
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'lookup_failed' };
  }
}

/** Send a push notification to all active members holding any of `roleCodes` in `tenantId`. */
export async function sendPushToRole(
  tenantId: string,
  roleCodes: readonly string[],
  payload: PushPayload,
  opts: { module?: PushModuleKey; deps?: UnifiedPushDeps } = {},
): Promise<PushDispatchSummary> {
  const cleanRoles = Array.from(new Set(roleCodes.map((r) => r.trim().toUpperCase()).filter(Boolean)));
  if (!tenantId || cleanRoles.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'no_roles' };
  }
  if (isOutboundNotificationQuarantined()) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'quarantined_in_staging' };
  }
  try {
    const rows = await runOutsideRlsScope(() =>
      withPlatformAdmin(prisma, (tx) =>
        tx.userTenant.findMany({
          where: {
            tenantId,
            isActive: { not: false },
            role: { code: { in: cleanRoles, mode: 'insensitive' } },
          },
          select: { userId: true },
          take: 100,
        }),
      ),
    );
    const userIds = rows.map((r) => r.userId);
    return sendPushToUsers(tenantId, userIds, payload, opts);
  } catch (err) {
    captureException(err, { context: 'push.sendToRole', tags: { tenantId } });
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'lookup_failed' };
  }
}

/**
 * Send a push notification to a Driver by `driverId`.
 * Resolves the linked User account in the driver's tenant via email or employeeId.
 */
export async function sendPushToDriver(
  driverId: string,
  payload: PushPayload,
  opts: { tenantId?: string; module?: PushModuleKey; deps?: UnifiedPushDeps } = {},
): Promise<PushDispatchSummary> {
  if (!driverId) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'no_driver' };
  }
  if (isOutboundNotificationQuarantined()) {
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'quarantined_in_staging' };
  }
  try {
    const driver = await runOutsideRlsScope(() =>
      withPlatformAdmin(prisma, (tx) =>
        tx.driver.findUnique({
          where: { id: driverId },
          select: { id: true, tenantId: true, email: true, contactNumber: true },
        }),
      ),
    );
    if (!driver) {
      // Fallback: some dispatch verticals pass User.id directly as candidate.driverId
      if (opts.tenantId) {
        return sendPushToUsers(opts.tenantId, [driverId], payload, {
          module: opts.module ?? 'dispatch',
          deps: opts.deps,
        });
      }
      return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'driver_not_found' };
    }
    const tenantId = opts.tenantId || driver.tenantId;
    if (!tenantId || (opts.tenantId && driver.tenantId && opts.tenantId !== driver.tenantId)) {
      return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'tenant_mismatch' };
    }

    const userIds = new Set<string>();
    const directRows = await runOutsideRlsScope(() =>
      withPlatformAdmin(prisma, (tx) =>
        tx.userTenant.findMany({
          where: {
            tenantId,
            isActive: { not: false },
            OR: [
              { userId: driverId },
              ...(driver.email ? [{ user: { email: { equals: driver.email, mode: 'insensitive' as const } } }] : []),
              ...(driver.contactNumber ? [{ user: { mobileNumber: driver.contactNumber } }] : []),
            ],
          },
          select: { userId: true },
          take: 5,
        }),
      ),
    );
    for (const r of directRows) userIds.add(r.userId);

    if (userIds.size === 0) {
      return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'driver_user_not_linked' };
    }
    return sendPushToUsers(tenantId, Array.from(userIds), payload, {
      module: opts.module ?? 'dispatch',
      deps: opts.deps,
    });
  } catch (err) {
    captureException(err, { context: 'push.sendToDriver', tags: { driverId } });
    return { attempted: 0, sent: 0, failed: 0, prunedIds: [], deviceIds: [], reason: 'lookup_failed' };
  }
}
