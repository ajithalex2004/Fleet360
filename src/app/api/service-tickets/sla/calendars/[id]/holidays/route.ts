export const dynamic = 'force-dynamic';

/**
 * POST   /api/service-tickets/sla/calendars/[id]/holidays              — add holiday date
 * DELETE /api/service-tickets/sla/calendars/[id]/holidays?holidayId=... — remove holiday
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { captureException } from '@/lib/sentry';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import { addCalendarHoliday, deleteCalendarHoliday } from '@/lib/service-tickets/dynamic-sla-db';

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

      const holiday = await addCalendarHoliday(tx, tenantId, id, body);
      return NextResponse.json({ ok: true, holiday }, { status: 201 });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.holidays.add', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to add holiday.' }, { status: 500 });
    }
  });
}

async function handleDELETE(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = req.headers.get('x-user-role') || '';
  const { id } = await params;
  const holidayId = req.nextUrl.searchParams.get('holidayId') || '';
  if (!holidayId) return NextResponse.json({ ok: false, error: 'holidayId query parameter is required.' }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
      if (!perm.allowed) return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });

      await deleteCalendarHoliday(tx, tenantId, id, holidayId);
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      captureException(err, { context: 'fsm.sla.holidays.delete', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to remove holiday.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
export const DELETE = withAuditedAction(handleDELETE);
