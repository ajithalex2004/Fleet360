export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/finance/peppol/transmissions/[id]/sync
 *
 * Polls the tenant's configured UAE MoF Accredited Service Provider (ASP) for the
 * latest Peppol 5-Corner / FTA TDDS clearance status and updates the transmission
 * audit history strictly inside tenant RLS.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { pollAspTransmissionStatus } from '@/lib/finance/peppol-asp-connector';
import {
  applyTransmissionStatusUpdate,
  loadActiveAspConnector,
  type PeppolTransmissionRow,
} from '@/lib/finance/peppol-db';

async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const { id } = await params;

  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid transmission ID' }, { status: 400 });
  }

  try {
    // Phase 1: Load transmission & active ASP runtime config under RLS (no network I/O)
    const phase1 = await withTenantRls(prisma, tenantId, async (tx) => {
      const rows = await tx.$queryRawUnsafe<PeppolTransmissionRow[]>(
        `SELECT * FROM public.peppol_transmissions WHERE id = $1::uuid AND tenant_id = $2 LIMIT 1`,
        id,
        tenantId,
      );
      if (!rows[0]) return null;
      const connector = await loadActiveAspConnector(tx, tenantId);
      return { row: rows[0], connector: connector.runtime };
    });

    if (!phase1) {
      return NextResponse.json({ ok: false, error: 'Transmission record not found' }, { status: 404 });
    }

    // Phase 2: Poll external ASP OUTSIDE withTenantRls
    const poll = await pollAspTransmissionStatus(phase1.connector, {
      submissionId: phase1.row.submission_id,
      aspDocumentId: phase1.row.asp_document_id,
      ftaClearanceId: phase1.row.fta_clearance_id,
      peppolStatus: phase1.row.peppol_status,
      ftaStatus: phase1.row.fta_status,
      documentTypeCode: phase1.row.document_type_code,
      xmlSha256: phase1.row.xml_sha256,
    });

    // Phase 3: Persist updated status & timeline inside RLS
    const updated = await withTenantRls(prisma, tenantId, async (tx) =>
      applyTransmissionStatusUpdate(tx, tenantId, phase1.row, {
        peppolStatus: poll.peppolStatus,
        ftaStatus: poll.ftaStatus,
        ftaClearanceId: poll.ftaClearanceId,
        ftaClearedAt: poll.ftaClearedAt,
        note: poll.note,
        errorDetails: poll.errorDetails,
        actor: userId || 'system',
      }),
    );

    return NextResponse.json({
      ok: poll.ok,
      transmission: updated,
      poll,
    });
  } catch (err) {
    console.error('[POST /api/finance/peppol/transmissions/[id]/sync]', err);
    return NextResponse.json({ ok: false, error: 'Failed to sync FTA status from ASP' }, { status: 500 });
  }
}

export const POST = withAuditedAction(handlePOST);
