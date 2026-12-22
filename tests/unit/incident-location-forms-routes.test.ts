/**
 * tests/unit/incident-location-forms-routes.test.ts
 *
 * GPS / map-pin point from the bus-ops driver incident form and the
 * Emergency Response new-call form:
 *  - POST /api/bus-ops/incidents keeps the point out of the Prisma create
 *    (its columns are not in the model), stores it with its own tenant-
 *    scoped UPDATE once the columns exist, and rejects bad coordinates
 *  - POST /api/ambulance/calls stores the pickup point once its columns
 *    exist, accepts a point without typed text, and still requires one of them
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { _resetIncidentCoordinateColumnsCacheForTests } from '@/lib/incidents/coordinates';

vi.mock('next/server', async () => await import('next/server.js'));

const state = vi.hoisted(() => ({
  columns: 4,
  created: [] as unknown[],
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  alerts: [] as Array<Record<string, unknown>>,
}));

const tx = vi.hoisted(() => ({
  tripIncident: {
    count: async () => 7,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      state.created.push(data);
      return { id: 'inc-uuid', ...data };
    },
  },
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    if (/information_schema\.columns/.test(sql)) return [{ n: BigInt(state.columns) }];
    state.queries.push({ sql, args });
    return [{ id: 'call-1', call_no: 'AMB-1' }];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { state.executes.push({ sql, args }); return 1; },
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: typeof tx) => Promise<T>) => fn(tx),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/bus-ops/access', () => ({ requireBusOpsRequest: async () => null }));
vi.mock('@/lib/server-cache', () => ({
  cacheRead: <T>(fn: T) => fn, privateCacheControl: () => ({}), revalidateCache: () => {},
}));
vi.mock('@/lib/alerts/raise', () => ({ raiseAlert: async (a: Record<string, unknown>) => { state.alerts.push(a); } }));

beforeEach(() => {
  _resetIncidentCoordinateColumnsCacheForTests();
  state.columns = 4;
  state.created = [];
  state.executes = [];
  state.queries = [];
  state.alerts = [];
});

async function call(path: string, handler: 'bus' | 'amb', body: Record<string, unknown>) {
  const { NextRequest } = await import('next/server');
  const mod = handler === 'bus'
    ? await import('@/app/api/bus-ops/incidents/route')
    : await import('@/app/api/ambulance/calls/route');
  const res = await mod.POST(new NextRequest(`http://x${path}`, { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

describe('POST /api/bus-ops/incidents with a point', () => {
  const busBody = {
    incidentType: 'BREAKDOWN', severity: 'HIGH', description: 'Engine fault', incidentDate: '2026-12-22T08:00:00Z',
    location: 'SZR near Mall of Emirates',
    latitude: 25.1181, longitude: 55.2006, locationAccuracyM: 9, locationSource: 'GPS',
  };

  it('keeps the point out of the Prisma create and stores it with a tenant-scoped UPDATE', async () => {
    const r = await call('/api/bus-ops/incidents', 'bus', busBody);
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(true);

    const data = state.created[0] as Record<string, unknown>;
    for (const k of ['latitude', 'longitude', 'locationAccuracyM', 'locationSource']) expect(data).not.toHaveProperty(k);
    expect(data).toMatchObject({ incidentType: 'BREAKDOWN', location: 'SZR near Mall of Emirates', tenantId: 'tenant-a' });

    const upd = state.executes[0];
    expect(upd.sql).toMatch(/UPDATE operations\.incidents\s+SET latitude = \$1, longitude = \$2, location_accuracy_m = \$3, location_source = \$4/);
    expect(upd.sql).toContain('tenant_id::text = $6');
    expect(upd.args).toEqual([25.1181, 55.2006, 9, 'GPS', 'inc-uuid', 'tenant-a']);
    expect(state.alerts[0].context).toMatchObject({ latitude: 25.1181, longitude: 55.2006 });
  });

  it('creates the incident without storing the point before the migration has run', async () => {
    state.columns = 0;
    const r = await call('/api/bus-ops/incidents', 'bus', { ...busBody, location: '' });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(false);
    expect(state.executes).toHaveLength(0);
    expect((state.created[0] as Record<string, unknown>).location).toBe('25.11810, 55.20060');
  });

  it('rejects bad coordinates before creating anything', async () => {
    const r = await call('/api/bus-ops/incidents', 'bus', { ...busBody, longitude: 200 });
    expect(r.status).toBe(400);
    expect(state.created).toHaveLength(0);
  });
});

describe('POST /api/ambulance/calls with a pickup point', () => {
  const insertedValue = (column: string) => {
    const q = state.queries.find(x => /INSERT INTO ambulance_calls/.test(x.sql))!;
    const cols = q.sql.match(/INSERT INTO ambulance_calls \(([^)]*)\)/)![1].split(', ');
    return cols.includes(column) ? q.args[cols.indexOf(column)] : undefined;
  };

  it('stores the pickup point once the columns exist', async () => {
    const r = await call('/api/ambulance/calls', 'amb', {
      priority: 'CRITICAL', pickupLocation: 'JBR Walk',
      pickupLatitude: 25.0781, pickupLongitude: 55.1337, pickupLocationSource: 'MAP',
    });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(true);
    expect(insertedValue('pickup_latitude')).toBe(25.0781);
    expect(insertedValue('pickup_longitude')).toBe(55.1337);
    expect(insertedValue('pickup_location_source')).toBe('MAP');
    expect(insertedValue('pickup_location')).toBe('JBR Walk');
    expect(insertedValue('tenant_id')).toBe('tenant-a');
  });

  it('accepts a point with no typed pickup text, and leaves the columns out before the migration', async () => {
    state.columns = 0;
    const r = await call('/api/ambulance/calls', 'amb', { pickupLatitude: 25.0781, pickupLongitude: 55.1337 });
    expect(r.status).toBe(201);
    expect(r.body.coordinatesSaved).toBe(false);
    expect(insertedValue('pickup_location')).toBe('25.07810, 55.13370');
    expect(insertedValue('pickup_latitude')).toBeUndefined();
  });

  it('still requires a pickup location or a point, and rejects half a point', async () => {
    expect((await call('/api/ambulance/calls', 'amb', { pickupLocation: '  ' })).status).toBe(400);
    const half = await call('/api/ambulance/calls', 'amb', { pickupLocation: 'JBR', pickupLatitude: 25.07 });
    expect(half.status).toBe(400);
    expect(half.body.error).toContain('pickup');
    expect(state.queries).toHaveLength(0);
  });
});
