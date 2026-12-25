export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { loadPmSchedule } from '@/lib/pm/load-schedule';
import { pmRequestBody } from '@/lib/pm/schedule';
import { PMItemStatus } from '@/types/maintenance';
import { publishPMScheduleTriggered } from '@/lib/maintenance/publish-event';
import { requireAuthorizedTenant } from '@/lib/tenant-context';

/**
 * POST /api/maintenance/pm-plans/[id]/generate-requests
 *
 * Creates a maintenance request for each vehicle that is due or overdue
 * under this plan and has none open. The plan repeats: once a request is
 * completed, the next service is counted from it. (A vehicle used to be
 * skipped for good after its first generated request.)
 */
export async function POST(
    request: NextRequest,
    props: { params: Promise<{ id: string }> },
) {
    const { id } = await props.params;

    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            // Locked until commit, so two clicks cannot both create a request.
            await tx.$queryRaw`SELECT id FROM maintenance_plans WHERE id::text = ${id} AND tenant_id::text = ${tenantId} FOR UPDATE`;
            const plan = await tx.maintenancePlan.findFirst({ where: { id, tenantId, deletedAt: null } });
            if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
            if (!plan.isActive) return NextResponse.json({ error: 'This plan is switched off' }, { status: 409 });

            const snoozed = new Set((await tx.pMScheduleItem.findMany({
                where: { tenantId, planId: id, status: PMItemStatus.SNOOZED }, select: { vehicleId: true },
            })).map(i => i.vehicleId));
            const { entries } = await loadPmSchedule(tx, tenantId, id);
            const due = entries.filter(e =>
                (e.status === PMItemStatus.DUE || e.status === PMItemStatus.OVERDUE) && !e.openRequestId && !snoozed.has(e.vehicleId));

            const requestIds: string[] = [];
            for (const entry of due) {
                const { odometer, ...body } = pmRequestBody(entry);
                const created = await tx.maintenanceRequest.create({
                    data: { ...body, tenantId, requestDate: new Date(), odometer: odometer == null ? null : BigInt(Math.round(odometer)) },
                });
                await tx.pMScheduleItem.updateMany({
                    where: { tenantId, planId: id, vehicleId: entry.vehicleId },
                    data: { generatedRequestId: created.id },
                });
                requestIds.push(created.id);
            }

            if (requestIds.length > 0) {
                await publishPMScheduleTriggered(id, tenantId, {
                    planId:      id,
                    planName:    plan.name,
                    tenantId,
                    vehicleIds:  due.map(e => e.vehicleId),
                    requestIds,
                    triggeredAt: new Date().toISOString(),
                });
            }

            return NextResponse.json({ created: requestIds.length, skipped: entries.length - due.length, requestIds });
        });
    } catch (e) {
        console.error('Failed to generate maintenance requests:', e);
        return NextResponse.json({ error: 'Could not generate the maintenance requests' }, { status: 500 });
    }
}
