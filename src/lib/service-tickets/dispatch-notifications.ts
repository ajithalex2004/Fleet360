/**
 * Instant Multi-Channel Technician Dispatch & Assignment Notifications:
 *   1. WhatsApp (via Twilio REST API in `@/lib/whatsapp`) — dispatches instant
 *      UAE-formatted work-order alerts to assigned technicians' mobile numbers,
 *      plus optional customer live ETA tracking links (`/track-ticket/<token>`).
 *   2. Mobile Push (FCM HTTP v1 API + Legacy FCM fallback + Web Push VAPID) —
 *      pushes high-priority job alerts directly to registered devices stored in
 *      `fsm_technician_push_tokens` (Android/iOS Technician APK & PWA).
 *
 * All delivery helpers are strictly best-effort (never throw into HTTP route
 * handlers), respect staging notification quarantine (`DISABLE_OUTBOUND_NOTIFICATIONS`
 * / `MOCK_NOTIFICATIONS`), and automatically prune invalid/unregistered device
 * tokens so stale installs do not accumulate errors.
 */

import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { sendWhatsApp, type WhatsAppSendResult } from '@/lib/whatsapp';
import { sendPush, type PushPayload, type SendResult as WebPushSendResult } from '@/lib/push/server';
import { captureException } from '@/lib/sentry';
import { formatDubaiWindow } from '@/lib/service-tickets/email-alerts';
import type { FsmWorkVisit } from '@/lib/service-tickets/dispatch';

export type PushTokenChannel = 'FCM' | 'WEB_PUSH';
export type PushTokenPlatform = 'ANDROID' | 'IOS' | 'WEB';

export interface TechnicianPushToken {
  id: string;
  tenantId: string;
  technicianId: string;
  userId: string | null;
  channel: PushTokenChannel;
  platform: PushTokenPlatform;
  token: string;
  p256dh: string | null;
  authSecret: string | null;
  deviceLabel: string | null;
  isActive: boolean;
  lastSeenAt: string;
  lastSentAt: string | null;
}

export interface ChannelDispatchSummary {
  attempted: number;
  sent: number;
  failed: number;
  prunedTokenIds?: string[];
  recipients: string[];
  reason?: string;
}

export interface VisitInstantAlertOutcome {
  whatsappCrew: ChannelDispatchSummary;
  whatsappCustomer: ChannelDispatchSummary;
  pushCrew: ChannelDispatchSummary;
}

export interface DispatchNotificationDeps {
  sendWhatsAppFn?: typeof sendWhatsApp;
  sendPushFn?: typeof sendPush;
  fetchFn?: typeof fetch;
  appUrl?: string;
  nowMs?: () => number;
  pruneTokensFn?: (tenantId: string, tokenIds: string[], reason: string) => Promise<void>;
  markSentFn?: (tenantId: string, tokenIds: string[]) => Promise<void>;
}

interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Cached OAuth2 access token for FCM HTTP v1 (scoped to process lifetime)
let fcmTokenCache: { cacheKey: string; accessToken: string; expiresAtMs: number } | null = null;

/** Test helper to clear in-memory FCM OAuth2 token cache between test runs. */
export function _resetFcmTokenCacheForTests(): void {
  fcmTokenCache = null;
}

function getAppBaseUrl(override?: string): string {
  const raw =
    override ||
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
    'https://fleet360-app-production.up.railway.app';
  return raw.replace(/\/+$/, '');
}

function isOutboundQuarantined(): boolean {
  return (
    process.env.DISABLE_OUTBOUND_NOTIFICATIONS === 'true' ||
    process.env.MOCK_NOTIFICATIONS === 'true'
  );
}

/** Deduplicate and normalize phone numbers (strips empty/short values). */
export function collectValidPhones(
  candidates: ReadonlyArray<string | null | undefined>,
  exclude: ReadonlyArray<string | null | undefined> = [],
): string[] {
  const canonical = (raw: string | null | undefined): string | null => {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    if (!t) return null;
    let cleaned = t.startsWith('+') ? '+' + t.slice(1).replace(/\D/g, '') : t.replace(/\D/g, '');
    if (!cleaned.startsWith('+')) {
      if (cleaned.startsWith('0')) cleaned = cleaned.slice(1);
      if (cleaned.startsWith('971')) cleaned = '+' + cleaned;
      else if (cleaned.length >= 9) cleaned = '+971' + cleaned;
    }
    return cleaned.length >= 9 ? cleaned : null;
  };

  const excluded = new Set(exclude.map(canonical).filter((v): v is string => Boolean(v)));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const norm = canonical(raw);
    if (!norm || excluded.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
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

export function getDispatchChannelStatus(): {
  whatsappConfigured: boolean;
  fcmV1Configured: boolean;
  fcmLegacyConfigured: boolean;
  fcmConfigured: boolean;
  webPushConfigured: boolean;
  vapidPublicKey: string | null;
} {
  const whatsappConfigured = Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_WHATSAPP_NUMBER &&
      process.env.TWILIO_ACCOUNT_SID !== 'DISABLED_IN_STAGING' &&
      process.env.TWILIO_AUTH_TOKEN !== 'DISABLED_IN_STAGING',
  );
  const fcmV1Configured = parseFcmServiceAccount() !== null;
  const fcmLegacyConfigured = Boolean(process.env.FCM_SERVER_KEY?.trim());
  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
  const webPushConfigured = Boolean(vapidPublicKey && process.env.VAPID_PRIVATE_KEY?.trim());
  return {
    whatsappConfigured,
    fcmV1Configured,
    fcmLegacyConfigured,
    fcmConfigured: fcmV1Configured || fcmLegacyConfigured,
    webPushConfigured,
    vapidPublicKey,
  };
}

// ── Push Token Repository ────────────────────────────────────────────────────

interface PushTokenRow {
  id: string;
  tenant_id: string;
  technician_id: string;
  user_id: string | null;
  channel: string;
  platform: string;
  token: string;
  p256dh: string | null;
  auth_secret: string | null;
  device_label: string | null;
  is_active: boolean;
  last_seen_at: string;
  last_sent_at: string | null;
}

function mapPushTokenRow(r: PushTokenRow): TechnicianPushToken {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    technicianId: r.technician_id,
    userId: r.user_id,
    channel: r.channel === 'WEB_PUSH' ? 'WEB_PUSH' : 'FCM',
    platform: r.platform === 'IOS' ? 'IOS' : r.platform === 'WEB' ? 'WEB' : 'ANDROID',
    token: r.token,
    p256dh: r.p256dh,
    authSecret: r.auth_secret,
    deviceLabel: r.device_label,
    isActive: Boolean(r.is_active),
    lastSeenAt: r.last_seen_at,
    lastSentAt: r.last_sent_at,
  };
}

export async function upsertTechnicianPushToken(
  tx: TxClient,
  tenantId: string,
  input: {
    technicianId: string;
    userId?: string | null;
    channel: PushTokenChannel;
    platform: PushTokenPlatform;
    token: string;
    p256dh?: string | null;
    authSecret?: string | null;
    deviceLabel?: string | null;
  },
): Promise<TechnicianPushToken> {
  const [row] = await tx.$queryRawUnsafe<PushTokenRow[]>(
    `INSERT INTO fsm_technician_push_tokens (
       tenant_id, technician_id, user_id, channel, platform,
       token, p256dh, auth_secret, device_label,
       is_active, last_seen_at, last_error, updated_at
     ) VALUES (
       $1, $2::uuid, $3, $4, $5,
       $6, $7, $8, $9,
       TRUE, NOW(), NULL, NOW()
     )
     ON CONFLICT (tenant_id, token) DO UPDATE
       SET technician_id = EXCLUDED.technician_id,
           user_id = COALESCE(EXCLUDED.user_id, fsm_technician_push_tokens.user_id),
           channel = EXCLUDED.channel,
           platform = EXCLUDED.platform,
           p256dh = EXCLUDED.p256dh,
           auth_secret = EXCLUDED.auth_secret,
           device_label = COALESCE(EXCLUDED.device_label, fsm_technician_push_tokens.device_label),
           is_active = TRUE,
           last_seen_at = NOW(),
           last_error = NULL,
           updated_at = NOW()
     RETURNING id::text, tenant_id, technician_id::text, user_id, channel, platform,
               token, p256dh, auth_secret, device_label, is_active,
               last_seen_at::text, last_sent_at::text`,
    tenantId,
    input.technicianId,
    input.userId ?? null,
    input.channel,
    input.platform,
    input.token,
    input.p256dh ?? null,
    input.authSecret ?? null,
    input.deviceLabel ? input.deviceLabel.slice(0, 140) : null,
  );
  return mapPushTokenRow(row);
}

export async function deactivateTechnicianPushToken(
  tx: TxClient,
  tenantId: string,
  technicianId: string,
  token: string,
): Promise<number> {
  const changed = await tx.$executeRawUnsafe(
    `UPDATE fsm_technician_push_tokens
        SET is_active = FALSE, updated_at = NOW()
      WHERE tenant_id = $1 AND technician_id = $2::uuid AND token = $3 AND is_active = TRUE`,
    tenantId,
    technicianId,
    token,
  );
  return Number(changed ?? 0);
}

export async function listTechnicianPushTokens(
  tx: TxClient,
  tenantId: string,
  technicianIds: readonly string[],
): Promise<TechnicianPushToken[]> {
  const validIds = Array.from(new Set(technicianIds.filter((id) => UUID_RE.test(id))));
  if (validIds.length === 0) return [];
  const fsmRows = await bestEffortInTx(tx, 'fsm.push-tokens.list', () =>
    tx.$queryRawUnsafe<PushTokenRow[]>(
      `SELECT id::text, tenant_id, technician_id::text, user_id, channel, platform,
              token, p256dh, auth_secret, device_label, is_active,
              last_seen_at::text, last_sent_at::text
         FROM fsm_technician_push_tokens
        WHERE tenant_id = $1
          AND technician_id = ANY($2::uuid[])
          AND is_active = TRUE
        ORDER BY last_seen_at DESC
        LIMIT 50`,
      tenantId,
      validIds,
    ),
  );
  // Also merge any active platform-wide `user_push_devices` for these technicians' linked accounts
  // (deduplicated by token) so enabling push anywhere in Fleet360 delivers FSM alerts too.
  const unifiedRows = await bestEffortInTx(tx, 'fsm.push-tokens.list-unified', () =>
    tx.$queryRawUnsafe<PushTokenRow[]>(
      `SELECT d.id::text, d.tenant_id, t.id::text AS technician_id, d.user_id, d.channel, d.platform,
              d.token, d.p256dh, d.auth_secret, d.device_label, d.is_active,
              d.last_seen_at::text, d.last_sent_at::text
         FROM user_push_devices d
         JOIN fsm_technicians t
           ON t.tenant_id = d.tenant_id
          AND t.user_id = d.user_id
          AND t.deleted_at IS NULL
        WHERE d.tenant_id = $1
          AND t.id = ANY($2::uuid[])
          AND d.is_active = TRUE
          AND COALESCE((d.preferences ->> 'fsm')::boolean, TRUE) = TRUE
        ORDER BY d.last_seen_at DESC
        LIMIT 50`,
      tenantId,
      validIds,
    ),
  );

  const seen = new Set<string>();
  const merged: TechnicianPushToken[] = [];
  for (const row of [...(fsmRows ?? []), ...(unifiedRows ?? [])]) {
    if (!row.token || seen.has(row.token)) continue;
    seen.add(row.token);
    merged.push(mapPushTokenRow(row));
  }
  return merged;
}

/**
 * Best-effort lookup of customer contact phones + public trackingToken for a ticket.
 * Runs safely inside an active tenant RLS transaction.
 */
export async function resolveTicketDispatchContacts(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
): Promise<{ customerPhones: string[]; trackingToken: string | null }> {
  const row = await bestEffortInTx(tx, 'fsm.dispatch.contacts', async () => {
    const [r] = await tx.$queryRawUnsafe<
      Array<{
        contact_mobile: string | null;
        customer_phone: string | null;
        tracking_token: string | null;
      }>
    >(
      `SELECT st.custom_fields ->> 'contactMobile' AS contact_mobile,
              COALESCE(
                to_jsonb(c) ->> 'contact_person_phone',
                to_jsonb(c) ->> 'phone',
                to_jsonb(c) ->> 'mobile'
              ) AS customer_phone,
              st.custom_fields ->> 'trackingToken' AS tracking_token
         FROM service_tickets st
         LEFT JOIN customers c
           ON c.id = (to_jsonb(st) ->> 'customer_id')
          AND c.tenant_id = st.tenant_id
        WHERE st.id = $1::uuid
          AND st.tenant_id = $2
          AND st.deleted_at IS NULL
        LIMIT 1`,
      ticketId,
      tenantId,
    );
    return r ?? null;
  });

  if (!row) return { customerPhones: [], trackingToken: null };
  return {
    customerPhones: collectValidPhones([row.contact_mobile, row.customer_phone]),
    trackingToken: row.tracking_token && /^[a-f0-9]{24,64}$/i.test(row.tracking_token) ? row.tracking_token : null,
  };
}

/** Best-effort lookup of a technician by email or id for ticket assignment instant alerts. */
export async function resolveTechnicianAlertTarget(
  tx: TxClient,
  tenantId: string,
  input: { technicianId?: string | null; email?: string | null },
): Promise<{ technicianId: string; fullName: string; mobile: string | null; tokens: TechnicianPushToken[] } | null> {
  const techRow = await bestEffortInTx(tx, 'fsm.dispatch.tech-target', async () => {
    if (input.technicianId && UUID_RE.test(input.technicianId)) {
      const [r] = await tx.$queryRawUnsafe<Array<{ id: string; full_name: string; mobile: string | null }>>(
        `SELECT id::text, full_name, mobile
           FROM fsm_technicians
          WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL
          LIMIT 1`,
        tenantId,
        input.technicianId,
      );
      if (r) return r;
    }
    if (input.email && input.email.includes('@')) {
      const [r] = await tx.$queryRawUnsafe<Array<{ id: string; full_name: string; mobile: string | null }>>(
        `SELECT id::text, full_name, mobile
           FROM fsm_technicians
          WHERE tenant_id = $1 AND LOWER(email) = LOWER($2) AND deleted_at IS NULL
          LIMIT 1`,
        tenantId,
        input.email.trim(),
      );
      if (r) return r;
    }
    return null;
  });
  if (!techRow) return null;
  const tokens = await listTechnicianPushTokens(tx, tenantId, [techRow.id]);
  return {
    technicianId: techRow.id,
    fullName: techRow.full_name,
    mobile: techRow.mobile,
    tokens,
  };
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
  deps: DispatchNotificationDeps,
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

type SinglePushOutcome =
  | { ok: true }
  | { ok: false; prune: boolean; reason: string };

async function sendFcmNotification(
  deviceToken: string,
  payload: PushPayload,
  deps: DispatchNotificationDeps,
): Promise<SinglePushOutcome> {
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
                channel_id: 'fleet360_dispatch_alerts_v2',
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
      captureException(err, { context: 'fsm.push.fcm_v1' });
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
      if (!res.ok) return { ok: false, prune: res.status === 404 || res.status === 410, reason: `fcm_legacy_${res.status}` };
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
      captureException(err, { context: 'fsm.push.fcm_legacy' });
      return { ok: false, prune: false, reason: 'fcm_network_error' };
    }
  }

  return { ok: false, prune: false, reason: 'fcm_not_configured' };
}

async function defaultPruneTokens(tenantId: string, tokenIds: string[], reason: string): Promise<void> {
  if (tokenIds.length === 0) return;
  try {
    await withTenantRls(prisma, tenantId, async (tx) => {
      await bestEffortInTx(tx, 'fsm.push-tokens.prune', () =>
        tx.$executeRawUnsafe(
          `UPDATE fsm_technician_push_tokens
              SET is_active = FALSE, last_error = $3, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          tokenIds,
          reason.slice(0, 200),
        ),
      );
      await bestEffortInTx(tx, 'push.user-devices.prune', () =>
        tx.$executeRawUnsafe(
          `UPDATE user_push_devices
              SET is_active = FALSE, last_error = $3, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          tokenIds,
          reason.slice(0, 200),
        ),
      );
    });
  } catch {
    // Best-effort cleanup
  }
}

async function defaultMarkTokensSent(tenantId: string, tokenIds: string[]): Promise<void> {
  if (tokenIds.length === 0) return;
  try {
    await withTenantRls(prisma, tenantId, async (tx) => {
      await bestEffortInTx(tx, 'fsm.push-tokens.mark-sent', () =>
        tx.$executeRawUnsafe(
          `UPDATE fsm_technician_push_tokens
              SET last_sent_at = NOW(), last_error = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          tokenIds,
        ),
      );
      await bestEffortInTx(tx, 'push.user-devices.mark-sent', () =>
        tx.$executeRawUnsafe(
          `UPDATE user_push_devices
              SET last_sent_at = NOW(), last_error = NULL, updated_at = NOW()
            WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          tenantId,
          tokenIds,
        ),
      );
    });
  } catch {
    // Best-effort telemetry
  }
}

export async function dispatchPushToTokens(
  tenantId: string,
  tokens: readonly TechnicianPushToken[],
  payload: PushPayload,
  deps: DispatchNotificationDeps = {},
): Promise<ChannelDispatchSummary> {
  if (tokens.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, prunedTokenIds: [], recipients: [], reason: 'no_tokens' };
  }
  if (isOutboundQuarantined()) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      prunedTokenIds: [],
      recipients: tokens.map((t) => t.id),
      reason: 'quarantined_in_staging',
    };
  }

  const sendWebPush = deps.sendPushFn ?? sendPush;
  const webPushReady = Boolean(deps.sendPushFn || (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY));

  let sent = 0;
  let failed = 0;
  const sentIds: string[] = [];
  const prunedIds: string[] = [];
  let lastReason: string | undefined;

  await Promise.all(
    tokens.map(async (tok) => {
      if (tok.channel === 'WEB_PUSH') {
        if (!webPushReady) {
          failed++;
          lastReason = 'vapid_not_configured';
          return;
        }
        if (!tok.p256dh || !tok.authSecret) {
          failed++;
          prunedIds.push(tok.id);
          lastReason = 'invalid_web_push_keys';
          return;
        }
        try {
          const res: WebPushSendResult = await sendWebPush(
            { endpoint: tok.token, p256dh: tok.p256dh, auth: tok.authSecret },
            payload,
          );
          if (res.ok) {
            sent++;
            sentIds.push(tok.id);
          } else {
            failed++;
            lastReason = `web_push_${res.reason}`;
            if (res.reason === 'gone' || res.reason === 'invalid') prunedIds.push(tok.id);
          }
        } catch {
          failed++;
          lastReason = 'web_push_error';
        }
        return;
      }

      // FCM (Android / iOS)
      const fcmRes = await sendFcmNotification(tok.token, payload, deps);
      if (fcmRes.ok) {
        sent++;
        sentIds.push(tok.id);
      } else {
        failed++;
        lastReason = fcmRes.reason;
        if (fcmRes.prune) prunedIds.push(tok.id);
      }
    }),
  );

  if (sentIds.length > 0) {
    await (deps.markSentFn ?? defaultMarkTokensSent)(tenantId, sentIds);
  }
  if (prunedIds.length > 0) {
    await (deps.pruneTokensFn ?? defaultPruneTokens)(tenantId, prunedIds, lastReason ?? 'unregistered');
  }

  return {
    attempted: tokens.length,
    sent,
    failed,
    prunedTokenIds: prunedIds,
    recipients: tokens.map((t) => t.id),
    ...(sent === 0 && lastReason ? { reason: lastReason } : {}),
  };
}

// ── WhatsApp + Push Visit & Ticket Dispatch Orchestrators ────────────────────

export function buildTechnicianVisitWhatsAppBody(input: {
  visit: FsmWorkVisit;
  isReschedule?: boolean;
  appUrl: string;
}): string {
  const { visit } = input;
  const ref = visit.ticketReadableId ?? visit.ticketId.slice(0, 8);
  const windowLabel = formatDubaiWindow(visit.scheduledStartAt, visit.scheduledEndAt);
  const crewList = visit.crew.map((c) => `${c.fullName} (${c.role})`).join(', ');
  const lines = [
    `${input.isReschedule ? '🔄 Dispatch Updated' : '🛠️ New Field Dispatch'} — ${ref} (Visit #${visit.visitNumber})`,
    '',
    `📋 ${visit.ticketTitle}`,
    `⚡ Priority: ${visit.ticketPriority}`,
    `🕐 Window: ${windowLabel}`,
    ...(visit.siteName ? [`📍 Site: ${visit.siteName}`] : []),
    ...(visit.siteAddress ? [`🗺️ Address: ${visit.siteAddress}`] : []),
    ...(crewList ? [`👷 Crew: ${crewList}`] : []),
    ...(visit.dispatchNotes?.trim() ? ['', `📝 Notes: ${visit.dispatchNotes.trim()}`] : []),
    '',
    `Open Technician App: ${input.appUrl}/technician-app`,
    '— Fleet360 Field Dispatch',
  ];
  return lines.join('\n');
}

export function buildCustomerVisitWhatsAppBody(input: {
  visit: FsmWorkVisit;
  isReschedule?: boolean;
  trackingToken?: string | null;
  appUrl: string;
}): string {
  const { visit } = input;
  const ref = visit.ticketReadableId ?? visit.ticketId.slice(0, 8);
  const windowLabel = formatDubaiWindow(visit.scheduledStartAt, visit.scheduledEndAt);
  const lead = visit.crew.find((c) => c.role === 'LEAD') ?? visit.crew[0] ?? null;
  const lines = [
    `${input.isReschedule ? '🔄 Visit Rescheduled' : '✅ Technician Dispatched'} — ${ref}`,
    '',
    `Your service request "${visit.ticketTitle}" has a scheduled technician visit:`,
    `👷 Technician: ${lead ? lead.fullName : 'Field Operations Team'}`,
    `🕐 Window: ${windowLabel}`,
    ...(visit.siteName ? [`📍 Site: ${visit.siteName}`] : []),
    ...(input.trackingToken ? ['', `🔴 Track Live ETA: ${input.appUrl}/track-ticket/${input.trackingToken}`] : []),
    '',
    '— Fleet360 Field Service',
  ];
  return lines.join('\n');
}

async function sendWhatsAppBatch(
  phones: string[],
  body: string,
  deps: DispatchNotificationDeps,
): Promise<ChannelDispatchSummary> {
  if (phones.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, recipients: [], reason: 'no_phone' };
  }
  const waSender = deps.sendWhatsAppFn ?? sendWhatsApp;
  let sent = 0;
  let failed = 0;
  let lastReason: string | undefined;

  await Promise.all(
    phones.map(async (phone) => {
      try {
        const res: WhatsAppSendResult = await waSender({ to: phone, body });
        if (res.sent) {
          sent++;
        } else {
          failed++;
          lastReason = res.reason ?? res.error ?? 'whatsapp_failed';
        }
      } catch (err) {
        failed++;
        lastReason = err instanceof Error ? err.message : 'whatsapp_error';
      }
    }),
  );

  return {
    attempted: phones.length,
    sent,
    failed,
    recipients: phones,
    ...(sent === 0 && lastReason ? { reason: lastReason } : {}),
  };
}

/**
 * Fires instant WhatsApp + FCM/Web Push alerts to assigned crew members
 * (and optional WhatsApp live ETA tracking link to the customer).
 * Never throws into HTTP handlers.
 */
export async function sendVisitInstantAlerts(
  input: {
    tenantId: string;
    visit: FsmWorkVisit;
    isReschedule?: boolean;
    crewPushTokens?: readonly TechnicianPushToken[];
    customerPhones?: ReadonlyArray<string | null | undefined>;
    trackingToken?: string | null;
  },
  deps: DispatchNotificationDeps = {},
): Promise<VisitInstantAlertOutcome> {
  const appUrl = getAppBaseUrl(deps.appUrl);
  const { visit } = input;
  const ref = visit.ticketReadableId ?? visit.ticketId.slice(0, 8);
  const windowLabel = formatDubaiWindow(visit.scheduledStartAt, visit.scheduledEndAt);

  const crewPhones = collectValidPhones(visit.crew.map((c) => c.mobile));
  const customerPhones = collectValidPhones(input.customerPhones ?? [], crewPhones);

  const crewWaBody = buildTechnicianVisitWhatsAppBody({
    visit,
    isReschedule: input.isReschedule,
    appUrl,
  });
  const custWaBody = buildCustomerVisitWhatsAppBody({
    visit,
    isReschedule: input.isReschedule,
    trackingToken: input.trackingToken,
    appUrl,
  });

  const pushPayload: PushPayload = {
    title: `${input.isReschedule ? 'Dispatch Updated' : 'New Visit Assigned'}: ${ref}`,
    body: `${visit.ticketPriority} · ${visit.ticketTitle}${visit.siteName ? ` @ ${visit.siteName}` : ''} (${windowLabel})`,
    url: '/technician-app',
    tag: `fsm-visit-${visit.id}`,
    sound: 'default',
    data: {
      type: 'FSM_VISIT_DISPATCH',
      visitId: visit.id,
      ticketId: visit.ticketId,
      ticketRef: ref,
      priority: visit.ticketPriority,
      isReschedule: Boolean(input.isReschedule),
    },
  };

  const [whatsappCrew, whatsappCustomer, pushCrew] = await Promise.all([
    sendWhatsAppBatch(crewPhones, crewWaBody, deps),
    sendWhatsAppBatch(customerPhones, custWaBody, deps),
    dispatchPushToTokens(input.tenantId, input.crewPushTokens ?? [], pushPayload, deps),
  ]);

  return { whatsappCrew, whatsappCustomer, pushCrew };
}

/**
 * Fires instant WhatsApp + FCM/Web Push alert when a ticket is assigned/reassigned
 * to a technician (before or independent of scheduling a visit).
 */
export async function sendTicketAssignmentInstantAlerts(
  input: {
    tenantId: string;
    ticketId: string;
    readableId: string;
    title: string;
    serviceTypeName: string;
    priority: string;
    status: string;
    assigneeName?: string | null;
    assigneeMobile?: string | null;
    pushTokens?: readonly TechnicianPushToken[];
  },
  deps: DispatchNotificationDeps = {},
): Promise<{ whatsapp: ChannelDispatchSummary; push: ChannelDispatchSummary }> {
  const appUrl = getAppBaseUrl(deps.appUrl);
  const phones = collectValidPhones([input.assigneeMobile]);
  const waBody = [
    `🔔 Work Order Assigned — ${input.readableId} (${input.priority})`,
    '',
    `${input.assigneeName ? `Hi ${input.assigneeName}, ` : ''}a service request has been assigned to you:`,
    `📋 ${input.title}`,
    `🏷️ Type: ${input.serviceTypeName}`,
    `📌 Status: ${input.status}`,
    '',
    `Open Technician App: ${appUrl}/technician-app`,
    '— Fleet360 Field Dispatch',
  ].join('\n');

  const pushPayload: PushPayload = {
    title: `Work Order Assigned: ${input.readableId}`,
    body: `${input.priority} · ${input.title}`,
    url: '/technician-app',
    tag: `fsm-ticket-${input.ticketId}`,
    sound: 'default',
    data: {
      type: 'FSM_TICKET_ASSIGNED',
      ticketId: input.ticketId,
      ticketRef: input.readableId,
      priority: input.priority,
    },
  };

  const [whatsapp, push] = await Promise.all([
    sendWhatsAppBatch(phones, waBody, deps),
    dispatchPushToTokens(input.tenantId, input.pushTokens ?? [], pushPayload, deps),
  ]);

  return { whatsapp, push };
}
