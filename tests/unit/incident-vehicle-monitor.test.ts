/**
 * tests/unit/incident-vehicle-monitor.test.ts
 *
 * The Incidents Vehicle Monitor (IMS guide 3):
 *  - states Move / Idle / Stop / Not communicating / Inactive, with and
 *    without ignition data, and how long the vehicle has been in them
 *  - alerts: excess idle, overspeed episodes (one siren per episode),
 *    harsh braking / acceleration / cornering from device events
 *  - threshold validation, the Action Centre feed and the Excel export
 *  - the gateway storing ignition and the driving event once the
 *    migration has run, and not touching them before
 *  - the monitor API with the database mocked
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const db = vi.hoisted(() => ({
  available: true,
  settingsTable: true,
  pingColumns: true,
  settingsRow: null as null | Record<string, number>,
  responseVehicles: [] as Array<Record<string, unknown>>,
  recent: [] as Array<Record<string, unknown>>,
  last: [] as Array<Record<string, unknown>>,
  sos: [] as Array<Record<string, unknown>>,
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  txOverride: null as unknown,
}));

vi.mock('@/lib/incidents/coordinates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/coordinates')>('@/lib/incidents/coordinates');
  return {
    ...actual,
    hasColumns: async (_tx: unknown, set: { table: string }) =>
      (set.table === 'incident_monitor_settings' ? db.settingsTable : set.table === 'bus_gps_pings' ? db.pingColumns : true),
  };
});
vi.mock('@/lib/incidents/dispatch-db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/dispatch-db')>('@/lib/incidents/dispatch-db');
  return { ...actual, dispatchAvailable: async () => db.available, listResponseVehicles: async () => db.responseVehicles };
});
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
const tx = {
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    db.queries.push({ sql, args });
    if (/FROM operations\.incident_monitor_settings/.test(sql)) return db.settingsRow ? [db.settingsRow] : [];
    if (/ROW_NUMBER/.test(sql)) return db.recent;
    if (/unnest/.test(sql)) return db.last;
    if (/FROM alerts/.test(sql)) return db.sos;
    return [];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { db.executes.push({ sql, args }); return 1; },
};
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: unknown) => Promise<T>) => fn(db.txOverride ?? tx),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));

import { NextRequest } from 'next/server';
import {
  DEFAULT_MONITOR_SETTINGS as S, alertCounts, monitorCsv, parseMonitorSettings, stateCounts, vehicleEvents, vehicleStatus,
  type MonitorPing,
} from '@/lib/incidents/vehicle-monitor';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MIN = 60_000;
/** A ping `ago` minutes before NOW. */
const p = (ago: number, speedKmh: number, extra: Partial<MonitorPing> = {}): MonitorPing => ({
  at: NOW - ago * MIN, lat: 24.4, lng: 54.4, speedKmh, headingDeg: 90, ignition: null, eventCode: null, ...extra,
});

beforeEach(() => {
  db.available = true; db.settingsTable = true; db.pingColumns = true; db.settingsRow = null;
  db.responseVehicles = []; db.recent = []; db.last = []; db.sos = []; db.queries = []; db.executes = []; db.txOverride = null;
});

describe('vehicle states', () => {
  it('Move, Idle and Stop from speed and ignition', () => {
    expect(vehicleStatus([p(1, 45)], S, NOW).state).toBe('MOVE');
    expect(vehicleStatus([p(1, 0, { ignition: true })], S, NOW).state).toBe('IDLE');
    expect(vehicleStatus([p(1, 0, { ignition: false })], S, NOW).state).toBe('STOP');
  });

  it('without ignition data: stationary and still reporting is idle, gone quiet is stop', () => {
    expect(vehicleStatus([p(2, 0)], S, NOW).state).toBe('IDLE');
    expect(vehicleStatus([p(20, 0)], S, NOW).state).toBe('STOP');
  });

  it('not communicating after 30 min from moving, 2 h from idle / stop', () => {
    expect(vehicleStatus([p(29, 60)], S, NOW).state).toBe('MOVE');
    expect(vehicleStatus([p(31, 60)], S, NOW).state).toBe('NC');
    expect(vehicleStatus([p(90, 0, { ignition: false })], S, NOW).state).toBe('STOP');
    expect(vehicleStatus([p(121, 0, { ignition: false })], S, NOW).state).toBe('NC');
  });

  it('inactive after 24 h, or when it never reported', () => {
    expect(vehicleStatus([p(24 * 60 + 1, 0)], S, NOW).state).toBe('INACTIVE');
    expect(vehicleStatus([], S, NOW)).toMatchObject({ state: 'INACTIVE', lastReportAt: null, position: null });
  });

  it('uses the tenant thresholds', () => {
    expect(vehicleStatus([p(31, 60)], { ...S, ncMovingMin: 45 }, NOW).state).toBe('MOVE');
  });

  it('knows how long the vehicle has been in its state', () => {
    const pings = [p(1, 0, { ignition: true }), p(5, 0, { ignition: true }), p(12, 0, { ignition: true }), p(14, 50)];
    expect(vehicleStatus(pings, S, NOW).stateSince).toBe(new Date(NOW - 12 * MIN).toISOString());
  });
});

describe('alerts', () => {
  it('excess idle once idling for the threshold', () => {
    const idle = (mins: number) => [p(1, 0, { ignition: true }), p(mins, 0, { ignition: true })];
    expect(vehicleStatus(idle(10), S, NOW).alerts).toEqual([]);
    expect(vehicleStatus(idle(16), S, NOW).alerts[0]).toMatchObject({ type: 'EXCESS_IDLE', detail: 'Idle for 16 min' });
  });

  it('groups overspeed into episodes, and keys the newest for the siren', () => {
    // newest first: speeding now (episode 2), normal, speeding 20 min ago (episode 1)
    const pings = [p(1, 118), p(2, 112), p(10, 80), p(20, 130), p(21, 105)];
    const s = vehicleStatus(pings, S, NOW);
    const a = s.alerts.find((x) => x.type === 'OVERSPEED')!;
    expect(a).toMatchObject({ count: 2, maxSpeedKmh: 130 });
    expect(s.overspeedKey).toBe(String(NOW - 2 * MIN));
    expect(s.overspeedingNow).toBe(true);
    // The same episode gets the same key on the next refresh; a new one a new key.
    expect(vehicleStatus([p(0.5, 115), ...pings], S, NOW).overspeedKey).toBe(String(NOW - 2 * MIN));
  });

  it('ignores speeding older than the alert window and respects the limit', () => {
    expect(vehicleStatus([p(1, 50), p(90, 140)], S, NOW).alerts).toEqual([]);
    expect(vehicleStatus([p(1, 110)], { ...S, overspeedKmh: 120 }, NOW).alerts).toEqual([]);
  });

  it('harsh driving from the device events', () => {
    const s = vehicleStatus([
      p(1, 40, { eventCode: 'HARSH_BRAKING' }), p(3, 50, { eventCode: 'HARSH_BRAKING' }), p(4, 30, { eventCode: 'HARSH_CORNERING' }),
    ], S, NOW);
    expect(s.alerts.map((a) => [a.type, a.count])).toEqual([['HARSH_BRAKING', 2], ['HARSH_CORNERING', 1]]);
  });

  it('counts states and alerts, and feeds the Action Centre', () => {
    const moving = vehicleStatus([p(1, 125)], S, NOW);
    const quiet = vehicleStatus([p(40, 60)], S, NOW);
    expect(stateCounts([moving.state, quiet.state])).toMatchObject({ ALL: 2, MOVE: 1, NC: 1 });
    expect(alertCounts([moving.alerts, quiet.alerts]).OVERSPEED).toBe(1);
    expect(vehicleEvents('v1', 'RSP-1', moving)[0]).toMatchObject({ kind: 'OVERSPEED', severity: 'HIGH', vehicleLabel: 'RSP-1' });
    expect(vehicleEvents('v2', 'RSP-2', quiet)[0]).toMatchObject({ kind: 'NC' });
    expect(vehicleEvents('v3', 'RSP-3', vehicleStatus([], S, NOW))).toEqual([]);
  });
});

describe('thresholds', () => {
  it('validates edits and keeps unspecified values', () => {
    expect(parseMonitorSettings({ overspeedKmh: '90' })).toEqual({ ok: true, value: { ...S, overspeedKmh: 90 } });
    expect(parseMonitorSettings({ overspeedKmh: 5 })).toMatchObject({ ok: false });
    expect(parseMonitorSettings({ excessIdleMin: 2.5 })).toMatchObject({ ok: false });
    expect(parseMonitorSettings({ ncMovingMin: 60, ncStoppedMin: 30 })).toMatchObject({ ok: false });
    expect(parseMonitorSettings({ inactiveHours: 1 })).toMatchObject({ ok: false });
  });
});

describe('Excel export', () => {
  it('has a BOM, the grid columns, and neutralises formulas', () => {
    const csv = monitorCsv([{
      code: '=HYPERLINK("x")', plate: 'AD 1', vehicleType: 'Tow', driverName: 'Omar, Jr', busyIncidentNo: 'INC-1',
      status: vehicleStatus([p(1, 120, { ignition: true })], S, NOW),
    }]);
    expect(csv.startsWith('\uFEFFVehicle,Plate,Type,Driver,State')).toBe(true);
    const row = csv.split('\r\n')[1];
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain('"Omar, Jr"');
    expect(row).toContain('Move');
    expect(row).toContain('On');
    expect(row).toContain('Overspeed');
  });
});

describe('gateway stores ignition and driving events', () => {
  it('parses harsh cornering and string ignition flags', async () => {
    const { normalizeTelemetryPacket, pingEventCode } = await import('@/lib/telematics/gateway-ingest');
    const n = normalizeTelemetryPacket({ imei: '1', lat: 24.4, lng: 54.4, speed: 30, timestamp: '2026-12-22T10:00:00Z', io: { ignition: 'false', harsh_cornering: 1 } });
    expect(n?.ignition).toBe(false);
    expect(n?.harshCornering).toBe(true);
    expect(pingEventCode(n!)).toBe('HARSH_CORNERING');
    expect(pingEventCode({ harshBraking: true, harshCornering: true })).toBe('HARSH_BRAKING');
    expect(pingEventCode({})).toBeNull();
  });

  const ingestTx = () => {
    const calls = { executes: [] as Array<{ sql: string; args: unknown[] }> };
    const t = {
      vehicle: {
        findMany: async () => [{ id: 'veh-1', vehicleCode: 'RSP-1', licensePlate: 'AD 1', deviceId: 'IMEI1', odometerReading: null, fuelLevel: null }],
        update: async () => ({}),
      },
      busGpsPing: { create: vi.fn(async () => ({ id: 'ping-1' })) },
      tripSchedule: { findFirst: async () => null, findMany: async () => [] },
      $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { calls.executes.push({ sql, args }); return 1; },
      $queryRawUnsafe: async () => [],
    };
    return { t, calls };
  };

  it('writes them once the columns exist, and only then', async () => {
    const { processTelemetryBatch } = await import('@/lib/telematics/gateway-ingest');
    const ping = { imei: 'IMEI1', occurredAt: new Date(), latitude: 24.4, longitude: 54.4, speedKmh: 40, headingDeg: 0, ignition: true, harshBraking: true };

    for (const present of [true, false]) {
      db.pingColumns = present;
      const { t, calls } = ingestTx();
      db.txOverride = t;
      const res = await processTelemetryBatch('tenant-a', [ping]);
      expect(res.errors).toEqual([]);
      expect(res.processed).toBe(1);
      const update = calls.executes.find((e) => /UPDATE fleet\.bus_gps_pings/.test(e.sql));
      if (present) expect(update?.args).toEqual([true, 'HARSH_BRAKING', 'ping-1']);
      else expect(update).toBeUndefined();
    }
  });
});

describe('/api/incidents/monitor', () => {
  const vehicle = (id: string, over: Record<string, unknown> = {}) => ({
    id, plate_number: `AD ${id}`, vehicle_code: `RSP-${id}`, vehicle_type: 'Tow', driver_name: 'Omar', status: 'ACTIVE',
    busy_incident_id: null, busy_incident_no: null, busy_status: null, ...over,
  });
  const row = (vehicle_id: string, ago: number, speed: number, over: Record<string, unknown> = {}) => ({
    vehicle_id, latitude: 24.4, longitude: 54.4, speed_kmh: speed, heading_deg: 0, occurred_at: new Date(Date.now() - ago * MIN), ...over,
  });

  it('returns states, alerts, counts and the feed for response vehicles', async () => {
    db.responseVehicles = [vehicle('1'), vehicle('2', { busy_incident_id: 'i1', busy_incident_no: 'INC-1' }), vehicle('3')];
    db.recent = [row('1', 1, 130, { ignition: true }), row('1', 2, 90, { ignition: true }), row('2', 3, 0, { ignition: false })];
    db.last = [row('3', 3 * 60, 0)];
    db.sos = [{ id: 's1', subject_id: '2', title: 'SOS', created_at: new Date() }];
    const { GET } = await import('@/app/api/incidents/monitor/route');
    const res = await GET(new NextRequest('http://x/api/incidents/monitor'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.vehicles.map((v: { id: string; status: { state: string } }) => [v.id, v.status.state])).toEqual([['1', 'MOVE'], ['2', 'STOP'], ['3', 'NC']]);
    expect(body.stateCounts).toMatchObject({ ALL: 3, MOVE: 1, STOP: 1, NC: 1 });
    expect(body.alertCounts.OVERSPEED).toBe(1);
    expect(body.events[0]).toMatchObject({ kind: 'SOS', vehicleLabel: 'RSP-2', severity: 'CRITICAL' });
    expect(body.settings).toEqual(S);
    // Pings are read only for this tenant's response vehicles, and the quiet one gets its last report.
    expect(db.queries.find((q) => /ROW_NUMBER/.test(q.sql))!.args.slice(0, 2)).toEqual(['tenant-a', ['1', '2', '3']]);
    expect(db.queries.find((q) => /unnest/.test(q.sql))!.args.slice(0, 2)).toEqual(['tenant-a', ['3']]);
  });

  it('reads no ignition or events before the migration', async () => {
    db.pingColumns = false; db.settingsTable = false;
    db.responseVehicles = [vehicle('1')];
    const { GET } = await import('@/app/api/incidents/monitor/route');
    const body = await (await GET(new NextRequest('http://x/api/incidents/monitor'))).json();
    expect(body.settingsEditable).toBe(false);
    expect(db.queries.find((q) => /ROW_NUMBER/.test(q.sql))!.sql).not.toMatch(/ignition/);
  });

  it('exports CSV', async () => {
    db.responseVehicles = [vehicle('1')];
    db.recent = [row('1', 1, 40)];
    const { GET } = await import('@/app/api/incidents/monitor/route');
    const res = await GET(new NextRequest('http://x/api/incidents/monitor?format=csv'));
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/vehicle-monitor-.*\.csv/);
    expect(await res.text()).toContain('RSP-1');
  });

  it('saves thresholds, and refuses before the migration or with bad values', async () => {
    const { PUT } = await import('@/app/api/incidents/monitor/route');
    const put = (body: unknown) => PUT(new NextRequest('http://x/api/incidents/monitor', { method: 'PUT', body: JSON.stringify(body) }));

    expect((await put({ overspeedKmh: 2 })).status).toBe(400);
    const ok = await put({ overspeedKmh: 90 });
    expect(ok.status).toBe(200);
    expect(db.executes[0].args).toEqual(['tenant-a', 90, 15, 30, 120, 24, null]);

    db.settingsTable = false;
    expect((await put({ overspeedKmh: 90 })).status).toBe(503);
  });
});
