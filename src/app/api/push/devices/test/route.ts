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
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { getNotificationChannelStatus, sendPushToUsers } from '@/lib/push/unified-dispatcher';

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  if (!userId) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });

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
