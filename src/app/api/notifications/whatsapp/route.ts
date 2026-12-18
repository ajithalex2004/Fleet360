export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { sendWhatsApp } from '@/lib/whatsapp';

export async function POST(request: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  try {
    const rawBody = (await request.json()) as Record<string, unknown>;
    const body = stripTenantOwnershipFields(rawBody);
    const to = String(body.to || '').trim();
    const message = String(body.message || body.body || '').trim();
    const triggerReason = String(body.type || body.triggerReason || 'MANUAL_WHATSAPP').trim();

    if (!to || !message) {
      return NextResponse.json({ success: false, error: 'Missing "to" or "message" field' }, { status: 400 });
    }

    const result = await sendWhatsApp({ to, body: message });

    await withTenantRls(prisma, tenantId, (tx) =>
      tx.notificationLog.create({
        data: {
          id: crypto.randomUUID(),
          recipient: to,
          type: 'WHATSAPP',
          subject: triggerReason,
          body: message.slice(0, 1500),
          triggerReason,
          status: result.sent
            ? 'Sent'
            : result.reason === 'quarantined_in_staging'
              ? 'Quarantined'
              : result.reason === 'not_configured'
                ? 'MockSent'
                : 'Failed',
        },
      }),
    ).catch(() => undefined);

    if (result.sent) {
      return NextResponse.json({ success: true, data: { sid: result.sid, status: 'queued' } });
    }
    if (result.reason === 'quarantined_in_staging') {
      return NextResponse.json({ success: false, quarantined: true, reason: result.reason });
    }
    if (result.reason === 'not_configured') {
      return NextResponse.json({ success: true, data: { sid: 'mock-sid', status: 'queued' }, mock: true });
    }
    if (result.reason === 'no_phone') {
      return NextResponse.json({ success: false, error: 'Invalid recipient phone number' }, { status: 400 });
    }
    return NextResponse.json(
      { success: false, error: result.error || 'Failed to send WhatsApp message' },
      { status: result.status || 502 },
    );
  } catch (e) {
    console.error('Error sending WhatsApp message:', e);
    return NextResponse.json({ success: false, error: 'Internal Server Error' }, { status: 500 });
  }
}
