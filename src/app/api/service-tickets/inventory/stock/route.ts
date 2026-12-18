export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/inventory/stock — balances, low-stock replenishment alerts & KPI summary
 * POST /api/service-tickets/inventory/stock — RECEIVE | TRANSFER | ADJUST | SET_PAR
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
  adjustStock,
  getInventorySummary,
  listStockBalances,
  receiveStock,
  setStockParLevels,
  transferStock,
  type PendingInventoryWebhook,
} from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const warehouseId = req.nextUrl.searchParams.get('warehouseId') || undefined;
  const partId = req.nextUrl.searchParams.get('partId') || undefined;
  const technicianId = req.nextUrl.searchParams.get('technicianId') || undefined;
  const lowStockOnly = req.nextUrl.searchParams.get('lowStockOnly') === 'true';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [balances, summary] = await Promise.all([
        listStockBalances(tx, tenantId, { warehouseId, partId, technicianId, lowStockOnly }),
        getInventorySummary(tx, tenantId),
      ]);
      const alerts = balances.filter((b) => b.alertSeverity !== 'OK');
      return NextResponse.json({ ok: true, balances, alerts, summary });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.stock.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load stock balances.' }, { status: 500 });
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

  const action = String(body.action ?? '').toUpperCase();
  let pendingWebhooks: PendingInventoryWebhook[] = [];

  const response = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'inventory:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      if (action === 'RECEIVE') {
        const balance = await receiveStock(tx, tenantId, userId ?? 'user', body);
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmStockBalance',
          entityId: balance.id,
          entityName: `${balance.warehouseCode}:${balance.partSku}`,
          action: 'UPDATE',
          details: `Received ${body.qty} ${balance.partUom} of ${balance.partSku} into ${balance.warehouseName}`,
        });
        return NextResponse.json({ ok: true, balance }, { status: 201 });
      }

      if (action === 'TRANSFER') {
        const result = await transferStock(tx, tenantId, userId ?? 'user', body);
        pendingWebhooks = result.pendingWebhooks;
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmStockMovement',
          entityId: result.toBalance.id,
          entityName: `${result.fromBalance.warehouseCode}->${result.toBalance.warehouseCode}`,
          action: 'UPDATE',
          details: `Transferred ${body.qty} ${result.toBalance.partUom} of ${result.toBalance.partSku} from ${result.fromBalance.warehouseName} to ${result.toBalance.warehouseName}`,
        });
        return NextResponse.json({
          ok: true,
          fromBalance: result.fromBalance,
          toBalance: result.toBalance,
        });
      }

      if (action === 'ADJUST') {
        const result = await adjustStock(tx, tenantId, userId ?? 'user', body);
        pendingWebhooks = result.pendingWebhooks;
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmStockBalance',
          entityId: result.balance.id,
          entityName: `${result.balance.warehouseCode}:${result.balance.partSku}`,
          action: 'UPDATE',
          details: `Adjusted stock of ${result.balance.partSku} in ${result.balance.warehouseName} to ${result.balance.qtyOnHand}`,
        });
        return NextResponse.json({ ok: true, balance: result.balance });
      }

      if (action === 'SET_PAR') {
        const balance = await setStockParLevels(tx, tenantId, body);
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmStockBalance',
          entityId: balance.id,
          entityName: `${balance.warehouseCode}:${balance.partSku}`,
          action: 'UPDATE',
          details: `Updated par levels for ${balance.partSku} in ${balance.warehouseName} (min=${balance.minParLevel}, max=${balance.maxParLevel})`,
        });
        return NextResponse.json({ ok: true, balance });
      }

      return NextResponse.json(
        { ok: false, error: 'Unsupported stock action. Use RECEIVE, TRANSFER, ADJUST, or SET_PAR.' },
        { status: 400 },
      );
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.inventory.stock.mutate', tags: { tenantId, action } });
      return NextResponse.json({ ok: false, error: 'Stock operation failed.' }, { status: 500 });
    }
  });

  if (pendingWebhooks.length > 0) {
    void withTenantRls(prisma, tenantId, async (tx) => {
      for (const wh of pendingWebhooks) {
        await dispatchFsmWebhooks(tx, tenantId, wh.eventType, wh.data, wh.ticketId).catch(() => 0);
      }
    }).catch(() => {});
  }

  return response;
}

export const POST = withAuditedAction(handlePOST);
