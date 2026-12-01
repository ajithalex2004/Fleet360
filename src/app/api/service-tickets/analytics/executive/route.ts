export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { loadFsmExecutiveAnalytics } from '@/lib/service-tickets/executive-analytics-db';

/**
 * GET /api/service-tickets/analytics/executive
 * Unified FSM Executive Operations Dashboard & Report Preview payload.
 */
export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const sp = req.nextUrl.searchParams;
  const includeSheets = sp.get('includeSheets') === '1' || sp.get('includeSheets') === 'true';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const loaded = await loadFsmExecutiveAnalytics(tx, tenantId, {
        preset: sp.get('preset'),
        from: sp.get('from'),
        to: sp.get('to'),
        territoryId: sp.get('territoryId'),
        teamId: sp.get('teamId'),
        department: sp.get('department'),
        ticketType: sp.get('ticketType'),
        priority: sp.get('priority'),
        customerId: sp.get('customerId'),
        contractId: sp.get('contractId'),
        entitlementType: sp.get('entitlementType'),
      });

      return NextResponse.json({
        ok: true,
        dashboard: loaded.payload,
        ...(includeSheets ? { sheets: loaded.sheetsByReport } : {}),
      });
    } catch (err) {
      console.error('GET /api/service-tickets/analytics/executive error:', err);
      return NextResponse.json(
        { error: 'Failed to load FSM executive analytics' },
        { status: 500 }
      );
    }
  });
}
