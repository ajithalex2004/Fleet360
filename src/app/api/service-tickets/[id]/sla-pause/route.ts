export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/[id]/sla-pause — live 3-milestone SLA clock + pause history for one ticket
 * POST /api/service-tickets/[id]/sla-pause — { action: 'PAUSE' | 'RESUME', reasonCode?, reasonNotes? }
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import {
  evaluateOpenTicketsDynamicSla,
  listTicketSlaPauses,
  pauseTicketSla,
  resumeTicketSla,
} from '@/lib/service-tickets/dynamic-sla-db';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const { id } = await params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [evals, pauses] = await Promise.all([
        evaluateOpenTicketsDynamicSla(tx, tenantId, { ticketId: id }),
        listTicketSlaPauses(tx, tenantId, id),
      ]);
      return NextResponse.json({ ok: true, evaluation: evals[0] ?? null, pauses });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.pause.get', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to load ticket SLA status.' }, { status: 500 });
    }
  });
}

async function handlePOST(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const action = String(body.action ?? '').toUpperCase();
  if (action !== 'PAUSE' && action !== 'RESUME') {
    return NextResponse.json({ ok: false, error: 'action must be PAUSE or RESUME.' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      if (action === 'PAUSE') {
        const pause = await pauseTicketSla(tx, tenantId, id, userId ?? 'user', {
          reasonCode: typeof body.reasonCode === 'string' ? body.reasonCode : undefined,
          reasonNotes: typeof body.reasonNotes === 'string' ? body.reasonNotes : null,
        });
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'ServiceTicket',
          entityId: id,
          action: 'UPDATE',
          details: `Paused SLA clock (${pause.reasonCode})`,
        });
      } else {
        const resumed = await resumeTicketSla(tx, tenantId, id, userId ?? 'user');
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'ServiceTicket',
          entityId: id,
          action: 'UPDATE',
          details: `Resumed SLA clock after ${resumed.pausedMinutes} min pause`,
        });
      }

      const [evals, pauses] = await Promise.all([
        evaluateOpenTicketsDynamicSla(tx, tenantId, { ticketId: id }),
        listTicketSlaPauses(tx, tenantId, id),
      ]);
      return NextResponse.json({ ok: true, evaluation: evals[0] ?? null, pauses });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.pause.post', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to update SLA clock pause state.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
