export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/finance/peppol/transmissions
 *
 * Lists UAE Peppol PINT-AE transmissions (Invoices 380, Credit Notes 381, Debit Notes 383),
 * FTA TDDS clearance status summaries, and the ready-to-dispatch queue for the active tenant.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { listPeppolTransmissionsWithQueue } from '@/lib/finance/peppol-db';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  try {
    const sp = req.nextUrl.searchParams;
    const documentType = sp.get('documentType');
    const ftaStatus = sp.get('ftaStatus');
    const search = sp.get('search');
    const limit = parseInt(sp.get('limit') ?? '50', 10) || 50;

    const result = await withTenantRls(prisma, tenantId, async (tx) =>
      listPeppolTransmissionsWithQueue(tx, tenantId, {
        documentType,
        ftaStatus,
        search,
        limit,
      }),
    );

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error('[GET /api/finance/peppol/transmissions]', err);
    return NextResponse.json({ ok: false, error: 'Failed to load Peppol transmissions' }, { status: 500 });
  }
}
