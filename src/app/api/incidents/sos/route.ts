export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/sos — the tenant's SOS incidents nobody has acknowledged
 * yet. Polled by the warning on every office screen (src/components/SosAlarm.tsx).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { listSosWarnings } from '@/lib/incidents/sos-feed';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  try {
    const warnings = await withTenantRls(prisma, tenantId, (tx) => listSosWarnings(tx, tenantId));
    return NextResponse.json({ warnings }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    // An error, never an empty list: "no SOS" must not hide a failure.
    console.error('[incidents sos GET]', err);
    return NextResponse.json({ error: 'Failed to load SOS warnings' }, { status: 500 });
  }
}
