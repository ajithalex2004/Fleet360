export const dynamic = 'force-dynamic';

/**
 * One dispatched vehicle of an incident (IMS guide 1.2.5 / 1.2.6).
 *
 * PATCH /api/incidents/:id/dispatches/:dispatchId
 *   { action: 'update_status', status, reason, delayReason?, externalResource? }
 *       Operator records the next stage for a driver who cannot (reason required).
 *   { action: 'reassign', vehicleId, reason? }
 *       Swap the vehicle before it reaches the incident: this dispatch becomes
 *       REASSIGNED and the new vehicle is dispatched in its place.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  DISPATCH_UNAVAILABLE, DispatchError, addIncidentNote, createDispatch, dispatchAvailable, dispatchJson,
  getDispatch, listDispatches, moveDispatch, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import { afterIncidentClosed, afterVehicleDispatched } from '@/lib/incidents/follow-up';
import { DISPATCH_STAGES, type DispatchStage, normalizeIncidentStatus } from '@/lib/incidents/dispatch-lifecycle';

const STAGE_LABEL: Record<string, string> = {
  JOB_RECEIVED: 'Job received', ACCEPTED: 'Accepted', MOVING: 'Moving', REACHED_LOCATION: 'Reached location',
  EXTERNAL_SERVICE_REQUESTED: 'External service requested', EXTERNAL_SERVICE_REACHED: 'External service reached',
  COMPLETED: 'Completed',
};

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string; dispatchId: string }> }) {
  const { id, dispatchId } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as Record<string, unknown>;
  const by = req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || 'Dispatcher';

  // DispatchError is thrown out of the transaction so a half-done change
  // (e.g. a reassignment whose new vehicle turns out busy) rolls back.
  let sent: string | null = null;
  let closed = false;
  try {
    const res = await withTenantRls(prisma, tenantId, async (tx) => {
      if (!(await dispatchAvailable(tx))) return NextResponse.json({ error: DISPATCH_UNAVAILABLE }, { status: 503 });
      const d = await getDispatch(tx, tenantId, dispatchId);
      if (!d || d.incident_id !== id) return NextResponse.json({ error: 'Dispatch not found' }, { status: 404 });

      if (body.action === 'update_status') {
        const status = str(body.status)?.toUpperCase() ?? '';
        if (!(DISPATCH_STAGES as readonly string[]).includes(status) || status === 'DISPATCHED') {
          return NextResponse.json({ error: 'status must be a later dispatch stage' }, { status: 400 });
        }
        const reason = str(body.reason);
        if (!reason) return NextResponse.json({ error: 'A reason is required for an operator status update' }, { status: 400 });
        await moveDispatch(tx, {
          tenantId, dispatch: d, to: status as DispatchStage, by, reason,
          delayReason: str(body.delayReason), externalResource: str(body.externalResource),
        });
        const incidentStatus = await syncIncidentStatus(tx, tenantId, id);
        const extra = [str(body.externalResource) && `external resource: ${str(body.externalResource)}`, str(body.delayReason) && `delay: ${str(body.delayReason)}`]
          .filter(Boolean).join(' · ');
        await addIncidentNote(tx, {
          tenantId, incidentId: id, author: by,
          content: `${vehicleLabel(d)} → ${STAGE_LABEL[status] ?? status} (updated by operator: ${reason})${extra ? ` — ${extra}` : ''}`,
        });
        closed = incidentStatus === 'COMPLETED';
        const updated = await getDispatch(tx, tenantId, dispatchId);
        return NextResponse.json({ success: true, status: normalizeIncidentStatus(incidentStatus), dispatch: updated ? dispatchJson(updated) : null });
      }

      if (body.action === 'reassign') {
        const vehicleId = str(body.vehicleId);
        if (!vehicleId) return NextResponse.json({ error: 'vehicleId is required' }, { status: 400 });
        if (vehicleId === d.vehicle_id) return NextResponse.json({ error: 'Choose a different vehicle' }, { status: 400 });
        const reason = str(body.reason);
        await moveDispatch(tx, { tenantId, dispatch: d, to: 'REASSIGNED', by, reason });
        const newId = await createDispatch(tx, {
          tenantId, incidentId: id, vehicleId, by, additional: d.is_additional, reassignedFrom: d.id,
        });
        const incidentStatus = await syncIncidentStatus(tx, tenantId, id);
        const rows = await listDispatches(tx, tenantId, id);
        const created = rows.find((r) => r.id === newId);
        await addIncidentNote(tx, {
          tenantId, incidentId: id, author: by,
          content: `Vehicle reassigned: ${vehicleLabel(d)} → ${created ? vehicleLabel(created) : vehicleId}${reason ? ` (${reason})` : ''}`,
        });
        sent = newId;
        return NextResponse.json({ success: true, status: normalizeIncidentStatus(incidentStatus), dispatch: created ? dispatchJson(created) : { id: newId } });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    });
    if (sent) afterVehicleDispatched(tenantId, sent);
    if (closed) afterIncidentClosed(tenantId, id);
    return res;
  } catch (err) {
    if (err instanceof DispatchError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[incident dispatch PATCH]', err);
    return NextResponse.json({ error: 'Failed to update dispatch' }, { status: 500 });
  }
}
