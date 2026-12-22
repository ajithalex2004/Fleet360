export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/map
 *
 * Everything the Incidents map draws: open incidents that have a point,
 * response vehicles with their last position and whether they are free,
 * and the tenant's active geofences and zones (spatial.places). The same
 * place list feeds "Pick geofence" on the Report Incident form.
 *
 * ?only=places returns just the places, for that form.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { dispatchAvailable } from '@/lib/incidents/dispatch-db';
import { listMapIncidents, listMapPlaces, listMapVehicles, ONLINE_WINDOW_S } from '@/lib/incidents/map';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const onlyPlaces = req.nextUrl.searchParams.get('only') === 'places';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const places = await listMapPlaces(tx, tenantId);
      if (onlyPlaces) return NextResponse.json({ places });
      // One transaction connection, so these run one after another.
      const incidents = await listMapIncidents(tx, tenantId);
      // The response-vehicle list reads the dispatch table for busy units.
      const vehicles = (await dispatchAvailable(tx)) ? await listMapVehicles(tx, tenantId) : [];
      return NextResponse.json({
        incidents, vehicles, places,
        onlineWindowSeconds: ONLINE_WINDOW_S,
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[incidents map GET]', err);
      return NextResponse.json({ error: 'Failed to load the map' }, { status: 500 });
    }
  });
}
