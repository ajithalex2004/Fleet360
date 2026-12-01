export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/service-tickets/service-reports/[id]/email
 * Generates the signed Field Service Report binary PDF and emails it as an
 * attachment to one or more customer/stakeholder email addresses, recording
 * delivery recipients on `fsm_service_reports.emailed_to`.
 */

import { createElement } from 'react';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { renderPdf } from '@/lib/pdf/render';
import { FieldServiceReportPdf } from '@/lib/pdf/templates/field-service-report';
import type { Lang } from '@/lib/pdf/theme';
import { sendEmail } from '@/lib/email';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import {
  getServiceReportPdfBundle,
  recordServiceReportEmailed,
} from '@/lib/service-tickets/dispatch-db';
import {
  buildFsrEmailContent,
  parseRecipientEmails,
} from '@/lib/service-tickets/fsr-helpers';

async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId, userId } = authz;
  const { id } = await params;
  const platformRole = req.headers.get('x-user-role') || '';

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const lang: Lang = body.lang === 'ar' ? 'ar' : 'en';
  const customMessage =
    typeof body.message === 'string' && body.message.trim()
      ? body.message.trim().slice(0, 1000)
      : null;

  let bundle;
  try {
    bundle = await withTenantRls(prisma, tenantId, (tx) =>
      getServiceReportPdfBundle(tx, tenantId, id)
    );
  } catch (err) {
    if (err instanceof WorkforceError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'fsm.fsr.email.load', tags: { tenantId, reportId: id } });
    return NextResponse.json({ ok: false, error: 'Failed to load Field Service Report.' }, { status: 500 });
  }

  const parsed = parseRecipientEmails(
    body.recipients ?? body.to ?? (bundle.customerEmail ? [bundle.customerEmail] : [])
  );
  if (parsed.valid.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error:
          parsed.invalid.length > 0
            ? `Invalid email address(es): ${parsed.invalid.join(', ')}`
            : 'Provide at least one valid recipient email address.',
      },
      { status: 400 }
    );
  }

  // Render PDF binary & send email outside the DB transaction so no DB connection is held
  let pdfBuffer: Buffer;
  try {
    pdfBuffer = await renderPdf(createElement(FieldServiceReportPdf, { data: bundle.pdfData, lang }));
  } catch (err) {
    captureException(err, { context: 'fsm.fsr.email.pdf', tags: { tenantId, reportId: id } });
    return NextResponse.json({ ok: false, error: 'Failed to generate FSR PDF attachment.' }, { status: 500 });
  }

  const ticketCode = bundle.pdfData.ticket.readableId || bundle.pdfData.ticket.id.slice(0, 8);
  const emailContent = buildFsrEmailContent({
    companyName: bundle.pdfData.vendor.name,
    reportNumber: bundle.report.reportNumber,
    ticketCode,
    ticketTitle: bundle.pdfData.ticket.title,
    customerName: bundle.pdfData.ticket.customerName,
    siteName: bundle.pdfData.ticket.siteName,
    workPerformed: bundle.report.workPerformed,
    customerSignerName: bundle.report.customerSignerName,
    signedAt: bundle.report.signedAt,
    customMessage,
  });

  const safeFilename = `${bundle.report.reportNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
  const delivery = await sendEmail({
    to: parsed.valid,
    subject:
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim().slice(0, 200)
        : emailContent.subject,
    text: emailContent.text,
    html: emailContent.html,
    attachments: [
      {
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
  });

  let emailedTo = bundle.report.emailedTo ?? [];
  if (delivery.sent) {
    emailedTo = await withTenantRls(prisma, tenantId, (tx) =>
      recordServiceReportEmailed(tx, tenantId, id, parsed.valid, userId ?? 'staff')
    );
  }

  void logAudit({
    tenantId,
    userId: userId ?? undefined,
    userRole: platformRole || undefined,
    entityType: 'FsmServiceReport',
    entityId: bundle.report.id,
    entityName: bundle.report.reportNumber,
    action: 'EMAIL',
    details: delivery.sent
      ? `Emailed FSR PDF ${bundle.report.reportNumber} to ${parsed.valid.join(', ')} via ${delivery.transport ?? 'email'}`
      : `Attempted to email FSR PDF ${bundle.report.reportNumber} (${delivery.reason ?? 'transport unavailable'})`,
  });

  return NextResponse.json({
    ok: true,
    sent: delivery.sent,
    transport: delivery.transport ?? null,
    reason: delivery.reason ?? null,
    error: delivery.error ?? null,
    recipients: parsed.valid,
    invalidRecipients: parsed.invalid,
    emailedTo,
  });
}

export const POST = withAuditedAction(handlePOST);
