export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { cardsOf, findRequest, parseJobCard, parseTasks } from '@/lib/maintenance/job-cards';

import { requireAuthorizedTenant } from '@/lib/tenant-context';

// [id] is the maintenance request id. Not under /work-orders: there the
// authorization policy asks for maintenance:edit:work_orders, which is not in
// the permission catalogue, so no role could change a card. Here a change
// needs a maintenance edit permission, like the request itself.

// GET /api/maintenance/[id]/job-cards
// Returns all job cards (with tasks) of the request.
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
            // job_cards has no tenant column: it is scoped through its request.
            const cards = await tx.jobCard.findMany({
                where:   cardsOf(tenantId, id),
                include: { tasks: { orderBy: { createdAt: 'asc' } } },
                orderBy: { createdAt: 'asc' },
            });
            return NextResponse.json(JSON.parse(JSON.stringify(cards)));
        });
    } catch (e) {
        console.error('Failed to fetch job cards:', e);
        return NextResponse.json({ error: 'Could not load the job cards' }, { status: 500 });
    }
}


// POST /api/maintenance/[id]/job-cards
// Creates a new job card (optionally with initial tasks).
// Body: { title, description?, technicianId?, technicianName?, status?, estimatedHours?, tasks?: string[] }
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

    const body = await request.json().catch(() => null);
    const card = parseJobCard(body, false);
    if (!card.ok) return NextResponse.json({ error: card.error }, { status: 400 });
    const tasks = parseTasks(body.tasks);
    if (!tasks.ok) return NextResponse.json({ error: tasks.error }, { status: 400 });

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            // The request must be the caller's own before a card goes on it.
            const mr = await findRequest(tx, tenantId, id);
            if (!mr) return NextResponse.json({ error: 'Work order not found' }, { status: 404 });

            const created = await tx.jobCard.create({
                data: {
                    ...card.data,
                    title: card.data.title!,
                    requestId: mr.id,
                    tasks: { create: tasks.data.map((description) => ({ description })) },
                },
                include: { tasks: { orderBy: { createdAt: 'asc' } } },
            });
            return NextResponse.json(JSON.parse(JSON.stringify(created)), { status: 201 });
        });
    } catch (e) {
        console.error('Failed to create job card:', e);
        return NextResponse.json({ error: 'Could not save the job card' }, { status: 500 });
    }
}
