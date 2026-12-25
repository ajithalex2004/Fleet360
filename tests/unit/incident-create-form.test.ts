/**
 * tests/unit/incident-create-form.test.ts
 *
 * The full Create / Modify Incident form (IMS guide 1.1, 1.2.1):
 *  - date and time in the user's zone, typed coordinates, required fields
 *  - vehicle list: nearest first, search, CSV
 *  - POST stores the contact fields, vehicle type and chosen zone, keeps them
 *    on the timeline before the migration, and dispatches several vehicles
 *  - update_details changes any field while NEW, and notes what changed
 *  - counts per status in the list
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { _resetIncidentCoordinateColumnsCacheForTests } from '@/lib/incidents/coordinates';
import { fromZonedInput, parseIncidentDate, toZonedInput } from '@/lib/incidents/incident-date';
import { listVehicles, vehicleListCsv, type ResponseVehicleView } from '@/lib/incidents/vehicle-list';

vi.mock('next/server', async () => await import('next/server.js'));

const state = vi.hoisted(() => ({
  missing: [] as string[],
  current: null as Record<string, unknown> | null,
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  dispatched: [] as Array<Record<string, unknown>>,
  notes: [] as string[],
  after: [] as string[],
  busy: null as string | null,
  calls: 0,
}));
const tx = vi.hoisted(() => ({
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    if (/information_schema\.columns/.test(sql)) {
      const cols = args[2] as string[];
      return [{ n: BigInt(cols.filter((c) => !state.missing.includes(c)).length) }];
    }
    state.queries.push({ sql, args });
    if (/FROM vehicle_types/.test(sql)) return args[0] === 'vt-1' ? [{ name: 'Tow truck' }] : [];
    if (/FROM spatial\.places/.test(sql)) {
      if (/id::text = \$2/.test(sql)) return args[1] === 'zone-1' ? [{ id: 'zone-1' }] : [];
      return [{ id: 'zone-1', shape: 'CIRCLE', center_lat: 25.08, center_lng: 55.14, radius_m: 3000, polygon: null }];
    }
    if (/INSERT INTO operations\.incidents/.test(sql)) return [{ id: 'inc-new' }];
    if (/SELECT \* FROM operations\.incidents/.test(sql)) return state.current ? [state.current] : [];
    if (/GROUP BY status/.test(sql)) return [{ status: 'NEW', n: 2n }, { status: 'OPEN', n: 1n }, { status: 'MOVING', n: 3n }, { status: 'CLOSED', n: 4n }];
    return [];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { state.executes.push({ sql, args }); return 1; },
}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({ withTenantRls: <T>(_p: unknown, _t: string, fn: (t: typeof tx) => Promise<T>) => fn(tx) }));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/module-policies', () => ({ tenantHasModule: async () => true }));
vi.mock('@/lib/db/best-effort', () => ({ bestEffortInTx: async <T>(_t: unknown, _l: string, fn: () => Promise<T>) => fn() }));
vi.mock('@/lib/incidents/follow-up', () => ({
  afterIncidentReported: () => { state.after.push('reported'); },
  afterVehicleDispatched: (_t: string, id: string) => { state.after.push(id); },
  afterIncidentClosed: () => {},
}));
vi.mock('@/lib/exchange/outsource-engine', () => ({ OutsourceEngine: {} }));
vi.mock('@/lib/exchange/marketplace-service', () => ({ MarketplaceService: {} }));
vi.mock('@/lib/incidents/dispatch-db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/dispatch-db')>('@/lib/incidents/dispatch-db');
  return {
    ...actual,
    dispatchAvailable: async () => true,
    createDispatch: async (_tx: unknown, a: { vehicleId: string }) => {
      if (a.vehicleId === state.busy) throw new actual.DispatchError('Vehicle is already dispatched to INC-9', 409);
      state.dispatched.push(a);
      return `disp-${a.vehicleId}`;
    },
    syncIncidentStatus: async () => 'DISPATCHED',
    listDispatches: async () => state.dispatched.map((d) => ({ vehicle_code: d.vehicleId, driver_name: null })),
    listAmbulanceCalls: async () => Array.from({ length: state.calls }, () => ({ call_no: 'AMB-1', status: 'CALL_RECEIVED' })),
    addIncidentNote: async (_tx: unknown, a: { content: string }) => { state.notes.push(a.content); },
  };
});

import { NextRequest } from 'next/server';

beforeEach(() => {
  _resetIncidentCoordinateColumnsCacheForTests();
  Object.assign(state, { missing: [], current: null, queries: [], executes: [], dispatched: [], notes: [], after: [], busy: null, calls: 0 });
});

describe('incident date and time', () => {
  it('converts between the user\u2019s zone and the instant', () => {
    // 01:30 in Dubai on the 25th is still the 24th in UTC.
    expect(toZonedInput('2026-12-24T21:30:45Z', 'Asia/Dubai')).toBe('2026-12-25T01:30');
    expect(fromZonedInput('2026-12-25T01:30', 'Asia/Dubai')?.toISOString()).toBe('2026-12-24T21:30:00.000Z');
    expect(toZonedInput('2026-12-24T20:00:00Z', 'Asia/Dubai')).toBe('2026-12-25T00:00');
    // Either side of a clock change.
    for (const local of ['2026-03-29T00:30', '2026-03-29T02:30', '2026-07-01T12:00', '2026-10-25T03:30']) {
      expect(toZonedInput(fromZonedInput(local, 'Europe/London')!, 'Europe/London')).toBe(local);
    }
    expect(fromZonedInput('', 'Asia/Dubai')).toBeNull();
  });

  it('refuses the future and nonsense', () => {
    const now = Date.parse('2026-12-25T10:00:00Z');
    expect(parseIncidentDate('2026-12-25T10:05:00Z', now).ok).toBe(true);
    expect(parseIncidentDate('2026-12-25T11:00:00Z', now).ok).toBe(false);
    expect(parseIncidentDate('yesterday', now).ok).toBe(false);
    expect(parseIncidentDate(undefined, now)).toEqual({ ok: true, value: undefined });
  });
});

describe('typed coordinates and required fields', () => {
  it('reads two boxes or one pasted pair, and refuses impossible points', async () => {
    const { parseTypedPoint } = await import('@/components/incidents/IncidentLocationField');
    expect(parseTypedPoint('25.2', '55.3')).toEqual({ latitude: 25.2, longitude: 55.3 });
    expect(parseTypedPoint('25.2, 55.3', '')).toEqual({ latitude: 25.2, longitude: 55.3 });
    for (const [a, b] of [['25.2', ''], ['95', '55'], ['25', '181'], ['0', '0'], ['abc', '55']]) expect(parseTypedPoint(a, b)).toBeNull();
  });

  it('needs a location, and a mobile only for a public caller', async () => {
    const { newIncidentValues, toRequest, valuesOf } = await import('@/app/incidents/incident-form');
    const v = { ...newIncidentValues(), description: 'x' };
    expect(toRequest(v, 'Asia/Dubai')).toMatchObject({ ok: false, error: expect.stringContaining('location') });
    expect(toRequest({ ...v, location: 'SZR' }, 'Asia/Dubai').ok).toBe(true);
    expect(toRequest({ ...v, location: 'SZR', incidentSource: 'PUBLIC' }, 'Asia/Dubai').ok).toBe(false);
    expect(toRequest({ ...v, location: 'SZR', dateInput: '2026-12-25T01:30' }, 'Asia/Dubai'))
      .toMatchObject({ ok: true, body: { incidentDate: '2026-12-24T21:30:00.000Z', latitude: null, zone: 'AUTO' } });
    const stored = { incident_type: 'DELAY', severity: 'LOW', description: 'd', location: 'l', incident_date: '2026-12-24T21:30:00.000Z' };
    expect(valuesOf({ ...stored, in_zone: false }).zone).toBe('OUTSIDE');
    expect(valuesOf({ ...stored, in_zone: true, zone_place_id: 'zone-1' }).zone).toBe('zone-1');
    expect(valuesOf(stored).zone).toBe('AUTO');
  });
});

describe('vehicle list', () => {
  const v = (id: string, over: Partial<ResponseVehicleView> = {}): ResponseVehicleView => ({
    id, plate_number: `P-${id}`, vehicle_code: id, vehicle_type: 'Tow', vehicle_type_id: 'vt-1', status: 'AVAILABLE', driver_name: null,
    free: true, busy_incident_no: null, busy_status: null, position: null, last_seen_at: null, online: false, ...over,
  });
  const all = [
    v('NOPOS'), v('FAR', { position: { lat: 24.45, lng: 54.38 } }), v('NEAR', { position: { lat: 25.09, lng: 55.14 }, driver_name: 'Omar Ali' }),
    v('BUSY', { free: false, position: { lat: 25.08, lng: 55.14 }, busy_incident_no: 'INC-9' }), v('VAN', { vehicle_type_id: 'vt-2' }),
  ];
  const ids = (f: Parameters<typeof listVehicles>[1]) => listVehicles(all, f).map((x) => x.id);

  it('lists the nearest free vehicle first, unknown positions last', () => {
    const point = { latitude: 25.08, longitude: 55.14 };
    expect(ids({ tab: 'free', point })).toEqual(['NEAR', 'FAR', 'NOPOS', 'VAN']);
    expect(ids({ tab: 'all', point })).toEqual(['NEAR', 'FAR', 'NOPOS', 'VAN', 'BUSY']);
    expect(listVehicles(all, { tab: 'free', point })[0].distanceKm).toBeCloseTo(1.11, 1);
  });

  it('filters by type, words and exclusions', () => {
    expect(ids({ tab: 'free', typeId: 'vt-2' })).toEqual(['VAN']);
    expect(ids({ tab: 'free', q: 'omar near' })).toEqual(['NEAR']);
    expect(ids({ tab: 'all', q: 'inc-9' })).toEqual(['BUSY']);
    expect(ids({ tab: 'free', excludeIds: ['NEAR', 'VAN'] })).toEqual(['NOPOS', 'FAR']);
  });

  it('exports what is listed, without letting a cell run as a formula', () => {
    const csv = vehicleListCsv(listVehicles([v('=1+1', { driver_name: 'Ali, Omar' })], { tab: 'free' }), (s) => s);
    expect(csv.startsWith('\uFEFFVehicle,Plate')).toBe(true);
    expect(csv).toContain(`'=1+1,P-=1+1,Tow,"Ali, Omar",Free`);
  });
});

const req = (body: unknown, method = 'POST') => new NextRequest('http://x/api/incidents', { method, body: JSON.stringify(body) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const post = async (body: Record<string, unknown>) => {
  const { POST } = await import('@/app/api/incidents/route');
  return json(await POST(req({ incidentType: 'BREAKDOWN', location: 'SZR', ...body })));
};
const inserted = () => {
  const q = state.queries.find((x) => /INSERT INTO operations\.incidents/.test(x.sql))!;
  const cols = q.sql.match(/\(id, ([^)]*), status/)![1].split(', ');
  return Object.fromEntries(cols.map((c, i) => [c, q.args[i]]));
};

describe('POST /api/incidents', () => {
  const contact = { contactName: ' Sara ', contactNumber: '050 111 2222', remarks: 'Bring cones', vehicleTypeId: 'vt-1' };

  it('stores the contact, remarks and vehicle type', async () => {
    expect((await post(contact)).status).toBe(201);
    expect(inserted()).toMatchObject({ contact_name: 'Sara', contact_number: '0501112222', remarks: 'Bring cones', requested_vehicle_type_id: 'vt-1' });
  });

  it('keeps them on the timeline until the migration has run', async () => {
    state.missing = ['contact_name', 'contact_number', 'remarks', 'requested_vehicle_type_id'];
    expect((await post(contact)).status).toBe(201);
    expect(inserted()).not.toHaveProperty('contact_name');
    expect(state.notes).toEqual(['Contact: Sara, 0501112222. Vehicle type needed: Tow truck. Remarks: Bring cones']);
  });

  it('takes the operator\u2019s zone, even without a map point', async () => {
    await post({ zone: 'zone-1' });
    expect(inserted()).toMatchObject({ in_zone: true, zone_place_id: 'zone-1' });
    state.queries = [];
    await post({ zone: 'OUTSIDE', latitude: 25.08, longitude: 55.14 });
    expect(inserted()).toMatchObject({ in_zone: false, zone_place_id: null });
    state.queries = [];
    await post({ zone: 'AUTO' });
    expect(inserted()).toMatchObject({ in_zone: null, zone_place_id: null });
    expect((await post({ zone: 'someone-elses' })).status).toBe(400);
  });

  it.each([
    [{ contactNumber: 'call me' }], [{ vehicleTypeId: 'vt-9' }], [{ incidentDate: '2999-01-01' }], [{ incidentDate: 'soon' }],
    [{ dispatchVehicleIds: Array.from({ length: 11 }, (_, i) => `v${i}`) }],
  ])('rejects %j', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(state.queries.some((q) => /INSERT INTO operations\.incidents/.test(q.sql))).toBe(false);
  });

  it('dispatches several vehicles once each and alerts every driver', async () => {
    const r = await post({ dispatchVehicleIds: ['v1', 'v2', 'v1'], dispatchVehicleId: 'v2' });
    expect(r).toMatchObject({ status: 201, body: { status: 'DISPATCHED' } });
    expect(state.dispatched).toMatchObject([{ vehicleId: 'v1', additional: false }, { vehicleId: 'v2', additional: true }]);
    expect(state.notes).toEqual(['Vehicles dispatched: v1, v2']);
    expect(state.after).toEqual(['reported', 'disp-v1', 'disp-v2']);
  });

  it('fails as a whole when one vehicle is taken', async () => {
    state.busy = 'v2';
    expect(await post({ dispatchVehicleIds: ['v1', 'v2'] })).toMatchObject({ status: 409, body: { error: expect.stringContaining('INC-9') } });
    expect(state.after).toEqual([]);
  });
});

describe('PATCH update_details', () => {
  const patch = async (body: Record<string, unknown>) => {
    const { PATCH } = await import('@/app/api/incidents/[id]/route');
    return json(await PATCH(req({ action: 'update_details', ...body }, 'PATCH'), { params: Promise.resolve({ id: 'inc-1' }) }));
  };
  const updated = () => {
    const q = state.executes.find((x) => /UPDATE operations\.incidents SET/.test(x.sql));
    if (!q) return null;
    return Object.fromEntries([...q.sql.split('WHERE')[0].matchAll(/(\w+) = \$(\d+)(?=[,\s])/g)].map((m) => [m[1], q.args[Number(m[2]) - 1]]));
  };
  beforeEach(() => {
    state.current = {
      status: 'NEW', incident_no: 'INC-1', incident_type: 'BREAKDOWN', severity: 'LOW', description: 'Flat tyre', location: 'SZR',
      incident_date: new Date('2026-12-20T08:00:00Z'), latitude: 25.08, longitude: 55.14, location_accuracy_m: null, location_source: 'MAP',
      in_zone: true, zone_place_id: 'zone-1', incident_source: 'POLICE', caller_mobile: null, contact_name: null, contact_number: null, remarks: 'old', requested_vehicle_type_id: null,
    };
  });

  it('changes only what differs, moves the zone with the point, and notes it', async () => {
    const r = await patch({
      incidentType: 'BREAKDOWN', severity: 'HIGH', description: 'Flat tyre', location: 'SZR', incidentDate: '2026-12-20T08:00:00.000Z',
      latitude: 24.45, longitude: 54.38, locationSource: 'TYPED', zone: 'AUTO', incidentSource: 'POLICE', callerMobile: '0501234567', contactName: 'Sara', remarks: '',
    });
    expect(r.status).toBe(200);
    expect(updated()).toEqual({
      severity: 'HIGH', latitude: 24.45, longitude: 54.38, location_source: 'TYPED', in_zone: false, zone_place_id: null,
      caller_mobile: '0501234567', contact_name: 'Sara', remarks: null,
    });
    expect(state.notes).toEqual(['Incident modified: severity LOW → HIGH; map point 24.45000, 54.38000; zone; caller mobile; contact name; remarks']);
  });

  it('leaves out what the request does not name, and writes nothing when nothing changed', async () => {
    await patch({ severity: 'LOW', description: 'Flat tyre' });
    expect(updated()).toBeNull();
    expect(state.notes).toEqual([]);
  });

  it('refuses once a vehicle was sent, for unknown incidents and for bad values', async () => {
    expect((await patch({ severity: 'URGENT' })).status).toBe(400);
    expect((await patch({ zone: 'nope' })).status).toBe(400);
    state.current!.status = 'DISPATCHED';
    expect((await patch({ severity: 'HIGH' })).status).toBe(409);
    state.current = null;
    expect((await patch({ severity: 'HIGH' })).status).toBe(404);
    expect(updated()).toBeNull();
  });

  it('requests an ambulance when it becomes medical, unless one was already called', async () => {
    const calls = () => state.executes.filter((x) => /INSERT INTO ambulance_calls/.test(x.sql)).length;
    await patch({ incidentType: 'MEDICAL' });
    expect(calls()).toBe(1);
    state.calls = 1;
    await patch({ incidentType: 'MEDICAL' });
    expect(calls()).toBe(1);
  });
});

describe('GET ?view=list', () => {
  it('counts every status, legacy values included', async () => {
    const { GET } = await import('@/app/api/incidents/route');
    const { body } = await json(await GET(new NextRequest('http://x/api/incidents?view=list')));
    expect(body.statusCounts).toMatchObject({ NEW: 3, MOVING: 3, COMPLETED: 4, CANCELLED: 0 });
    expect(Object.keys(body.statusCounts)).toHaveLength(10);
    expect(body.totalIncidents).toBe(10);
  });
});
