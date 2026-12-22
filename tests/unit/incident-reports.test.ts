/**
 * tests/unit/incident-reports.test.ts
 *
 * The IMS guide's incident reports (src/lib/incidents/reports.ts) and their
 * API, plus incident source / caller mobile validation:
 *  - daily summary, delayed incidents, incident report, source, vehicle and
 *    shift reports from one row per dispatched vehicle
 *  - shift parsing and the shift a time falls in (night wraps midnight)
 *  - CSV export
 *  - GET /api/incidents/reports validates its parameters and reads optional
 *    columns only when their migrations have run
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildReport, dailySummary, delayedSummary, incidentReport, parseShifts, shiftFor, shiftReport, sourceReport,
  tableCsv, vehicleReport, type ReportDataRow,
} from '@/lib/incidents/reports';
import { BUILT_IN_TYPES } from '@/lib/incidents/types';
import { parseSourceAndCaller } from '@/lib/incidents/source';

vi.mock('next/server', async () => await import('next/server.js'));

// Times are UTC; Asia/Dubai is UTC+4.
const row = (over: Partial<ReportDataRow>): ReportDataRow => ({
  incident_id: 'inc-1', incident_no: 'INC-1', incident_type: 'ACCIDENT', incident_source: 'POLICE',
  incident_status: 'COMPLETED', in_zone: true,
  incident_date: '2026-07-01T00:00:00Z', created_at: '2026-07-01T05:30:00Z', // 09:30 Dubai, morning
  incident_completed_at: '2026-07-01T06:20:00Z', cancelled_at: null, cancel_reason: null,
  dispatch_id: 'd-1', vehicle_id: 'v-1', vehicle_label: 'RSP-1', dispatch_status: 'COMPLETED',
  dispatched_at: '2026-07-01T05:31:00Z', job_received_at: '2026-07-01T05:32:00Z', accepted_at: '2026-07-01T05:33:00Z',
  moving_at: '2026-07-01T05:35:00Z', reached_at: '2026-07-01T05:47:00Z', completed_at: '2026-07-01T06:20:00Z',
  delay_reason: null, ...over,
});

const notDispatched = (over: Partial<ReportDataRow> = {}) => row({
  dispatch_id: null, vehicle_id: null, vehicle_label: null, dispatch_status: null, dispatched_at: null,
  job_received_at: null, accepted_at: null, moving_at: null, reached_at: null, completed_at: null, ...over,
});

const data: ReportDataRow[] = [
  // INC-1 accident, completed by RSP-1: response 12, clearance 33 (target 15 / 45) — on time.
  row({}),
  // INC-2 breakdown, two vehicles: RSP-1 completed (response 35 > 30 outside-zone target), RSP-2 rejected.
  row({ incident_id: 'inc-2', incident_no: 'INC-2', incident_type: 'BREAKDOWN', in_zone: false, incident_source: 'CONTROL_ROOM',
    created_at: '2026-07-01T12:00:00Z', // 16:00 Dubai, evening
    dispatch_id: 'd-2', moving_at: '2026-07-01T12:05:00Z', reached_at: '2026-07-01T12:40:00Z', completed_at: '2026-07-01T13:00:00Z',
    incident_completed_at: '2026-07-01T13:00:00Z' }),
  row({ incident_id: 'inc-2', incident_no: 'INC-2', incident_type: 'BREAKDOWN', in_zone: false, incident_source: 'CONTROL_ROOM',
    created_at: '2026-07-01T12:00:00Z', dispatch_id: 'd-3', vehicle_id: 'v-2', vehicle_label: 'RSP-2', dispatch_status: 'REJECTED',
    moving_at: null, reached_at: null, completed_at: null }),
  // INC-3 delay, cancelled before dispatch, next day at 23:30 Dubai (night).
  notDispatched({ incident_id: 'inc-3', incident_no: 'INC-3', incident_type: 'DELAY', incident_source: null,
    incident_status: 'CANCELLED', incident_date: '2026-07-02T00:00:00Z', created_at: '2026-07-02T19:30:00Z',
    incident_completed_at: null, cancelled_at: '2026-07-02T19:45:00Z', cancel_reason: 'Duplicate report' }),
  // INC-4 accident on site with a delay reason, still open.
  row({ incident_id: 'inc-4', incident_no: 'INC-4', incident_status: 'REACHED_LOCATION', dispatch_id: 'd-4', vehicle_id: 'v-2',
    vehicle_label: 'RSP-2', dispatch_status: 'REACHED_LOCATION', completed_at: null, incident_completed_at: null,
    delay_reason: 'Waiting for police', incident_source: 'POLICE' }),
];

describe('daily summary', () => {
  it('counts incidents per day and type with their outcome', () => {
    const t = dailySummary(data, BUILT_IN_TYPES);
    expect(t.rows).toEqual([
      { date: '2026-07-01', type: 'Accident', incidents: 2, completed: 1, cancelled: 0, open: 1 },
      { date: '2026-07-01', type: 'Breakdown', incidents: 1, completed: 1, cancelled: 0, open: 0 },
      { date: '2026-07-02', type: 'Delay', incidents: 1, completed: 0, cancelled: 1, open: 0 },
    ]);
    expect(t.totals).toMatchObject({ incidents: 4, completed: 2, cancelled: 1, open: 1 });
  });
});

describe('delayed incidents', () => {
  it('lists jobs over target or with a delay reason', () => {
    const t = delayedSummary(data, BUILT_IN_TYPES);
    expect(t.rows.map((r) => [r.incident, r.vehicle, r.over, r.delayReason])).toEqual([
      ['INC-4', 'RSP-2', '—', 'Waiting for police'],
      ['INC-2', 'RSP-1', 'Response', '—'],
    ]);
    expect(t.rows[1]).toMatchObject({ response: 35, responseTarget: 30, clearance: 20, clearanceTarget: 40 });
  });
});

describe('incident report', () => {
  it('gives each incident its timeline, life span, times and outcome', () => {
    const t = incidentReport(data, BUILT_IN_TYPES);
    const inc1 = t.rows.find((r) => r.incident === 'INC-1')!;
    expect(inc1).toMatchObject({
      reported: '2026-07-01 09:30', source: 'Police', vehicles: 'RSP-1', moving: '2026-07-01 09:35', reached: '2026-07-01 09:47',
      ended: '2026-07-01 10:20', outcome: 'Completed', lifeSpan: 50, response: 12, clearance: 33, cancelReason: null,
    });
    // The rejected vehicle is not listed.
    expect(t.rows.find((r) => r.incident === 'INC-2')!.vehicles).toBe('RSP-1');
    expect(t.rows.find((r) => r.incident === 'INC-3')).toMatchObject({
      source: 'Not recorded', vehicles: '—', outcome: 'Cancelled', lifeSpan: 15, cancelReason: 'Duplicate report',
    });
    expect(t.rows.find((r) => r.incident === 'INC-4')).toMatchObject({ outcome: 'Open', ended: null, lifeSpan: null });
  });
});

describe('incident source report', () => {
  it('counts incidents per vehicle by source, with undispatched ones apart', () => {
    const t = sourceReport(data);
    expect(t.rows).toEqual([
      expect.objectContaining({ vehicle: 'RSP-1', POLICE: 1, CONTROL_ROOM: 1, total: 2 }),
      expect.objectContaining({ vehicle: 'RSP-2', POLICE: 1, CONTROL_ROOM: 0, total: 1 }), // the rejected INC-2 job does not count
      expect.objectContaining({ vehicle: 'Not dispatched', UNKNOWN: 1, total: 1 }),
    ]);
    expect(t.totals).toMatchObject({ POLICE: 2, CONTROL_ROOM: 1, UNKNOWN: 1, total: 4 });
  });
});

describe('vehicle report', () => {
  it('averages response and clearance of completed jobs per vehicle and type', () => {
    const t = vehicleReport(data, BUILT_IN_TYPES);
    expect(t.rows).toEqual([
      { vehicle: 'RSP-1', type: 'Accident', jobs: 1, avgResponse: 12, avgClearance: 33 },
      { vehicle: 'RSP-1', type: 'Breakdown', jobs: 1, avgResponse: 35, avgClearance: 20 },
    ]);
    expect(t.totals).toMatchObject({ jobs: 2, avgResponse: 23.5, avgClearance: 26.5 });
  });
});

describe('shift report', () => {
  it('parses shift times and places times in them, wrapping past midnight', () => {
    const p = parseShifts('Night@22:00,Morning@06:00,Evening@14:00');
    expect(p).toEqual({ ok: true, shifts: [{ name: 'Morning', start: '06:00' }, { name: 'Evening', start: '14:00' }, { name: 'Night', start: '22:00' }] });
    const shifts = (p as { shifts: { name: string; start: string }[] }).shifts;
    expect(shiftFor(9 * 60, shifts)).toBe('Morning');
    expect(shiftFor(23 * 60 + 30, shifts)).toBe('Night');
    expect(shiftFor(2 * 60, shifts)).toBe('Night');
    expect(parseShifts('Morning@25:00')).toMatchObject({ ok: false });
    expect(parseShifts('A@06:00,B@06:00')).toMatchObject({ ok: false });
  });

  it('counts incidents per type by the shift they were reported in', () => {
    const t = shiftReport(data, BUILT_IN_TYPES);
    expect(t.rows).toEqual([
      expect.objectContaining({ type: 'Accident', 'Morning|reported': 2, 'Morning|completed': 1, total: 2 }),
      expect.objectContaining({ type: 'Breakdown', 'Evening|reported': 1, 'Evening|completed': 1, 'Morning|reported': 0 }),
      expect.objectContaining({ type: 'Delay', 'Night|reported': 1, 'Night|completed': 0 }),
    ]);
  });
});

describe('CSV', () => {
  it('writes header, rows and totals in column order', () => {
    const csv = tableCsv(buildReport('vehicle', data, BUILT_IN_TYPES)).split('\n');
    expect(csv[0]).toBe('Vehicle,Incident type,Jobs completed,Avg response (min),Avg clearance (min)');
    expect(csv[1]).toBe('RSP-1,Accident,1,12,33');
    expect(csv.at(-1)).toBe('All vehicles,,2,23.5,26.5');
  });
});

describe('incident source and caller mobile', () => {
  it('validates both, and both are optional', () => {
    expect(parseSourceAndCaller({})).toEqual({ ok: true, source: null, callerMobile: null });
    expect(parseSourceAndCaller({ incidentSource: 'police', callerMobile: '+971 50-123 4567' }))
      .toEqual({ ok: true, source: 'POLICE', callerMobile: '+971501234567' });
    expect(parseSourceAndCaller({ incidentSource: 'TWITTER' })).toMatchObject({ ok: false });
    expect(parseSourceAndCaller({ callerMobile: 'call me' })).toMatchObject({ ok: false });
  });
});

// ── Route ───────────────────────────────────────────────────────────────────

const st = vi.hoisted(() => ({ present: true, queries: [] as Array<{ sql: string; args: unknown[] }>, rows: [] as unknown[] }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (tx: unknown) => Promise<T>) => fn({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
      st.queries.push({ sql, args });
      return /FROM operations\.incidents i/.test(sql) ? st.rows : [];
    },
  }),
}));
vi.mock('@/lib/tenant-context', () => ({ requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }) }));
vi.mock('@/lib/incidents/coordinates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/coordinates')>('@/lib/incidents/coordinates');
  return { ...actual, hasColumns: async () => st.present };
});

import { NextRequest } from 'next/server';

describe('GET /api/incidents/reports', () => {
  beforeEach(() => { st.present = true; st.queries = []; st.rows = data; });
  const get = async (qs: string) => {
    const { GET } = await import('@/app/api/incidents/reports/route');
    return GET(new NextRequest(`http://x/api/incidents/reports?${qs}`));
  };
  const mainQuery = () => st.queries.find((q) => /FROM operations\.incidents i/.test(q.sql))!;

  it('builds the report for the range, reading the optional columns', async () => {
    const body = await (await get('report=daily&from=2026-07-01&to=2026-07-31')).json();
    expect(body).toMatchObject({ report: 'daily', from: '2026-07-01', to: '2026-07-31', timeZone: 'Asia/Dubai', notes: [] });
    expect(body.rows).toHaveLength(3);
    expect(mainQuery().sql).toContain('LEFT JOIN operations.incident_dispatches d');
    expect(mainQuery().sql).toContain('i.incident_source');
    expect(mainQuery().args).toEqual(['tenant-a', '2026-07-01', '2026-07-31']);
  });

  it('works before the migrations, saying what is missing', async () => {
    st.present = false;
    const body = await (await get('report=source')).json();
    expect(mainQuery().sql).not.toContain('incident_dispatches');
    expect(mainQuery().sql).toContain('NULL::text AS incident_source');
    expect(body.notes.join(' ')).toContain('20261225090000_incident_source_caller');
  });

  it('exports CSV and validates its parameters', async () => {
    const csv = await get('report=shift&from=2026-07-01&to=2026-07-31&format=csv&shifts=Day@07:00,Night@19:00');
    expect(csv.headers.get('content-disposition')).toContain('incident-shift-report-2026-07-01-to-2026-07-31.csv');
    expect((await csv.text()).replace(/^\uFEFF/, '').split('\n')[0]).toBe('Incident type,Day reported,Day completed,Night reported,Night completed,Total reported');
    expect((await get('report=nope')).status).toBe(400);
    expect((await get('report=daily&from=2026-08-01&to=2026-07-01')).status).toBe(400);
    expect((await get('report=daily&tz=Mars/Olympus')).status).toBe(400);
    expect((await get('report=shift&shifts=Morning@99:00')).status).toBe(400);
  });
});
