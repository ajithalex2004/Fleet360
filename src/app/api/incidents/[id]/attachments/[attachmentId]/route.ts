export const dynamic = 'force-dynamic';

/**
 * DELETE /api/incidents/[id]/attachments/[attachmentId]
 *
 * Removes an attachment from the incident (sets deleted_at). From then on
 * the file is no longer served: src/lib/storage/file-access.ts only serves
 * incident files whose row is not removed.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { addIncidentNote } from '@/lib/incidents/dispatch-db';
import { ATTACHMENTS_UNAVAILABLE, attachmentsAvailable, removeAttachment } from '@/lib/incidents/attachments';

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string; attachmentId: string }> }) {
  const { id, attachmentId } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const by = req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || null;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await attachmentsAvailable(tx))) return NextResponse.json({ error: ATTACHMENTS_UNAVAILABLE }, { status: 503 });
      const removed = await removeAttachment(tx, { tenantId, incidentId: id, attachmentId, by });
      if (removed === null) return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
      await addIncidentNote(tx, { tenantId, incidentId: id, type: 'ATTACHMENT', content: `Removed attachment ${removed}`, author: by ?? 'Operator' });
      return NextResponse.json({ success: true });
    } catch (err) {
      console.error('[incident attachment DELETE]', err);
      return NextResponse.json({ error: 'Failed to remove the attachment' }, { status: 500 });
    }
  });
}
