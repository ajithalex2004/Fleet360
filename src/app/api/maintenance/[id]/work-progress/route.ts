export const dynamic = 'force-dynamic';

import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { applyProgress, PROGRESS_SELECT, readProgress } from '@/lib/maintenance/work-progress';

import { requireAuthorizedTenant } from '@/lib/tenant-context';

const notFound = () => NextResponse.json({ error: 'Work order not found' }, { status: 404 });

// GET /api/maintenance/[id]/work-progress
// Work log, parts used, checklist, actual costs and assigned technicians of
// a maintenance request ([id]).
export async function GET(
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
            const row = await tx.maintenanceRequest.findFirst({
                where: { id, tenantId, deletedAt: null }, select: PROGRESS_SELECT,
            });
            return row ? NextResponse.json(readProgress(row)) : notFound();
        });
    } catch (e) {
        console.error('Failed to fetch work order progress:', e);
        return NextResponse.json({ error: 'Could not load the work order progress' }, { status: 500 });
    }
}


// PATCH /api/maintenance/[id]/work-progress
// Saves one change and returns everything as stored.
// Body: any of
//   workLogEntry: { id?, technicianId, technicianName, activity, hoursSpent, notes? }  (no id: a new entry)
//   part: { id?, partName, partNumber?, quantityUsed, unitCost, source }               (no id: a new part)
//   checklistItem: { id, completed }
//   actualCosts: { parts, labor, other }
//   assignedTechnicians: Technician[]
export async function PATCH(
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

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            // Locked until commit: each list is one text column, so two
            // changes at once would otherwise overwrite each other.
            await tx.$queryRaw`SELECT id FROM maintenance_requests WHERE id::text = ${id} AND tenant_id::text = ${tenantId} FOR UPDATE`;
            const row = await tx.maintenanceRequest.findFirst({
                where: { id, tenantId, deletedAt: null }, select: PROGRESS_SELECT,
            });
            if (!row) return notFound();

            const user = userId
                ? await tx.user.findFirst({ where: { id: userId }, select: { firstName: true, lastName: true, username: true } })
                : null;
            const actor = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.username || 'Unknown user';

            const change = applyProgress(row, body, { actor, now: new Date(), newId: randomUUID });
            if (!change.ok) return NextResponse.json({ error: change.error }, { status: change.status });

            const saved = await tx.maintenanceRequest.update({ where: { id }, data: change.data, select: PROGRESS_SELECT });
            return NextResponse.json(readProgress(saved));
        });
    } catch (e) {
        console.error('Failed to save work order progress:', e);
        return NextResponse.json({ error: 'Could not save the change' }, { status: 500 });
    }
}
