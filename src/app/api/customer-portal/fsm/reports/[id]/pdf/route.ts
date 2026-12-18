export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/customer-portal/fsm/reports/[id]/pdf
 *
 * Customer-portal-authenticated signed Field Service Report (FSR) PDF download.
 * Enforces strict tenant RLS AND customer ownership (`service_tickets.customer_id = ctx.customerId`)
 * so clients can download only their own company's signed FSR PDFs — cross-customer IDs return 404.
 *
 * Query:
 *   ?download=1  -> Content-Disposition: attachment (default: inline)
 *   ?lang=en|ar  -> English (default) or Arabic PDF layout
 */

import { createElement } from 'react';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireCustomerPortal } from '@/lib/customer-portal/session';
import { getServiceReportPdfBundle } from '@/lib/service-tickets/dispatch-db';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import { renderPdf } from '@/lib/pdf/render';
import { FieldServiceReportPdf } from '@/lib/pdf/templates/field-service-report';
import type { Lang } from '@/lib/pdf/theme';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await requireCustomerPortal(req, { portal: 'FSM' });
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ ok: false, error: 'Field Service Report not found' }, { status: 404 });
  }

  const lang: Lang = req.nextUrl.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
  const download = req.nextUrl.searchParams.get('download') === '1';

  let bundle;
  try {
    bundle = await withTenantRls(prisma, ctx.tenantId, async (tx) => {
      // Strict ownership verification: report must belong to a non-deleted ticket of ctx.customerId
      const [owned] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT r.id::text
           FROM fsm_service_reports r
           JOIN service_tickets st
             ON st.id = r.ticket_id
            AND st.tenant_id = r.tenant_id
          WHERE r.id = $1::uuid
            AND r.tenant_id = $2
            AND st.deleted_at IS NULL
            AND (to_jsonb(st) ->> 'customer_id') = $3
          LIMIT 1`,
        id,
        ctx.tenantId,
        ctx.customerId,
      );
      if (!owned) return null;
      return getServiceReportPdfBundle(tx, ctx.tenantId, id);
    });
  } catch (err) {
    if (err instanceof WorkforceError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, {
      context: 'customer-portal.fsm.fsr.pdf.load',
      tags: { tenantId: ctx.tenantId, customerId: ctx.customerId, reportId: id },
    });
    return NextResponse.json({ ok: false, error: 'Failed to load Field Service Report.' }, { status: 500 });
  }

  if (!bundle) {
    return NextResponse.json({ ok: false, error: 'Field Service Report not found' }, { status: 404 });
  }

  try {
    const buffer = await renderPdf(createElement(FieldServiceReportPdf, { data: bundle.pdfData, lang }));
    const safeFilename = `${bundle.report.reportNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;

    void logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.user.id,
      userRole: 'CUSTOMER_PORTAL',
      entityType: 'FsmServiceReport',
      entityId: bundle.report.id,
      entityName: bundle.report.reportNumber,
      action: 'EXPORT',
      details: `Customer Portal (${ctx.user.email}) downloaded FSR PDF (${lang.toUpperCase()}) for ${bundle.report.reportNumber}`,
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
    captureException(err, {
      context: 'customer-portal.fsm.fsr.pdf.render',
      tags: { tenantId: ctx.tenantId, customerId: ctx.customerId, reportId: id },
    });
    return NextResponse.json({ ok: false, error: 'Failed to render Field Service Report PDF.' }, { status: 500 });
  }
}
