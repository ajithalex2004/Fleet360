export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/contracts — list AMC / Warranty / SLA contracts with usage & profitability
 * POST /api/service-tickets/contracts — create contract & coverage scopes (RBAC: contracts:manage)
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
import { createContract, listContracts } from '@/lib/service-tickets/entitlements-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const customerId = req.nextUrl.searchParams.get('customerId') || undefined;
  const status = req.nextUrl.searchParams.get('status') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const contracts = await listContracts(tx, tenantId, { customerId, status });
      return NextResponse.json({ ok: true, contracts });
    } catch (err) {
      captureException(err, { context: 'fsm.contracts.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load service contracts.' }, { status: 500 });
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
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'contracts:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const contract = await createContract(tx, tenantId, userId ?? 'user', body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmServiceContract',
        entityId: contract.id,
        entityName: contract.contractNumber,
        action: 'CREATE',
        details: `Created ${contract.contractType} ${contract.contractNumber} "${contract.title}" (${contract.currency} ${contract.contractValue})`,
      });
      return NextResponse.json({ ok: true, contract }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.contracts.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create service contract.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
