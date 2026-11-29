export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/integrations/finance-ar — list tickets with pending chargeable costs & push history
 * POST /api/service-tickets/integrations/finance-ar — push ticket chargeable costs to finance_invoices (UAE 5% VAT)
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
import { dispatchFsmWebhooks } from '@/lib/service-tickets/dynamic-sla-db';
import {
  listIngestionEvents,
  listInvoiceableTickets,
  pushTicketCostsToFinanceAr,
} from '@/lib/service-tickets/integrations-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [invoiceable, allEvents] = await Promise.all([
        listInvoiceableTickets(tx, tenantId),
        listIngestionEvents(tx, tenantId, 60),
      ]);
      const pushHistory = allEvents.filter((e) => e.sourceType === 'FINANCE_AR_PUSH');
      return NextResponse.json({ ok: true, invoiceable, pushHistory });
    } catch (err) {
      captureException(err, { context: 'fsm.integrations.finance_ar.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load AR invoice queue.' }, { status: 500 });
    }
  });
}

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

  let webhookData: { ticketId: string; payload: Record<string, unknown> } | null = null;

  const response = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'contracts:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const pushed = await pushTicketCostsToFinanceAr(tx, tenantId, userId ?? 'finance', body);
      webhookData = {
        ticketId: String(body.ticketId ?? ''),
        payload: pushed,
      };
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FinanceInvoice',
        entityId: pushed.invoiceId,
        entityName: pushed.invoiceNumber,
        action: 'CREATE',
        details: `Pushed FSM ticket chargeable costs to AR invoice ${pushed.invoiceNumber} (${pushed.currency} ${pushed.totalAmount}, ${pushed.linesInvoiced} lines)`,
      });
      return NextResponse.json({ ok: true, ...pushed }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.integrations.finance_ar.push', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to push Finance AR invoice.' }, { status: 500 });
    }
  });

  if (webhookData) {
    void withTenantRls(prisma, tenantId, async (tx) => {
      await dispatchFsmWebhooks(tx, tenantId, 'fsm.invoice.pushed', webhookData!.payload, webhookData!.ticketId).catch(() => 0);
    }).catch(() => {});
  }

  return response;
}

export const POST = withAuditedAction(handlePOST);
