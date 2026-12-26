/**
 * tests/unit/incident-sos-warning.test.ts
 *
 * The SOS warning on office screens:
 *  - the feed returns unacknowledged SOS incidents of the tenant, latest position first
 *  - a failed read is an error, never an empty list
 *  - an acknowledgement covers only the press the person was shown
 *  - it shows on office screens only, and a new press sounds again
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('next/server', async () => await import('next/server.js'));

const m = vi.hoisted(() => ({
  rows: [] as Array<[RegExp, unknown[]]>,
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  fail: false,
  user: { firstName: 'Sara', lastName: 'Ali', username: 'sara' } as object | null,
}));
const tx = {
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    if (m.fail) throw new Error('db down');
    m.calls.push({ sql, args });
    return m.rows.find(([re]) => re.test(sql))?.[1] ?? [];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { m.calls.push({ sql, args }); return 1; },
};
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: async () => m.user } } }));
vi.mock('@/lib/rls', () => ({ withTenantRls: <T>(_p: unknown, _t: string, fn: (t: unknown) => Promise<T>) => fn(tx) }));
vi.mock('@/lib/tenant-context', () => ({ requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }) }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/incidents/sos/route';
import { POST } from '@/app/api/incidents/[id]/sos-ack/route';
import { repeatLocation } from '@/lib/incidents/sos-feed';
import { createSosIncident } from '@/lib/incidents/create';
import { isOfficeScreen, pressKey, pressedAgo } from '@/lib/incidents/sos-alarm';

const ROW = {
  id: 'inc-1', incident_no: 'INC-1', incident_type: 'OTHER', location: '24.40000, 54.40000',
  driver_name: 'Omar', vehicle: 'AD 1', pressed_ms: 1000n, last_repeat: null,
};
const get = () => GET(new NextRequest('http://x/api/incidents/sos'));
const ack = (body: unknown) => POST(
  new NextRequest('http://x/api/incidents/inc-1/sos-ack', { method: 'POST', body: JSON.stringify(body), headers: { 'x-user-id': 'u-1' } }),
  { params: Promise.resolve({ id: 'inc-1' }) },
);
const note = () => m.calls.find((c) => /INSERT INTO incident_notes/.test(c.sql));
const pressed = (pressed_ms: bigint, acked = false) => {
  m.rows = [[/SELECT vehicle_id::text/, [{ vehicle_id: 'veh-1', driver_id: 'drv-1' }]], [/AS acked/, [{ pressed_ms, acked }]]];
};

beforeEach(() => {
  m.rows = []; m.calls = []; m.fail = false;
  m.user = { firstName: 'Sara', lastName: 'Ali', username: 'sara' };
});

describe('GET /api/incidents/sos', () => {
  it('returns the tenant\'s warnings', async () => {
    m.rows = [[/operations\.incidents/, [ROW]]];
    const res = await get();
    expect(await res.json()).toEqual({ warnings: [{
      id: 'inc-1', incidentNo: 'INC-1', medical: false, driverName: 'Omar', vehicle: 'AD 1',
      location: '24.40000, 54.40000', pressedAt: 1000, repeated: false,
    }] });
    expect(m.calls[0].args[0]).toBe('tenant-a');
    expect(m.calls[0].sql).toContain('i.tenant_id::text = $1');
  });

  it('shows where the driver pressed last', async () => {
    m.rows = [[/operations\.incidents/, [{ ...ROW, incident_type: 'MEDICAL', last_repeat: 'SOS pressed again as a medical emergency at 25.10000, 55.20000. Omar pressed SOS' }]]];
    expect((await (await get()).json()).warnings[0]).toMatchObject({ location: '25.10000, 55.20000', repeated: true, medical: true });
    expect(repeatLocation('SOS pressed again at -1.50000, 30.00000. x')).toBe('-1.50000, 30.00000');
    expect(repeatLocation('SOS pressed again. Omar at 1.5, 2.5.')).toBeNull();
  });

  it('answers 500, not an empty list, when it cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.fail = true;
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('warnings');
  });
});

describe('POST /api/incidents/:id/sos-ack', () => {
  it('writes who acknowledged, under the lock a press takes', async () => {
    pressed(1000n);
    expect((await ack({ pressedAt: 1000 })).status).toBe(200);
    expect(note()?.args).toEqual(['inc-1', 'SOS_ACK', 'SOS acknowledged by Sara Ali', 'Sara Ali', 'tenant-a']);
    const lock = m.calls.findIndex((c) => /pg_advisory_xact_lock/.test(c.sql));
    expect(m.calls[lock].args).toEqual(['incident-sos:tenant-a:veh-1']);
    expect(lock).toBeLessThan(m.calls.findIndex((c) => /AS acked/.test(c.sql)));
  });

  it('refuses when the driver has pressed again since', async () => {
    pressed(2000n);
    expect((await ack({ pressedAt: 1000 })).status).toBe(409);
    expect(note()).toBeUndefined();
  });

  it('is done once when two people acknowledge', async () => {
    pressed(1000n, true);
    expect((await ack({ pressedAt: 1000 })).status).toBe(200);
    expect(note()).toBeUndefined();
  });

  it('404 for anything but an SOS incident of the tenant, 400 without the press', async () => {
    expect((await ack({ pressedAt: 1000 })).status).toBe(404);
    expect((await ack({})).status).toBe(400);
  });
});

describe('a press after an acknowledgement', () => {
  const press = async (driverId: string | null) => {
    m.calls = [];
    m.rows = [[/description LIKE 'Driver SOS%'/, [{ id: 'inc-1', incident_no: 'INC-1', incident_type: 'OTHER', location: null }]]];
    await createSosIncident(tx as never, { tenantId: 'tenant-a', vehicleId: 'veh-1', driverId, medical: false, detail: 'x', point: null });
    return m.calls.find((c) => /INTERVAL '5 minutes'/.test(c.sql))!.sql;
  };
  it('from a driver is not held back by the five-minute limit; a device alarm is', async () => {
    expect(await press('drv-1')).toContain('SOS_ACK');
    expect(await press(null)).not.toContain('SOS_ACK');
  });
});

describe('the warning on screen', () => {
  it('is for office screens', () => {
    for (const p of ['/platform', '/incidents/active', '/bus-ops', '/customer-mgmt', '/leasing/alerts', '/ambulance/dispatch']) expect(isOfficeScreen(p), p).toBe(true);
    for (const p of ['/', '/login', '/driver-app/today', '/customer-portal/home', '/school-bus/parent/alerts', '/bus-ops/driver', '/portal/acme/school-bus']) expect(isOfficeScreen(p), p).toBe(false);
  });

  it('treats a new press as new', () => {
    expect(pressKey({ id: 'a', pressedAt: 1 })).not.toBe(pressKey({ id: 'a', pressedAt: 2 }));
    expect([pressedAgo(0, 59_000), pressedAgo(0, 300_000), pressedAgo(0, 7_800_000)]).toEqual(['just now', '5 min ago', '2 h 10 min ago']);
  });

  it('is mounted in the shared office runtime', () => {
    expect(readFileSync('src/components/GlobalDeferredWidgets.tsx', 'utf8')).toContain('<SosAlarm />');
  });
});
