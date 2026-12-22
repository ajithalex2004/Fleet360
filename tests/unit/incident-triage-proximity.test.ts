/**
 * tests/unit/incident-triage-proximity.test.ts
 *
 * Incident triage agent: where the incident is and which unit is nearest.
 *  - the incident's vehicle GPS wins, then its geocoded location; low
 *    confidence, placeholder coordinates and geocoder errors count as unknown
 *  - the nearest unit is measured from the incident (not a fixed city-centre
 *    point), skipping units with no real fix
 *  - with no position the agent records no unit / ETA and says why
 *  - the agent assesses every active status, not only OPEN / IN_PROGRESS
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isRealPosition, resolveIncidentPosition, findNearestUnit, haversineKm, type GeocodeFn,
} from '@/lib/agents/incident-triage/proximity';
import { _resetIncidentCoordinateColumnsCacheForTests } from '@/lib/incidents/coordinates';

const MARINA = { lat: 25.0805, lng: 55.1403 };   // Dubai Marina
const DEIRA  = { lat: 25.2697, lng: 55.3095 };   // Deira

describe('isRealPosition', () => {
  it('rejects missing, zero, out-of-range and placeholder coordinates', () => {
    expect(isRealPosition(null, 55)).toBe(false);
    expect(isRealPosition(0, 0)).toBe(false);
    expect(isRealPosition(95, 55)).toBe(false);
    expect(isRealPosition(25.2048, 55.2708)).toBe(false);   // city-centre default
    expect(isRealPosition(25.0112, 55.0612)).toBe(false);   // Jebel Ali yard default
    expect(isRealPosition('25.0805', '55.1403')).toBe(true);
  });
});

describe('resolveIncidentPosition', () => {
  const geocodeTo = (lat: number, lng: number, confidence = 0.9) =>
    vi.fn<Parameters<GeocodeFn>, ReturnType<GeocodeFn>>(async () => ({ latitude: lat, longitude: lng, confidence }));

  it('uses the point captured when the incident was reported before anything else', async () => {
    const geocode = geocodeTo(DEIRA.lat, DEIRA.lng);
    const pos = await resolveIncidentPosition({
      incident_lat: DEIRA.lat, incident_lng: DEIRA.lng,
      vehicle_lat: MARINA.lat, vehicle_lng: MARINA.lng, location: 'Marina',
    }, 't1', geocode);
    expect(pos).toEqual({ ...DEIRA, source: 'REPORTED_POINT' });
    expect(geocode).not.toHaveBeenCalled();
  });

  it("uses the incident vehicle's live GPS next, without geocoding", async () => {
    const geocode = geocodeTo(DEIRA.lat, DEIRA.lng);
    const pos = await resolveIncidentPosition(
      { vehicle_lat: MARINA.lat, vehicle_lng: MARINA.lng, location: 'Deira' }, 't1', geocode);
    expect(pos).toEqual({ ...MARINA, source: 'VEHICLE_GPS' });
    expect(geocode).not.toHaveBeenCalled();
  });

  it('falls back to the geocoded location, once per distinct text', async () => {
    const geocode = geocodeTo(DEIRA.lat, DEIRA.lng);
    const cache = new Map();
    const inc = { vehicle_lat: 25.2048, vehicle_lng: 55.2708, location: '  Deira Clocktower ' };
    expect(await resolveIncidentPosition(inc, 't1', geocode, cache)).toEqual({ ...DEIRA, source: 'GEOCODED_LOCATION' });
    await resolveIncidentPosition({ ...inc, location: 'deira clocktower' }, 't1', geocode, cache);
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(geocode).toHaveBeenCalledWith('Deira Clocktower', 't1');
  });

  it('treats low confidence, placeholder answers, errors and no text as unknown', async () => {
    const noFix = { vehicle_lat: null, vehicle_lng: null };
    expect(await resolveIncidentPosition({ ...noFix, location: 'x' }, 't', geocodeTo(DEIRA.lat, DEIRA.lng, 0.2))).toBeNull();
    expect(await resolveIncidentPosition({ ...noFix, location: 'Dubai' }, 't', geocodeTo(25.2048, 55.2708))).toBeNull();
    expect(await resolveIncidentPosition({ ...noFix, location: 'x' }, 't', vi.fn(async () => { throw new Error('no_token'); }))).toBeNull();
    expect(await resolveIncidentPosition({ ...noFix, location: '  ' }, 't', geocodeTo(DEIRA.lat, DEIRA.lng))).toBeNull();
  });
});

describe('findNearestUnit', () => {
  const units = [
    { id: 'a', vehicle_code: 'AMB-DEIRA', current_lat: DEIRA.lat + 0.01, current_lng: DEIRA.lng },
    { id: 'b', vehicle_code: 'AMB-MARINA', current_lat: MARINA.lat + 0.01, current_lng: MARINA.lng },
    { id: 'c', vehicle_code: 'AMB-NOFIX', current_lat: 25.2048, current_lng: 55.2708 },
  ];

  it('picks the unit closest to the incident, not to the city centre', () => {
    const near = findNearestUnit(MARINA, units)!;
    expect(near.unit.vehicle_code).toBe('AMB-MARINA');
    expect(near.distanceKm).toBeCloseTo(haversineKm(MARINA, { lat: MARINA.lat + 0.01, lng: MARINA.lng }), 6);
    expect(near.etaMin).toBe(2);
    expect(findNearestUnit(DEIRA, units)!.unit.vehicle_code).toBe('AMB-DEIRA');
  });

  it('returns nothing without an incident position or a unit with a real fix', () => {
    expect(findNearestUnit(null, units)).toBeNull();
    expect(findNearestUnit(MARINA, [units[2]])).toBeNull();
  });
});

// ── Agent run ────────────────────────────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  queryRawUnsafe: vi.fn(),
  executeRawUnsafe: vi.fn(),
  geocode: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: mocks.queryRaw, $queryRawUnsafe: mocks.queryRawUnsafe, $executeRawUnsafe: mocks.executeRawUnsafe },
}));
vi.mock('@/lib/logistics/geocoder', () => ({ geocode: mocks.geocode }));
vi.mock('@/lib/agents/gateway', () => ({ aiGateway: { chat: vi.fn(async () => ({ content: 'AI advice', telemetry: {} })) } }));
vi.mock('@/lib/agents/governance/gated-actions', () => ({ submitGatedAction: vi.fn(async () => ({ outcome: 'QUEUED' })) }));
vi.mock('@/lib/db/best-effort', () => ({ bestEffortInTx: async (_p: unknown, _l: string, fn: () => unknown) => fn() }));

const incident = (over: Record<string, unknown> = {}) => ({
  id: 'inc-1', incident_no: 'INC-1', incident_type: 'BREAKDOWN', severity: 'LOW',
  description: 'Engine stalled', location: 'Dubai Marina Walk', vehicle_id: 'veh-1',
  incident_date: '2026-12-01T10:00:00Z', vehicle_lat: null, vehicle_lng: null, ...over,
});
const upsertArgs = () => mocks.executeRawUnsafe.mock.calls.find(c => String(c[0]).includes('incident_triage_assessments'))!;

describe('INCIDENT_TRIAGE_AGENT run', () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
    mocks.executeRawUnsafe.mockReset().mockResolvedValue(1);
    mocks.geocode.mockReset();
    // Coordinate columns absent unless a test says otherwise.
    mocks.queryRawUnsafe.mockReset().mockResolvedValue([{ n: 0 }]);
    _resetIncidentCoordinateColumnsCacheForTests();
  });

  const run = async () => {
    const { INCIDENT_TRIAGE_AGENT } = await import('@/lib/agents/incident-triage/agent');
    return INCIDENT_TRIAGE_AGENT.run({ agent_id: 'incident-triage', tenant_id: 'tenant-uae', event_type: 'manual.trigger' });
  };

  it('selects every active status', async () => {
    const { TRIAGE_STATUSES } = await import('@/lib/agents/incident-triage/agent');
    mocks.queryRaw.mockResolvedValueOnce([]);
    await run();
    const [strings, ...values] = mocks.queryRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toMatch(/i\.status = ANY\(\?::text\[\]\)/);
    expect(values).toContainEqual(TRIAGE_STATUSES);
    // Every active lifecycle status, plus the legacy / Bus Ops values.
    expect(TRIAGE_STATUSES).toEqual(expect.arrayContaining([
      'NEW', 'DISPATCHED', 'MOVING', 'REACHED_LOCATION', 'EXTERNAL_SERVICE_REACHED',
      'REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'IN_PROGRESS', 'ESCALATED',
    ]));
    expect(TRIAGE_STATUSES).not.toContain('COMPLETED');
    expect(TRIAGE_STATUSES).not.toContain('CANCELLED');
  });

  it('measures the nearest unit from the geocoded incident location', async () => {
    mocks.geocode.mockResolvedValue({ latitude: MARINA.lat, longitude: MARINA.lng, confidence: 0.95 });
    mocks.queryRaw
      .mockResolvedValueOnce([incident()])
      .mockResolvedValueOnce([
        { id: 'a', vehicle_code: 'AMB-DEIRA', status: 'AVAILABLE', current_lat: DEIRA.lat, current_lng: DEIRA.lng },
        { id: 'b', vehicle_code: 'AMB-MARINA', status: 'AVAILABLE', current_lat: MARINA.lat + 0.01, current_lng: MARINA.lng },
      ]);
    const result = await run();
    // incident_id … nearest_unit_id ($8), nearest_unit_code ($9), nearest_unit_eta_min ($10)
    const args = upsertArgs();
    expect(args[8]).toBe('b');
    expect(args[9]).toBe('AMB-MARINA');
    expect(args[10]).toBe(2);
    expect((result.output as { assessments: Array<{ positionSource: string }> }).assessments[0].positionSource).toBe('GEOCODED_LOCATION');
  });

  it('reads the reported point once the coordinate columns exist, and measures from it', async () => {
    mocks.queryRawUnsafe.mockResolvedValue([{ n: 4 }]);
    mocks.queryRaw
      .mockResolvedValueOnce([incident({ incident_lat: DEIRA.lat, incident_lng: DEIRA.lng, location: 'Marina' })])
      .mockResolvedValueOnce([
        { id: 'a', vehicle_code: 'AMB-DEIRA', status: 'AVAILABLE', current_lat: DEIRA.lat + 0.01, current_lng: DEIRA.lng },
        { id: 'b', vehicle_code: 'AMB-MARINA', status: 'AVAILABLE', current_lat: MARINA.lat, current_lng: MARINA.lng },
      ]);
    const result = await run();
    const [, ...values] = mocks.queryRaw.mock.calls[0];
    expect(JSON.stringify(values)).toContain('i.latitude::float8 AS incident_lat');
    expect(upsertArgs()[9]).toBe('AMB-DEIRA');
    expect(mocks.geocode).not.toHaveBeenCalled();
    expect((result.output as { assessments: Array<{ positionSource: string }> }).assessments[0].positionSource).toBe('REPORTED_POINT');
  });

  it('selects NULL for the reported point before the migration has run', async () => {
    mocks.queryRaw.mockResolvedValueOnce([]);
    await run();
    const [, ...values] = mocks.queryRaw.mock.calls[0];
    expect(JSON.stringify(values)).toContain('NULL::float8 AS incident_lat');
  });

  it('records no unit or ETA, and says why, when the incident cannot be located', async () => {
    mocks.geocode.mockRejectedValue(new Error('no provider'));
    mocks.queryRaw
      .mockResolvedValueOnce([incident()])
      .mockResolvedValueOnce([{ id: 'a', vehicle_code: 'AMB-DEIRA', status: 'AVAILABLE', current_lat: DEIRA.lat, current_lng: DEIRA.lng }]);
    await run();
    const args = upsertArgs();
    expect(args[8]).toBeNull();
    expect(args[9]).toBeNull();
    expect(args[10]).toBeNull();
    expect(String(args[12])).toContain('Confirm the exact incident location');
  });
});
