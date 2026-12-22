export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET  /api/incidents/[id]/attachments   the incident's attachments
 * POST /api/incidents/[id]/attachments   multipart: file (1-6), description?
 *
 * Photos, PDFs, Office documents and text, up to 10 MB each, checked by
 * content (src/lib/incidents/attachments.ts). The incident must be in the
 * caller's tenant before anything is stored. Needs migration
 * 20261227090000_incident_attachments_settings; GET reports
 * available:false until then.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { addIncidentNote } from '@/lib/incidents/dispatch-db';
import {
  ATTACHMENTS_UNAVAILABLE, attachmentFilesFrom, attachmentsAvailable, checkFiles, incidentExists,
  listAttachments, recordAttachments, storeFiles,
} from '@/lib/incidents/attachments';

type Props = { params: Promise<{ id: string }> };

const actor = (req: NextRequest) => req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || null;

export async function GET(req: NextRequest, props: Props) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await attachmentsAvailable(tx))) return NextResponse.json({ available: false, error: ATTACHMENTS_UNAVAILABLE, attachments: [] });
      if (!(await incidentExists(tx, tenantId, id))) return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      return NextResponse.json({ available: true, attachments: await listAttachments(tx, tenantId, id) });
    } catch (err) {
      console.error('[incident attachments GET]', err);
      return NextResponse.json({ error: 'Failed to load attachments' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest, props: Props) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const by = actor(req);

  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: 'Expected multipart form data' }, { status: 400 }); }
  const description = typeof form.get('description') === 'string' ? String(form.get('description')) : null;

  try {
    // 1. The incident is ours and attachments are set up, before reading any bytes into storage.
    const gate = await withTenantRls(prisma, tenantId, async (tx) => {
      if (!(await attachmentsAvailable(tx))) return { status: 503, error: ATTACHMENTS_UNAVAILABLE };
      if (!(await incidentExists(tx, tenantId, id))) return { status: 404, error: 'Incident not found' };
      return null;
    });
    if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status });

    // 2. Every file passes the checks, or none is stored.
    const checked = await checkFiles(attachmentFilesFrom(form));
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });

    // 3. Upload with no transaction open, then record the rows (and a note on the incident).
    const uploads = await storeFiles(tenantId, id, checked.files);
    const attachments = await withTenantRls(prisma, tenantId, async (tx) => {
      const saved = await recordAttachments(tx, { tenantId, incidentId: id, uploads, description, uploadedBy: by });
      await addIncidentNote(tx, { tenantId, incidentId: id, type: 'ATTACHMENT', content: `Attached ${saved.map((a) => a.fileName).join(', ')}`, author: by ?? 'Operator' });
      return saved;
    });
    return NextResponse.json({ success: true, attachments }, { status: 201 });
  } catch (err) {
    console.error('[incident attachments POST]', err);
    return NextResponse.json({ error: 'Failed to store the attachments' }, { status: 500 });
  }
}
