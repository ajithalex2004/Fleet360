export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/webhooks/[id]/test
 * Sends a signed HMAC-SHA256 `fsm.webhook.test` payload to verify connectivity.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import { sendTestWebhook } from '@/lib/service-tickets/dynamic-sla-db';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      const result = await sendTestWebhook(tx, tenantId, id);
      return NextResponse.json({ ok: true, result });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.webhooks.test', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to send test webhook.' }, { status: 500 });
    }
  });
}
