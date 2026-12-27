/**
 * School bus trip lifecycle and the no-show sweep through the real handlers and
 * PostgreSQL with RLS, with fake WhatsApp and email senders. Start, Complete
 * and every logged event used to be rejected by PostgreSQL (text parameters for
 * timestamptz and uuid columns) while the API answered "ok".
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const sent = vi.hoisted(() => [] as Array<{ to: string; body: string }>);
vi.mock('@/lib/whatsapp', () => ({ sendWhatsApp: async (m: { to: string; body: string }) => { sent.push(m); return { sent: true }; } }));
vi.mock('@/lib/email', () => ({ sendEmail: async () => { throw new Error('no email expected'); } }));

import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { POST as action } from '@/app/api/school-bus/trips/[id]/action/route';
import { POST as event } from '@/app/api/school-bus/trips/[id]/events/route';
import { POST as sweep } from '@/app/api/school-bus/attendance/sweep-no-show/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, other, route] = Array.from({ length: 3 }, () => crypto.randomUUID());
const req = (path: string, body: unknown = {}, t = tenant) => new NextRequest(`http://localhost/api/school-bus/${path}`, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'x-tenant-id': t, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
});
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const sql = <T = Record<string, unknown>>(q: string, ...v: unknown[]) => withPlatformAdmin(prisma, (tx) => tx.$queryRawUnsafe<T[]>(q, ...v));
const act = (id: string, name: string, t = tenant) => action(req('trips/x/action', { action: name }, t), at(id));
const log = (id: string, body: Record<string, unknown>) => event(req('trips/x/events', body), at(id));
const readTrip = async (id: string) => (await sql(`SELECT * FROM school_bus_trips WHERE id = $1::uuid`, id))[0];
const events = async (id: string) => (await sql<{ event_type: string }>(`SELECT event_type FROM school_bus_trip_events WHERE trip_id = $1::uuid ORDER BY created_at`, id)).map((e) => e.event_type);
const settle = () => new Promise((r) => setTimeout(r, 400));

async function newTrip(status = 'SCHEDULED', startedMinsAgo: number | null = null) {
  const [t] = await sql<{ id: string }>(
    `INSERT INTO school_bus_trips (tenant_id, route_id, route_name, trip_code, scheduled_date, scheduled_start, status, actual_start)
     VALUES ($1, $2::uuid, 'Route A', $3, (NOW() AT TIME ZONE 'Asia/Dubai')::date, '06:45', $4, NOW() - ($5 || ' minutes')::interval) RETURNING id::text`,
    tenant, route, `T-${crypto.randomUUID().slice(0, 8)}`, status, startedMinsAgo === null ? null : String(startedMinsAgo));
  return t.id;
}
const attendance = (student: string, status: string, session = 'MORNING') => sql(
  `INSERT INTO school_bus_attendance (tenant_id, student_id, date, session_type, status)
   VALUES ($1, $2::uuid, (NOW() AT TIME ZONE 'Asia/Dubai')::date, $4, $3)
   ON CONFLICT (student_id, date, session_type) DO UPDATE SET status = EXCLUDED.status`, tenant, student, status, session);
async function newStudent(name: string, phone: string) {
  const [s] = await sql<{ id: string }>(
    `INSERT INTO school_bus_students (tenant_id, student_code, first_name, last_name, route_id, guardian1_phone, pickup_stop)
     VALUES ($1, $2, $3, 'Test', $4::uuid, $5, 'Gate 3') RETURNING id::text`,
    tenant, `S-${crypto.randomUUID().slice(0, 8)}`, name, route, phone);
  return s.id;
}

describe.skipIf(!hasDb)('school bus trip lifecycle on PostgreSQL', () => {
  let mona = '';
  let omar = '';
  beforeAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.tenant.createMany({ data: [tenant, other].map((id) => ({ id, name: `SBL ${id}`, code: `SBL${id.slice(0, 8)}`, domain: `${id}.example.com`, isActive: true })) });
      await tx.$executeRawUnsafe(`INSERT INTO school_bus_routes (id, tenant_id, route_name, departure_time) VALUES ($1::uuid, $2, 'Route A', '06:45')`, route, tenant);
    });
    mona = await newStudent('Mona', '+10000000001');
    omar = await newStudent('Omar', '+10000000002');
  });
  beforeEach(async () => {
    await sql(`DELETE FROM school_bus_trip_events WHERE tenant_id = $1`, tenant);
    await sql(`DELETE FROM school_bus_trips WHERE tenant_id = $1`, tenant);
    await sql(`DELETE FROM school_bus_attendance WHERE tenant_id = $1`, tenant);
    sent.length = 0;
  });
  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM school_bus_guardian_notifications WHERE student_id = ANY($1::uuid[])`, [mona, omar].filter(Boolean));
      for (const t of ['school_bus_attendance', 'school_bus_trip_events', 'school_bus_trips', 'school_bus_students', 'school_bus_routes']) {
        await tx.$executeRawUnsafe(`DELETE FROM ${t} WHERE tenant_id = ANY($1::text[])`, [tenant, other]);
      }
      await tx.tenant.deleteMany({ where: { id: { in: [tenant, other] } } });
    });
  });

  it('starts and completes a trip, and messages nobody', async () => {
    const id = await newTrip();
    expect((await act(id, 'start')).status).toBe(200);
    expect(await readTrip(id)).toMatchObject({ status: 'IN_PROGRESS', actual_start: expect.any(Date) });
    await sql(`UPDATE school_bus_trips SET actual_start = NOW() - INTERVAL '40 minutes' WHERE id = $1::uuid`, id);
    expect((await act(id, 'complete')).status).toBe(200);
    expect(await readTrip(id)).toMatchObject({ status: 'COMPLETED', actual_end: expect.any(Date), duration_min: 40 });
    expect(await events(id)).toEqual(['DEPARTURE', 'ARRIVAL']);
    await settle();
    expect(sent).toEqual([]);
  });

  it('records a breakdown with its event', async () => {
    const id = await newTrip('IN_PROGRESS', 5);
    expect((await act(id, 'breakdown')).status).toBe(200);
    expect((await readTrip(id)).status).toBe('BREAKDOWN');
    expect(await events(id)).toEqual(['BREAKDOWN']);
  });

  it("does not touch another tenant's trip", async () => {
    const id = await newTrip();
    expect((await act(id, 'start', other)).status).toBe(404);
    expect((await readTrip(id)).status).toBe('SCHEDULED');
  });

  it('stores posted events and moves the trip', async () => {
    const id = await newTrip();
    const res = await log(id, { eventType: 'DEPARTURE', lat: 25, lng: 55.27, metadata: { source: 'gps' } });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    expect((await log(id, { eventType: 'BOARDING', studentId: mona, stopName: 'Gate 3', eventTime: '2026-12-27T02:52:00Z' })).status).toBe(201);
    expect(await readTrip(id)).toMatchObject({ status: 'IN_PROGRESS', students_boarded: 1 });
    expect(await events(id)).toEqual(['DEPARTURE', 'BOARDING']);
    await settle();
    expect(sent.map((m) => m.to).sort()).toEqual(['+10000000001', '+10000000001', '+10000000002']);
    expect(sent.some((m) => m.body.includes('06:52'))).toBe(true);
  });

  it('refuses an event that does not fit the trip, and messages nobody', async () => {
    const id = await newTrip('CANCELLED');
    for (const eventType of ['DEPARTURE', 'ARRIVAL', 'BREAKDOWN']) expect((await log(id, { eventType })).status).toBe(409);
    expect((await readTrip(id)).status).toBe('CANCELLED');
    expect(await events(id)).toEqual([]);
    await settle();
    expect(sent).toEqual([]);
  });

  it('sends an incident to the route, except students excused from that session', async () => {
    const id = await newTrip('IN_PROGRESS', 10);
    await attendance(omar, 'EXCUSED');
    await attendance(mona, 'EXCUSED', 'AFTERNOON');
    expect((await log(id, { eventType: 'INCIDENT', description: 'Flat tyre' })).status).toBe(201);
    await settle();
    expect(sent).toEqual([{ to: '+10000000001', body: expect.stringContaining('Flat tyre') }]);
  });

  describe('no-show sweep', () => {
    const run = async () => (await sweep(req('attendance/sweep-no-show'))).json();
    async function finishedTrip(boarded: string | null, endedMinsAgo = 2) {
      const id = await newTrip('COMPLETED', endedMinsAgo + 60);
      await sql(`UPDATE school_bus_trips SET actual_end = NOW() - ($2 || ' minutes')::interval WHERE id = $1::uuid`, id, String(endedMinsAgo));
      if (boarded) await sql(`INSERT INTO school_bus_trip_events (tenant_id, trip_id, event_type, student_id) VALUES ($1, $2::uuid, 'BOARDING', $3::uuid)`, tenant, id, boarded);
      return id;
    }

    it('messages the students who were not scanned, once', async () => {
      const id = await finishedTrip(mona);
      expect(await run()).toMatchObject({ tripsScanned: 1, candidates: 1, notified: 1, errors: 0 });
      expect(sent).toEqual([{ to: '+10000000002', body: expect.stringContaining('Omar did not board the bus at Gate 3') }]);
      expect(await sql(`SELECT student_id::text, status, marked_by, trip_id::text FROM school_bus_attendance WHERE tenant_id = $1`, tenant))
        .toEqual([{ student_id: omar, status: 'ABSENT', marked_by: 'AUTO_NO_SHOW', trip_id: id }]);
      expect(await run()).toMatchObject({ candidates: 0, notified: 0 });
      expect(sent).toHaveLength(1);
    });

    it('messages students the staff marked absent, but not present, late or excused ones', async () => {
      await finishedTrip(mona);
      for (const status of ['PRESENT', 'LATE', 'EXCUSED']) {
        await attendance(omar, status);
        expect(await run()).toMatchObject({ tripsScanned: 1, candidates: 0, notified: 0 });
      }
      await attendance(omar, 'ABSENT');
      expect(await run()).toMatchObject({ candidates: 1, notified: 1 });
    });

    it('messages nobody without scans, long after the trip, or while the route still has a bus to come', async () => {
      const cases: Array<() => Promise<unknown>> = [
        () => finishedTrip(null),
        () => finishedTrip(mona, 90),
        async () => { await finishedTrip(mona); await newTrip('SCHEDULED'); },
        () => newTrip('IN_PROGRESS', 60),
      ];
      for (const setUp of cases) {
        await sql(`DELETE FROM school_bus_trips WHERE tenant_id = $1`, tenant);
        await setUp();
        expect(await run()).toMatchObject({ tripsScanned: 0, notified: 0, errors: 0 });
      }
      expect(sent).toEqual([]);
    });

    it('finds the trip on a scheduled run over all tenants', async () => {
      await finishedTrip(mona);
      vi.stubEnv('CRON_SECRET', 'it-secret');
      const res = await sweep(new NextRequest('http://localhost/api/school-bus/attendance/sweep-no-show', { method: 'POST', headers: { authorization: 'Bearer it-secret' } }));
      vi.unstubAllEnvs();
      expect(await res.json()).toMatchObject({ tenantsScanned: 1, notified: 1 });
    });
  });
});
