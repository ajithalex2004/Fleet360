export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { sendServerEmail } from '@/lib/notifications';

export async function POST(request: Request) {
  const authz = requireAuthorizedTenant({ headers: request.headers });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async () => {
    try {
      const rawBody = (await request.json()) as Record<string, unknown>;
      const body = stripTenantOwnershipFields(rawBody);
      const finalRecipient = String(body.recipient || body.to || '').trim();
      const subject = String(body.subject || 'Fleet360 Notification').trim();
      const finalBody = String(body.body || body.text || '').trim();
      const triggerReason = String(body.triggerReason || 'MANUAL_API').trim();

      if (!finalRecipient || !finalBody) {
        return NextResponse.json({ error: 'Missing recipient or body' }, { status: 400 });
      }

      if (
        process.env.DISABLE_OUTBOUND_NOTIFICATIONS === 'true' ||
        process.env.MOCK_NOTIFICATIONS === 'true'
      ) {
        return NextResponse.json({ success: false, quarantined: true, reason: 'quarantined_in_staging' });
      }

      const sent = await sendServerEmail(finalRecipient, subject, finalBody, triggerReason);
      if (!sent) {
        return NextResponse.json({ error: 'Failed to send email' }, { status: 502 });
      }
      return NextResponse.json({ success: true });
    } catch (e) {
      console.error('[/api/notifications/send] Error:', e);
      return NextResponse.json(
        { error: 'Failed to process email send request', details: e instanceof Error ? e.message : String(e) },
        { status: 500 },
      );
    }
  });
}
