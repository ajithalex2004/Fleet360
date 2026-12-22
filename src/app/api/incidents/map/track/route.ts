export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/map/track?vehicleId=&from=&to=
 * GET /api/incidents/map/track?dispatchId=
 *
 * GPS history of one response vehicle, in the same shape as
 * /api/telematics/history so the shared history viewer can draw it. With
 * dispatchId the window is that dispatch: from when the vehicle was sent
 * until it ended (or now). Only response vehicles can be read here, so this
 * does not open other fleet vehicles to Incidents operators.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { dispatchAvailable, getDispatch } from '@/lib/incidents/dispatch-db';
import { dispatchWindow, findTrackVehicle, parseTrackWindow, readTrack, trackStats } from '@/lib/incidents/map';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const sp = req.nextUrl.searchParams;
  const dispatchId = sp.get('dispatchId')?.trim() || null;
  let vehicleId = sp.get('vehicleId')?.trim() || null;
  if (!dispatchId && !vehicleId) {
    return NextResponse.json({ error: 'vehicleId or dispatchId is required' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      let from: Date, to: Date;
      // An explicit from / to (the viewer's date filter) wins over the dispatch window.
      const explicit = sp.get('from') || sp.get('to');
      if (dispatchId) {
        if (!(await dispatchAvailable(tx))) return NextResponse.json({ error: 'Dispatch is not set up yet' }, { status: 404 });
        const d = await getDispatch(tx, tenantId, dispatchId);
        if (!d) return NextResponse.json({ error: 'Dispatch not found' }, { status: 404 });
        vehicleId = d.vehicle_id;
        const w = dispatchWindow(d);
        if (!w) return NextResponse.json({ error: 'Dispatch has no start time' }, { status: 422 });
        ({ from, to } = w);
      }
      if (!dispatchId || explicit) {
        const w = parseTrackWindow(sp.get('from'), sp.get('to'));
        if (!w.ok) return NextResponse.json({ error: w.error }, { status: 400 });
        ({ from, to } = w);
      }

      const v = await findTrackVehicle(tx, tenantId, vehicleId!);
      if (!v) return NextResponse.json({ error: 'Response vehicle not found' }, { status: 404 });
      const breadcrumbs = await readTrack(tx, tenantId, v.id, from!, to!);
      return NextResponse.json({
        vehicle: {
          id: v.id, vehicleCode: v.vehicle_code, licensePlate: v.plate_number, make: v.make, model: v.model,
          deviceId: null, simCardNo: null, odometerKm: 0, fuelLevelPercent: null,
          assignedDriver: v.assigned_driver_id
            ? { id: v.assigned_driver_id, name: v.driver_name ?? 'Driver', contactNumber: v.driver_phone }
            : null,
        },
        window: { from: from!.toISOString(), to: to!.toISOString() },
        stats: trackStats(breadcrumbs),
        breadcrumbs,
      });
    } catch (err) {
      console.error('[incidents map track GET]', err);
      return NextResponse.json({ error: 'Failed to load the track' }, { status: 500 });
    }
  });
}
