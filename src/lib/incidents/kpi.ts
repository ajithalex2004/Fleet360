/**
 * Response KPI and Clearing KPI reports (IMS Operator User Guide 6.6 / 6.1).
 *
 * One input row per dispatched vehicle. Response time = moving → reached
 * location; clearance time = reached location → completed
 * (src/lib/incidents/dispatch-lifecycle.ts). Response is compared with the
 * type's inside- or outside-zone target, clearance with its clearance
 * target. Pure, so the API and tests share it.
 */
import { dispatchTimes } from '@/lib/incidents/dispatch-lifecycle';
import type { IncidentTypeDef } from '@/lib/incidents/types';

export interface KpiDispatchRow {
  incident_type: string | null;
  in_zone: boolean | null;
  moving_at: string | Date | null;
  reached_at: string | Date | null;
  completed_at: string | Date | null;
}

export type ZoneKey = 'INSIDE' | 'OUTSIDE';

export interface KpiRow {
  typeCode: string;
  typeName: string;
  /** Response report only. */
  zone?: ZoneKey;
  jobs: number;
  avgMin: number | null;
  minMin: number | null;
  maxMin: number | null;
  targetMin: number | null;
  withinTarget: number;
  /** Share of jobs at or under the target, 0-100; null without a target. */
  withinPct: number | null;
  /** The guide's test: does the average fall within the target? */
  avgMeetsTarget: boolean | null;
}

export interface KpiReport {
  rows: KpiRow[];
  total: Omit<KpiRow, 'typeCode' | 'typeName' | 'zone' | 'targetMin' | 'avgMeetsTarget'> & { typeCode: 'ALL'; typeName: 'All types' };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function summarise(values: number[], target: number | null): Omit<KpiRow, 'typeCode' | 'typeName' | 'zone'> {
  if (values.length === 0) {
    return { jobs: 0, avgMin: null, minMin: null, maxMin: null, targetMin: target, withinTarget: 0, withinPct: null, avgMeetsTarget: null };
  }
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const within = target == null ? 0 : values.filter((v) => v <= target).length;
  return {
    jobs: values.length,
    avgMin: round1(avg),
    minMin: round1(Math.min(...values)),
    maxMin: round1(Math.max(...values)),
    targetMin: target,
    withinTarget: within,
    withinPct: target == null ? null : Math.round((within / values.length) * 100),
    avgMeetsTarget: target == null ? null : avg <= target,
  };
}

function typeLookup(types: readonly IncidentTypeDef[]) {
  const map = new Map(types.map((t) => [t.code, t]));
  return (code: string | null) => map.get((code ?? '').toUpperCase());
}

const label = (code: string, t?: IncidentTypeDef) => t?.name ?? code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

function totalOf(all: number[], rows: KpiRow[]): KpiReport['total'] {
  const s = summarise(all, null);
  const withinTarget = rows.reduce((n, r) => n + r.withinTarget, 0);
  const withTarget = rows.filter((r) => r.targetMin != null).reduce((n, r) => n + r.jobs, 0);
  return {
    typeCode: 'ALL', typeName: 'All types',
    jobs: s.jobs, avgMin: s.avgMin, minMin: s.minMin, maxMin: s.maxMin,
    withinTarget, withinPct: withTarget ? Math.round((withinTarget / withTarget) * 100) : null,
  };
}

/** Response KPI: per incident type and zone (inside / outside). */
export function responseKpi(rows: readonly KpiDispatchRow[], types: readonly IncidentTypeDef[]): KpiReport {
  const find = typeLookup(types);
  const groups = new Map<string, { code: string; zone: ZoneKey; values: number[] }>();
  const all: number[] = [];
  for (const r of rows) {
    const { responseMin } = dispatchTimes(r);
    if (responseMin == null) continue;
    const code = (r.incident_type ?? 'OTHER').toUpperCase();
    const zone: ZoneKey = r.in_zone ? 'INSIDE' : 'OUTSIDE';
    const key = `${code}|${zone}`;
    if (!groups.has(key)) groups.set(key, { code, zone, values: [] });
    groups.get(key)!.values.push(responseMin);
    all.push(responseMin);
  }
  const out: KpiRow[] = [...groups.values()].map((g) => {
    const t = find(g.code);
    const target = g.zone === 'INSIDE' ? t?.responseKpiInsideMin ?? null : t?.responseKpiOutsideMin ?? null;
    return { typeCode: g.code, typeName: label(g.code, t), zone: g.zone, ...summarise(g.values, target) };
  }).sort((a, b) => a.typeName.localeCompare(b.typeName) || (a.zone === 'INSIDE' ? -1 : 1));
  return { rows: out, total: totalOf(all, out) };
}

/** Clearing KPI: per incident type. */
export function clearingKpi(rows: readonly KpiDispatchRow[], types: readonly IncidentTypeDef[]): KpiReport {
  const find = typeLookup(types);
  const groups = new Map<string, number[]>();
  const all: number[] = [];
  for (const r of rows) {
    const { clearanceMin } = dispatchTimes(r);
    if (clearanceMin == null) continue;
    const code = (r.incident_type ?? 'OTHER').toUpperCase();
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code)!.push(clearanceMin);
    all.push(clearanceMin);
  }
  const out: KpiRow[] = [...groups.entries()].map(([code, values]) => {
    const t = find(code);
    return { typeCode: code, typeName: label(code, t), ...summarise(values, t?.clearanceKpiMin ?? null) };
  }).sort((a, b) => a.typeName.localeCompare(b.typeName));
  return { rows: out, total: totalOf(all, out) };
}

/** CSV for the report (Excel opens it); first line is the header. */
export function kpiCsv(kind: 'response' | 'clearance', report: KpiReport): string {
  const head = ['Incident type', ...(kind === 'response' ? ['Zone'] : []), 'Jobs', 'Average (min)', 'Min (min)', 'Max (min)', 'Target (min)', 'Within target', 'Within target %', 'Average meets target'];
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const line = (r: Partial<KpiRow> & { typeName: string }) => [
    r.typeName, ...(kind === 'response' ? [r.zone === 'INSIDE' ? 'Inside' : r.zone === 'OUTSIDE' ? 'Outside' : ''] : []),
    r.jobs, r.avgMin, r.minMin, r.maxMin, r.targetMin, r.withinTarget, r.withinPct,
    r.avgMeetsTarget == null ? '' : r.avgMeetsTarget ? 'Yes' : 'No',
  ].map(cell).join(',');
  return [head.map(cell).join(','), ...report.rows.map(line), line(report.total)].join('\n');
}
