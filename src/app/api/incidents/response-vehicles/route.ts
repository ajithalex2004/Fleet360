export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/response-vehicles?vehicleTypeId=
 *
 * Response vehicles (vehicle usage RESPONSE) for the dispatch picker: the
 * guide's "Free Vehicle(s)" and "All Vehicles" tabs. Each row says whether
 * it is free and, if not, which incident it is working. Also returns the
 * vehicle types present, for the Vehicle Type filter, and each vehicle's last
 * known position so the picker can show its distance to the incident.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { DISPATCH_UNAVAILABLE, dispatchAvailable, isVehicleFree, listResponseVehicles } from '@/lib/incidents/dispatch-db';
import { readVehiclePositions } from '@/lib/incidents/map';
import { bestEffortInTx } from '@/lib/db/best-effort';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const vehicleTypeId = req.nextUrl.searchParams.get('vehicleTypeId')?.trim() || null;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await dispatchAvailable(tx))) {
        return NextResponse.json({ available: false, error: DISPATCH_UNAVAILABLE, vehicles: [], vehicleTypes: [] });
      }
      const all = await listResponseVehicles(tx, tenantId);
      const types = new Map<string, string>();
      for (const v of all) if (v.vehicle_type_id) types.set(v.vehicle_type_id, v.vehicle_type ?? 'Unnamed type');
      const rows = vehicleTypeId ? all.filter((v) => v.vehicle_type_id === vehicleTypeId) : all;
      // Vehicles can still be dispatched when their positions cannot be read.
      const positions = await bestEffortInTx(tx, 'incidents.vehicle-positions', () => readVehiclePositions(tx, tenantId, rows.map((v) => v.id)));
      return NextResponse.json({
        available: true,
        vehicles: rows.map((v) => {
          const p = positions?.get(v.id);
          return { ...v, free: isVehicleFree(v), position: p?.position ?? null, last_seen_at: p?.lastSeenAt ?? null, online: p?.online ?? false };
        }),
        vehicleTypes: [...types].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      });
    } catch (err) {
      console.error('[incidents response-vehicles GET]', err);
      return NextResponse.json({ error: 'Failed to load response vehicles' }, { status: 500 });
    }
  });
}
