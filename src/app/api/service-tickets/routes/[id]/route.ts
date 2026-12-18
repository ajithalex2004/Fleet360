export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/routes/[id] — get full route plan with sequenced stops & polylines
 * POST   /api/service-tickets/routes/[id] — atomically commit DRAFT plan into live Dispatch Board visits
 * DELETE /api/service-tickets/routes/[id] — cancel a DRAFT route plan
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import { dispatchFsmWebhooks } from '@/lib/service-tickets/dynamic-sla-db';
import { cancelRoutePlan, commitRoutePlan, getRoutePlan } from '@/lib/service-tickets/route-optimizer-db';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const { id } = await params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const plan = await getRoutePlan(tx, tenantId, id);
      return NextResponse.json({ ok: true, plan });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.routes.get', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to load route plan.' }, { status: 500 });
    }
  });
}

async function handlePOST(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;

  let committedSummary: Record<string, unknown> | null = null;

  const response = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const result = await commitRoutePlan(tx, tenantId, userId ?? 'dispatcher', id);
      committedSummary = {
        routePlanId: result.plan.id,
        planDate: result.plan.planDate,
        name: result.plan.name,
        techniciansUsed: result.plan.techniciansUsed,
        stopsAssigned: result.plan.stopsAssigned,
        visitsCreated: result.visitsCreated,
        visitsUpdated: result.visitsUpdated,
        totalDistanceKm: result.plan.totalDistanceKm,
        distanceSavedKm: result.plan.distanceSavedKm,
      };
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmRoutePlan',
        entityId: result.plan.id,
        entityName: result.plan.name,
        action: 'UPDATE',
        details: `Committed route plan "${result.plan.name}" (${result.visitsCreated} visits created, ${result.visitsUpdated} rescheduled)`,
      });
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.routes.commit', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to commit route plan.' }, { status: 500 });
    }
  });

  if (committedSummary) {
    void withTenantRls(prisma, tenantId, async (tx) => {
      await dispatchFsmWebhooks(tx, tenantId, 'fsm.route.committed', committedSummary!).catch(() => 0);
    }).catch(() => {});
  }

  return response;
}

async function handleDELETE(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      await cancelRoutePlan(tx, tenantId, id);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmRoutePlan',
        entityId: id,
        action: 'DELETE',
        details: `Cancelled draft route plan ${id}`,
      });
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.routes.cancel', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to cancel route plan.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
export const DELETE = withAuditedAction(handleDELETE);
