/**
 * tests/unit/incident-kpi.test.ts
 *
 * Response KPI / Clearing KPI (IMS guide 6.6 / 6.1), incident types and zones:
 *  - responseKpi groups by type and inside / outside zone against the matching
 *    target; clearingKpi by type against the clearance target; totals; CSV
 *  - mergeTypes overlays saved types on the built-ins; parseTypeInput validates
 *  - zoneContaining handles circles and polygons (array and GeoJSON forms)
 *  - GET /api/incidents/kpi validates dates, queries the range, exports CSV
 *  - PUT /api/incidents/types validates, needs the migration, and upserts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearingKpi, kpiCsv, responseKpi, type KpiDispatchRow } from '@/lib/incidents/kpi';
import { BUILT_IN_TYPES, mergeTypes, parseTypeInput, typeCodeFromName } from '@/lib/incidents/types';
import { zoneContaining } from '@/lib/incidents/zone';

vi.mock('next/server', async () => await import('next/server.js'));

const at = (hhmm: string) => `2026-07-01T${hhmm}:00Z`;
const job = (type: string, inZone: boolean | null, moving: string, reached: string, completed: string | null = null): KpiDispatchRow =>
  ({ incident_type: type, in_zone: inZone, moving_at: at(moving), reached_at: at(reached), completed_at: completed ? at(completed) : null });

describe('responseKpi', () => {
  it('averages response per type and zone against the inside / outside target', () => {
    // ACCIDENT built-in targets: 15 inside, 25 outside.
    const r = responseKpi([
      job('ACCIDENT', true, '10:00', '10:10'),   // 10 min inside
      job('ACCIDENT', true, '11:00', '11:20'),   // 20 min inside
      job('ACCIDENT', false, '12:00', '12:24'),  // 24 min outside
      job('ACCIDENT', null, '13:00', '13:30'),   // no point → outside, 30 min
      { incident_type: 'ACCIDENT', in_zone: true, moving_at: null, reached_at: at('09:00'), completed_at: null }, // not measurable
    ], BUILT_IN_TYPES);
    expect(r.rows).toEqual([
      expect.objectContaining({ typeCode: 'ACCIDENT', zone: 'INSIDE', jobs: 2, avgMin: 15, minMin: 10, maxMin: 20, targetMin: 15, withinTarget: 1, withinPct: 50, avgMeetsTarget: true }),
      expect.objectContaining({ typeCode: 'ACCIDENT', zone: 'OUTSIDE', jobs: 2, avgMin: 27, targetMin: 25, withinTarget: 1, avgMeetsTarget: false }),
    ]);
    expect(r.total).toMatchObject({ jobs: 4, avgMin: 21, withinTarget: 2, withinPct: 50 });
  });

  it('reports a type without a target as having none', () => {
    const r = responseKpi([job('DEBRIS_REMOVAL', true, '10:00', '10:05')], BUILT_IN_TYPES);
    expect(r.rows[0]).toMatchObject({ typeName: 'Debris removal', targetMin: null, withinPct: null, avgMeetsTarget: null });
  });
});

describe('clearingKpi', () => {
  it('averages clearance per type against the clearance target and exports CSV', () => {
    // BREAKDOWN clearance target: 40.
    const r = clearingKpi([
      job('BREAKDOWN', true, '10:00', '10:10', '10:40'),  // 30
      job('BREAKDOWN', false, '11:00', '11:10', '12:00'), // 50
      job('BREAKDOWN', false, '12:00', '12:10'),          // not completed
    ], BUILT_IN_TYPES);
    expect(r.rows).toEqual([expect.objectContaining({ typeCode: 'BREAKDOWN', jobs: 2, avgMin: 40, targetMin: 40, withinTarget: 1, avgMeetsTarget: true })]);
    expect(r.rows[0]).not.toHaveProperty('zone');
    const csv = kpiCsv('clearance', r).split('\n');
    expect(csv[0]).toBe('Incident type,Jobs,Average (min),Min (min),Max (min),Target (min),Within target,Within target %,Average meets target');
    expect(csv[1]).toBe('Breakdown,2,40,30,50,40,1,50,Yes');
    expect(csv[2].startsWith('All types,2,40')).toBe(true);
  });
});

describe('incident types', () => {
  it('overlays saved types on the built-ins and adds new ones', () => {
    const merged = mergeTypes([
      { code: 'ACCIDENT', name: 'Accident', name_ar: null, response_kpi_inside_min: 12, response_kpi_outside_min: 20, clearance_kpi_min: 40, active: true, sort_order: 10 },
      { code: 'DEBRIS_REMOVAL', name: 'Debris removal', name_ar: 'إزالة الحطام', response_kpi_inside_min: 20, response_kpi_outside_min: 30, clearance_kpi_min: 25, active: true, sort_order: 15 },
      { code: 'DELAY', name: 'Delay', name_ar: null, response_kpi_inside_min: null, response_kpi_outside_min: null, clearance_kpi_min: null, active: false, sort_order: 30 },
    ]);
    expect(merged.map((t) => t.code)).toEqual(['ACCIDENT', 'DEBRIS_REMOVAL', 'BREAKDOWN', 'DELAY', 'MEDICAL', 'PASSENGER_COMPLAINT', 'OTHER']);
    expect(merged[0]).toMatchObject({ responseKpiInsideMin: 12, builtIn: true, stored: true });
    expect(merged[1]).toMatchObject({ builtIn: false, stored: true });
    expect(merged.find((t) => t.code === 'DELAY')?.active).toBe(false);
    expect(merged.find((t) => t.code === 'MEDICAL')).toMatchObject({ stored: false, responseKpiInsideMin: 10 });
  });

  it('validates the settings form', () => {
    expect(typeCodeFromName('  Traffic light failure! ')).toBe('TRAFFIC_LIGHT_FAILURE');
    expect(parseTypeInput({ name: 'Supply fuel', responseKpiInsideMin: '20', responseKpiOutsideMin: 30, clearanceKpiMin: '' }))
      .toEqual({ ok: true, value: expect.objectContaining({ code: 'SUPPLY_FUEL', responseKpiInsideMin: 20, responseKpiOutsideMin: 30, clearanceKpiMin: null, active: true }) });
    expect(parseTypeInput({ name: '' })).toMatchObject({ ok: false });
    expect(parseTypeInput({ name: 'X', responseKpiInsideMin: 0 })).toMatchObject({ ok: false });
    expect(parseTypeInput({ name: 'X', responseKpiInsideMin: 2.5 })).toMatchObject({ ok: false });
    expect(parseTypeInput({ name: 'X', responseKpiInsideMin: 30, responseKpiOutsideMin: 20 }))
      .toMatchObject({ ok: false, error: expect.stringContaining('outside-zone') });
  });
});

describe('zoneContaining', () => {
  const circle = { id: 'z-circle', shape: 'CIRCLE', center_lat: 24.4539, center_lng: 54.3773, radius_m: 2000, polygon: null };
  const square = [[54.5, 24.5], [54.6, 24.5], [54.6, 24.6], [54.5, 24.6]];
  it('finds the circle or polygon containing the point', () => {
    expect(zoneContaining({ lat: 24.455, lng: 54.378 }, [circle])).toBe('z-circle');
    expect(zoneContaining({ lat: 24.55, lng: 54.55 }, [{ ...circle, id: 'z-poly', shape: 'POLYGON', polygon: square }])).toBe('z-poly');
    expect(zoneContaining({ lat: 24.55, lng: 54.55 }, [{ ...circle, id: 'z-geo', shape: 'POLYGON', polygon: JSON.stringify({ type: 'Polygon', coordinates: [square] }) }])).toBe('z-geo');
    expect(zoneContaining({ lat: 25.2, lng: 55.3 }, [circle, { ...circle, id: 'z-poly', shape: 'POLYGON', polygon: square }])).toBeNull();
  });
});

// ── Routes ──────────────────────────────────────────────────────────────────

const st = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  columns: 6,
  rows: [] as unknown[],
}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (tx: unknown) => Promise<T>) => fn({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
      st.queries.push({ sql, args });
      if (/information_schema\.columns/.test(sql)) return [{ n: BigInt(st.columns) }];
      if (/FROM operations\.incident_dispatches d/.test(sql)) return st.rows;
      return [];
    },
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { st.executes.push({ sql, args }); return 1; },
  }),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
// Every information_schema check answers "all columns present" when columns=6
// (dispatch: 6, incident lifecycle: 3, zone: 2, types: 6) — hasColumns needs n === length.
vi.mock('@/lib/incidents/coordinates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/coordinates')>('@/lib/incidents/coordinates');
  return { ...actual, hasColumns: async () => st.columns > 0 };
});

import { NextRequest } from 'next/server';

beforeEach(() => { st.queries = []; st.executes = []; st.columns = 6; st.rows = []; });

describe('GET /api/incidents/kpi', () => {
  const get = async (qs: string) => {
    const { GET } = await import('@/app/api/incidents/kpi/route');
    return GET(new NextRequest(`http://x/api/incidents/kpi?${qs}`));
  };

  it('builds the response report for the date range', async () => {
    st.rows = [job('ACCIDENT', true, '10:00', '10:12')];
    const res = await get('report=response&from=2026-07-01&to=2026-07-31');
    const body = await res.json();
    expect(body).toMatchObject({ available: true, report: 'response', from: '2026-07-01', to: '2026-07-31', zoneTracked: true });
    expect(body.rows[0]).toMatchObject({ typeCode: 'ACCIDENT', zone: 'INSIDE', avgMin: 12, avgMeetsTarget: true });
    const q = st.queries.find((x) => /FROM operations\.incident_dispatches d/.test(x.sql))!;
    expect(q.sql).toContain('i.in_zone');
    expect(q.args).toEqual(['tenant-a', '2026-07-01', '2026-07-31']);
  });

  it('exports CSV and rejects bad ranges', async () => {
    st.rows = [job('BREAKDOWN', false, '10:00', '10:10', '10:30')];
    const csv = await get('report=clearance&from=2026-07-01&to=2026-07-31&format=csv');
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.headers.get('content-disposition')).toContain('clearing-kpi-2026-07-01-to-2026-07-31.csv');
    expect((await csv.text()).replace(/^\uFEFF/, '').split('\n')[1]).toBe('Breakdown,1,20,20,20,40,1,100,Yes');
    expect((await get('from=2026-07-31&to=2026-07-01')).status).toBe(400);
    expect((await get('from=yesterday')).status).toBe(400);
  });

  it('says so before the dispatch migration has run', async () => {
    st.columns = 0;
    expect(await (await get('report=response')).json()).toMatchObject({ available: false });
  });
});

describe('PUT /api/incidents/types', () => {
  const put = async (body: unknown) => {
    const { PUT } = await import('@/app/api/incidents/types/route');
    const res = await PUT(new NextRequest('http://x/api/incidents/types', { method: 'PUT', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };

  it('upserts a type with its targets', async () => {
    const r = await put({ name: 'Debris removal', nameAr: 'إزالة الحطام', responseKpiInsideMin: 20, responseKpiOutsideMin: 30, clearanceKpiMin: 25 });
    expect(r.status).toBe(200);
    const ins = st.executes.find((e) => /INSERT INTO operations\.incident_types/.test(e.sql))!;
    expect(ins.sql).toContain('ON CONFLICT (tenant_id, code) DO UPDATE');
    expect(ins.args).toEqual(['tenant-a', 'DEBRIS_REMOVAL', 'Debris removal', 'إزالة الحطام', 20, 30, 25, true, 100]);
  });

  it('validates, and needs the migration', async () => {
    expect((await put({ name: '' })).status).toBe(400);
    st.columns = 0;
    expect((await put({ name: 'Supply fuel' })).status).toBe(503);
    expect(st.executes).toHaveLength(0);
  });
});
