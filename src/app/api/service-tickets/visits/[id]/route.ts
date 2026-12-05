export const dynamic = 'force-dynamic';

/**
 * GET    /api/service-tickets/visits/[id] — fetch visit detail + time logs + tasks + checklists + FSRs
 * PATCH  /api/service-tickets/visits/[id] — reschedule, reassign crew/team, or update dispatch notes
 * DELETE /api/service-tickets/visits/[id] — remove visit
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
import { assertFsmJobEditable } from '@/lib/service-tickets/completed-job-guard';
import {
  deleteWorkVisit,
  getWorkVisit,
  listChecklistRuns,
  listServiceReports,
  listVisitTimeLogs,
  listWorkTasks,
  updateVisitAssetTag,
  updateWorkVisit,
} from '@/lib/service-tickets/dispatch-db';
import {
  resolveTicketCustomerEmails,
  sendVisitAssignmentAlertEmail,
} from '@/lib/service-tickets/email-alerts';
import {
  listTechnicianPushTokens,
  resolveTicketDispatchContacts,
  sendVisitInstantAlerts,
} from '@/lib/service-tickets/dispatch-notifications';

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
      const visit = await getWorkVisit(tx, tenantId, id);
      const [timeLogs, tasks, checklists, reports] = await Promise.all([
        listVisitTimeLogs(tx, tenantId, visit.id),
        listWorkTasks(tx, tenantId, { ticketId: visit.ticketId }),
        listChecklistRuns(tx, tenantId, { ticketId: visit.ticketId }),
        listServiceReports(tx, tenantId, { ticketId: visit.ticketId }),
      ]);
      return NextResponse.json({ ok: true, visit, timeLogs, tasks, checklists, reports });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.visits.get', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to load visit detail.' }, { status: 500 });
    }
  });
}

async function handlePATCH(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = authz.role || req.headers.get('x-user-role') || '';
  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await assertFsmJobEditable(tx, tenantId, { visitId: id, platformRole });

      const bodyKeys = Object.keys(body);
      const isAssetTagOnlyUpdate =
        bodyKeys.length > 0 &&
        bodyKeys.every((k) => k === 'scannedAssetTag' || k === 'idempotencyKey' || k === 'scanMethod');

      if (isAssetTagOnlyUpdate) {
        const visit = await updateVisitAssetTag(tx, tenantId, id, userId ?? 'technician', body.scannedAssetTag);
        void logAudit({
          tenantId,
          userId: userId ?? undefined,
          userRole: platformRole || undefined,
          entityType: 'FsmWorkVisit',
          entityId: visit.id,
          entityName: `${visit.ticketReadableId ?? visit.ticketId} Visit #${visit.visitNumber}`,
          action: 'UPDATE',
          details: `Verified asset tag "${visit.scannedAssetTag ?? ''}" on Visit #${visit.visitNumber}`,
        });
        return NextResponse.json({ ok: true, visit });
      }

      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      const visit = await updateWorkVisit(tx, tenantId, id, userId ?? 'dispatcher', body);
      const customerEmails = await resolveTicketCustomerEmails(tx, tenantId, visit.ticketId);
      const dispatchContacts = await resolveTicketDispatchContacts(tx, tenantId, visit.ticketId);
      const crewPushTokens = await listTechnicianPushTokens(tx, tenantId, visit.crew.map((c) => c.technicianId));
      void sendVisitAssignmentAlertEmail({ visit, isReschedule: true, customerEmails });
      void sendVisitInstantAlerts({
        tenantId,
        visit,
        isReschedule: true,
        crewPushTokens,
        customerPhones: dispatchContacts.customerPhones,
        trackingToken: dispatchContacts.trackingToken,
      });
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmWorkVisit',
        entityId: visit.id,
        entityName: `${visit.ticketReadableId ?? visit.ticketId} Visit #${visit.visitNumber}`,
        action: 'UPDATE',
        details: `Updated Visit #${visit.visitNumber} schedule/crew`,
      });
      return NextResponse.json({ ok: true, visit });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.visits.update', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to update visit.' }, { status: 500 });
    }
  });
}

async function handleDELETE(req: NextRequest, { params }: RouteParams) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const platformRole = authz.role || req.headers.get('x-user-role') || '';
  const { id } = await params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await assertFsmJobEditable(tx, tenantId, { visitId: id, platformRole });

      const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
      const perm = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
      if (!perm.allowed) {
        return NextResponse.json({ ok: false, error: perm.reason ?? 'Forbidden' }, { status: 403 });
      }

      await deleteWorkVisit(tx, tenantId, id);
      void logAudit({
        tenantId,
        userId: userId ?? undefined,
        userRole: platformRole || undefined,
        entityType: 'FsmWorkVisit',
        entityId: id,
        action: 'DELETE',
        details: `Deleted work visit ${id}`,
      });
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.visits.delete', tags: { tenantId, id } });
      return NextResponse.json({ ok: false, error: 'Failed to delete visit.' }, { status: 500 });
    }
  });
}

export const PATCH = withAuditedAction(handlePATCH);
export const DELETE = withAuditedAction(handleDELETE);
