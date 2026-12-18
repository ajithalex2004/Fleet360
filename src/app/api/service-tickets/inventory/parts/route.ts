export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/inventory/parts — list spare parts catalog with stock totals
 * POST /api/service-tickets/inventory/parts — create part SKU OR seed starter catalog (action: 'SEED_STARTER')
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
import { createPart, listParts, seedStarterInventory } from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const search = req.nextUrl.searchParams.get('search') || undefined;
  const category = req.nextUrl.searchParams.get('category') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const parts = await listParts(tx, tenantId, { search, category });
      return NextResponse.json({ ok: true, parts });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.parts.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load parts catalog.' }, { status: 500 });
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

      if (String(body.action ?? '').toUpperCase() === 'SEED_STARTER') {
        const seeded = await seedStarterInventory(tx, tenantId, userId ?? 'system');
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmPartCatalog',
          entityId: tenantId,
          action: 'CREATE',
          details: `Seeded starter FSM inventory (${seeded.warehousesCreated} warehouses, ${seeded.partsCreated} SKUs, ${seeded.stockedLines} stock balances)`,
        });
        return NextResponse.json({ ok: true, ...seeded }, { status: 201 });
      }

      const part = await createPart(tx, tenantId, body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmPartCatalog',
        entityId: part.id,
        entityName: part.sku,
        action: 'CREATE',
        details: `Created part SKU ${part.sku} "${part.name}" (${part.currency} ${part.unitSellPrice})`,
      });
      return NextResponse.json({ ok: true, part }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.inventory.parts.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create part.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
