export const dynamic = 'force-dynamic';

/**
 * GET   /api/service-tickets/warranties — list customer equipment & OEM warranty tracking
 * PATCH /api/service-tickets/warranties — update equipment warranty provider/dates (assetId in body)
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
import { listAssetWarranties, updateAssetWarranty } from '@/lib/service-tickets/entitlements-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const customerId = req.nextUrl.searchParams.get('customerId') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const warranties = await listAssetWarranties(tx, tenantId, customerId);
      return NextResponse.json({ ok: true, warranties });
    } catch (err) {
      captureException(err, { context: 'fsm.warranties.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load equipment warranties.' }, { status: 500 });
    }
  });
}

async function handlePATCH(req: NextRequest) {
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
  const assetId = typeof body.assetId === 'string' ? body.assetId : '';
  if (!assetId) return NextResponse.json({ ok: false, error: 'assetId is required.' }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'contracts:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const warranty = await updateAssetWarranty(tx, tenantId, assetId, body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'AssetWarranty',
        entityId: warranty.assetId,
        entityName: warranty.name,
        action: 'UPDATE',
        details: `Updated warranty for ${warranty.name} (${warranty.warrantyProvider || 'OEM'} until ${warranty.warrantyEndDate || 'N/A'})`,
      });
      return NextResponse.json({ ok: true, warranty });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.warranties.update', tags: { tenantId, assetId } });
      return NextResponse.json({ ok: false, error: 'Failed to update equipment warranty.' }, { status: 500 });
    }
  });
}

export const PATCH = withAuditedAction(handlePATCH);
