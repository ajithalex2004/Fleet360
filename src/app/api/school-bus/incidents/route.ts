export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/incidents
 *   Drivers' incident reports waiting for the office to decide what guardians
 *   are told. For the people who may decide only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { requireIncidentApprover, waitingIncidents } from '@/lib/school-bus-incidents';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  try {
    const { approver, refusal } = await requireIncidentApprover(req, authz);
    if (refusal) return refusal;
    const reports = await withTenantRls(prisma, approver.tenantId, (tx) => waitingIncidents(tx, approver.tenantId));
    return NextResponse.json({ reports }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[school-bus/incidents GET]', err);
    return NextResponse.json({ error: 'Failed to load incident reports' }, { status: 500 });
  }
}
