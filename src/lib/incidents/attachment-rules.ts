/**
 * Incident attachment limits and types, shared by the server
 * (src/lib/incidents/attachments.ts) and the browser. No server imports, so
 * client components can use it.
 */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_UPLOAD = 6;
/** For the file picker's accept attribute; the server checks contents, not names. */
export const ATTACHMENT_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.docx,.xlsx,.doc,.xls,.txt,.csv';

export interface IncidentAttachment {
  id: string; fileName: string; url: string; sizeBytes: number; mimeType: string;
  description: string | null; uploadedBy: string | null; uploadedAt: string;
}
