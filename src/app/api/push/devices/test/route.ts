export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/push/devices/test
 *
 * Sends a self-scoped live test push notification to the signed-in user's own
 * active devices in `user_push_devices` so any Fleet360 user (across desktop
 * web, Driver APK, Technician APK, or mobile PWA) can verify end-to-end push
 * delivery right after opting in.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { resolvePushDeviceSession, type PushDeviceSession } from '@/lib/push/auth';
import { getNotificationChannelStatus, sendPushToUsers } from '@/lib/push/unified-dispatcher';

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

export async function POST(req: NextRequest) {
  const session = await authenticatePushCaller(req);
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId } = session;

  const isActive = await withTenantRls(prisma, tenantId, async (tx) => {
    const row = await tx.userTenant.findFirst({
      where: {
        tenantId,
        userId,
        isActive: { not: false },
        user: { isActive: true },
        tenant: { isActive: true },
      },
      select: { id: true },
    });
    return Boolean(row);
  });
  if (!isActive) return NextResponse.json({ error: 'Account membership is inactive' }, { status: 403 });

  let targetUrl = '/platform';
  try {
    const raw = (await req.json()) as Record<string, unknown>;
    const clean = stripTenantOwnershipFields(raw);
    if (typeof clean.url === 'string' && clean.url.startsWith('/')) {
      targetUrl = clean.url;
    }
  } catch {
    // Empty body is fine
  }

  const summary = await sendPushToUsers(tenantId, [userId], {
    title: 'Fleet360 Live Alerts Active',
    body: 'Instant push notifications are verified on this device across your enabled Fleet360 modules.',
    url: targetUrl,
    tag: 'fleet360-self-test',
    sound: 'default',
    data: { type: 'SELF_TEST', url: targetUrl },
  });

  return NextResponse.json({
    ok: true,
    ...summary,
    channels: getNotificationChannelStatus(),
  });
}
