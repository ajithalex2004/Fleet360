export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/sla/calendars         — list operating calendars & holidays
 * POST   /api/service-tickets/sla/calendars         — create calendar (or { seedDefaults: true })
 * PATCH  /api/service-tickets/sla/calendars         — update calendar (id in body)
 * DELETE /api/service-tickets/sla/calendars?id=...  — soft-delete calendar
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
  createOperatingCalendar,
  listOperatingCalendars,
  seedStarterCalendars,
  softDeleteOperatingCalendar,
  updateOperatingCalendar,
} from '@/lib/service-tickets/dynamic-sla-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const calendars = await listOperatingCalendars(tx, tenantId);
      return NextResponse.json({ ok: true, calendars });
    } catch (err) {
      captureException(err, { context: 'fsm.sla.calendars.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load operating calendars.' }, { status: 500 });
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

      if (body.seedDefaults === true) {
        const calendars = await seedStarterCalendars(tx, tenantId);
        return NextResponse.json({ ok: true, calendars }, { status: 201 });
      }

      const calendar = await createOperatingCalendar(tx, tenantId, body);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmOperatingCalendar',
        entityId: calendar.id,
        entityName: calendar.name,
        action: 'CREATE',
        details: `Created operating calendar ${calendar.name} (${calendar.code})`,
      });
      return NextResponse.json({ ok: true, calendar }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.calendars.create', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to create operating calendar.' }, { status: 500 });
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
  if (!id) return NextResponse.json({ ok: false, error: 'Calendar id is required.' }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      const calendar = await updateOperatingCalendar(tx, tenantId, id, body);
      return NextResponse.json({ ok: true, calendar });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.calendars.update', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to update operating calendar.' }, { status: 500 });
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

      await softDeleteOperatingCalendar(tx, tenantId, id);
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.calendars.delete', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to delete calendar.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
export const PATCH = withAuditedAction(handlePATCH);
export const DELETE = withAuditedAction(handleDELETE);
