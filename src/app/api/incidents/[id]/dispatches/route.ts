export const dynamic = 'force-dynamic';

/**
 * Response vehicles dispatched to an incident (IMS guide 1.2.2 / 1.2.3).
 *
 * GET  /api/incidents/:id/dispatches   — the incident's dispatches and which actions apply
 * POST /api/incidents/:id/dispatches   { vehicleId, additional? } — dispatch a free response vehicle
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  DISPATCH_UNAVAILABLE, DispatchError, addIncidentNote, createDispatch, dispatchAvailable, dispatchJson,
  getIncidentState, listAmbulanceStages, listDispatches, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import { afterVehicleDispatched } from '@/lib/incidents/follow-up';
import { incidentActions, isOpenDispatch, normalizeIncidentStatus } from '@/lib/incidents/dispatch-lifecycle';

function actorOf(req: NextRequest): string {
  return req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || 'Dispatcher';
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await dispatchAvailable(tx))) {
        return NextResponse.json({ available: false, error: DISPATCH_UNAVAILABLE, dispatches: [] });
      }
      const inc = await getIncidentState(tx, tenantId, id);
      if (!inc) return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      const rows = await listDispatches(tx, tenantId, id);
      return NextResponse.json({
        available: true,
        status: normalizeIncidentStatus(inc.status),
        actions: incidentActions(inc.status ?? '', rows.map((r) => r.status), await listAmbulanceStages(tx, tenantId, id)),
        dispatches: rows.map(dispatchJson),
      });
    } catch (err) {
      console.error('[incident dispatches GET]', err);
      return NextResponse.json({ error: 'Failed to load dispatches' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as { vehicleId?: unknown; additional?: unknown };
  const vehicleId = typeof body.vehicleId === 'string' ? body.vehicleId.trim() : '';
  if (!vehicleId) return NextResponse.json({ error: 'vehicleId is required' }, { status: 400 });

  // DispatchError is thrown out of the transaction so nothing half-done is kept.
  let sent: string | null = null;
  try {
    const res = await withTenantRls(prisma, tenantId, async (tx) => {
      if (!(await dispatchAvailable(tx))) return NextResponse.json({ error: DISPATCH_UNAVAILABLE }, { status: 503 });
      const inc = await getIncidentState(tx, tenantId, id);
      if (!inc) return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      const existing = await listDispatches(tx, tenantId, id);
      const actions = incidentActions(inc.status ?? '', existing.map((r) => r.status));
      const additional = existing.some((r) => isOpenDispatch(r.status));
      if (additional ? !actions.additionalDispatch : !actions.dispatch) {
        return NextResponse.json({ error: `A ${normalizeIncidentStatus(inc.status)} incident cannot be dispatched` }, { status: 409 });
      }

      const by = actorOf(req);
      const dispatchId = await createDispatch(tx, { tenantId, incidentId: id, vehicleId, by, additional });
      const status = await syncIncidentStatus(tx, tenantId, id);
      const rows = await listDispatches(tx, tenantId, id);
      const created = rows.find((r) => r.id === dispatchId);
      await addIncidentNote(tx, {
        tenantId, incidentId: id, author: by,
        content: `${additional ? 'Additional vehicle dispatched' : 'Vehicle dispatched'}: ${created ? vehicleLabel(created) : vehicleId}${created?.driver_name ? ` (driver ${created.driver_name})` : ' (no driver assigned to the vehicle)'}`,
      });
      sent = dispatchId;
      return NextResponse.json({ success: true, status, dispatch: created ? dispatchJson(created) : { id: dispatchId } }, { status: 201 });
    });
    if (sent) afterVehicleDispatched(tenantId, sent);
    return res;
  } catch (err) {
    if (err instanceof DispatchError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[incident dispatches POST]', err);
    return NextResponse.json({ error: 'Failed to dispatch vehicle' }, { status: 500 });
  }
}
