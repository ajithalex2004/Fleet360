export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/response-vehicles?vehicleTypeId=
 *
 * Response vehicles (vehicle usage RESPONSE) for the dispatch picker: the
 * guide's "Free Vehicle(s)" and "All Vehicles" tabs. Each row says whether
 * it is free and, if not, which incident it is working. Also returns the
 * vehicle types present, for the Vehicle Type filter.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { DISPATCH_UNAVAILABLE, dispatchAvailable, isVehicleFree, listResponseVehicles } from '@/lib/incidents/dispatch-db';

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
      return NextResponse.json({
        available: true,
        vehicles: rows.map((v) => ({ ...v, free: isVehicleFree(v) })),
        vehicleTypes: [...types].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      });
    } catch (err) {
      console.error('[incidents response-vehicles GET]', err);
      return NextResponse.json({ error: 'Failed to load response vehicles' }, { status: 500 });
    }
  });
}
