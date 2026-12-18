export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/service-tickets/service-reports/[id]/pdf
 * Renders and streams a branded server-side binary PDF for a signed Field Service Report (FSR),
 * embedding work performed, checklist verification runs, photos, and dual e-signatures.
 *
 * Query:
 *   ?download=1  -> Content-Disposition: attachment
 *   ?lang=en|ar  -> English (default) or Arabic layout
 */

import { createElement } from 'react';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { renderPdf } from '@/lib/pdf/render';
import { FieldServiceReportPdf } from '@/lib/pdf/templates/field-service-report';
import type { Lang } from '@/lib/pdf/theme';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import { getServiceReportPdfBundle } from '@/lib/service-tickets/dispatch-db';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId, userId } = authz;
  const { id } = await params;
  const lang: Lang = req.nextUrl.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
  const download = req.nextUrl.searchParams.get('download') === '1';

  let bundle;
  try {
    bundle = await withTenantRls(prisma, tenantId, (tx) =>
      getServiceReportPdfBundle(tx, tenantId, id)
    );
  } catch (err) {
    if (err instanceof WorkforceError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'fsm.fsr.pdf.load', tags: { tenantId, reportId: id } });
    return NextResponse.json({ ok: false, error: 'Failed to load Field Service Report.' }, { status: 500 });
  }

  try {
    const buffer = await renderPdf(createElement(FieldServiceReportPdf, { data: bundle.pdfData, lang }));
    const safeFilename = `${bundle.report.reportNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;

    void logAudit({
      tenantId,
      userId: userId ?? undefined,
      userRole: req.headers.get('x-user-role') || undefined,
      entityType: 'FsmServiceReport',
      entityId: bundle.report.id,
      entityName: bundle.report.reportNumber,
      action: 'EXPORT',
      details: `Exported FSR PDF (${lang.toUpperCase()}) for ${bundle.report.reportNumber}`,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safeFilename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    captureException(err, { context: 'fsm.fsr.pdf.render', tags: { tenantId, reportId: id } });
    console.error('[fsm fsr pdf] render failed:', err);
    return NextResponse.json({ ok: false, error: 'Failed to render FSR PDF.' }, { status: 500 });
  }
}
