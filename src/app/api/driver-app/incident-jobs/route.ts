export const dynamic = 'force-dynamic';

/**
 * GET /api/driver-app/incident-jobs
 *
 * The signed-in driver's open incident dispatches (IMS guide 1, steps 3-9),
 * for the Today screen. Fetching them is the driver's device receiving the
 * job: a DISPATCHED job becomes JOB_RECEIVED.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { requireDriverSessionForTenant } from '@/lib/driver-session';
import { requireDriverActor } from '@/lib/driver-app-actor';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import {
  addIncidentNote, dispatchAvailable, dispatchJson, listDriverDispatches, moveDispatch, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import { driverActionsFor } from '@/lib/incidents/driver-actions';
import { listIncidentTypes } from '@/lib/incidents/types';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const session = await requireDriverSessionForTenant(req, tenantId);
  if (session instanceof NextResponse) return session;

  return withTenantRls(prisma, tenantId, async (tx) => {
    const actor = await requireDriverActor(tx, session);
    if (actor instanceof NextResponse) return actor;
    try {
      if (!(await dispatchAvailable(tx))) return NextResponse.json({ jobs: [] });
      const vehicleIds = [actor.shiftVehicle?.id, actor.activeTrip?.vehicle?.id].filter((v): v is string => !!v);
      let jobs = await listDriverDispatches(tx, tenantId, actor.driverId, vehicleIds);

      const fresh = jobs.filter((j) => j.status === 'DISPATCHED');
      for (const j of fresh) {
        await moveDispatch(tx, { tenantId, dispatch: j, to: 'JOB_RECEIVED', by: actor.driverName });
        await syncIncidentStatus(tx, tenantId, j.incident_id);
        await addIncidentNote(tx, {
          tenantId, incidentId: j.incident_id, author: actor.driverName,
          content: `${vehicleLabel(j)} → Job received on the driver app`,
        });
      }
      if (fresh.length) jobs = await listDriverDispatches(tx, tenantId, actor.driverId, vehicleIds);
      // The tenant's names for its incident types (English and Arabic), so the card doesn't show codes.
      const typeNames = jobs.length ? new Map((await listIncidentTypes(tx, tenantId)).types.map((t) => [t.code, t])) : new Map();

      return NextResponse.json({
        jobs: jobs.map((j) => ({
          ...dispatchJson(j),
          incident_no: j.incident_no, incident_type: j.incident_type, severity: j.severity,
          incident_type_name: typeNames.get(j.incident_type ?? '')?.name ?? null,
          incident_type_name_ar: typeNames.get(j.incident_type ?? '')?.nameAr ?? null,
          latitude: j.latitude != null ? Number(j.latitude) : null,
          longitude: j.longitude != null ? Number(j.longitude) : null,
          description: j.description, location: j.location,
          incident_date: j.incident_date ? new Date(j.incident_date).toISOString() : null,
          actions: driverActionsFor(j.status),
        })),
      });
    } catch (err) {
      console.error('[driver-app incident-jobs GET]', err);
      return NextResponse.json({ error: 'Failed to load incident jobs' }, { status: 500 });
    }
  });
}
