export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/entitlements/resolve
 * Evaluates AMC / Warranty / SLA Retainer entitlement for either:
 *   - Interactive simulator payload: { customerId, customerSiteId?, assetId?, serviceTypeKey?, usageCategory? }
 *   - Existing service ticket re-evaluation & binding: { ticketId, usageCategory?, bindToTicket?: true }
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { USAGE_CATEGORIES, type UsageCategory } from '@/lib/service-tickets/entitlements';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import { recordContractUsage, resolveTicketEntitlement } from '@/lib/service-tickets/entitlements-db';

export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const catRaw = String(body.usageCategory ?? 'REACTIVE').toUpperCase();
  const usageCategory: UsageCategory = (USAGE_CATEGORIES as readonly string[]).includes(catRaw)
    ? (catRaw as UsageCategory)
    : 'REACTIVE';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      let customerId = typeof body.customerId === 'string' ? body.customerId.trim() : '';
      let customerSiteId = typeof body.customerSiteId === 'string' && body.customerSiteId ? body.customerSiteId : null;
      let assetId = typeof body.assetId === 'string' && body.assetId ? body.assetId : null;
      let serviceTypeKey = typeof body.serviceTypeKey === 'string' && body.serviceTypeKey ? body.serviceTypeKey : null;
      const ticketId = typeof body.ticketId === 'string' && UUID_RE.test(body.ticketId) ? body.ticketId : null;

      if (ticketId) {
        const [ticket] = await tx.$queryRawUnsafe<
          Array<{
            id: string;
            readable_id: string | null;
            ticket_type: string;
            customer_id: string | null;
            customer_site_id: string | null;
            asset_id: string | null;
          }>
        >(
          `SELECT id::text, readable_id, ticket_type,
                  to_jsonb(service_tickets) ->> 'customer_id' AS customer_id,
                  to_jsonb(service_tickets) ->> 'customer_site_id' AS customer_site_id,
                  to_jsonb(service_tickets) ->> 'asset_id' AS asset_id
             FROM service_tickets
            WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
          ticketId,
          tenantId,
        );
        if (!ticket) return NextResponse.json({ ok: false, error: 'Ticket not found.' }, { status: 404 });
        customerId = customerId || (ticket.customer_id ?? '');
        customerSiteId = customerSiteId ?? ticket.customer_site_id;
        assetId = assetId ?? ticket.asset_id;
        serviceTypeKey = serviceTypeKey ?? ticket.ticket_type;
      }

      if (!customerId) {
        return NextResponse.json(
          { ok: false, error: 'A customer must be linked before entitlement can be resolved.' },
          { status: 400 },
        );
      }

      const decision = await resolveTicketEntitlement(tx, tenantId, {
        customerId,
        customerSiteId,
        assetId,
        serviceTypeKey,
        usageCategory,
      });

      if (ticketId && body.bindToTicket === true) {
        await tx.$executeRawUnsafe(
          `UPDATE service_tickets
              SET entitlement_type = $3,
                  contract_id = $4::uuid,
                  entitlement_resolution = $5::jsonb,
                  updated_at = NOW()
            WHERE id = $1::uuid AND tenant_id = $2`,
          ticketId,
          tenantId,
          decision.entitlementType,
          decision.contractId,
          JSON.stringify(decision),
        );
        if (decision.covered && decision.contractId) {
          await recordContractUsage(tx, tenantId, {
            contractId: decision.contractId,
            ticketId,
            usageCategory: decision.quotaCategory,
            visitsConsumed: 1,
            notes: 'Re-evaluated & bound via Entitlement Resolver',
          });
        }
      }

      return NextResponse.json({ ok: true, decision });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.entitlements.resolve', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to resolve entitlement.' }, { status: 500 });
    }
  });
}
