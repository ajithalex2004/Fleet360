export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/trips/[id]/cancellation
 *   Who cancelling the trip would message. With ?since=<cancelledAt from the
 *   cancel action>, how those messages are going. See cancellationReport().
 *   `past`: the trip's date has passed, so cancelling it messages nobody.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { cancellationReport, parseSince, TRIP_NOT_PAST_SQL } from '@/lib/school-bus-cancellation';

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: tripId } = await props.params;

  const since = parseSince(req.nextUrl.searchParams.get('since'));
  if (since === undefined) return NextResponse.json({ error: 'Invalid since' }, { status: 400 });

  try {
    const report = await withTenantRls(prisma, tenantId, async (tx) => {
      const [trip] = await tx.$queryRawUnsafe<Array<{ route_id: string | null; not_past: boolean }>>(
        `SELECT route_id::text AS route_id, ${TRIP_NOT_PAST_SQL} AS not_past
           FROM school_bus_trips WHERE id = $1::uuid AND tenant_id = $2`,
        tripId, tenantId,
      );
      if (!trip) return null;
      const counts = trip.route_id
        ? await cancellationReport(tx, { tenantId, routeId: trip.route_id, kind: 'TRIP_CANCELLED', since, tripId })
        : { students: 0, noContact: 0, ...(since && { sent: 0, notSent: [], waiting: [] }) };
      return { ...counts, past: !trip.not_past };
    });
    if (!report) return NextResponse.json({ error: 'Trip not found' }, { status: 404 });
    return NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[school-bus/trips/[id]/cancellation GET]', err);
    return NextResponse.json({ error: 'Failed to load guardian messages' }, { status: 500 });
  }
}
