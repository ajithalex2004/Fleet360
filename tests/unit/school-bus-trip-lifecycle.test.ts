/**
 * tests/unit/school-bus-trip-lifecycle.test.ts
 *
 * Start, Complete, Breakdown and posted events answer an error when the trip
 * was not updated or the database rejects the write, and guardians are only
 * messaged about events that were saved. The SQL itself runs against
 * PostgreSQL in tests/integration/school-bus-trip-lifecycle-postgres.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const TENANT = 'tenant-a';
const TRIP = '33333333-3333-4333-8333-333333333333';
const STUDENT = '44444444-4444-4444-8444-444444444444';

const st = vi.hoisted(() => ({
  status: 'SCHEDULED' as string | null,
  updated: true,
  failOn: null as RegExp | null,
  commitFails: false,
  calls: [] as Array<{ sql: string; args: unknown[] }>,
  notify: [] as unknown[][],
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/school-bus-notify', () => ({ notifyGuardians: async (...a: unknown[]) => { st.notify.push(a); return []; } }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_p: unknown, _t: string, fn: (t: unknown) => Promise<unknown>) => {
    const run = (sql: string, args: unknown[]) => {
      st.calls.push({ sql, args });
      if (st.failOn?.test(sql)) throw new Error('42804: secret database detail');
    };
    const out = await fn({
      $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
        run(sql, args);
        if (/UPDATE school_bus_trips/.test(sql)) return st.updated ? [{ id: TRIP, status: 'NEW', trip_code: 'T-1', route_name: 'Al Barsha', direction: 'PICKUP', duration_min: 40 }] : [];
        if (/INSERT INTO school_bus_trip_events/.test(sql)) return [{ id: 'e1' }];
        if (/FROM school_bus_students/.test(sql)) return [{ id: 's1' }, { id: 's2' }];
        if (/FROM school_bus_trips/.test(sql)) return st.status ? [{ id: TRIP, status: st.status }] : [];
        return [];
      },
      $executeRawUnsafe: async (sql: string, ...args: unknown[]) => {
        run(sql, args);
        return /UPDATE school_bus_trips/.test(sql) && !st.updated ? 0 : 1;
      },
    });
    if (st.commitFails) throw new Error('commit failed');
    return out;
  },
}));

import { NextRequest } from 'next/server';
import { POST as action } from '@/app/api/school-bus/trips/[id]/action/route';
import { POST as event } from '@/app/api/school-bus/trips/[id]/events/route';
import { busClock, busToday } from '@/lib/school-bus-time';
import { getSchedulerState } from '@/lib/jobs/scheduler';

const headers = { 'x-tenant-id': TENANT, 'x-user-id': 'u1', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' };
type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const post = (handler: Handler, body: unknown, id = TRIP) =>
  handler(new NextRequest(`http://localhost/api/school-bus/trips/${id}/x`, { method: 'POST', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const act = (name: string, id = TRIP) => post(action, { action: name }, id);
const log = (body: Record<string, unknown>) => post(event, body);
const MOVES: Array<[string, string, string]> = [['start', 'SCHEDULED', 'DEPARTURE'], ['complete', 'IN_PROGRESS', 'ARRIVAL'], ['breakdown', 'IN_PROGRESS', 'BREAKDOWN']];

beforeEach(() => {
  Object.assign(st, { status: 'SCHEDULED', updated: true, failOn: null, commitFails: false, calls: [], notify: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('trip actions', () => {
  it.each(MOVES)('%s saves the trip and its event, and messages nobody', async (name, from, type) => {
    st.status = from;
    const res = await act(name);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, trip: { id: TRIP } });
    const insert = st.calls.find((c) => /INSERT INTO school_bus_trip_events/.test(c.sql))!;
    expect(insert.sql).toContain('$2::uuid');
    expect(insert.args.slice(0, 3)).toEqual([TENANT, TRIP, type]);
    expect(st.notify).toEqual([]);
  });

  it.each(MOVES)('%s answers an error when nothing was updated or the write is rejected', async (name, from) => {
    st.status = from;
    st.updated = false;
    const stale = await act(name);
    expect(stale.status).toBe(409);
    expect((await stale.json()).ok).toBeUndefined();
    st.updated = true;
    st.failOn = /UPDATE school_bus_trips/;
    const rejected = await act(name);
    expect(rejected.status).toBe(500);
    expect((await rejected.json()).error).not.toContain('secret');
  });

  it('keeps the trip moved when only the event log fails', async () => {
    st.failOn = /INSERT INTO school_bus_trip_events/;
    expect((await act('start')).status).toBe(200);
  });

  it('refuses the wrong status, a missing trip and a malformed id', async () => {
    expect((await act('complete')).status).toBe(409);
    st.status = null;
    expect((await act('start')).status).toBe(404);
    expect((await act('start', 'nope')).status).toBe(404);
  });
});

describe('posted trip events', () => {
  it('messages guardians only about a saved event', async () => {
    expect((await log({ eventType: 'BOARDING', studentId: STUDENT, stopName: 'Gate 3', eventTime: '2026-12-27T02:52:00Z' })).status).toBe(201);
    expect((await log({ eventType: 'DEPARTURE' })).status).toBe(201);
    expect(st.notify).toEqual([
      [TENANT, 'BOARDED', [{ studentId: STUDENT, stopName: 'Gate 3', time: '06:52' }]],
      [TENANT, 'DEPARTURE', [{ studentId: 's1', details: null }, { studentId: 's2', details: null }]],
    ]);

    st.notify = [];
    for (const broken of [{ failOn: /INSERT INTO/ }, { failOn: null, commitFails: true }]) {
      Object.assign(st, broken);
      expect((await log({ eventType: 'DEPARTURE' })).status).toBe(500);
    }
    Object.assign(st, { commitFails: false, updated: false });
    expect((await log({ eventType: 'DEPARTURE' })).status).toBe(409);
    expect(st.notify).toEqual([]);
  });

  it('saves an incident without messaging anyone, and refuses a forged office decision', async () => {
    expect((await log({ eventType: 'INCIDENT', description: 'Flat tyre' })).status).toBe(201);
    expect((await log({ eventType: 'INCIDENT_DECISION' })).status).toBe(400);
    expect(st.calls.filter((c) => /INSERT INTO/.test(c.sql))).toHaveLength(1);
    expect(st.notify).toEqual([]);
  });

  it('rejects bad ids and times before touching the database', async () => {
    for (const bad of [{ studentId: 'x' }, { stopId: 'x' }, { eventTime: 'soon' }]) {
      expect((await log({ eventType: 'BOARDING', ...bad })).status).toBe(400);
    }
    expect(st.calls).toEqual([]);
  });
});

describe('bus time and the no-show schedule', () => {
  it('uses Dubai time', () => {
    expect(busClock(new Date('2026-12-27T02:52:00Z'))).toBe('06:52');
    expect(busToday(new Date('2026-12-27T21:00:00Z'))).toBe('2026-12-28');
  });

  it('runs the no-show check every 5 minutes from 06:00 to 10:00', () => {
    delete process.env.JOB_CRON_ATTENDANCE_SWEEP_NO_SHOW;
    expect(getSchedulerState().configuredJobs.find((j) => j.name === 'attendance-sweep-no-show')?.schedule).toBe('*/5 6,7,8,9 * * *');
  });
});
