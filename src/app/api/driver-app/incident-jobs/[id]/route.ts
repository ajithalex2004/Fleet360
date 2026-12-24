export const dynamic = 'force-dynamic';

/**
 * POST /api/driver-app/incident-jobs/:id
 *   { action: accept | reject | start | reached | request_external | external_reached | complete,
 *     reason?, externalResource?, delayReason? }
 *
 * The signed-in driver moves one of their own incident dispatches to its
 * next stage. A dispatch belongs to the driver when it names them, or its
 * vehicle is assigned to them or is their shift vehicle.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { requireDriverSessionForTenant } from '@/lib/driver-session';
import { requireDriverActor } from '@/lib/driver-app-actor';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import {
  DISPATCH_UNAVAILABLE, DispatchError, addIncidentNote, dispatchAvailable, dispatchJson, getDispatch,
  listDriverDispatches, moveDispatch, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import { afterIncidentClosed } from '@/lib/incidents/follow-up';
import { DRIVER_ACTIONS, driverActionsFor, isDriverAction } from '@/lib/incidents/driver-actions';

export const runtime = 'nodejs';

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const session = await requireDriverSessionForTenant(req, tenantId);
  if (session instanceof NextResponse) return session;
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isDriverAction(body.action)) return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  const action = body.action;

  let closedIncident: string | null = null;
  try {
    const res = await withTenantRls(prisma, tenantId, async (tx) => {
      const actor = await requireDriverActor(tx, session);
      if (actor instanceof NextResponse) return actor;
      if (!(await dispatchAvailable(tx))) return NextResponse.json({ error: DISPATCH_UNAVAILABLE }, { status: 503 });

      const vehicleIds = [actor.shiftVehicle?.id, actor.activeTrip?.vehicle?.id].filter((v): v is string => !!v);
      const mine = await listDriverDispatches(tx, tenantId, actor.driverId, vehicleIds);
      const job = mine.find((j) => j.id === id);
      if (!job) return NextResponse.json({ error: 'Incident job not found' }, { status: 404 });
      if (!driverActionsFor(job.status).includes(action)) {
        return NextResponse.json({ error: `${DRIVER_ACTIONS[action].label} is not possible for a ${job.status} job` }, { status: 409 });
      }

      const to = DRIVER_ACTIONS[action].to;
      await moveDispatch(tx, {
        tenantId, dispatch: job, to, by: actor.driverName,
        reason: str(body.reason), externalResource: str(body.externalResource), delayReason: str(body.delayReason),
      });
      const incidentStatus = await syncIncidentStatus(tx, tenantId, job.incident_id);
      if (incidentStatus === 'COMPLETED') closedIncident = job.incident_id;
      const detail = [str(body.reason), str(body.externalResource), str(body.delayReason) && `delay: ${str(body.delayReason)}`]
        .filter(Boolean).join(' · ');
      await addIncidentNote(tx, {
        tenantId, incidentId: job.incident_id, author: actor.driverName,
        content: `${vehicleLabel(job)} → ${DRIVER_ACTIONS[action].label} (driver app)${detail ? ` — ${detail}` : ''}`,
      });
      const updated = await getDispatch(tx, tenantId, id);
      return NextResponse.json({
        success: true,
        incidentStatus,
        job: updated ? { ...dispatchJson(updated), actions: driverActionsFor(updated.status) } : null,
      });
    });
    if (closedIncident) afterIncidentClosed(tenantId, closedIncident);
    return res;
  } catch (err) {
    if (err instanceof DispatchError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[driver-app incident-jobs POST]', err);
    return NextResponse.json({ error: 'Failed to update the incident job' }, { status: 500 });
  }
}
