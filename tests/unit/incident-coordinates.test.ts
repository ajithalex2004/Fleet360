/**
 * tests/unit/incident-coordinates.test.ts
 *
 * Incident location from GPS or a map pin:
 *  - parseIncidentCoordinates accepts none or a full valid pair, rejects the rest
 *  - hasIncidentCoordinateColumns caches "present" and re-checks "missing"
 *  - POST /api/incidents stores the point only once the columns exist, still
 *    creates the incident (text location) before that, fills the text from
 *    the point when none was typed, and rejects bad coordinates with a 400
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseIncidentCoordinates, hasIncidentCoordinateColumns, _resetIncidentCoordinateColumnsCacheForTests,
} from '@/lib/incidents/coordinates';

vi.mock('next/server', async () => await import('next/server.js'));

describe('parseIncidentCoordinates', () => {
  it('treats no coordinates as a typed-only location', () => {
    expect(parseIncidentCoordinates({})).toEqual({ ok: true, value: null });
    expect(parseIncidentCoordinates({ latitude: '', longitude: null })).toEqual({ ok: true, value: null });
  });

  it('accepts a GPS fix with accuracy, and numeric strings', () => {
    expect(parseIncidentCoordinates({ latitude: 25.0805, longitude: '55.1403', locationAccuracyM: 12.34, locationSource: 'gps' }))
      .toEqual({ ok: true, value: { latitude: 25.0805, longitude: 55.1403, accuracyM: 12.3, source: 'GPS' } });
  });

  it('defaults the source to MAP and the accuracy to null', () => {
    expect(parseIncidentCoordinates({ latitude: 24.45, longitude: 54.38 }))
      .toEqual({ ok: true, value: { latitude: 24.45, longitude: 54.38, accuracyM: null, source: 'MAP' } });
  });

  it.each([
    [{ latitude: 25 }, 'together'],
    [{ latitude: 91, longitude: 55 }, 'latitude must be'],
    [{ latitude: 25, longitude: 181 }, 'longitude must be'],
    [{ latitude: 'abc', longitude: 55 }, 'latitude must be'],
    [{ latitude: 0, longitude: 0 }, '0,0'],
    [{ latitude: 25, longitude: 55, locationSource: 'GUESS' }, 'locationSource'],
    [{ latitude: 25, longitude: 55, locationAccuracyM: -3 }, 'locationAccuracyM'],
  ])('rejects %j', (body, msg) => {
    const r = parseIncidentCoordinates(body as Record<string, unknown>);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.error).toContain(msg);
  });
});

describe('hasIncidentCoordinateColumns', () => {
  beforeEach(() => _resetIncidentCoordinateColumnsCacheForTests());
  afterEach(() => { vi.useRealTimers(); });

  it('caches a positive answer', async () => {
    const db = { $queryRawUnsafe: vi.fn(async () => [{ n: 4n }]) };
    expect(await hasIncidentCoordinateColumns(db as never)).toBe(true);
    expect(await hasIncidentCoordinateColumns(db as never)).toBe(true);
    expect(db.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  });

  it('keeps column sets on the same table apart', async () => {
    // Zone columns missing, coordinate columns present, on the same table.
    const db = { $queryRawUnsafe: vi.fn(async (_sql: string, _schema: string, _table: string, cols: string[]) =>
      [{ n: cols.includes('in_zone') ? 0 : cols.length }]) };
    const { hasColumns, INCIDENT_COORDINATE_COLUMNS } = await import('@/lib/incidents/coordinates');
    const { INCIDENT_ZONE_COLUMNS } = await import('@/lib/incidents/zone');
    expect(await hasColumns(db as never, INCIDENT_ZONE_COLUMNS)).toBe(false);
    expect(await hasColumns(db as never, INCIDENT_COORDINATE_COLUMNS)).toBe(true);
  });

  it('re-checks a missing answer after five minutes, and treats errors as missing', async () => {
    vi.useFakeTimers();
    const db = { $queryRawUnsafe: vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue([{ n: 4 }]) };
    expect(await hasIncidentCoordinateColumns(db as never)).toBe(false);
    expect(await hasIncidentCoordinateColumns(db as never)).toBe(false);
    expect(db.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(await hasIncidentCoordinateColumns(db as never)).toBe(true);
  });
});

// ── POST /api/incidents ──────────────────────────────────────────────────────

const state = vi.hoisted(() => ({
  columns: 4,
  inserts: [] as Array<{ sql: string; args: unknown[] }>,
  zones: [] as unknown[],
}));
const tx = vi.hoisted(() => ({
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    // hasColumns(schema, table, columns[]): answer "all present" (the set's length) or none.
    if (/information_schema\.columns/.test(sql)) return [{ n: BigInt(state.columns ? (args[2] as string[]).length : 0) }];
    if (/FROM spatial\.places/.test(sql)) return state.zones;
    if (/INSERT INTO operations\.incidents/.test(sql)) { state.inserts.push({ sql, args }); return [{ id: 'inc-new' }]; }
    return [];
  },
  $executeRawUnsafe: async () => 1,
}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: typeof tx) => Promise<T>) => fn(tx),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));

describe('POST /api/incidents with a location point', () => {
  beforeEach(() => {
    _resetIncidentCoordinateColumnsCacheForTests();
    state.columns = 4;
    state.inserts = [];
    state.zones = [];
  });

  const post = async (body: Record<string, unknown>) => {
    const { NextRequest } = await import('next/server');
    const { POST } = await import('@/app/api/incidents/route');
    const res = await POST(new NextRequest('http://x/api/incidents', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const insertedValue = (column: string) => {
    const { sql, args } = state.inserts[0];
    const cols = sql.match(/\(id, ([^)]*), status/)![1].split(', ');
    return cols.includes(column) ? args[cols.indexOf(column)] : undefined;
  };

  it('stores the GPS point when the columns exist', async () => {
    const r = await post({
      incidentType: 'ACCIDENT', description: 'Rear-end collision', location: 'SZR Exit 41',
      latitude: 25.0805, longitude: 55.1403, locationAccuracyM: 8, locationSource: 'GPS',
    });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(true);
    expect(r.body).toMatchObject({ id: 'inc-new', status: 'NEW' });
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].sql).toContain("'NEW'");
    expect(insertedValue('latitude')).toBe(25.0805);
    expect(insertedValue('longitude')).toBe(55.1403);
    expect(insertedValue('location_accuracy_m')).toBe(8);
    expect(insertedValue('location_source')).toBe('GPS');
    expect(insertedValue('location')).toBe('SZR Exit 41');
    expect(insertedValue('tenant_id')).toBe('tenant-a');
  });

  it('stores the incident source and caller mobile, and rejects bad ones', async () => {
    await post({ incidentType: 'BREAKDOWN', incidentSource: 'POLICE', callerMobile: '050 123 4567' });
    expect(insertedValue('incident_source')).toBe('POLICE');
    expect(insertedValue('caller_mobile')).toBe('0501234567');
    expect((await post({ incidentType: 'BREAKDOWN', incidentSource: 'RADIO' })).status).toBe(400);
  });

  it('records whether the point falls inside an Operational Zone', async () => {
    state.zones = [{ id: 'zone-1', shape: 'CIRCLE', center_lat: 25.08, center_lng: 55.14, radius_m: 3000, polygon: null }];
    await post({ incidentType: 'ACCIDENT', latitude: 25.0805, longitude: 55.1403, locationSource: 'GPS' });
    expect(insertedValue('in_zone')).toBe(true);
    expect(insertedValue('zone_place_id')).toBe('zone-1');
    state.inserts = [];
    await post({ incidentType: 'ACCIDENT', latitude: 24.45, longitude: 54.38, locationSource: 'MAP' });
    expect(insertedValue('in_zone')).toBe(false);
    expect(insertedValue('zone_place_id')).toBeNull();
  });

  it('still creates the incident, without the point, before the migration has run', async () => {
    state.columns = 0;
    const r = await post({ incidentType: 'BREAKDOWN', latitude: 25.0805, longitude: 55.1403 });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(false);
    expect(state.inserts[0].sql).not.toContain('latitude');
    // With no typed location, the point is kept as the text location.
    expect(insertedValue('location')).toBe('25.08050, 55.14030');
  });

  it('creates a typed-only incident as before', async () => {
    const r = await post({ incidentType: 'DELAY', location: '  Deira  ' });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(false);
    expect(insertedValue('location')).toBe('Deira');
    expect(insertedValue('latitude')).toBeUndefined();
  });

  it('rejects bad coordinates without inserting anything', async () => {
    const r = await post({ incidentType: 'ACCIDENT', latitude: 25 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('together');
    expect(state.inserts).toHaveLength(0);
  });
});
