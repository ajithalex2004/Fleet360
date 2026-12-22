/**
 * Incident attachments (IMS guide 1.2 "Incident Attachment Details"):
 * photos, PDFs, Office documents and text files on an incident.
 *
 * Files are content-sniffed (src/lib/storage/file-type.ts), up to 10 MB each
 * and 6 per upload, and stored under incidents/{tenantId}/{incidentId}/...
 * Each gets a row in operations.incident_attachments (migration
 * 20261227090000_incident_attachments_settings); src/lib/storage/file-access.ts
 * serves a file only while its row exists and is not removed.
 *
 * Upload order: checkFiles (all must pass) → storeFiles (no transaction
 * open) → recordAttachments. A file stored without a row is never served.
 */
import { hasColumns } from '@/lib/incidents/coordinates';
import { getStorage } from '@/lib/storage';
import { fileContentProblem, type FileKind } from '@/lib/storage/file-type';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_UPLOAD, type IncidentAttachment } from '@/lib/incidents/attachment-rules';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

export { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_UPLOAD, ATTACHMENT_ACCEPT } from '@/lib/incidents/attachment-rules';
export type { IncidentAttachment } from '@/lib/incidents/attachment-rules';
export const ATTACHMENT_KINDS: readonly FileKind[] = ['png', 'jpeg', 'gif', 'webp', 'pdf', 'ooxml', 'ole', 'text'];

export const ATTACHMENT_COLUMNS = {
  schema: 'operations', table: 'incident_attachments',
  columns: ['id', 'tenant_id', 'incident_id', 'file_name', 'url', 'size_bytes', 'mime_type', 'deleted_at'],
} as const;

export const ATTACHMENTS_UNAVAILABLE = 'Attachments need database migration 20261227090000_incident_attachments_settings to be applied';

export const attachmentsAvailable = (tx: Tx) => hasColumns(tx, ATTACHMENT_COLUMNS);

/** A safe display name: no path, no control characters, at most 200 characters. Pure. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || 'file').slice(0, 200);
}

/** Size and content checks for one file; null when it may be stored. Pure. */
export function attachmentProblem(fileName: string, size: number, head: Uint8Array): string | null {
  if (size === 0) return `${fileName} is empty`;
  if (size > MAX_ATTACHMENT_BYTES) return `${fileName} is larger than 10 MB`;
  const problem = fileContentProblem(fileName, head, ATTACHMENT_KINDS);
  return problem ? `${fileName}: ${problem}` : null;
}

/** The files posted as `file` fields. */
export function attachmentFilesFrom(form: FormData): File[] {
  return form.getAll('file').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
}

export async function incidentExists(tx: Tx, tenantId: string, incidentId: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id::text AS id FROM operations.incidents WHERE tenant_id::text = $1 AND id::text = $2 LIMIT 1`,
    tenantId, incidentId,
  );
  return rows.length > 0;
}

export async function listAttachments(tx: Tx, tenantId: string, incidentId: string): Promise<IncidentAttachment[]> {
  const rows = await tx.$queryRawUnsafe<Array<{
    id: string; file_name: string; url: string; size_bytes: bigint | number; mime_type: string;
    description: string | null; uploaded_by: string | null; uploaded_at: Date;
  }>>(
    `SELECT id::text AS id, file_name, url, size_bytes, mime_type, description, uploaded_by, uploaded_at
       FROM operations.incident_attachments
      WHERE tenant_id = $1 AND incident_id = $2 AND deleted_at IS NULL
      ORDER BY uploaded_at ASC`,
    tenantId, incidentId,
  );
  return rows.map((r) => ({
    id: r.id, fileName: r.file_name, url: r.url, sizeBytes: Number(r.size_bytes), mimeType: r.mime_type,
    description: r.description, uploadedBy: r.uploaded_by, uploadedAt: new Date(r.uploaded_at).toISOString(),
  }));
}

export interface CheckedFile { name: string; buffer: Buffer; type: string }

/** Reads and checks every file; nothing is stored unless all pass. */
export async function checkFiles(files: File[]): Promise<{ ok: true; files: CheckedFile[] } | { ok: false; error: string }> {
  if (files.length === 0) return { ok: false, error: 'No file attached' };
  if (files.length > MAX_ATTACHMENTS_PER_UPLOAD) return { ok: false, error: `Attach at most ${MAX_ATTACHMENTS_PER_UPLOAD} files at a time` };
  const out: CheckedFile[] = [];
  for (const f of files) {
    const name = cleanFileName(f.name);
    if (f.size > MAX_ATTACHMENT_BYTES) return { ok: false, error: `${name} is larger than 10 MB` };
    const buffer = Buffer.from(await f.arrayBuffer());
    const problem = attachmentProblem(name, buffer.length, buffer);
    if (problem) return { ok: false, error: problem };
    out.push({ name, buffer, type: f.type || 'application/octet-stream' });
  }
  return { ok: true, files: out };
}

export interface StoredUpload { name: string; url: string; size: number; mimeType: string }

/** Puts the files in object storage. Run outside a database transaction: uploads can be slow. */
export async function storeFiles(tenantId: string, incidentId: string, files: CheckedFile[]): Promise<StoredUpload[]> {
  const storage = getStorage();
  const out: StoredUpload[] = [];
  for (const f of files) {
    const stored = await storage.upload({
      buffer: f.buffer, originalName: f.name, mimeType: f.type, prefix: `incidents/${tenantId}/${incidentId}`,
    });
    out.push({ name: f.name, url: stored.url, size: stored.size, mimeType: stored.mimeType });
  }
  return out;
}

export async function recordAttachments(tx: Tx, args: {
  tenantId: string; incidentId: string; uploads: StoredUpload[]; description: string | null; uploadedBy: string | null;
}): Promise<IncidentAttachment[]> {
  const description = args.description?.trim().slice(0, 500) || null;
  const saved: IncidentAttachment[] = [];
  for (const u of args.uploads) {
    const rows = await tx.$queryRawUnsafe<Array<{ id: string; uploaded_at: Date }>>(
      `INSERT INTO operations.incident_attachments
         (tenant_id, incident_id, file_name, url, size_bytes, mime_type, description, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id::text AS id, uploaded_at`,
      args.tenantId, args.incidentId, u.name, u.url, u.size, u.mimeType, description, args.uploadedBy,
    );
    saved.push({
      id: rows[0].id, fileName: u.name, url: u.url, sizeBytes: u.size, mimeType: u.mimeType,
      description, uploadedBy: args.uploadedBy, uploadedAt: new Date(rows[0].uploaded_at).toISOString(),
    });
  }
  return saved;
}

/** Removes an attachment from the incident; its file stops being served. Returns its name, or null when there was none. */
export async function removeAttachment(tx: Tx, args: { tenantId: string; incidentId: string; attachmentId: string; by: string | null }): Promise<string | null> {
  const rows = await tx.$queryRawUnsafe<Array<{ file_name: string }>>(
    `UPDATE operations.incident_attachments SET deleted_at = NOW(), deleted_by = $4
      WHERE tenant_id = $1 AND incident_id = $2 AND id::text = $3 AND deleted_at IS NULL
      RETURNING file_name`,
    args.tenantId, args.incidentId, args.attachmentId, args.by,
  );
  return rows[0]?.file_name ?? null;
}
