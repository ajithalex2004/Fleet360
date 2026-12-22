/**
 * Incident types and their KPI targets (the guide's "Incident type master").
 *
 * Each type has a response-time target inside the zone, one outside it, and
 * a clearance-time target, in minutes (IMS Operator User Guide 6.1 / 6.6).
 * Tenants start with BUILT_IN_TYPES; rows they save in
 * operations.incident_types (migration 20261224090000_incident_types_kpi)
 * override a built-in type of the same code or add new types. A built-in
 * type is hidden only by saving it inactive.
 */
import { hasColumns } from '@/lib/incidents/coordinates';

export interface IncidentTypeDef {
  code: string;
  name: string;
  nameAr: string | null;
  responseKpiInsideMin: number | null;
  responseKpiOutsideMin: number | null;
  clearanceKpiMin: number | null;
  active: boolean;
  sortOrder: number;
  builtIn: boolean;
  /** Saved by the tenant (false = built-in defaults, not stored yet). */
  stored: boolean;
}

const builtIn = (code: string, name: string, nameAr: string, inside: number, outside: number, clearance: number, sortOrder: number): IncidentTypeDef => ({
  code, name, nameAr, responseKpiInsideMin: inside, responseKpiOutsideMin: outside, clearanceKpiMin: clearance,
  active: true, sortOrder, builtIn: true, stored: false,
});

/** The six types the module has always had, with starting targets. */
export const BUILT_IN_TYPES: readonly IncidentTypeDef[] = [
  builtIn('ACCIDENT',            'Accident',            'حادث',            15, 25, 45, 10),
  builtIn('BREAKDOWN',           'Breakdown',           'عطل',             20, 30, 40, 20),
  builtIn('DELAY',               'Delay',               'تأخير',           30, 45, 30, 30),
  builtIn('MEDICAL',             'Medical',             'حالة طبية',       10, 15, 30, 40),
  builtIn('PASSENGER_COMPLAINT', 'Passenger complaint', 'شكوى راكب',       60, 60, 60, 50),
  builtIn('OTHER',               'Other',               'أخرى',            30, 45, 60, 90),
];

const BUILT_IN_CODES = new Set(BUILT_IN_TYPES.map((t) => t.code));

/** Upper-snake code from a name: "Debris removal" → DEBRIS_REMOVAL. */
export function typeCodeFromName(name: string): string {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

export const INCIDENT_TYPE_TABLE = {
  schema: 'operations', table: 'incident_types',
  columns: ['code', 'name', 'response_kpi_inside_min', 'response_kpi_outside_min', 'clearance_kpi_min', 'active'],
} as const;

interface TypeRow {
  code: string; name: string; name_ar: string | null;
  response_kpi_inside_min: number | null; response_kpi_outside_min: number | null; clearance_kpi_min: number | null;
  active: boolean; sort_order: number;
}

type Tx = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };

/** Built-in types overlaid with the tenant's saved rows, sorted. */
export function mergeTypes(stored: readonly TypeRow[]): IncidentTypeDef[] {
  const byCode = new Map<string, IncidentTypeDef>(BUILT_IN_TYPES.map((t) => [t.code, { ...t }]));
  for (const r of stored) {
    byCode.set(r.code, {
      code: r.code, name: r.name, nameAr: r.name_ar,
      responseKpiInsideMin: r.response_kpi_inside_min, responseKpiOutsideMin: r.response_kpi_outside_min,
      clearanceKpiMin: r.clearance_kpi_min, active: r.active, sortOrder: r.sort_order,
      builtIn: BUILT_IN_CODES.has(r.code), stored: true,
    });
  }
  return [...byCode.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** The tenant's incident types (built-ins only until the migration has run). */
export async function listIncidentTypes(tx: Tx, tenantId: string): Promise<{ types: IncidentTypeDef[]; editable: boolean }> {
  if (!(await hasColumns(tx, INCIDENT_TYPE_TABLE))) return { types: mergeTypes([]), editable: false };
  const rows = await tx.$queryRawUnsafe<TypeRow[]>(
    `SELECT code, name, name_ar, response_kpi_inside_min, response_kpi_outside_min, clearance_kpi_min, active, sort_order
       FROM operations.incident_types WHERE tenant_id = $1`,
    tenantId,
  );
  return { types: mergeTypes(rows), editable: true };
}

export type TypeInput = {
  code: string; name: string; nameAr: string | null;
  responseKpiInsideMin: number | null; responseKpiOutsideMin: number | null; clearanceKpiMin: number | null;
  active: boolean; sortOrder: number;
};

function minutes(v: unknown, field: string): number | null | string {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1440) return `${field} must be a whole number of minutes between 1 and 1440`;
  return n;
}

/** Validates one type from the settings form. */
export function parseTypeInput(body: Record<string, unknown>): { ok: true; value: TypeInput } | { ok: false; error: string } {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, error: 'name is required' };
  if (name.length > 80) return { ok: false, error: 'name is too long' };
  const code = typeof body.code === 'string' && body.code.trim() ? typeCodeFromName(body.code) : typeCodeFromName(name);
  if (!code) return { ok: false, error: 'code must contain letters or digits' };
  const inside = minutes(body.responseKpiInsideMin, 'Response target inside the zone');
  const outside = minutes(body.responseKpiOutsideMin, 'Response target outside the zone');
  const clearance = minutes(body.clearanceKpiMin, 'Clearance target');
  for (const v of [inside, outside, clearance]) if (typeof v === 'string') return { ok: false, error: v };
  if (typeof inside === 'number' && typeof outside === 'number' && outside < inside) {
    return { ok: false, error: 'The outside-zone response target cannot be shorter than the inside-zone one' };
  }
  const sortOrder = Number.isInteger(Number(body.sortOrder)) ? Number(body.sortOrder) : 100;
  return {
    ok: true,
    value: {
      code, name, nameAr: typeof body.nameAr === 'string' && body.nameAr.trim() ? body.nameAr.trim() : null,
      responseKpiInsideMin: inside as number | null, responseKpiOutsideMin: outside as number | null,
      clearanceKpiMin: clearance as number | null, active: body.active !== false, sortOrder,
    },
  };
}
