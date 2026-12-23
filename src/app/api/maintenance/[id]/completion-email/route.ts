export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { logAudit } from '@/lib/audit';
import { sendTemplatedEmail } from '@/lib/email-templates';
import { toWorkOrderStatus } from '@/lib/maintenance/work-order-status';
import { sessionUser } from '@/lib/session-user';
import { WorkOrderStatus } from '@/types/maintenance';

import { requireAuthorizedTenant } from '@/lib/tenant-context';

const EMAIL_RE = /^[^\s@,;"'<>]+@[^\s@,;"'<>]+\.[^\s@,;"'<>]+$/;

// POST /api/maintenance/[id]/completion-email
// Emails the customer that the work on their vehicle is done, with the
// company's "Maintenance completed" template (Admin > Email templates).
// Answers with an error whenever the email was not handed to the mail service.
// Body: { to, notes? }
export async function POST(
    request: NextRequest,
    props: { params: Promise<{ id: string }> },
) {
    const { id } = await props.params;

    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId, userId } = authz;

    const body = await request.json().catch(() => null);
    const to = typeof body?.to === 'string' ? body.to.trim() : '';
    if (to.length > 254 || !EMAIL_RE.test(to)) {
        return NextResponse.json({ error: 'Enter one valid email address for the customer' }, { status: 400 });
    }
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';

    try {
        const mr = await withTenantRls(prisma, tenantId, (tx) => tx.maintenanceRequest.findFirst({
            where: { id, tenantId, deletedAt: null },
            select: {
                status: true, workOrderNo: true, completionDate: true, actualCost: true,
                Vehicle: { select: { make: true, model: true, licensePlate: true } },
            },
        }));
        if (!mr) return NextResponse.json({ error: 'Work order not found' }, { status: 404 });
        const shown = toWorkOrderStatus(mr.status);
        if (shown !== WorkOrderStatus.COMPLETED && shown !== WorkOrderStatus.SUBMIT_INVOICE) {
            return NextResponse.json({ error: 'The work order is not completed yet' }, { status: 409 });
        }

        const sender = await sessionUser(request.headers);
        const reference = mr.workOrderNo || id.slice(0, 8).toUpperCase();
        // Sent outside the transaction: a slow mail service must not hold it open.
        const result = await sendTemplatedEmail({
            tenantId, key: 'maintenance.work_completed', to,
            values: (locale) => ({
                workOrderNo: reference,
                vehicle: [mr.Vehicle?.make, mr.Vehicle?.model].filter(Boolean).join(' '),
                licensePlate: mr.Vehicle?.licensePlate ?? '',
                completedOn: (mr.completionDate ?? new Date()).toLocaleDateString(locale === 'ar' ? 'ar-AE' : 'en-GB', {
                    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai',
                }),
                completionNotes: notes,
                totalCost: `AED ${Number(mr.actualCost ?? 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            }),
            ...(sender?.email ? { replyTo: sender.email } : {}),
        });

        if (!result.sent) {
            const off = result.reason === 'quarantined_in_staging';
            const missing = result.reason?.endsWith('not_configured');
            return NextResponse.json({
                error: off ? 'Outgoing email is switched off on this system, so the customer was not emailed'
                    : missing ? 'Email is not set up on this system, so the customer was not emailed'
                        : 'The email could not be sent to the customer',
            }, { status: off || missing ? 503 : 502 });
        }

        await logAudit({
            tenantId, userId: userId ?? undefined, entityType: 'MaintenanceRequest', entityId: id, entityName: reference,
            action: 'UPDATE', details: `Completion email sent to ${to}`,
        });
        return NextResponse.json({ sent: true });
    } catch (e) {
        console.error('Failed to send the completion email:', e);
        return NextResponse.json({ error: 'The email could not be sent to the customer' }, { status: 500 });
    }
}
