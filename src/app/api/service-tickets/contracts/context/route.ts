export const dynamic = 'force-dynamic';

/**
 * GET /api/service-tickets/contracts/context?customerId=...
 * Returns tenant customers, customer sites, and equipment assets for the
 * AMC & Warranty Contract Builder and Entitlement Simulator.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { listCustomerAssets, listCustomerSites, listCustomers } from '@/lib/service-tickets/customer-context';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const customerId = req.nextUrl.searchParams.get('customerId') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const customers = await listCustomers(tx, tenantId);
      const [sites, assets] = customerId
        ? await Promise.all([
            listCustomerSites(tx, tenantId, customerId),
            listCustomerAssets(tx, tenantId, customerId),
          ])
        : [[], []];
      return NextResponse.json({ ok: true, customers, sites, assets });
    } catch (err) {
      captureException(err, { context: 'fsm.contracts.context', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load customer contract context.' }, { status: 500 });
    }
  });
}
