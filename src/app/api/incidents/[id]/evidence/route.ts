export const dynamic = 'force-dynamic';

/**
 * Incident Evidence Vault API (P1 Operational Parity)
 * ---------------------------------------------------
 * Manages photo, dashcam, video, audio, police report, and PDF attachments
 * in `public.incident_evidence` with strict tenant isolation and audit logging.
 *
 * GET    /api/incidents/[id]/evidence
 * POST   /api/incidents/[id]/evidence
 * DELETE /api/incidents/[id]/evidence?evidenceId=...
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import { notifyIncidentLiveChanged } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

const VALID_EVIDENCE_TYPES = [
  'PHOTO',
  'VIDEO',
  'DASHCAM',
  'AUDIO',
  'POLICE_REPORT',
  'WITNESS_STATEMENT',
  'DOCUMENT',
] as const;

const MAX_DATA_URL_CHARS = 14 * 1024 * 1024; // ~10 MB binary after base64 overhead

interface EvidenceRow {
  id: string;
  incident_id: string;
  evidence_type: string;
  file_name: string;
  file_url: string | null;
  file_data: string | null;
  mime_type: string | null;
  file_size: bigint | number | null;
  caption: string | null;
  captured_at: Date | string | null;
  uploaded_by: string | null;
  created_at: Date | string;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [inc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        incidentId,
        tenantId,
      );
      if (!inc) {
        return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      }

      const rows =
        (await bestEffortInTx(tx, 'incidents.evidence.list', () =>
          tx.$queryRawUnsafe<EvidenceRow[]>(
            `SELECT id::text, incident_id, evidence_type, file_name, file_url, file_data,
                    mime_type, file_size, caption, captured_at, uploaded_by, created_at
               FROM incident_evidence
              WHERE incident_id = $1 AND tenant_id = $2
              ORDER BY created_at DESC`,
            incidentId,
            tenantId,
          ),
        )) ?? [];

      return NextResponse.json({
        evidence: rows.map((r) => ({
          id: r.id,
          incidentId: r.incident_id,
          evidenceType: r.evidence_type,
          fileName: r.file_name,
          fileUrl: r.file_url,
          fileData: r.file_data,
          mimeType: r.mime_type,
          fileSize: r.file_size != null ? Number(r.file_size) : null,
          caption: r.caption,
          capturedAt: r.captured_at instanceof Date ? r.captured_at.toISOString() : r.captured_at,
          uploadedBy: r.uploaded_by,
          createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        })),
      });
    } catch (err) {
      console.error('[incidents/:id/evidence GET]', err);
      return NextResponse.json({ error: 'Failed to load incident evidence' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [inc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        incidentId,
        tenantId,
      );
      if (!inc) {
        return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      }

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        evidenceType = 'PHOTO',
        fileName,
        fileUrl,
        fileData,
        mimeType,
        fileSize,
        caption,
        capturedAt,
        uploadedBy,
      } = body as {
        evidenceType?: string;
        fileName?: string;
        fileUrl?: string | null;
        fileData?: string | null;
        mimeType?: string | null;
        fileSize?: number | null;
        caption?: string | null;
        capturedAt?: string | null;
        uploadedBy?: string | null;
      };

      const normType = String(evidenceType || 'PHOTO').toUpperCase();
      if (!(VALID_EVIDENCE_TYPES as readonly string[]).includes(normType)) {
        return NextResponse.json(
          { error: `evidenceType must be one of: ${VALID_EVIDENCE_TYPES.join(', ')}` },
          { status: 400 },
        );
      }
      if (!fileName || !fileName.trim()) {
        return NextResponse.json({ error: 'fileName is required' }, { status: 400 });
      }
      if (!fileData && !fileUrl) {
        return NextResponse.json({ error: 'Either fileData or fileUrl is required' }, { status: 400 });
      }
      if (fileData && fileData.length > MAX_DATA_URL_CHARS) {
        return NextResponse.json({ error: 'Attachment exceeds maximum allowed size (10 MB)' }, { status: 413 });
      }

      const parsedCapturedAt = capturedAt ? new Date(capturedAt) : null;
      const actor = uploadedBy?.trim() || req.headers.get('x-user-id') || 'Operations Officer';

      const [inserted] = await tx.$queryRawUnsafe<Array<{ id: string; created_at: Date }>>(
        `INSERT INTO incident_evidence (
           tenant_id, incident_id, evidence_type, file_name, file_url, file_data,
           mime_type, file_size, caption, captured_at, uploaded_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10::timestamptz, $11
         )
         RETURNING id::text, created_at`,
        tenantId,
        incidentId,
        normType,
        fileName.trim(),
        fileUrl?.trim() || null,
        fileData || null,
        mimeType?.trim() || null,
        typeof fileSize === 'number' && Number.isFinite(fileSize) ? Math.max(0, Math.round(fileSize)) : null,
        caption?.trim() || null,
        parsedCapturedAt && !Number.isNaN(parsedCapturedAt.getTime()) ? parsedCapturedAt.toISOString() : null,
        actor,
      );

      await bestEffortInTx(tx, 'incidents.evidence.addNote', () =>
        tx.$executeRawUnsafe(
          `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id)
           VALUES ($1, 'UPDATE', $2, $3, $4)`,
          incidentId,
          `Uploaded ${normType} evidence: ${fileName.trim()}${caption?.trim() ? ` — ${caption.trim()}` : ''}`,
          actor,
          tenantId,
        ),
      );

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentEvidence',
        entityId: inserted.id,
        action: 'UPLOAD',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Attached ${normType} "${fileName.trim()}" to incident ${incidentId}`,
      }, tx);

      return NextResponse.json(
        {
          ok: true,
          id: inserted.id,
          evidenceType: normType,
          fileName: fileName.trim(),
          createdAt: inserted.created_at instanceof Date ? inserted.created_at.toISOString() : inserted.created_at,
        },
        { status: 201 },
      );
    } catch (err) {
      console.error('[incidents/:id/evidence POST]', err);
      return NextResponse.json({ error: 'Failed to upload incident evidence' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.evidence.added', { incidentId });
  }
  return res;
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;
  const evidenceId = new URL(req.url).searchParams.get('evidenceId') ?? '';
  if (!evidenceId) {
    return NextResponse.json({ error: 'evidenceId query parameter is required' }, { status: 400 });
  }

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const deleted = await tx.$queryRawUnsafe<Array<{ id: string; file_name: string }>>(
        `DELETE FROM incident_evidence
          WHERE id = $1::uuid AND incident_id = $2 AND tenant_id = $3
          RETURNING id::text, file_name`,
        evidenceId,
        incidentId,
        tenantId,
      );
      if (deleted.length === 0) {
        return NextResponse.json({ error: 'Evidence item not found' }, { status: 404 });
      }

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentEvidence',
        entityId: evidenceId,
        action: 'DELETE',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Deleted evidence "${deleted[0].file_name}" from incident ${incidentId}`,
      }, tx);

      return NextResponse.json({ ok: true, evidenceId });
    } catch (err) {
      console.error('[incidents/:id/evidence DELETE]', err);
      return NextResponse.json({ error: 'Failed to delete evidence' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.evidence.deleted', { incidentId, evidenceId });
  }
  return res;
}
