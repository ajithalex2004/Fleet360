export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/routes — list multi-stop FSM route optimization plans
 * POST /api/service-tickets/routes — run Skill/Territory/Shift/TW VRPTW solver & persist DRAFT plan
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
import { generateOptimizedRoutePlan, listRoutePlans } from '@/lib/service-tickets/route-optimizer-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const date = req.nextUrl.searchParams.get('date') || undefined;
  const status = req.nextUrl.searchParams.get('status') || undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const plans = await listRoutePlans(tx, tenantId, { date, status });
      return NextResponse.json({ ok: true, plans });
    } catch (err) {
      captureException(err, { context: 'fsm.routes.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load route plans.' }, { status: 500 });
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
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const plan = await generateOptimizedRoutePlan(tx, tenantId, userId ?? 'dispatcher', body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmRoutePlan',
        entityId: plan.id,
        entityName: plan.name,
        action: 'CREATE',
        details: `Generated multi-stop route plan "${plan.name}" (${plan.stopsAssigned} stops across ${plan.techniciansUsed} techs, ${plan.totalDistanceKm} km, saved ${plan.distanceSavedPct}%)`,
      });
      return NextResponse.json({ ok: true, plan }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.routes.optimize', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Route optimization failed.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
