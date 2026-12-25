/**
 * Who reported an incident (IMS guide 1.1 "Incident Source") and the
 * requester's mobile number, stored in operations.incidents.incident_source /
 * caller_mobile (migration 20261225090000_incident_source_caller).
 */
import { hasColumns } from '@/lib/incidents/coordinates';

export const INCIDENT_SOURCES = [
  { code: 'CONTROL_ROOM', label: 'Control room operator' },
  { code: 'POLICE',       label: 'Police' },
  { code: 'PATROL',       label: 'Response patrol' },
  { code: 'DRIVER',       label: 'Driver report' },
  { code: 'PUBLIC',       label: 'Public caller' },
  { code: 'OTHER',        label: 'Other' },
] as const;
export type IncidentSource = typeof INCIDENT_SOURCES[number]['code'];

export const SOURCE_LABEL: Record<string, string> = Object.fromEntries(INCIDENT_SOURCES.map((s) => [s.code, s.label]));

export function sourceLabel(code: string | null | undefined): string {
  return code ? SOURCE_LABEL[code] ?? code : 'Not recorded';
}

export const INCIDENT_SOURCE_COLUMNS = {
  schema: 'operations', table: 'incidents', columns: ['incident_source', 'caller_mobile'],
} as const;

type Tx = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };
export function incidentSourceColumnsExist(tx: Tx): Promise<boolean> {
  return hasColumns(tx, INCIDENT_SOURCE_COLUMNS);
}

/** A phone number without spaces or punctuation; null when none was given. */
export function parsePhone(v: unknown, field: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (typeof v !== 'string' || !v.trim()) return { ok: true, value: null };
  const m = v.trim().replace(/[\s()-]/g, '');
  if (!/^\+?\d{7,15}$/.test(m)) return { ok: false, error: `${field} must be a phone number (7 to 15 digits, optional +)` };
  return { ok: true, value: m };
}

/**
 * Reads { incidentSource, callerMobile } from a request body. Both optional;
 * an unknown source or a malformed number is rejected.
 */
export function parseSourceAndCaller(body: Record<string, unknown>):
  | { ok: true; source: IncidentSource | null; callerMobile: string | null }
  | { ok: false; error: string } {
  let source: IncidentSource | null = null;
  if (body.incidentSource !== undefined && body.incidentSource !== null && body.incidentSource !== '') {
    const s = String(body.incidentSource).toUpperCase();
    if (!INCIDENT_SOURCES.some((x) => x.code === s)) {
      return { ok: false, error: `incidentSource must be one of ${INCIDENT_SOURCES.map((x) => x.code).join(', ')}` };
    }
    source = s as IncidentSource;
  }
  const mobile = parsePhone(body.callerMobile, 'callerMobile');
  if (!mobile.ok) return mobile;
  return { ok: true, source, callerMobile: mobile.value };
}
