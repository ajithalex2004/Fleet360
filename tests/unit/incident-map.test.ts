/**
 * tests/unit/incident-map.test.ts
 *
 * The Incidents map: place geometry (geofence pick point), vehicle
 * positions (last ping vs stored position, not-communicating), the track
 * window rules, and the map / track routes with the database mocked.
 * The track route must only read response vehicles.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const db = vi.hoisted(() => ({
  available: true,
  responseVehicles: [] as Array<Record<string, unknown>>,
  dispatch: null as null | Record<string, unknown>,
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  places: [] as Array<Record<string, unknown>>,
  positions: [] as Array<Record<string, unknown>>,
  incidents: [] as Array<Record<string, unknown>>,
  trackVehicle: null as null | Record<string, unknown>,
  pings: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/incidents/coordinates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/coordinates')>('@/lib/incidents/coordinates');
  return { ...actual, hasColumns: async () => true, hasIncidentCoordinateColumns: async () => true };
});
vi.mock('@/lib/incidents/dispatch-db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/dispatch-db')>('@/lib/incidents/dispatch-db');
  return {
    ...actual,
    dispatchAvailable: async () => db.available,
    listResponseVehicles: async () => db.responseVehicles,
    getDispatch: async () => db.dispatch,
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (tx: unknown) => Promise<T>) => fn({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
      db.queries.push({ sql, args });
      if (/FROM spatial\.places/.test(sql)) return db.places;
      if (/FROM fleet\.bus_gps_pings/.test(sql) && !/LATERAL/.test(sql)) return db.pings;
      if (/LATERAL/.test(sql)) return db.positions;
      if (/FROM operations\.incidents/.test(sql)) return db.incidents;
      if (/vehicle_usage = \$3/.test(sql)) return db.trackVehicle ? [db.trackVehicle] : [];
      return [];
    },
    $executeRawUnsafe: async () => 1,
  }),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
}));

import { NextRequest } from 'next/server';
import {
  dispatchWindow, parseTrackWindow, pickPosition, polygonPoints, toMapPlace, trackStats, ONLINE_WINDOW_S,
  type TrackPing,
} from '@/lib/incidents/map';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const req = (url: string) => new NextRequest(`http://x${url}`);
const json = async (res: Response) => ({ status: res.status, body: await res.json() });

beforeEach(() => {
  db.available = true; db.responseVehicles = []; db.dispatch = null; db.queries = [];
  db.places = []; db.positions = []; db.incidents = []; db.trackVehicle = null; db.pings = [];
});

describe('place geometry', () => {
  const square = [{ lat: 24, lng: 54 }, { lat: 24, lng: 55 }, { lat: 25, lng: 55 }, { lat: 25, lng: 54 }];

  it('reads [{lat,lng}] and GeoJSON polygons, and rejects bad ones', () => {
    expect(polygonPoints(square)).toHaveLength(4);
    expect(polygonPoints(JSON.stringify(square))).toHaveLength(4);
    expect(polygonPoints({ type: 'Polygon', coordinates: [[[54, 24], [55, 24], [55, 25], [54, 25]]] })).toEqual([
      { lat: 24, lng: 54 }, { lat: 24, lng: 55 }, { lat: 25, lng: 55 }, { lat: 25, lng: 54 },
    ]);
    expect(polygonPoints(square.slice(0, 2))).toBeNull();
    expect(polygonPoints([{ lat: 'x', lng: 1 }, ...square])).toBeNull();
    expect(polygonPoints('not json')).toBeNull();
  });

  it('gives a geofence the point an incident picked from it should use', () => {
    const base = { id: 'p', name: 'Yard', type: 'GEOFENCE', address: null, center_lat: null, center_lng: null, radius_m: null, polygon: null };
    expect(toMapPlace({ ...base, shape: 'POLYGON', polygon: square })?.center).toEqual({ lat: 24.5, lng: 54.5 });
    expect(toMapPlace({ ...base, shape: 'CIRCLE', center_lat: 24.4, center_lng: 54.3, radius_m: 250 }))
      .toMatchObject({ shape: 'CIRCLE', center: { lat: 24.4, lng: 54.3 }, radiusM: 250 });
    // A circle without a radius is drawn as a point.
    expect(toMapPlace({ ...base, shape: 'CIRCLE', center_lat: 24.4, center_lng: 54.3 })?.shape).toBe('POINT');
    expect(toMapPlace({ ...base, shape: 'POINT', center_lat: 0, center_lng: 0 })).toBeNull();
    expect(toMapPlace({ ...base, shape: 'POLYGON', polygon: null })).toBeNull();
  });
});

describe('geofence as a location source', () => {
  it('accepts a point picked from a geofence', async () => {
    const { parseIncidentCoordinates } = await import('@/lib/incidents/coordinates');
    expect(parseIncidentCoordinates({ latitude: 24.4, longitude: 54.3, locationSource: 'GEOFENCE', locationAccuracyM: 250 }))
      .toEqual({ ok: true, value: { latitude: 24.4, longitude: 54.3, accuracyM: 250, source: 'GEOFENCE' } });
  });
});

describe('vehicle positions', () => {
  const ping = (secondsAgo: number) => ({
    vehicle_id: 'v1', ping_lat: 24.45, ping_lng: 54.37, speed_kmh: 42, heading_deg: 90,
    occurred_at: new Date(NOW - secondsAgo * 1000),
  });

  it('uses the last GPS ping and says whether the unit is still reporting', () => {
    expect(pickPosition(ping(60), NOW)).toMatchObject({ position: { lat: 24.45, lng: 54.37 }, speedKmh: 42, online: true });
    expect(pickPosition(ping(ONLINE_WINDOW_S + 1), NOW).online).toBe(false);
  });

  it('falls back to the stored vehicle position, which never counts as reporting', () => {
    const stored = { vehicle_id: 'v1', ping_lat: null, ping_lng: null, speed_kmh: null, heading_deg: null, occurred_at: null,
      current_lat: 24.5, current_lng: 54.4, updated_at: new Date(NOW - 5000) };
    expect(pickPosition(stored, NOW)).toMatchObject({ position: { lat: 24.5, lng: 54.4 }, online: false, speedKmh: null });
  });

  it('has no position when neither is a real point', () => {
    expect(pickPosition(undefined, NOW).position).toBeNull();
    expect(pickPosition({ ...ping(10), ping_lat: 0, ping_lng: 0 }, NOW).position).toBeNull();
  });
});

describe('track window and stats', () => {
  it('defaults to the last 24 hours and rejects reversed or over-long windows', () => {
    const w = parseTrackWindow(null, null, NOW);
    expect(w.ok && w.to.getTime() - w.from.getTime()).toBe(24 * 3600 * 1000);
    expect(parseTrackWindow('2026-12-22T10:00:00Z', '2026-12-22T09:00:00Z', NOW)).toMatchObject({ ok: false });
    expect(parseTrackWindow('2026-10-01T00:00:00Z', '2026-12-01T00:00:00Z', NOW)).toMatchObject({ ok: false });
    expect(parseTrackWindow('yesterday', null, NOW)).toMatchObject({ ok: false });
  });

  it('covers a dispatch from when it was sent until it ended, or until now', () => {
    const sent = new Date('2026-12-22T08:00:00Z');
    expect(dispatchWindow({ dispatched_at: sent }, NOW)).toEqual({ from: sent, to: new Date(NOW) });
    expect(dispatchWindow({ dispatched_at: sent, completed_at: '2026-12-22T09:30:00Z' }, NOW)?.to.toISOString())
      .toBe('2026-12-22T09:30:00.000Z');
    expect(dispatchWindow({ dispatched_at: null }, NOW)).toBeNull();
  });

  it('measures distance without GPS jitter or jumps', () => {
    const p = (lat: number, lng: number, speed: number): TrackPing => ({
      id: `${lat}`, lat, lng, speedKmh: speed, headingDeg: 0, accuracyM: 5, occurredAt: '2026-12-22T08:00:00Z', source: 'TRACKER',
    });
    // ~1.11 km north, then 1 m of jitter, then a 111 km jump.
    const s = trackStats([p(24, 54, 20), p(24.01, 54, 40), p(24.01001, 54, 30), p(25.01, 54, 0)]);
    expect(s.totalDistanceKm).toBeCloseTo(1.11, 1);
    expect(s).toMatchObject({ totalPings: 4, maxSpeedKmh: 40, avgSpeedKmh: 22.5 });
  });
});

describe('GET /api/incidents/map', () => {
  it('returns incidents, response vehicles with positions, and places', async () => {
    db.places = [{ id: 'z1', name: 'Zone A', type: 'OPERATIONAL_ZONE', shape: 'CIRCLE', address: null, center_lat: 24.4, center_lng: 54.4, radius_m: 900, polygon: null }];
    db.incidents = [{ id: 'i1', incident_no: 'INC-1', incident_type: 'ACCIDENT', severity: 'HIGH', status: 'OPEN', location: 'E11', latitude: 24.41, longitude: 54.41, created_at: new Date(NOW) }];
    db.responseVehicles = [
      { id: 'v1', plate_number: 'AD 1', vehicle_code: 'RSP-1', vehicle_type: 'Tow', driver_name: 'Omar', status: 'ACTIVE', busy_incident_id: null, busy_incident_no: null, busy_status: null },
      { id: 'v2', plate_number: 'AD 2', vehicle_code: 'RSP-2', vehicle_type: 'Tow', driver_name: null, status: 'ACTIVE', busy_incident_id: 'i1', busy_incident_no: 'INC-1', busy_status: 'MOVING' },
    ];
    db.positions = [{ vehicle_id: 'v1', ping_lat: 24.42, ping_lng: 54.42, speed_kmh: 0, heading_deg: 0, occurred_at: new Date() }];
    const { GET } = await import('@/app/api/incidents/map/route');
    const { status, body } = await json(await GET(req('/api/incidents/map')));
    expect(status).toBe(200);
    // Legacy OPEN is shown as NEW.
    expect(body.incidents[0]).toMatchObject({ id: 'i1', status: 'NEW', position: { lat: 24.41, lng: 54.41 } });
    expect(body.vehicles.map((v: { id: string; state: string }) => [v.id, v.state])).toEqual([['v1', 'FREE'], ['v2', 'BUSY']]);
    expect(body.vehicles[0]).toMatchObject({ online: true, position: { lat: 24.42, lng: 54.42 } });
    expect(body.vehicles[1].position).toBeNull();
    expect(body.places[0]).toMatchObject({ id: 'z1', shape: 'CIRCLE', radiusM: 900 });
    // Positions are read only for this tenant's response vehicles.
    const posQuery = db.queries.find((q) => /LATERAL/.test(q.sql))!;
    expect(posQuery.args).toEqual(['tenant-a', ['v1', 'v2']]);
  });

  it('?only=places returns just the places (the geofence picker)', async () => {
    const { GET } = await import('@/app/api/incidents/map/route');
    const { body } = await json(await GET(req('/api/incidents/map?only=places')));
    expect(Object.keys(body)).toEqual(['places']);
    expect(db.queries.some((q) => /operations\.incidents/.test(q.sql))).toBe(false);
  });

  it('shows no vehicles until the dispatch migration has run', async () => {
    db.available = false;
    db.responseVehicles = [{ id: 'v1' }];
    const { GET } = await import('@/app/api/incidents/map/route');
    const { body } = await json(await GET(req('/api/incidents/map')));
    expect(body.vehicles).toEqual([]);
  });
});

describe('GET /api/incidents/map/track', () => {
  const vehicle = { id: 'v1', vehicle_code: 'RSP-1', plate_number: 'AD 1', make: 'Ford', model: 'F-550', assigned_driver_id: 'd1', driver_name: 'Omar', driver_phone: '+971500000000' };
  const pings = [
    { id: 'g1', latitude: 24.4, longitude: 54.4, speed_kmh: 30, heading_deg: 0, accuracy_m: 5, occurred_at: new Date('2026-12-22T08:05:00Z'), source: 'DRIVER_APP' },
    { id: 'g2', latitude: 24.41, longitude: 54.4, speed_kmh: 50, heading_deg: 0, accuracy_m: 5, occurred_at: new Date('2026-12-22T08:10:00Z'), source: 'DRIVER_APP' },
  ];

  it('needs a vehicle or a dispatch', async () => {
    const { GET } = await import('@/app/api/incidents/map/track/route');
    expect((await GET(req('/api/incidents/map/track'))).status).toBe(400);
  });

  it('refuses vehicles that are not response vehicles', async () => {
    db.trackVehicle = null;
    const { GET } = await import('@/app/api/incidents/map/track/route');
    const res = await GET(req('/api/incidents/map/track?vehicleId=staff-car'));
    expect(res.status).toBe(404);
    expect(db.queries.some((q) => /bus_gps_pings/.test(q.sql))).toBe(false);
    const check = db.queries.find((q) => /vehicle_usage = \$3/.test(q.sql))!;
    expect(check.args).toEqual(['tenant-a', 'staff-car', 'RESPONSE']);
  });

  it('returns the track in the Telematics history shape', async () => {
    db.trackVehicle = vehicle; db.pings = pings;
    const { GET } = await import('@/app/api/incidents/map/track/route');
    const { status, body } = await json(await GET(req('/api/incidents/map/track?vehicleId=v1&from=2026-12-22T08:00:00Z&to=2026-12-22T09:00:00Z')));
    expect(status).toBe(200);
    expect(body.vehicle).toMatchObject({ id: 'v1', vehicleCode: 'RSP-1', licensePlate: 'AD 1', assignedDriver: { name: 'Omar' } });
    expect(body.breadcrumbs.map((b: { id: string }) => b.id)).toEqual(['g1', 'g2']);
    expect(body.stats).toMatchObject({ totalPings: 2, maxSpeedKmh: 50 });
    const q = db.queries.find((x) => /FROM fleet\.bus_gps_pings/.test(x.sql))!;
    expect(q.args.slice(0, 2)).toEqual(['tenant-a', 'v1']);
  });

  it('uses the dispatch window, unless the viewer picked dates', async () => {
    db.trackVehicle = vehicle;
    db.dispatch = { id: 'disp-1', vehicle_id: 'v1', dispatched_at: new Date('2026-12-22T08:00:00Z'), completed_at: new Date('2026-12-22T08:45:00Z') };
    const { GET } = await import('@/app/api/incidents/map/track/route');
    const { body } = await json(await GET(req('/api/incidents/map/track?dispatchId=disp-1')));
    expect(body.window).toEqual({ from: '2026-12-22T08:00:00.000Z', to: '2026-12-22T08:45:00.000Z' });

    db.queries = [];
    const picked = await json(await GET(req('/api/incidents/map/track?dispatchId=disp-1&from=2026-12-21T00:00:00Z&to=2026-12-21T23:59:59Z')));
    expect(picked.body.window.from).toBe('2026-12-21T00:00:00.000Z');
  });

  it('404s an unknown dispatch', async () => {
    const { GET } = await import('@/app/api/incidents/map/track/route');
    expect((await GET(req('/api/incidents/map/track?dispatchId=nope'))).status).toBe(404);
  });
});
