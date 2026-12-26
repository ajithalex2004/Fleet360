export const dynamic = 'force-dynamic';

/**
 * POST /api/incidents/:id/sos-ack { pressedAt }
 *
 * Acknowledges an SOS for the whole company, as of the press the caller was
 * shown. 409 when the driver has pressed again since.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { acknowledgeSos } from '@/lib/incidents/sos-feed';

/** The person's name for the timeline. The acknowledgement goes ahead without it. */
async function personName(userId: string | null): Promise<string> {
  if (!userId) return 'Dispatcher';
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, username: true } }).catch(() => null);
  return [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || u?.username || userId;
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const body = (await req.json().catch(() => null)) as { pressedAt?: unknown } | null;
  const pressedAt = body?.pressedAt;
  if (typeof pressedAt !== 'number' || !Number.isFinite(pressedAt)) {
    return NextResponse.json({ error: 'pressedAt is required' }, { status: 400 });
  }
  const by = await personName(req.headers.get('x-user-id'));
  try {
    const result = await withTenantRls(prisma, tenantId, (tx) => acknowledgeSos(tx, { tenantId, incidentId: id, by, seenPressedAt: pressedAt }));
    if (result === 'not-found') return NextResponse.json({ error: 'SOS incident not found' }, { status: 404 });
    if (result === 'pressed-again') return NextResponse.json({ error: 'The driver has pressed SOS again' }, { status: 409 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[incidents sos-ack POST]', err);
    return NextResponse.json({ error: 'Failed to acknowledge the SOS' }, { status: 500 });
  }
}
