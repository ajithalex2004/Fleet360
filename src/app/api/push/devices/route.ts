export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET    /api/push/devices — inspect caller's active push devices, preferences & channel readiness
 * POST   /api/push/devices — register/refresh a Web Push (VAPID) or native FCM device for caller
 * PATCH  /api/push/devices — update per-module push notification preferences for caller's devices
 * DELETE /api/push/devices — deactivate a push device token (opt-out or logout)
 *
 * Auth: `push: SELF` — accessible to EVERY signed-in active member across all
 * Fleet360 roles (SUPER_ADMIN, TENANT_ADMIN, FLEET_MANAGER, DISPATCHER, FINANCE,
 * DRIVER, FIELD_TECHNICIAN, VIEWER, etc.) strictly scoped to the caller's own
 * `userId` inside their verified `tenantId` under FORCE ROW LEVEL SECURITY.
 *
 * Note: Because `/api/push/` is in `PUBLIC_PREFIXES`, Edge middleware does not
 * inject `x-tenant-id`/`x-user-id` headers on this path. Each handler verifies
 * the signed durable session directly via `resolvePushDeviceSession()` (supporting
 * `Authorization: Bearer`, `xl-session`, and `xl-driver-session`) and confirms
 * active tenant membership inside `withTenantRls`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { resolvePushDeviceSession, type PushDeviceSession } from '@/lib/push/auth';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { captureException } from '@/lib/sentry';
import {
  deactivateUserPushDevice,
  getNotificationChannelStatus,
  listUserPushDevices,
  sanitizePushPreferences,
  updateUserPushPreferences,
  upsertUserPushDevice,
  type PushAppSurface,
  type PushDeviceChannel,
  type PushDevicePlatform,
} from '@/lib/push/unified-dispatcher';

const VALID_CHANNELS = new Set<PushDeviceChannel>(['FCM', 'WEB_PUSH']);
const VALID_PLATFORMS = new Set<PushDevicePlatform>(['ANDROID', 'IOS', 'WEB']);
const VALID_SURFACES = new Set<PushAppSurface>(['WEB', 'DRIVER_APK', 'TECHNICIAN_APK', 'MOBILE_PWA']);

async function authenticatePushCaller(req: NextRequest): Promise<PushDeviceSession | null> {
  const middlewareAuth = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (middlewareAuth.ok && middlewareAuth.userId) {
    return {
      tenantId: middlewareAuth.tenantId,
      userId: middlewareAuth.userId,
      email: (req.headers.get('x-user-email') || '').trim().toLowerCase(),
    };
  }
  return resolvePushDeviceSession(req);
}

async function hasActiveTenantMembership(tx: TxClient, session: PushDeviceSession): Promise<boolean> {
  const row = await tx.userTenant.findFirst({
    where: {
      tenantId: session.tenantId,
      userId: session.userId,
      isActive: { not: false },
      user: { isActive: true },
      tenant: { isActive: true },
    },
    select: { id: true },
  });
  return Boolean(row);
}

export async function GET(req: NextRequest) {
  const session = await authenticatePushCaller(req);
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId } = session;

  const channels = getNotificationChannelStatus();

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await hasActiveTenantMembership(tx, session))) {
        return NextResponse.json({ error: 'Account membership is inactive' }, { status: 403 });
      }
      const devices = await listUserPushDevices(tx, tenantId, [userId]);
      const preferences = devices[0]?.preferences ?? {};
      return NextResponse.json({
        ok: true,
        registeredCount: devices.length,
        preferences,
        devices: devices.map((d) => ({
          id: d.id,
          channel: d.channel,
          platform: d.platform,
          appSurface: d.appSurface,
          deviceLabel: d.deviceLabel,
          lastSeenAt: d.lastSeenAt,
          lastSentAt: d.lastSentAt,
        })),
        channels,
      });
    } catch (err) {
      captureException(err, { context: 'push.devices.get', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to inspect push devices.' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest) {
  const session = await authenticatePushCaller(req);
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId, email: userEmail } = session;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }
  const body = stripTenantOwnershipFields(rawBody);

  const channelRaw = String(body.channel || 'WEB_PUSH').trim().toUpperCase() as PushDeviceChannel;
  const channel: PushDeviceChannel = VALID_CHANNELS.has(channelRaw) ? channelRaw : 'WEB_PUSH';

  const platformRaw = String(
    body.platform || (channel === 'WEB_PUSH' ? 'WEB' : 'ANDROID'),
  ).trim().toUpperCase() as PushDevicePlatform;
  const platform: PushDevicePlatform = VALID_PLATFORMS.has(platformRaw) ? platformRaw : 'WEB';

  const surfaceRaw = String(body.appSurface || 'WEB').trim().toUpperCase() as PushAppSurface;
  const appSurface: PushAppSurface = VALID_SURFACES.has(surfaceRaw) ? surfaceRaw : 'WEB';

  const sub =
    body.subscription && typeof body.subscription === 'object'
      ? (body.subscription as { endpoint?: string; keys?: { p256dh?: string; auth?: string } })
      : null;

  const token = String(body.token || sub?.endpoint || '').trim();
  const p256dh = String(body.p256dh || sub?.keys?.p256dh || '').trim() || null;
  const authSecret = String(body.authSecret || body.auth || sub?.keys?.auth || '').trim() || null;
  const deviceLabel =
    typeof body.deviceLabel === 'string' && body.deviceLabel.trim()
      ? body.deviceLabel.trim()
      : req.headers.get('user-agent')?.slice(0, 140) || null;
  const preferences = sanitizePushPreferences(body.preferences);

  if (!token || token.length < 16 || token.length > 4096) {
    return NextResponse.json(
      { ok: false, error: 'A valid push token or Web Push endpoint is required.' },
      { status: 400 },
    );
  }
  if (channel === 'WEB_PUSH' && (!p256dh || !authSecret)) {
    return NextResponse.json(
      { ok: false, error: 'Web Push subscriptions require p256dh and authSecret keys.' },
      { status: 400 },
    );
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await hasActiveTenantMembership(tx, session))) {
        return NextResponse.json({ error: 'Account membership is inactive' }, { status: 403 });
      }
      const saved = await upsertUserPushDevice(tx, tenantId, {
        userId,
        channel,
        platform,
        appSurface,
        token,
        p256dh,
        authSecret,
        deviceLabel,
        preferences,
      });

      // Best-effort mirror to `fsm_technician_push_tokens` when caller is also an active technician
      await bestEffortInTx(tx, 'push.devices.mirror-fsm', async () => {
        const techRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text
             FROM fsm_technicians
            WHERE tenant_id = $1
              AND deleted_at IS NULL
              AND (user_id = $2 OR ($3 <> '' AND LOWER(email) = $3))
            LIMIT 1`,
          tenantId,
          userId,
          userEmail,
        );
        const techId = techRows[0]?.id;
        if (!techId) return;
        await tx.$executeRawUnsafe(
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
                 user_id = EXCLUDED.user_id,
                 channel = EXCLUDED.channel,
                 platform = EXCLUDED.platform,
                 p256dh = EXCLUDED.p256dh,
                 auth_secret = EXCLUDED.auth_secret,
                 device_label = COALESCE(EXCLUDED.device_label, fsm_technician_push_tokens.device_label),
                 is_active = TRUE,
                 last_seen_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()`,
          tenantId,
          techId,
          userId,
          channel,
          platform,
          token,
          p256dh,
          authSecret,
          deviceLabel ? deviceLabel.slice(0, 140) : null,
        );
      });

      return NextResponse.json(
        {
          ok: true,
          device: {
            id: saved.id,
            channel: saved.channel,
            platform: saved.platform,
            appSurface: saved.appSurface,
            deviceLabel: saved.deviceLabel,
            preferences: saved.preferences,
            lastSeenAt: saved.lastSeenAt,
          },
          channels: getNotificationChannelStatus(),
        },
        { status: 201 },
      );
    } catch (err) {
      captureException(err, { context: 'push.devices.post', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to save push device.' }, { status: 500 });
    }
  });
}

export async function PATCH(req: NextRequest) {
  const session = await authenticatePushCaller(req);
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId } = session;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }
  const body = stripTenantOwnershipFields(rawBody);
  const preferences = sanitizePushPreferences(body.preferences);

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await hasActiveTenantMembership(tx, session))) {
        return NextResponse.json({ error: 'Account membership is inactive' }, { status: 403 });
      }
      const updated = await updateUserPushPreferences(tx, tenantId, userId, preferences);
      return NextResponse.json({ ok: true, updated, preferences });
    } catch (err) {
      captureException(err, { context: 'push.devices.patch', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to update preferences.' }, { status: 500 });
    }
  });
}

export async function DELETE(req: NextRequest) {
  const session = await authenticatePushCaller(req);
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId } = session;

  let token = (req.nextUrl.searchParams.get('token') || '').trim();
  if (!token) {
    try {
      const raw = (await req.json()) as Record<string, unknown>;
      const clean = stripTenantOwnershipFields(raw);
      token = String(clean.token || '').trim();
    } catch {
      // Optional body
    }
  }
  if (!token) {
    return NextResponse.json({ ok: false, error: 'token is required.' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await hasActiveTenantMembership(tx, session))) {
        return NextResponse.json({ error: 'Account membership is inactive' }, { status: 403 });
      }
      const removed = await deactivateUserPushDevice(tx, tenantId, userId, token);

      // Best-effort deactivate mirrored technician token owned by this same user
      await bestEffortInTx(tx, 'push.devices.deactivate-fsm', async () => {
        await tx.$executeRawUnsafe(
          `UPDATE fsm_technician_push_tokens
              SET is_active = FALSE, updated_at = NOW()
            WHERE tenant_id = $1 AND user_id = $2 AND token = $3 AND is_active = TRUE`,
          tenantId,
          userId,
          token,
        );
      });

      return NextResponse.json({ ok: true, removed });
    } catch (err) {
      captureException(err, { context: 'push.devices.delete', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to remove push device.' }, { status: 500 });
    }
  });
}
