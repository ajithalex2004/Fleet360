export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/monitor[?format=csv]
 *   The Vehicle Monitor (IMS guide 3) for the tenant's response vehicles:
 *   each vehicle's state (Move / Idle / Stop / Not communicating /
 *   Inactive), its alerts (excess idle, overspeed, harsh braking /
 *   acceleration / cornering), state and alert counts, and the Action
 *   Centre feed. format=csv exports the grid for Excel.
 *
 * PUT /api/incidents/monitor { overspeedKmh?, excessIdleMin?, ncMovingMin?, ncStoppedMin?, inactiveHours? }
 *   Saves the tenant's thresholds (needs migration 20261226090000_vehicle_monitor).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { DISPATCH_UNAVAILABLE, dispatchAvailable } from '@/lib/incidents/dispatch-db';
import { getMonitorSettings, loadMonitor, saveMonitorSettings } from '@/lib/incidents/vehicle-monitor-db';
import { alertCounts, monitorCsv, parseMonitorSettings, stateCounts } from '@/lib/incidents/vehicle-monitor';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const csv = req.nextUrl.searchParams.get('format') === 'csv';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { settings, editable } = await getMonitorSettings(tx, tenantId);
      // Response vehicles and their incident come from the dispatch tables.
      if (!(await dispatchAvailable(tx))) {
        if (csv) return NextResponse.json({ error: DISPATCH_UNAVAILABLE }, { status: 503 });
        return NextResponse.json({
          available: false, error: DISPATCH_UNAVAILABLE, settings, settingsEditable: editable,
          vehicles: [], events: [], stateCounts: stateCounts([]), alertCounts: alertCounts([]), generatedAt: new Date().toISOString(),
        });
      }
      const { vehicles, events } = await loadMonitor(tx, tenantId, settings);

      if (csv) {
        const body = monitorCsv(vehicles.map((v) => ({
          code: v.code, plate: v.plate, vehicleType: v.vehicleType, driverName: v.driverName, status: v.status, busyIncidentNo: v.busyIncidentNo,
        })));
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        return new NextResponse(body, {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="vehicle-monitor-${stamp}.csv"`,
            'Cache-Control': 'no-store',
          },
        });
      }

      return NextResponse.json({
        available: true, settings, settingsEditable: editable, vehicles, events,
        stateCounts: stateCounts(vehicles.map((v) => v.status.state)),
        alertCounts: alertCounts(vehicles.map((v) => v.status.alerts)),
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[incidents monitor GET]', err);
      return NextResponse.json({ error: 'Failed to load the vehicle monitor' }, { status: 500 });
    }
  });
}

export async function PUT(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as Record<string, unknown>;
  const by = req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || null;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { settings, editable } = await getMonitorSettings(tx, tenantId);
      if (!editable) {
        return NextResponse.json({ error: 'Monitor settings need migration 20261226090000_vehicle_monitor to be applied' }, { status: 503 });
      }
      const parsed = parseMonitorSettings(body, settings);
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      await saveMonitorSettings(tx, tenantId, parsed.value, by);
      return NextResponse.json({ success: true, settings: parsed.value });
    } catch (err) {
      console.error('[incidents monitor PUT]', err);
      return NextResponse.json({ error: 'Failed to save monitor settings' }, { status: 500 });
    }
  });
}
