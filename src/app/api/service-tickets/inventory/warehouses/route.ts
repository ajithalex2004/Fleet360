export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/inventory/warehouses — list central/regional warehouses & technician vans
 * POST /api/service-tickets/inventory/warehouses — create warehouse or van stock (RBAC: inventory:manage)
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
import { createWarehouse, listWarehouses } from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const warehouseType = req.nextUrl.searchParams.get('warehouseType') || undefined;
  const technicianId = req.nextUrl.searchParams.get('technicianId') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const warehouses = await listWarehouses(tx, tenantId, { warehouseType, technicianId });
      return NextResponse.json({ ok: true, warehouses });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.warehouses.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load warehouses.' }, { status: 500 });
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

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'inventory:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const warehouse = await createWarehouse(tx, tenantId, body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmWarehouse',
        entityId: warehouse.id,
        entityName: warehouse.code,
        action: 'CREATE',
        details: `Created ${warehouse.warehouseType} warehouse "${warehouse.name}" (${warehouse.code})`,
      });
      return NextResponse.json({ ok: true, warehouse }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.inventory.warehouses.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create warehouse.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
