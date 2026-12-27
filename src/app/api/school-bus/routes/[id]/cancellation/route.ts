export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/routes/[id]/cancellation
 *   Who cancelling the route would message. With ?since=<cancelledAt from the
 *   cancel action>, how those messages are going. See cancellationReport().
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { cancellationReport, parseSince } from '@/lib/school-bus-cancellation';

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: routeId } = await props.params;

  const since = parseSince(req.nextUrl.searchParams.get('since'));
  if (since === undefined) return NextResponse.json({ error: 'Invalid since' }, { status: 400 });

  try {
    const report = await withTenantRls(prisma, tenantId, (tx) =>
      cancellationReport(tx, { tenantId, routeId, kind: 'ROUTE_CANCELLED', since }));
    return NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[school-bus/routes/[id]/cancellation GET]', err);
    return NextResponse.json({ error: 'Failed to load guardian messages' }, { status: 500 });
  }
}
