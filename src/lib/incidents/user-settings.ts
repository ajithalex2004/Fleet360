/**
 * Each user's Incidents settings (IMS guide Setting(s): "Set as Default
 * Page" and "Time Zone"), in operations.incident_user_settings (migration
 * 20261227090000_incident_attachments_settings).
 *
 *   defaultPage  the page opened when the user first enters Incidents in a
 *                browser session; Dashboard when unset
 *   timeZone     IANA zone used for times shown in Incidents and as the
 *                reports' default; null = the browser's own zone
 */
import { hasColumns } from '@/lib/incidents/coordinates';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

export const DEFAULT_PAGES = [
  { id: 'dashboard', label: 'Dashboard', href: '/incidents' },
  { id: 'active', label: 'Active incidents', href: '/incidents/active' },
  { id: 'map', label: 'Incident map', href: '/incidents/map' },
  { id: 'monitor', label: 'Vehicle Monitor', href: '/incidents/monitor' },
  { id: 'reports', label: 'Reports', href: '/incidents/reports' },
] as const;
export type DefaultPage = typeof DEFAULT_PAGES[number]['id'];

export interface IncidentUserSettings { defaultPage: DefaultPage; timeZone: string | null }
export const DEFAULT_USER_SETTINGS: IncidentUserSettings = { defaultPage: 'dashboard', timeZone: null };

export const USER_SETTINGS_COLUMNS = {
  schema: 'operations', table: 'incident_user_settings', columns: ['tenant_id', 'user_id', 'default_page', 'time_zone'],
} as const;

export function pageHref(page: string | null | undefined): string {
  return DEFAULT_PAGES.find((p) => p.id === page)?.href ?? '/incidents';
}

/** True for a zone this runtime's Intl knows (e.g. Asia/Dubai). Pure. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Validates an edit; missing fields keep their value, timeZone '' or null clears it. Pure. */
export function parseUserSettings(body: Record<string, unknown>, current: IncidentUserSettings = DEFAULT_USER_SETTINGS):
  { ok: true; value: IncidentUserSettings } | { ok: false; error: string } {
  const out = { ...current };
  if (body.defaultPage !== undefined) {
    if (!DEFAULT_PAGES.some((p) => p.id === body.defaultPage)) {
      return { ok: false, error: `defaultPage must be one of ${DEFAULT_PAGES.map((p) => p.id).join(', ')}` };
    }
    out.defaultPage = body.defaultPage as DefaultPage;
  }
  if (body.timeZone !== undefined) {
    if (body.timeZone === null || body.timeZone === '') out.timeZone = null;
    else if (typeof body.timeZone !== 'string' || !isValidTimeZone(body.timeZone)) return { ok: false, error: 'timeZone must be an IANA time zone such as Asia/Dubai' };
    else out.timeZone = body.timeZone;
  }
  return { ok: true, value: out };
}

export async function getUserSettings(tx: Tx, tenantId: string, userId: string | null): Promise<{ settings: IncidentUserSettings; editable: boolean }> {
  if (!userId || !(await hasColumns(tx, USER_SETTINGS_COLUMNS))) return { settings: DEFAULT_USER_SETTINGS, editable: false };
  const rows = await tx.$queryRawUnsafe<Array<{ default_page: string | null; time_zone: string | null }>>(
    `SELECT default_page, time_zone FROM operations.incident_user_settings WHERE tenant_id = $1 AND user_id = $2`,
    tenantId, userId,
  );
  const r = rows[0];
  const page = DEFAULT_PAGES.find((p) => p.id === r?.default_page)?.id ?? DEFAULT_USER_SETTINGS.defaultPage;
  const tz = r?.time_zone && isValidTimeZone(r.time_zone) ? r.time_zone : null;
  return { settings: { defaultPage: page, timeZone: tz }, editable: true };
}

export async function saveUserSettings(tx: Tx, tenantId: string, userId: string, s: IncidentUserSettings): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO operations.incident_user_settings (tenant_id, user_id, default_page, time_zone, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET
       default_page = EXCLUDED.default_page, time_zone = EXCLUDED.time_zone, updated_at = NOW()`,
    tenantId, userId, s.defaultPage, s.timeZone,
  );
}
