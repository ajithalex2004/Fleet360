/**
 * Tenant-scoped departments for Field Service Management (Technicians, Teams,
 * Service Requests filter, Forwarding, and Automation routing).
 *
 * Resolution (`listDepartments`):
 *   Reads strictly the active tenant's own configured departments from:
 *     1. `departments` (`Admin › Departments` — company user/RBAC departments)
 *     2. `customer_hierarchy` (`level = 'DEPARTMENT'`, `Admin › Region, Department & Section`)
 *   Deduplicates case-insensitively by department name and never injects
 *   hardcoded global Fleet/Transport or Facilities template departments.
 */

import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import {
  TICKET_DEPARTMENTS,
  TRIAGE_DEPARTMENT,
  type TicketDepartmentDef,
  type DepartmentTone,
} from '@/types/service-tickets';

export const DEPARTMENT_TONES: DepartmentTone[] = ['slate', 'amber', 'rose', 'emerald', 'blue', 'violet', 'cyan', 'gold'];
export const DEPARTMENT_KEY_RE = /^[A-Z][A-Z0-9_]{1,47}$/;

const TENANT_DEPT_PALETTE: DepartmentTone[] = ['blue', 'emerald', 'violet', 'amber', 'cyan', 'rose', 'gold', 'slate'];

export interface ResolvedDepartment extends TicketDepartmentDef {
  isActive: boolean;
  sortOrder: number;
}

interface Row {
  key: string; label: string; short_label: string; description: string;
  tone: string; sort_order: number; is_active: boolean;
}

export interface TenantOrgDepartmentRow {
  id?: string;
  name: string;
  code: string | null;
  is_active: boolean;
}

export interface TenantHierarchyDepartmentRow {
  id?: string;
  name: string;
  code: string | null;
  description?: string | null;
  is_active: boolean;
  region_name?: string | null;
}

function toneOf(v: string): DepartmentTone {
  return (DEPARTMENT_TONES as string[]).includes(v) ? (v as DepartmentTone) : 'slate';
}

/** Normalises a department code or name into a stable uppercase identifier (2–48 chars). */
export function normalizeDepartmentKey(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'DEPT_GENERAL';
  const prefixed = /^[A-Z]/.test(cleaned) ? cleaned : `DEPT_${cleaned}`;
  const padded = prefixed.length < 2 ? `${prefixed}_DEPT` : prefixed;
  return padded.slice(0, 48);
}

/**
 * Pure builder combining a tenant's own `departments` (`Admin › Departments`)
 * and `customer_hierarchy` (`level = 'DEPARTMENT'`) rows without injecting
 * any global/system Fleet or FM template departments.
 */
export function buildTenantDepartments(
  orgRows: TenantOrgDepartmentRow[],
  hierarchyRows: TenantHierarchyDepartmentRow[],
): ResolvedDepartment[] {
  interface Draft {
    label: string;
    code: string | null;
    descriptions: Set<string>;
    regions: Set<string>;
    isActive: boolean;
  }

  const byNormalizedName = new Map<string, Draft>();

  const upsertDraft = (opts: {
    name: string;
    code: string | null;
    description?: string | null;
    region?: string | null;
    isActive: boolean;
  }) => {
    const label = String(opts.name ?? '').trim();
    if (!label) return;
    const norm = label.toLowerCase();
    const cleanCode = opts.code?.trim() || null;
    const existing = byNormalizedName.get(norm);
    if (!existing) {
      const descriptions = new Set<string>();
      const regions = new Set<string>();
      if (opts.description?.trim()) descriptions.add(opts.description.trim());
      if (opts.region?.trim()) regions.add(opts.region.trim());
      byNormalizedName.set(norm, {
        label,
        code: cleanCode,
        descriptions,
        regions,
        isActive: Boolean(opts.isActive),
      });
      return;
    }
    if (!existing.code && cleanCode) existing.code = cleanCode;
    if (opts.description?.trim()) existing.descriptions.add(opts.description.trim());
    if (opts.region?.trim()) existing.regions.add(opts.region.trim());
    existing.isActive = existing.isActive || Boolean(opts.isActive);
  };

  for (const r of orgRows) {
    upsertDraft({
      name: r.name,
      code: r.code,
      isActive: r.is_active !== false,
    });
  }

  for (const h of hierarchyRows) {
    upsertDraft({
      name: h.name,
      code: h.code,
      description: h.description ?? null,
      region: h.region_name ?? null,
      isActive: h.is_active !== false,
    });
  }

  const sortedDrafts = Array.from(byNormalizedName.values()).sort((a, b) =>
    a.label.localeCompare(b.label),
  );

  const usedKeys = new Set<string>();
  return sortedDrafts.map((d, idx) => {
    const baseKey = normalizeDepartmentKey(d.code || d.label);
    let key = baseKey;
    let suffix = 2;
    while (usedKeys.has(key)) {
      const tag = `_${suffix++}`;
      key = `${baseKey.slice(0, 48 - tag.length)}${tag}`;
    }
    usedKeys.add(key);

    const explicitDesc = Array.from(d.descriptions).join(' · ');
    const regionDesc = d.regions.size > 0 ? `Region: ${Array.from(d.regions).join(', ')}` : '';
    const description = explicitDesc || regionDesc || `${d.label} department`;

    return {
      key,
      label: d.label,
      shortLabel: (d.code || d.label).slice(0, 24),
      description,
      tone: TENANT_DEPT_PALETTE[idx % TENANT_DEPT_PALETTE.length],
      isSystem: false,
      isActive: d.isActive,
      sortOrder: (idx + 1) * 10,
    };
  });
}

/** Pure merge of built-ins and `service_departments` rows — kept for legacy service-config panel & unit tests. */
export function mergeDepartments(rows: Row[]): ResolvedDepartment[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const builtIns: ResolvedDepartment[] = TICKET_DEPARTMENTS.map((d, i) => {
    const r = byKey.get(d.key);
    return {
      key: d.key,
      label: r?.label || d.label,
      shortLabel: r?.short_label || d.shortLabel,
      description: r?.description ?? d.description,
      tone: r ? toneOf(r.tone) : d.tone,
      isSystem: true,
      isActive: d.key === TRIAGE_DEPARTMENT ? true : (r?.is_active ?? true),
      sortOrder: r?.sort_order ?? (i + 1) * 10,
    };
  });
  const systemKeys = new Set<string>(TICKET_DEPARTMENTS.map((d) => d.key));
  const custom: ResolvedDepartment[] = rows
    .filter((r) => !systemKeys.has(r.key))
    .map((r) => ({
      key: r.key,
      label: r.label,
      shortLabel: r.short_label || r.label,
      description: r.description ?? '',
      tone: toneOf(r.tone),
      isSystem: false,
      isActive: r.is_active,
      sortOrder: r.sort_order ?? 100,
    }));
  // Triage always first; the rest by sort order then label.
  const [triage, ...rest] = [...builtIns, ...custom].sort((a, b) =>
    a.key === TRIAGE_DEPARTMENT ? -1 : b.key === TRIAGE_DEPARTMENT ? 1
      : a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
  return [triage, ...rest];
}

type RawQuery = { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> };

const ORG_DEPTS_SQL = `SELECT id::text, name, code, COALESCE(is_active, TRUE) AS is_active
                         FROM departments
                        WHERE tenant_id = $1
                        ORDER BY name ASC`;

const HIERARCHY_DEPTS_SQL = `SELECT h.id::text, h.name, h.code, h.description,
                                    COALESCE(h.is_active, TRUE) AS is_active,
                                    p.name AS region_name
                               FROM customer_hierarchy h
                               LEFT JOIN customer_hierarchy p
                                 ON p.id = h.parent_id
                                AND p.tenant_id = h.tenant_id
                              WHERE h.tenant_id = $1
                                AND h.level = 'DEPARTMENT'
                              ORDER BY h.name ASC`;

/**
 * Resolved tenant-owned departments for FSM (from `Admin › Departments` and
 * `Admin › Region, Department & Section`). Inactive ones are omitted unless
 * `includeInactive` is set.
 */
export async function listDepartments(
  tenantId: string,
  opts: { includeInactive?: boolean; tx?: RawQuery } = {},
): Promise<ResolvedDepartment[]> {
  const readBoth = async (q: RawQuery) => {
    const [orgRows, hierarchyRows] = await Promise.all([
      q.$queryRawUnsafe<TenantOrgDepartmentRow[]>(ORG_DEPTS_SQL, tenantId).catch(() => [] as TenantOrgDepartmentRow[]),
      q.$queryRawUnsafe<TenantHierarchyDepartmentRow[]>(HIERARCHY_DEPTS_SQL, tenantId).catch(() => [] as TenantHierarchyDepartmentRow[]),
    ]);
    return buildTenantDepartments(orgRows, hierarchyRows);
  };

  const all = await (opts.tx ? readBoth(opts.tx) : withTenantRls(prisma, tenantId, (tx) => readBoth(tx)))
    .catch(() => [] as ResolvedDepartment[]);
  return opts.includeInactive ? all : all.filter((d) => d.isActive);
}

/** True when `key` is an active department for the tenant. */
export async function isActiveDepartment(tenantId: string, key: string): Promise<boolean> {
  const list = await listDepartments(tenantId);
  return list.some((d) => d.key === key);
}

export interface DepartmentInput {
  key: string;
  label: string;
  shortLabel?: string;
  description?: string;
  tone?: string;
  sortOrder?: number;
  isActive?: boolean;
}

/** Validate admin input. Returns an error message or null. */
export function validateDepartmentInput(d: DepartmentInput): string | null {
  if (!DEPARTMENT_KEY_RE.test(d.key)) return 'Key must be 2–48 characters: capital letters, digits and underscores, starting with a letter.';
  if (!d.label?.trim()) return 'Label is required.';
  if (d.label.trim().length > 80) return 'Label must be 80 characters or fewer.';
  if (d.key === TRIAGE_DEPARTMENT && d.isActive === false) return 'Operations Triage cannot be hidden — new tickets land there.';
  return null;
}

/** Insert or update one department row for the tenant (legacy admin / template use). */
export async function upsertDepartment(tenantId: string, d: DepartmentInput): Promise<void> {
  await withTenantRls(prisma, tenantId, (tx) =>
    tx.$executeRawUnsafe(
      `INSERT INTO service_departments
         (tenant_id, key, label, short_label, description, tone, sort_order, is_active, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (tenant_id, key) DO UPDATE SET
         label = EXCLUDED.label, short_label = EXCLUDED.short_label,
         description = EXCLUDED.description, tone = EXCLUDED.tone,
         sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active,
         updated_at = NOW()`,
      tenantId, d.key, d.label.trim(), (d.shortLabel || d.label).trim(),
      d.description?.trim() ?? '', toneOf(d.tone ?? 'slate'),
      Number.isFinite(d.sortOrder) ? Number(d.sortOrder) : 100,
      d.isActive ?? true,
    ),
  );
}

/** Insert a department only if the tenant has no row with that key yet. */
export async function insertDepartmentIfAbsent(tenantId: string, d: DepartmentInput): Promise<void> {
  await withTenantRls(prisma, tenantId, (tx) =>
    tx.$executeRawUnsafe(
      `INSERT INTO service_departments
         (tenant_id, key, label, short_label, description, tone, sort_order, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      tenantId, d.key, d.label, d.shortLabel || d.label, d.description ?? '',
      toneOf(d.tone ?? 'slate'), Number.isFinite(d.sortOrder) ? Number(d.sortOrder) : 100,
    ),
  );
}
