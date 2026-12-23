export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { cardsOf, parseJobCard, parseTasks } from '@/lib/maintenance/job-cards';

import { requireAuthorizedTenant } from '@/lib/tenant-context';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const notFound = () => NextResponse.json({ error: 'Job card not found' }, { status: 404 });

// PUT /api/maintenance/[id]/job-cards/[cardId]
// Updates a job card ([id] is the maintenance request id). Only the fields sent change.
// Body: { title?, description?, technicianId?, technicianName?, status?, estimatedHours?, actualHours?,
//         tasksToAdd?: string[], tasksToToggle?: { id: string; completed: boolean }[] }
export async function PUT(
    request: NextRequest,
    props: { params: Promise<{ id: string; cardId: string }> },
) {
    const { id, cardId } = await props.params;

    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId, userId } = authz;
    if (!UUID.test(cardId)) return notFound();

    const body = await request.json().catch(() => null);
    const fields = parseJobCard(body, true);
    if (!fields.ok) return NextResponse.json({ error: fields.error }, { status: 400 });
    const add = parseTasks(body.tasksToAdd);
    if (!add.ok) return NextResponse.json({ error: add.error }, { status: 400 });
    const toggles: unknown = body.tasksToToggle ?? [];
    if (!Array.isArray(toggles) || toggles.length > 100
        || toggles.some((t) => !t || typeof t.id !== 'string' || !UUID.test(t.id) || typeof t.completed !== 'boolean')) {
        return NextResponse.json({ error: 'Tasks to update need an id and completed true or false' }, { status: 400 });
    }

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            // Job cards and tasks have no tenant column (and no row-level
            // security): the card must be this request's, in this tenant.
            const own = await tx.jobCard.findFirst({ where: { id: cardId, ...cardsOf(tenantId, id) }, select: { id: true } });
            if (!own) return notFound();

            for (const t of toggles as { id: string; completed: boolean }[]) {
                await tx.jobTask.updateMany({
                    where: { id: t.id, jobCardId: cardId },
                    data: {
                        completed:   t.completed,
                        completedAt: t.completed ? new Date() : null,
                        completedBy: t.completed ? (userId ?? null) : null,
                    },
                });
            }
            if (add.data.length > 0) {
                await tx.jobTask.createMany({ data: add.data.map((description) => ({ jobCardId: cardId, description })) });
            }

            const card = await tx.jobCard.update({
                where: { id: cardId },
                data: fields.data,
                include: { tasks: { orderBy: { createdAt: 'asc' } } },
            });
            return NextResponse.json(JSON.parse(JSON.stringify(card)));
        });
    } catch (e) {
        console.error('Failed to update job card:', e);
        return NextResponse.json({ error: 'Could not save the job card' }, { status: 500 });
    }
}


// DELETE /api/maintenance/[id]/job-cards/[cardId]
export async function DELETE(
    request: NextRequest,
    props: { params: Promise<{ id: string; cardId: string }> },
) {
    const { id, cardId } = await props.params;

    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;
    if (!UUID.test(cardId)) return notFound();

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            const { count } = await tx.jobCard.deleteMany({ where: { id: cardId, ...cardsOf(tenantId, id) } });
            return count === 0 ? notFound() : NextResponse.json({ success: true });
        });
    } catch (e) {
        console.error('Failed to delete job card:', e);
        return NextResponse.json({ error: 'Could not delete the job card' }, { status: 500 });
    }
}
