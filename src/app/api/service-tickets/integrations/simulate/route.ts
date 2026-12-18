export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/integrations/simulate
 * Staff-authenticated simulator allowing admins to test IoT/BMS alert ingestion
 * (with deduplication & asset auto-matching) or Inbound Email-to-Ticket parsing
 * directly from the Enterprise Integrations console.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import { ingestInboundEmail, ingestIotAlert } from '@/lib/service-tickets/integrations-db';

export const runtime = 'nodejs';

async function handlePOST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const mode = String(body.mode ?? '').toUpperCase();
  const payload =
    body.payload && typeof body.payload === 'object' ? (body.payload as Record<string, unknown>) : body;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      if (mode === 'IOT_BMS') {
        const result = await ingestIotAlert(
          tx,
          tenantId,
          { defaultTicketType: String(body.defaultTicketType ?? 'MAINTENANCE'), dedupWindowMins: 60, actorId: userId },
          payload,
        );
        return NextResponse.json({ ok: true, mode, ...result }, { status: result.outcome === 'CREATED' ? 201 : 200 });
      }

      if (mode === 'INBOUND_EMAIL') {
        const result = await ingestInboundEmail(
          tx,
          tenantId,
          { defaultTicketType: String(body.defaultTicketType ?? 'MAINTENANCE'), actorId: userId },
          payload,
        );
        return NextResponse.json({ ok: true, mode, ...result }, { status: result.outcome === 'CREATED' ? 201 : 200 });
      }

      return NextResponse.json(
        { ok: false, error: 'mode must be IOT_BMS or INBOUND_EMAIL.' },
        { status: 400 },
      );
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.integrations.simulate', tags: { tenantId, mode } });
      return NextResponse.json({ ok: false, error: 'Simulation failed.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
