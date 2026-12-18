export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Customer Management — Single Entity / Site Master API.
 *
 * GET    /api/customers/sites/[id]
 * PATCH  /api/customers/sites/[id]
 * DELETE /api/customers/sites/[id] (soft-deletes while preserving historical requests)
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import {
  CustomerContextError,
  deleteCustomerSite,
  getCustomerSite,
  updateCustomerSite,
} from '@/lib/service-tickets/customer-context';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const { id } = await params;

  try {
    const site = await withTenantRls(prisma, tenantId, (tx) => getCustomerSite(tx, tenantId, id));
    return NextResponse.json({ ok: true, site });
  } catch (err) {
    if (err instanceof CustomerContextError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'customers.sites.get' });
    return NextResponse.json({ ok: false, error: 'Failed to load entity / site' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  try {
    const site = await withTenantRls(prisma, tenantId, (tx) => updateCustomerSite(tx, tenantId, id, body));
    void logAudit({
      tenantId,
      userId: userId ?? undefined,
      entityType: 'CustomerSite',
      entityId: site.id,
      entityName: site.name,
      action: 'UPDATE',
      details: `Updated entity / site ${site.name}`,
    });
    return NextResponse.json({ ok: true, site });
  } catch (err) {
    if (err instanceof CustomerContextError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'customers.sites.update' });
    return NextResponse.json({ ok: false, error: 'Failed to update entity / site' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const { id } = await params;

  try {
    const deleted = await withTenantRls(prisma, tenantId, (tx) => deleteCustomerSite(tx, tenantId, id));
    void logAudit({
      tenantId,
      userId: userId ?? undefined,
      entityType: 'CustomerSite',
      entityId: deleted.id,
      entityName: deleted.name,
      action: 'DELETE',
      details: `Deleted entity / site ${deleted.name}`,
    });
    return NextResponse.json({ ok: true, id: deleted.id });
  } catch (err) {
    if (err instanceof CustomerContextError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'customers.sites.delete' });
    return NextResponse.json({ ok: false, error: 'Failed to delete entity / site' }, { status: 500 });
  }
}
