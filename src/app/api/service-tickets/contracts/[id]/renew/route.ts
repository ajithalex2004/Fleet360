export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/contracts/[id]/renew
 * 1-click renewal cloning contract terms & coverages into a new active term.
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
import { renewContract } from '@/lib/service-tickets/entitlements-db';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function handlePOST(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.json();
    if (raw && typeof raw === 'object') body = stripTenantOwnershipFields(raw);
  } catch {
    // optional body
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'contracts:manage' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const contract = await renewContract(tx, tenantId, id, userId ?? 'user', body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmServiceContract',
        entityId: contract.id,
        entityName: contract.contractNumber,
        action: 'CREATE',
        details: `Renewed prior contract ${id} into ${contract.contractNumber} (${contract.startDate} to ${contract.endDate})`,
      });
      return NextResponse.json({ ok: true, contract }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.contracts.renew', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to renew contract.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
