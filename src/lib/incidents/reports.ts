/**
 * Incident reports from the IMS Operator User Guide, section 6:
 *   daily     — 6.2 Daily Incident Summary: incidents per day and type
 *   delayed   — 6.3 Delayed Incident Summary: jobs over their response or
 *               clearance target, or with a delay reason
 *   incident  — 6.4 Incident Report: each incident's status timeline,
 *               life span, response and clearance time, outcome
 *   source    — 6.5 Incident Source Report: incidents per vehicle by source
 *   vehicle   — 6.7 RSP Vehicle Report: jobs per vehicle and type with
 *               average response and clearance
 *   shift     — 6.8 Shift Report: incidents per type in each shift
 * (6.1 Clearing KPI and 6.6 Response KPI are in ./kpi.)
 *
 * Input: one row per dispatched vehicle, or one row with no dispatch for an
 * incident never dispatched. Pure; every builder returns the same table
 * shape, which the UI renders and tableCsv exports.
 */
import { dispatchTimes, isLiveDispatch, normalizeIncidentStatus } from '@/lib/incidents/dispatch-lifecycle';
import type { IncidentTypeDef } from '@/lib/incidents/types';
import { INCIDENT_SOURCES, sourceLabel } from '@/lib/incidents/source';

type When = string | Date | null;

export interface ReportDataRow {
  incident_id: string;
  incident_no: string | null;
  incident_type: string | null;
  incident_source: string | null;
  incident_status: string | null;
  in_zone: boolean | null;
  incident_date: When;
  created_at: When;
  incident_completed_at: When;
  cancelled_at: When;
  cancel_reason: string | null;
  dispatch_id: string | null;
  vehicle_id: string | null;
  vehicle_label: string | null;
  dispatch_status: string | null;
  dispatched_at: When;
  job_received_at: When;
  accepted_at: When;
  moving_at: When;
  reached_at: When;
  completed_at: When;
  delay_reason: string | null;
}

export type Cell = string | number | null;
export interface ReportColumn { key: string; label: string; numeric?: boolean }
export interface ReportTable {
  report: ReportKind;
  title: string;
  description: string;
  columns: ReportColumn[];
  rows: Array<Record<string, Cell>>;
  totals?: Record<string, Cell>;
}

export const REPORT_KINDS = ['daily', 'delayed', 'incident', 'source', 'vehicle', 'shift'] as const;
export type ReportKind = typeof REPORT_KINDS[number];

export interface ShiftDef { name: string; start: string } // "HH:MM", local time
export const DEFAULT_SHIFTS: ShiftDef[] = [
  { name: 'Morning', start: '06:00' },
  { name: 'Evening', start: '14:00' },
  { name: 'Night',   start: '22:00' },
];
export const DEFAULT_TIMEZONE = 'Asia/Dubai';

export interface ReportOptions { timeZone?: string; shifts?: ShiftDef[] }

// ── helpers ─────────────────────────────────────────────────────────────────

const round1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

function localParts(when: When, timeZone: string): { date: string; minutes: number; text: string } | null {
  if (!when) return null;
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    text: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`,
  };
}
const localText = (when: When, tz: string) => localParts(when, tz)?.text ?? null;

function typeNamer(types: readonly IncidentTypeDef[]) {
  const m = new Map(types.map((t) => [t.code, t]));
  return {
    name: (code: string | null) => {
      const c = (code ?? 'OTHER').toUpperCase();
      return m.get(c)?.name ?? c.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (x) => x.toUpperCase());
    },
    def: (code: string | null) => m.get((code ?? 'OTHER').toUpperCase()),
  };
}

const live = (r: ReportDataRow) => !!r.dispatch_id && isLiveDispatch(r.dispatch_status ?? '');

/** Rows grouped by incident, in first-seen order. */
function byIncident(rows: readonly ReportDataRow[]): ReportDataRow[][] {
  const m = new Map<string, ReportDataRow[]>();
  for (const r of rows) {
    if (!m.has(r.incident_id)) m.set(r.incident_id, []);
    m.get(r.incident_id)!.push(r);
  }
  return [...m.values()];
}

function outcome(r: ReportDataRow): 'Completed' | 'Cancelled' | 'Open' {
  const s = normalizeIncidentStatus(r.incident_status);
  return s === 'COMPLETED' ? 'Completed' : s === 'CANCELLED' ? 'Cancelled' : 'Open';
}

// ── 6.2 Daily Incident Summary ──────────────────────────────────────────────

export function dailySummary(rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[], opts: ReportOptions = {}): ReportTable {
  const tz = opts.timeZone ?? DEFAULT_TIMEZONE;
  const t = typeNamer(types);
  const groups = new Map<string, { date: string; type: string; incidents: number; completed: number; cancelled: number; open: number }>();
  for (const inc of byIncident(rows)) {
    const r = inc[0];
    const date = localParts(r.incident_date ?? r.created_at, tz)?.date ?? 'Unknown';
    const type = t.name(r.incident_type);
    const key = `${date}|${type}`;
    if (!groups.has(key)) groups.set(key, { date, type, incidents: 0, completed: 0, cancelled: 0, open: 0 });
    const g = groups.get(key)!;
    g.incidents++;
    const o = outcome(r);
    if (o === 'Completed') g.completed++; else if (o === 'Cancelled') g.cancelled++; else g.open++;
  }
  const out = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type));
  const sum = (k: 'incidents' | 'completed' | 'cancelled' | 'open') => out.reduce((n, g) => n + g[k], 0);
  return {
    report: 'daily', title: 'Daily Incident Summary',
    description: 'Incidents per day and incident type, with how many were completed, cancelled or are still open.',
    columns: [
      { key: 'date', label: 'Date' }, { key: 'type', label: 'Incident type' },
      { key: 'incidents', label: 'Incidents', numeric: true }, { key: 'completed', label: 'Completed', numeric: true },
      { key: 'cancelled', label: 'Cancelled', numeric: true }, { key: 'open', label: 'Open', numeric: true },
    ],
    rows: out,
    totals: { date: 'Total', type: '', incidents: sum('incidents'), completed: sum('completed'), cancelled: sum('cancelled'), open: sum('open') },
  };
}

// ── 6.3 Delayed Incident Summary ────────────────────────────────────────────

export function delayedSummary(rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[], opts: ReportOptions = {}): ReportTable {
  const tz = opts.timeZone ?? DEFAULT_TIMEZONE;
  const t = typeNamer(types);
  const out: Array<Record<string, Cell>> = [];
  for (const r of rows) {
    if (!live(r)) continue;
    const { responseMin, clearanceMin } = dispatchTimes(r);
    const def = t.def(r.incident_type);
    const responseTarget = (r.in_zone ? def?.responseKpiInsideMin : def?.responseKpiOutsideMin) ?? null;
    const clearanceTarget = def?.clearanceKpiMin ?? null;
    const lateResponse = responseMin != null && responseTarget != null && responseMin > responseTarget;
    const lateClearance = clearanceMin != null && clearanceTarget != null && clearanceMin > clearanceTarget;
    if (!lateResponse && !lateClearance && !r.delay_reason) continue;
    out.push({
      incident: r.incident_no ?? r.incident_id.slice(0, 8),
      reported: localText(r.created_at, tz),
      type: t.name(r.incident_type),
      vehicle: r.vehicle_label,
      response: responseMin, responseTarget,
      clearance: clearanceMin, clearanceTarget,
      over: [lateResponse && 'Response', lateClearance && 'Clearance'].filter(Boolean).join(' + ') || '—',
      delayReason: r.delay_reason ?? '—',
    });
  }
  out.sort((a, b) => String(a.reported ?? '').localeCompare(String(b.reported ?? '')));
  return {
    report: 'delayed', title: 'Delayed Incident Summary',
    description: 'Jobs whose response or clearance time went over the incident type’s target, or that recorded a delay reason.',
    columns: [
      { key: 'incident', label: 'Incident' }, { key: 'reported', label: 'Reported' }, { key: 'type', label: 'Incident type' },
      { key: 'vehicle', label: 'Vehicle' },
      { key: 'response', label: 'Response (min)', numeric: true }, { key: 'responseTarget', label: 'Response target', numeric: true },
      { key: 'clearance', label: 'Clearance (min)', numeric: true }, { key: 'clearanceTarget', label: 'Clearance target', numeric: true },
      { key: 'over', label: 'Over target' }, { key: 'delayReason', label: 'Delay reason' },
    ],
    rows: out,
    totals: { incident: 'Total', reported: `${out.length} job${out.length === 1 ? '' : 's'}` },
  };
}

// ── 6.4 Incident Report ─────────────────────────────────────────────────────

export function incidentReport(rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[], opts: ReportOptions = {}): ReportTable {
  const tz = opts.timeZone ?? DEFAULT_TIMEZONE;
  const t = typeNamer(types);
  const out = byIncident(rows).map((inc) => {
    const r = inc[0];
    const vehicles = inc.filter(live);
    // The first vehicle that reached the site gives the response / clearance times.
    const lead = [...vehicles].sort((a, b) => new Date(a.reached_at ?? 8.64e15).getTime() - new Date(b.reached_at ?? 8.64e15).getTime())[0];
    const times = lead ? dispatchTimes(lead) : { responseMin: null, clearanceMin: null };
    const o = outcome(r);
    const end = o === 'Completed' ? r.incident_completed_at ?? lead?.completed_at ?? null : o === 'Cancelled' ? r.cancelled_at : null;
    const span = end && r.created_at ? Math.round((new Date(end).getTime() - new Date(r.created_at).getTime()) / 6000) / 10 : null;
    const first = (k: keyof ReportDataRow) => {
      const ts = vehicles.map((v) => v[k] as When).filter(Boolean).map((v) => new Date(v as string | Date).getTime());
      return ts.length ? localText(new Date(Math.min(...ts)), tz) : null;
    };
    return {
      incident: r.incident_no ?? r.incident_id.slice(0, 8),
      reported: localText(r.created_at, tz),
      type: t.name(r.incident_type),
      source: sourceLabel(r.incident_source),
      vehicles: vehicles.map((v) => v.vehicle_label ?? '').filter(Boolean).join(', ') || '—',
      dispatched: first('dispatched_at'), received: first('job_received_at'), accepted: first('accepted_at'),
      moving: first('moving_at'), reached: first('reached_at'),
      ended: localText(end, tz),
      outcome: o,
      lifeSpan: span != null && span >= 0 ? span : null,
      response: times.responseMin, clearance: times.clearanceMin,
      cancelReason: o === 'Cancelled' ? r.cancel_reason ?? '—' : null,
    } as Record<string, Cell>;
  }).sort((a, b) => String(a.reported ?? '').localeCompare(String(b.reported ?? '')));
  return {
    report: 'incident', title: 'Incident Report',
    description: 'Each incident from report to completion or cancellation: when each stage was first reached, the life span, and the response and clearance time of the first vehicle on site.',
    columns: [
      { key: 'incident', label: 'Incident' }, { key: 'reported', label: 'Reported' }, { key: 'type', label: 'Type' },
      { key: 'source', label: 'Source' }, { key: 'vehicles', label: 'Vehicles' },
      { key: 'dispatched', label: 'Dispatched' }, { key: 'received', label: 'Job received' }, { key: 'accepted', label: 'Accepted' },
      { key: 'moving', label: 'Moving' }, { key: 'reached', label: 'Reached' }, { key: 'ended', label: 'Completed / cancelled' },
      { key: 'outcome', label: 'Outcome' }, { key: 'lifeSpan', label: 'Life span (min)', numeric: true },
      { key: 'response', label: 'Response (min)', numeric: true }, { key: 'clearance', label: 'Clearance (min)', numeric: true },
      { key: 'cancelReason', label: 'Cancel reason' },
    ],
    rows: out,
    totals: { incident: 'Total', reported: `${out.length} incident${out.length === 1 ? '' : 's'}` },
  };
}

// ── 6.5 Incident Source Report ──────────────────────────────────────────────

const SOURCE_KEYS = [...INCIDENT_SOURCES.map((s) => s.code as string), 'UNKNOWN'];

export function sourceReport(rows: readonly ReportDataRow[]): ReportTable {
  const perVehicle = new Map<string, { label: string; counts: Record<string, Set<string>> }>();
  const add = (key: string, label: string, source: string, incidentId: string) => {
    if (!perVehicle.has(key)) perVehicle.set(key, { label, counts: Object.fromEntries(SOURCE_KEYS.map((s) => [s, new Set<string>()])) });
    perVehicle.get(key)!.counts[source].add(incidentId);
  };
  for (const inc of byIncident(rows)) {
    const source = inc[0].incident_source && SOURCE_KEYS.includes(inc[0].incident_source) ? inc[0].incident_source : 'UNKNOWN';
    const vehicles = inc.filter(live);
    if (vehicles.length === 0) add('__none', 'Not dispatched', source, inc[0].incident_id);
    for (const v of vehicles) add(v.vehicle_id ?? '__unknown', v.vehicle_label ?? 'Unknown vehicle', source, v.incident_id);
  }
  const out = [...perVehicle.entries()].map(([key, v]) => {
    const row: Record<string, Cell> = { vehicle: v.label };
    let total = 0;
    for (const s of SOURCE_KEYS) { row[s] = v.counts[s].size; total += v.counts[s].size; }
    row.total = total;
    return { key, row };
  }).sort((a, b) => (a.key === '__none' ? 1 : b.key === '__none' ? -1 : String(a.row.vehicle).localeCompare(String(b.row.vehicle))))
    .map((x) => x.row);
  const totals: Record<string, Cell> = { vehicle: 'Total' };
  for (const k of [...SOURCE_KEYS, 'total']) totals[k] = out.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  return {
    report: 'source', title: 'Incident Source Report',
    description: 'Incidents each vehicle attended, by who reported them. An incident with two vehicles counts once for each.',
    columns: [
      { key: 'vehicle', label: 'Vehicle' },
      ...INCIDENT_SOURCES.map((s) => ({ key: s.code, label: s.label, numeric: true })),
      { key: 'UNKNOWN', label: 'Not recorded', numeric: true },
      { key: 'total', label: 'Total', numeric: true },
    ],
    rows: out,
    totals,
  };
}

// ── 6.7 RSP Vehicle Report ──────────────────────────────────────────────────

export function vehicleReport(rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[]): ReportTable {
  const t = typeNamer(types);
  const groups = new Map<string, { vehicle: string; type: string; jobs: number; response: number[]; clearance: number[] }>();
  for (const r of rows) {
    if (!live(r) || r.dispatch_status !== 'COMPLETED') continue;
    const vehicle = r.vehicle_label ?? 'Unknown vehicle';
    const type = t.name(r.incident_type);
    const key = `${r.vehicle_id}|${type}`;
    if (!groups.has(key)) groups.set(key, { vehicle, type, jobs: 0, response: [], clearance: [] });
    const g = groups.get(key)!;
    g.jobs++;
    const { responseMin, clearanceMin } = dispatchTimes(r);
    if (responseMin != null) g.response.push(responseMin);
    if (clearanceMin != null) g.clearance.push(clearanceMin);
  }
  const list = [...groups.values()].sort((a, b) => a.vehicle.localeCompare(b.vehicle) || a.type.localeCompare(b.type));
  const allR = list.flatMap((g) => g.response);
  const allC = list.flatMap((g) => g.clearance);
  return {
    report: 'vehicle', title: 'Vehicle Report',
    description: 'Completed jobs per response vehicle and incident type, with the average response and clearance time.',
    columns: [
      { key: 'vehicle', label: 'Vehicle' }, { key: 'type', label: 'Incident type' },
      { key: 'jobs', label: 'Jobs completed', numeric: true },
      { key: 'avgResponse', label: 'Avg response (min)', numeric: true }, { key: 'avgClearance', label: 'Avg clearance (min)', numeric: true },
    ],
    rows: list.map((g) => ({ vehicle: g.vehicle, type: g.type, jobs: g.jobs, avgResponse: avg(g.response), avgClearance: avg(g.clearance) })),
    totals: { vehicle: 'All vehicles', type: '', jobs: list.reduce((n, g) => n + g.jobs, 0), avgResponse: avg(allR), avgClearance: avg(allC) },
  };
}

// ── 6.8 Shift Report ────────────────────────────────────────────────────────

const toMinutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** Validates shift start times: 1-6 shifts, distinct HH:MM times. Sorted by start. */
export function parseShifts(input: unknown): { ok: true; shifts: ShiftDef[] } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, shifts: DEFAULT_SHIFTS };
  const list = typeof input === 'string'
    ? input.split(',').map((s) => { const [name, start] = s.split('@'); return { name: name?.trim(), start: start?.trim() }; })
    : input;
  if (!Array.isArray(list) || list.length < 1 || list.length > 6) return { ok: false, error: 'Give between 1 and 6 shifts' };
  const shifts: ShiftDef[] = [];
  for (const s of list as Array<{ name?: string; start?: string }>) {
    const mins = toMinutes(s.start ?? '');
    if (!s.name || !Number.isFinite(mins) || mins < 0 || mins >= 1440) return { ok: false, error: 'Each shift needs a name and a start time (HH:MM)' };
    shifts.push({ name: s.name, start: s.start! });
  }
  shifts.sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  if (new Set(shifts.map((s) => toMinutes(s.start))).size !== shifts.length) return { ok: false, error: 'Shift start times must differ' };
  return { ok: true, shifts };
}

/** The shift a local time of day falls in (the last shift wraps past midnight). */
export function shiftFor(minutes: number, shifts: readonly ShiftDef[]): string {
  let current = shifts[shifts.length - 1].name;
  for (const s of shifts) if (minutes >= toMinutes(s.start)) current = s.name;
  return current;
}

export function shiftReport(rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[], opts: ReportOptions = {}): ReportTable {
  const tz = opts.timeZone ?? DEFAULT_TIMEZONE;
  const shifts = opts.shifts ?? DEFAULT_SHIFTS;
  const t = typeNamer(types);
  const groups = new Map<string, Record<string, number>>();
  for (const inc of byIncident(rows)) {
    const r = inc[0];
    const local = localParts(r.created_at ?? r.incident_date, tz);
    if (!local) continue;
    const shift = shiftFor(local.minutes, shifts);
    const type = t.name(r.incident_type);
    if (!groups.has(type)) groups.set(type, {});
    const g = groups.get(type)!;
    g[`${shift}|reported`] = (g[`${shift}|reported`] ?? 0) + 1;
    if (outcome(r) === 'Completed') g[`${shift}|completed`] = (g[`${shift}|completed`] ?? 0) + 1;
  }
  const cols: ReportColumn[] = [{ key: 'type', label: 'Incident type' }];
  for (const s of shifts) {
    cols.push({ key: `${s.name}|reported`, label: `${s.name} reported`, numeric: true });
    cols.push({ key: `${s.name}|completed`, label: `${s.name} completed`, numeric: true });
  }
  cols.push({ key: 'total', label: 'Total reported', numeric: true });
  const out = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([type, g]) => {
    const row: Record<string, Cell> = { type };
    let total = 0;
    for (const s of shifts) {
      row[`${s.name}|reported`] = g[`${s.name}|reported`] ?? 0;
      row[`${s.name}|completed`] = g[`${s.name}|completed`] ?? 0;
      total += Number(row[`${s.name}|reported`]);
    }
    row.total = total;
    return row;
  });
  const totals: Record<string, Cell> = { type: 'Total' };
  for (const c of cols.slice(1)) totals[c.key] = out.reduce((n, r) => n + Number(r[c.key] ?? 0), 0);
  return {
    report: 'shift', title: 'Shift Report',
    description: `Incidents per type by the shift they were reported in (${shifts.map((s) => `${s.name} from ${s.start}`).join(', ')}; ${tz} time), and how many of them were completed.`,
    columns: cols,
    rows: out,
    totals,
  };
}

// ── dispatcher + CSV ────────────────────────────────────────────────────────

export function buildReport(kind: ReportKind, rows: readonly ReportDataRow[], types: readonly IncidentTypeDef[], opts: ReportOptions = {}): ReportTable {
  switch (kind) {
    case 'daily':    return dailySummary(rows, types, opts);
    case 'delayed':  return delayedSummary(rows, types, opts);
    case 'incident': return incidentReport(rows, types, opts);
    case 'source':   return sourceReport(rows);
    case 'vehicle':  return vehicleReport(rows, types);
    case 'shift':    return shiftReport(rows, types, opts);
  }
}

/** CSV of the table (Excel opens it): header, rows, totals. */
export function tableCsv(table: ReportTable): string {
  const cell = (v: Cell | undefined) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const line = (r: Record<string, Cell>) => table.columns.map((c) => cell(r[c.key])).join(',');
  return [table.columns.map((c) => cell(c.label)).join(','), ...table.rows.map(line), ...(table.totals ? [line(table.totals)] : [])].join('\n');
}
