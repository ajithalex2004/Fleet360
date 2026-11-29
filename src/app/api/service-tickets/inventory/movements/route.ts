export const dynamic = 'force-dynamic';

/**
 * GET /api/service-tickets/inventory/movements — immutable stock movement audit ledger
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { listStockMovements } from '@/lib/service-tickets/inventory-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  const warehouseId = req.nextUrl.searchParams.get('warehouseId') || undefined;
  const partId = req.nextUrl.searchParams.get('partId') || undefined;
  const movementType = req.nextUrl.searchParams.get('movementType') || undefined;
  const limitParam = req.nextUrl.searchParams.get('limit');
  const limit = limitParam ? Number(limitParam) : undefined;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const movements = await listStockMovements(tx, tenantId, {
        warehouseId,
        partId,
        movementType,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return NextResponse.json({ ok: true, movements });
    } catch (err) {
      captureException(err, { context: 'fsm.inventory.movements.list', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to load stock movements.' }, { status: 500 });
    }
  });
}
