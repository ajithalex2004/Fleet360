/**
 * Browser-safe pure helpers for Field Service Report (FSR) PDF image safety,
 * email delivery validation, HTML summary generation, and checklist item sanitization.
 */

import { CHECKLIST_ITEM_TYPES, type ChecklistItemDef, type ChecklistItemType } from './dispatch';
import { formatAbuDhabiDateTime } from '@/lib/time/abu-dhabi';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validates and deduplicates recipient email addresses for FSR PDF delivery.
 * Accepts either a string[] or a comma/semicolon-separated string.
 */
export function parseRecipientEmails(
  raw: unknown,
  maxRecipients = 10
): { valid: string[]; invalid: string[] } {
  const tokens: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        tokens.push(...item.split(/[,;\s]+/));
      }
    }
  } else if (typeof raw === 'string') {
    tokens.push(...raw.split(/[,;\s]+/));
  }

  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const tok of tokens) {
    const cleaned = tok.trim().toLowerCase();
    if (!cleaned) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    if (EMAIL_RE.test(cleaned) && cleaned.length <= 254) {
      if (valid.length < maxRecipients) valid.push(cleaned);
    } else {
      invalid.push(cleaned);
    }
  }

  return { valid, invalid };
}

/**
 * `@react-pdf/renderer`'s `<Image>` only supports PNG and JPEG sources safely.
 * Filters out WebP/SVG/arbitrary schemes and blocks SSRF loopback hosts so PDF
 * rendering never crashes or leaks internal network images.
 */
export function sanitizePdfImageSource(src: string | null | undefined): string | null {
  if (!src || typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed) return null;

  // Base64 data URIs (signature canvases emit data:image/png;base64,...)
  if (/^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }

  // Public HTTPS image URLs only (PNG/JPG) — block localhost / RFC1918 / link-local
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const host = url.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)
      ) {
        return null;
      }
      if (/\.(png|jpe?g)(\?.*)?$/i.test(url.pathname)) {
        return trimmed;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Normalizes and validates checklist template items submitted by the visual
 * Admin Checklist Template Builder UI.
 */
export function sanitizeChecklistItems(raw: unknown): ChecklistItemDef[] {
  if (!Array.isArray(raw)) return [];
  const out: ChecklistItemDef[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < raw.length && out.length < 100; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const label = String(obj.label ?? '').trim().slice(0, 240);
    if (!label) continue;

    const rawType = String(obj.type ?? 'BOOL').trim().toUpperCase();
    const type: ChecklistItemType = (CHECKLIST_ITEM_TYPES as readonly string[]).includes(rawType)
      ? (rawType as ChecklistItemType)
      : 'BOOL';

    let id = String(obj.id ?? '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    if (!id || usedIds.has(id)) {
      id = `item_${i + 1}`;
      let suffix = 2;
      while (usedIds.has(id)) id = `item_${i + 1}_${suffix++}`;
    }
    usedIds.add(id);

    const unitRaw = typeof obj.unit === 'string' ? obj.unit.trim().slice(0, 24) : '';
    out.push({
      id,
      label,
      type,
      required: obj.required !== false,
      ...(obj.failOnFalse === true ? { failOnFalse: true } : {}),
      ...(unitRaw ? { unit: unitRaw } : {}),
    });
  }

  return out;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildFsrEmailContent(input: {
  companyName: string;
  reportNumber: string;
  ticketCode: string;
  ticketTitle: string;
  customerName?: string | null;
  siteName?: string | null;
  workPerformed: string;
  customerSignerName?: string | null;
  signedAt?: string | null;
  customMessage?: string | null;
}): { subject: string; text: string; html: string } {
  const subject = `Field Service Report ${input.reportNumber} — ${input.ticketCode}: ${input.ticketTitle}`;
  const signedLine = input.signedAt
    ? `Signed by ${input.customerSignerName || 'Customer'} on ${formatAbuDhabiDateTime(input.signedAt)}`
    : 'Awaiting customer signature';

  const text = [
    `${input.companyName} — Field Service Report ${input.reportNumber}`,
    '',
    input.customMessage ? `${input.customMessage}\n` : '',
    `Work Order: ${input.ticketCode} — ${input.ticketTitle}`,
    input.customerName ? `Customer: ${input.customerName}` : '',
    input.siteName ? `Site: ${input.siteName}` : '',
    `Sign-off: ${signedLine}`,
    '',
    'Work Performed:',
    input.workPerformed,
    '',
    `The signed Field Service Report (${input.reportNumber}.pdf) is attached to this email.`,
  ]
    .filter((l) => l !== '')
    .join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; color: #1f2937; line-height: 1.5;">
      <div style="background: #1a5e47; color: #ffffff; padding: 20px 24px; border-radius: 10px 10px 0 0;">
        <div style="font-size: 11px; letter-spacing: 1px; text-transform: uppercase; opacity: 0.85;">${escapeHtml(input.companyName)}</div>
        <h1 style="margin: 4px 0 0; font-size: 20px;">Field Service Report ${escapeHtml(input.reportNumber)}</h1>
      </div>
      <div style="border: 1px solid #e5e7eb; border-top: none; padding: 24px; border-radius: 0 0 10px 10px; background: #ffffff;">
        ${input.customMessage ? `<p style="margin: 0 0 16px; padding: 12px 14px; background: #f0fdf4; border-left: 3px solid #16a34a; border-radius: 4px; font-size: 13px;">${escapeHtml(input.customMessage)}</p>` : ''}
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 16px;">
          <tr><td style="padding: 6px 0; color: #6b7280; width: 140px;">Work Order</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(input.ticketCode)} — ${escapeHtml(input.ticketTitle)}</td></tr>
          ${input.customerName ? `<tr><td style="padding: 6px 0; color: #6b7280;">Customer</td><td style="padding: 6px 0;">${escapeHtml(input.customerName)}</td></tr>` : ''}
          ${input.siteName ? `<tr><td style="padding: 6px 0; color: #6b7280;">Site</td><td style="padding: 6px 0;">${escapeHtml(input.siteName)}</td></tr>` : ''}
          <tr><td style="padding: 6px 0; color: #6b7280;">Sign-off Status</td><td style="padding: 6px 0;">${escapeHtml(signedLine)}</td></tr>
        </table>
        <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
          <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #1a5e47; margin-bottom: 6px;">Work Performed</div>
          <div style="font-size: 13px; white-space: pre-wrap;">${escapeHtml(input.workPerformed)}</div>
        </div>
        <p style="font-size: 12px; color: #6b7280; margin: 0;">
          Please find the official signed PDF document (<strong>${escapeHtml(input.reportNumber)}.pdf</strong>) attached to this email.
        </p>
      </div>
    </div>
  `.trim();

  return { subject, text, html };
}
