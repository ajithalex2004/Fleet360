export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/inventory/work-order-parts — list parts reserved/consumed on work orders
 * POST /api/service-tickets/inventory/work-order-parts — RESERVE | CONSUME | RETURN
 *      Supports offline idempotencyKey replay & automatic service_case_costs ledger posting.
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
import { assertFsmJobEditable } from '@/lib/service-tickets/completed-job-guard';
import { dispatchFsmWebhooks } from '@/lib/service-tickets/dynamic-sla-db';
import {
  consumeWorkOrderPart,
  listWorkOrderParts,
  reserveWorkOrderPart,
  returnWorkOrderPart,
  type PendingInventoryWebhook,
} from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const ticketId = req.nextUrl.searchParams.get('ticketId') || undefined;
  const visitId = req.nextUrl.searchParams.get('visitId') || undefined;
  const limitParam = req.nextUrl.searchParams.get('limit');
  const limit = limitParam ? Number(limitParam) : undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const workOrderParts = await listWorkOrderParts(tx, tenantId, {
        ticketId,
        visitId,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return NextResponse.json({ ok: true, workOrderParts });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.wo_parts.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load work order parts.' }, { status: 500 });
    }
  });
}

async function handlePOST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = authz.role || req.headers.get('x-user-role') || '';

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const action = String(body.action ?? 'CONSUME').toUpperCase();
  let pendingWebhooks: PendingInventoryWebhook[] = [];

  const response = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await assertFsmJobEditable(tx, tenantId, {
        workOrderPartId: body.workOrderPartId ?? body.id,
        visitId: body.visitId,
        ticketId: body.ticketId,
        platformRole,
      });

      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      let perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'inventory:consume' });

      // Also allow active field technicians linked to this user account to consume/return parts.
      if (!perm.allowed && userId) {
        const [tech] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text FROM fsm_technicians
            WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL AND is_active
            LIMIT 1`,
          tenantId,
          userId,
        );
        if (tech) perm = { allowed: true };
      }

      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      if (action === 'RESERVE') {
        const workOrderPart = await reserveWorkOrderPart(tx, tenantId, userId ?? 'user', body);
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmWorkOrderPart',
          entityId: workOrderPart.id,
          entityName: `${workOrderPart.partSku} x${workOrderPart.qtyReserved}`,
          action: 'CREATE',
          details: `Reserved ${workOrderPart.qtyReserved} ${workOrderPart.partUom} of ${workOrderPart.partSku} from ${workOrderPart.warehouseName} for ticket ${workOrderPart.ticketReadableId ?? workOrderPart.ticketId}`,
        });
        return NextResponse.json({ ok: true, workOrderPart }, { status: 201 });
      }

      if (action === 'CONSUME') {
        const result = await consumeWorkOrderPart(tx, tenantId, userId ?? 'technician', body);
        pendingWebhooks = result.pendingWebhooks;
        if (!result.idempotentReplay) {
          const wp = result.workOrderPart;
          void logAudit({
            tenantId,
            userId: userId ?? undefined,
            userRole: platformRole || undefined,
            entityType: 'FsmWorkOrderPart',
            entityId: wp.id,
            entityName: `${wp.partSku} x${wp.qtyConsumed}`,
            action: 'UPDATE',
            details: `Consumed ${wp.qtyConsumed} ${wp.partUom} of ${wp.partSku} from ${wp.warehouseName} on ticket ${wp.ticketReadableId ?? wp.ticketId} (${wp.coveredByContract ? 'AMC/Warranty covered' : `${wp.currency} ${wp.billableAmount}`})`,
          });
        }
        return NextResponse.json({
          ok: true,
          workOrderPart: result.workOrderPart,
          idempotentReplay: result.idempotentReplay,
        });
      }

      if (action === 'RETURN') {
        const workOrderPart = await returnWorkOrderPart(tx, tenantId, userId ?? 'user', body);
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmWorkOrderPart',
          entityId: workOrderPart.id,
          entityName: workOrderPart.partSku,
          action: 'UPDATE',
          details: `Returned/cancelled work order part ${workOrderPart.partSku} on ticket ${workOrderPart.ticketReadableId ?? workOrderPart.ticketId}`,
        });
        return NextResponse.json({ ok: true, workOrderPart });
      }

      return NextResponse.json(
        { ok: false, error: 'Unsupported action. Use RESERVE, CONSUME, or RETURN.' },
        { status: 400 },
      );
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.inventory.wo_parts.mutate', tags: { tenantId, action } });
      return NextResponse.json({ ok: false, error: 'Work order parts operation failed.' }, { status: 500 });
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
