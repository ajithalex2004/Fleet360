export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/integrations/keys — list IoT/BMS & Inbound Email keys + recent ingestion events
 * POST   /api/service-tickets/integrations/keys — generate new per-tenant SHA-256 ingestion key (returns raw secret ONCE)
 * DELETE /api/service-tickets/integrations/keys?id=... — revoke ingestion key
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
  createIngestionKey,
  listIngestionEvents,
  listIngestionKeys,
  revokeIngestionKey,
} from '@/lib/service-tickets/integrations-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [keys, events] = await Promise.all([
        listIngestionKeys(tx, tenantId),
        listIngestionEvents(tx, tenantId, 60),
      ]);
      return NextResponse.json({ ok: true, keys, events });
    } catch (err) {
      captureException(err, { context: 'fsm.integrations.keys.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load integration keys.' }, { status: 500 });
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
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const created = await createIngestionKey(tx, tenantId, userId ?? 'admin', body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmIngestionKey',
        entityId: created.key.id,
        entityName: created.key.name,
        action: 'CREATE',
        details: `Created ${created.key.sourceType} ingestion key "${created.key.name}" (${created.key.keyPrefix})`,
      });
      return NextResponse.json({ ok: true, key: created.key, rawSecret: created.rawSecret }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.integrations.keys.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create integration key.' }, { status: 500 });
    }
  });
}

async function handleDELETE(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const id = req.nextUrl.searchParams.get('id') || '';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      await revokeIngestionKey(tx, tenantId, id);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmIngestionKey',
        entityId: id,
        action: 'DELETE',
        details: `Revoked ingestion key ${id}`,
      });
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.integrations.keys.revoke', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to revoke key.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
export const DELETE = withAuditedAction(handleDELETE);
