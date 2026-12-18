export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Customer Management — Entities / Sites Master API.
 *
 * GET  /api/customers/sites?customerId=&includeInactive=1
 *      Lists all customer entities / sites in the tenant (plus customers list).
 * POST /api/customers/sites
 *      Body: { customerId, name, code?, address?, city?, latitude?, longitude?, contactPerson?, contactMobile?, contactEmail?, isActive? }
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import {
  CustomerContextError,
  createCustomerSite,
  listAllCustomerSites,
  listCustomers,
} from '@/lib/service-tickets/customer-context';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const customerId = req.nextUrl.searchParams.get('customerId') || null;
  const includeInactive = req.nextUrl.searchParams.get('includeInactive') !== '0';

  try {
    const data = await withTenantRls(prisma, tenantId, async (tx) => {
      const [sites, customers] = await Promise.all([
        listAllCustomerSites(tx, tenantId, { customerId, includeInactive }),
        listCustomers(tx, tenantId),
      ]);
      return { sites, customers };
    });
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    captureException(err, { context: 'customers.sites.list' });
    return NextResponse.json({ ok: false, error: 'Failed to load entities / sites' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const customerId = String(body.customerId ?? '').trim();
  if (!customerId) {
    return NextResponse.json({ ok: false, error: 'Customer is required.' }, { status: 400 });
  }

  try {
    const site = await withTenantRls(prisma, tenantId, async (tx) => {
      const created = await createCustomerSite(tx, tenantId, customerId, body);
      const all = await listAllCustomerSites(tx, tenantId, { customerId, includeInactive: true });
      return all.find((s) => s.id === created.id) ?? created;
    });
    void logAudit({
      tenantId,
      userId: userId ?? undefined,
      entityType: 'CustomerSite',
      entityId: site.id,
      entityName: site.name,
      action: 'CREATE',
      details: `Created entity / site ${site.name} for customer ${customerId}`,
    });
    return NextResponse.json({ ok: true, site }, { status: 201 });
  } catch (err) {
    if (err instanceof CustomerContextError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'customers.sites.create' });
    return NextResponse.json({ ok: false, error: 'Failed to create entity / site' }, { status: 500 });
  }
}
