export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET    /api/service-tickets/technicians/push-token — check push device count & channel readiness
 * POST   /api/service-tickets/technicians/push-token — register/refresh FCM or Web Push token
 * DELETE /api/service-tickets/technicians/push-token — deactivate a device token on opt-out/logout
 *
 * Scoped strictly to the signed-in technician's own profile (unless caller has
 * `dispatch:assign` or `workforce:write` scope for admin management).
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import {
  deactivateTechnicianPushToken,
  getDispatchChannelStatus,
  listTechnicianPushTokens,
  upsertTechnicianPushToken,
  type PushTokenChannel,
  type PushTokenPlatform,
} from '@/lib/service-tickets/dispatch-notifications';

async function resolveTargetTechnicianId(
  tx: TxClient,
  args: {
    tenantId: string;
    userId: string | null;
    userEmail: string;
    platformRole: string;
    requestedTechId: string;
  },
): Promise<{ ok: true; technicianId: string } | { ok: false; status: number; error: string }> {
  const ownRows =
    args.userId || args.userEmail
      ? await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text
             FROM fsm_technicians
            WHERE tenant_id = $1
              AND deleted_at IS NULL
              AND (
                ($2 <> '' AND user_id = $2)
                OR ($3 <> '' AND LOWER(email) = $3)
              )
            ORDER BY CASE WHEN $2 <> '' AND user_id = $2 THEN 0 ELSE 1 END
            LIMIT 1`,
          args.tenantId,
          args.userId ?? '',
          args.userEmail,
        )
      : [];
  const ownTechId = ownRows[0]?.id ?? '';
  let resolvedTechId = args.requestedTechId || ownTechId;
  if (!resolvedTechId) {
    return { ok: false, status: 404, error: 'No active technician profile linked to this account.' };
  }
  if (args.requestedTechId && args.requestedTechId !== ownTechId) {
    const scopes = await getUserFsmScopes(tx, args.tenantId, args.userId ?? '');
    const canAssign = checkFsmPermission({ platformRole: args.platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
    const canWrite = checkFsmPermission({ platformRole: args.platformRole, fsmScopes: scopes, action: 'workforce:write' });
    if (!canAssign.allowed && !canWrite.allowed) {
      return { ok: false, status: 403, error: 'You can only manage push tokens for your own technician profile.' };
    }
    resolvedTechId = args.requestedTechId;
  }
  return { ok: true, technicianId: resolvedTechId };
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const userEmail = (req.headers.get('x-user-email') || '').trim().toLowerCase();
  const platformRole = req.headers.get('x-user-role') || '';
  const requestedTechId = (req.nextUrl.searchParams.get('technicianId') || '').trim();

  const channels = getDispatchChannelStatus();

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const target = await resolveTargetTechnicianId(tx, {
        tenantId,
        userId: userId ?? null,
        userEmail,
        platformRole,
        requestedTechId,
      });
      if (!target.ok) {
        return NextResponse.json({ ok: true, registeredCount: 0, devices: [], channels });
      }
      const tokens = await listTechnicianPushTokens(tx, tenantId, [target.technicianId]);
      return NextResponse.json({
        ok: true,
        technicianId: target.technicianId,
        registeredCount: tokens.length,
        devices: tokens.map((t) => ({
          id: t.id,
          channel: t.channel,
          platform: t.platform,
          deviceLabel: t.deviceLabel,
          lastSeenAt: t.lastSeenAt,
          lastSentAt: t.lastSentAt,
        })),
        channels,
      });
    } catch (err) {
      captureException(err, { context: 'fsm.technicians.push-token.get', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to inspect push settings.' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const userEmail = (req.headers.get('x-user-email') || '').trim().toLowerCase();
  const platformRole = req.headers.get('x-user-role') || '';

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const requestedTechId = typeof body.technicianId === 'string' ? body.technicianId.trim() : '';
  const deviceLabel = typeof body.deviceLabel === 'string' ? body.deviceLabel.trim().slice(0, 140) : null;

  // Support either { channel: 'FCM', token, platform } OR { channel: 'WEB_PUSH', subscription: { endpoint, keys: { p256dh, auth } } }
  let channel: PushTokenChannel = String(body.channel ?? 'FCM').toUpperCase() === 'WEB_PUSH' ? 'WEB_PUSH' : 'FCM';
  let platform: PushTokenPlatform = 'ANDROID';
  let token = '';
  let p256dh: string | null = null;
  let authSecret: string | null = null;

  if (body.subscription && typeof body.subscription === 'object') {
    const sub = body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    channel = 'WEB_PUSH';
    platform = 'WEB';
    token = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
    p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : null;
    authSecret = typeof sub.keys?.auth === 'string' ? sub.keys.auth.trim() : null;
    if (!token.startsWith('https://') || !p256dh || !authSecret) {
      return NextResponse.json(
        { ok: false, error: 'Valid Web Push subscription (https endpoint, p256dh, auth) is required.' },
        { status: 400 },
      );
    }
  } else {
    token = typeof body.token === 'string' ? body.token.trim() : '';
    p256dh = typeof body.p256dh === 'string' ? body.p256dh.trim() : null;
    authSecret = typeof body.auth === 'string' ? body.auth.trim() : null;
    const platRaw = String(body.platform ?? (channel === 'WEB_PUSH' ? 'WEB' : 'ANDROID')).toUpperCase();
    platform = platRaw === 'IOS' ? 'IOS' : platRaw === 'WEB' ? 'WEB' : 'ANDROID';
    if (!token || token.length < 16 || token.length > 2048) {
      return NextResponse.json({ ok: false, error: 'A valid push token (16–2048 chars) is required.' }, { status: 400 });
    }
    if (channel === 'WEB_PUSH' && (!token.startsWith('https://') || !p256dh || !authSecret)) {
      return NextResponse.json(
        { ok: false, error: 'WEB_PUSH tokens require an https endpoint, p256dh, and auth key.' },
        { status: 400 },
      );
    }
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const target = await resolveTargetTechnicianId(tx, {
        tenantId,
        userId: userId ?? null,
        userEmail,
        platformRole,
        requestedTechId,
      });
      if (!target.ok) {
        return NextResponse.json({ ok: false, error: target.error }, { status: target.status });
      }

      const saved = await upsertTechnicianPushToken(tx, tenantId, {
        technicianId: target.technicianId,
        userId: userId ?? null,
        channel,
        platform,
        token,
        p256dh,
        authSecret,
        deviceLabel: deviceLabel ?? (req.headers.get('user-agent')?.slice(0, 140) || null),
      });

      return NextResponse.json(
        {
          ok: true,
          device: {
            id: saved.id,
            technicianId: saved.technicianId,
            channel: saved.channel,
            platform: saved.platform,
            deviceLabel: saved.deviceLabel,
            lastSeenAt: saved.lastSeenAt,
          },
          channels: getDispatchChannelStatus(),
        },
        { status: 201 },
      );
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.technicians.push-token.post', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to register push token.' }, { status: 500 });
    }
  });
}

export async function DELETE(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const userEmail = (req.headers.get('x-user-email') || '').trim().toLowerCase();
  const platformRole = req.headers.get('x-user-role') || '';

  let body: Record<string, unknown> = {};
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    body = {};
  }
  const token = typeof body.token === 'string' ? body.token.trim() : (req.nextUrl.searchParams.get('token') || '').trim();
  const requestedTechId = typeof body.technicianId === 'string' ? body.technicianId.trim() : '';
  if (!token) {
    return NextResponse.json({ ok: false, error: 'token is required.' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const target = await resolveTargetTechnicianId(tx, {
        tenantId,
        userId: userId ?? null,
        userEmail,
        platformRole,
        requestedTechId,
      });
      if (!target.ok) {
        return NextResponse.json({ ok: false, error: target.error }, { status: target.status });
      }
      const removed = await deactivateTechnicianPushToken(tx, tenantId, target.technicianId, token);
      return NextResponse.json({ ok: true, removed });
    } catch (err) {
      captureException(err, { context: 'fsm.technicians.push-token.delete', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to remove push token.' }, { status: 500 });
    }
  });
}
