export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/webhooks         — list outbound FSM webhook subscriptions + recent deliveries
 * POST   /api/service-tickets/webhooks         — create webhook endpoint (RBAC: workforce:write)
 * PATCH  /api/service-tickets/webhooks         — update endpoint (id in body)
 * DELETE /api/service-tickets/webhooks?id=...  — soft-delete endpoint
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
import {
  createWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
  softDeleteWebhookEndpoint,
  updateWebhookEndpoint,
} from '@/lib/service-tickets/dynamic-sla-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [endpoints, deliveries] = await Promise.all([
        listWebhookEndpoints(tx, tenantId),
        listWebhookDeliveries(tx, tenantId, 40),
      ]);
      return NextResponse.json({ ok: true, endpoints, deliveries });
    } catch (err) {
      captureException(err, { context: 'fsm.webhooks.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load webhooks.' }, { status: 500 });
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
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      const endpoint = await createWebhookEndpoint(tx, tenantId, body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmWebhookEndpoint',
        entityId: endpoint.id,
        entityName: endpoint.name,
        action: 'CREATE',
        details: `Created outbound webhook "${endpoint.name}" (${endpoint.events.length} events)`,
      });
      return NextResponse.json({ ok: true, endpoint }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.webhooks.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create webhook endpoint.' }, { status: 500 });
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
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id) return NextResponse.json({ ok: false, error: 'Webhook id is required.' }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      const endpoint = await updateWebhookEndpoint(tx, tenantId, id, body);
      return NextResponse.json({ ok: true, endpoint });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.webhooks.update', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to update webhook endpoint.' }, { status: 500 });
    }
  });
}

async function handleDELETE(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const id = req.nextUrl.searchParams.get('id') || '';
  if (!id) return NextResponse.json({ ok: false, error: 'id query parameter is required.' }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      await softDeleteWebhookEndpoint(tx, tenantId, id);
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.webhooks.delete', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to delete webhook endpoint.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
export const PATCH = withAuditedAction(handlePATCH);
export const DELETE = withAuditedAction(handleDELETE);
