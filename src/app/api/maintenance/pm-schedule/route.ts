export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { loadPmSchedule } from '@/lib/pm/load-schedule';

// GET /api/maintenance/pm-schedule
// Every active PM plan against every vehicle it covers: overdue, due soon,
// upcoming, or no service on record (see src/lib/pm/schedule.ts).

export async function GET(request: NextRequest) {
    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
            return NextResponse.json(await loadPmSchedule(tx, tenantId));
        } catch (e) {
            console.error('Failed to build PM schedule:', e);
            return NextResponse.json({ error: 'Could not load the PM schedule' }, { status: 500 });
        }
  });
}
