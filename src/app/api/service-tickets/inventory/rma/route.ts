export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/inventory/rma — list defective part RMA returns
 * POST /api/service-tickets/inventory/rma — create RMA return (RBAC: inventory:consume)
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
import { createRmaReturn, listRmaReturns } from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const status = req.nextUrl.searchParams.get('status') || undefined;
  const ticketId = req.nextUrl.searchParams.get('ticketId') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const rmas = await listRmaReturns(tx, tenantId, { status, ticketId });
      return NextResponse.json({ ok: true, rmas });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.rma.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load RMA returns.' }, { status: 500 });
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
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'inventory:consume' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const rma = await createRmaReturn(tx, tenantId, userId ?? 'user', body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmRmaReturn',
        entityId: rma.id,
        entityName: rma.rmaNumber,
        action: 'CREATE',
        details: `Logged RMA ${rma.rmaNumber} for ${rma.partSku} x${rma.qty}: ${rma.defectReason}`,
      });
      return NextResponse.json({ ok: true, rma }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.inventory.rma.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create RMA return.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
