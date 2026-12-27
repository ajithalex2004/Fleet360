/**
 * Approving a driver's incident report through the real handlers and PostgreSQL
 * with RLS, with fake senders: nobody is told before the office decides, two
 * people deciding at the same moment send once, and drivers cannot decide.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fake = vi.hoisted(() => ({ sent: [] as Array<{ to: string; body: string }>, failFor: '' }));
vi.mock('@/lib/whatsapp', () => ({
  sendWhatsApp: async (m: { to: string; body: string }) => { fake.sent.push(m); return { sent: m.to !== fake.failFor }; },
}));
vi.mock('@/lib/email', () => ({ sendEmail: async () => { throw new Error('no email expected'); } }));

import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { signSession } from '@/lib/tenant-session';
import { systemRolePermissions } from '@/lib/authz/session-permissions';
import { POST as postEvent } from '@/app/api/school-bus/trips/[id]/events/route';
import { GET as list } from '@/app/api/school-bus/incidents/route';
import { GET as progress, POST as decide } from '@/app/api/school-bus/incidents/[id]/approval/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, other, route, dana, omar, driver, outsider] = Array.from({ length: 7 }, () => crypto.randomUUID());
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const sql = <T = Record<string, unknown>>(q: string, ...v: unknown[]) => withPlatformAdmin(prisma, (tx) => tx.$queryRawUnsafe<T[]>(q, ...v));

async function call(user: string, method = 'GET', body?: unknown) {
  const t = user === outsider ? other : tenant;
  const role = 'TRANSPORT_OPERATOR';
  const token = await signSession({ userId: user, tenantId: t, plan: 'PROFESSIONAL', role, permissions: systemRolePermissions(role) });
  return new NextRequest('http://localhost/api/school-bus/x', {
    method, ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { 'x-tenant-id': t, 'x-user-id': user, 'x-user-role': role, cookie: `xl-session=${token}`, 'content-type': 'application/json' },
  });
}
const waiting = async (user = dana) => (await (await list(await call(user))).json()).reports;
const send = async (id: string, user = dana, text = 'The bus is 10 minutes late.') => decide(await call(user, 'POST', { decision: 'send', text }), at(id));
const report = async (id: string) => (await progress(await call(dana), at(id))).json();
const settled = (id: string) => vi.waitFor(async () => {
  const r = await report(id);
  expect(r.waiting).toEqual([]);
  return r;
}, { timeout: 5_000 });
const decisions = (tripId: string) => sql<{ description: string; metadata: Record<string, unknown> }>(
  `SELECT description, metadata FROM school_bus_trip_events WHERE trip_id = $1::uuid AND event_type = 'INCIDENT_DECISION'`, tripId);

describe.skipIf(!hasDb)('incident approval on PostgreSQL', () => {
  const students: Record<string, string> = {};
  let trip = '';
  async function incident(description = 'Tyre burst, my fault') {
    const res = await postEvent(await call(driver, 'POST', { eventType: 'INCIDENT', description, metadata: { severity: 'HIGH' } }), at(trip));
    expect(res.status).toBe(201);
    return (await res.json()).event.id as string;
  }

  beforeAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.tenant.createMany({ data: [tenant, other].map((id) => ({ id, name: `SBI ${id}`, code: `SBI${id.slice(0, 8)}`, domain: `${id}.example.com`, isActive: true })) });
      await tx.user.createMany({ data: [[dana, 'Dana', 'STAFF'], [omar, 'Omar', 'STAFF'], [driver, 'Driver', 'DRIVER'], [outsider, 'Other', 'STAFF']]
        .map(([id, firstName, userType]) => ({ id, username: id, email: `${id}@example.com`, updatedAt: new Date(), firstName, lastName: 'Test', userType, isActive: true })) as never });
      await tx.$executeRawUnsafe(`INSERT INTO school_bus_routes (id, tenant_id, route_name, departure_time) VALUES ($1::uuid, $2, 'Route A', '06:45')`, route, tenant);
      for (const [name, phone] of [['Mona', '+10000000001'], ['Ali', '+10000000002'], ['Sara', '+10000000003']]) {
        const [s] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `INSERT INTO school_bus_students (tenant_id, student_code, first_name, last_name, route_id, guardian1_name, guardian1_phone)
           VALUES ($1, $2, $3, 'Test', $4::uuid, 'Parent', $5) RETURNING id::text`, tenant, `S-${crypto.randomUUID().slice(0, 8)}`, name, route, phone);
        students[name] = s.id;
      }
    });
    // Sara is excused this morning.
    await sql(`INSERT INTO school_bus_attendance (tenant_id, student_id, date, status) VALUES ($1, $2::uuid, '2026-12-27', 'EXCUSED')`, tenant, students.Sara);
  });
  beforeEach(async () => {
    await sql(`DELETE FROM school_bus_trip_events WHERE tenant_id = $1`, tenant);
    const [t] = await sql<{ id: string }>(
      `INSERT INTO school_bus_trips (tenant_id, route_id, route_name, trip_code, scheduled_date, status)
       VALUES ($1, $2::uuid, 'Route A', $3, '2026-12-27', 'IN_PROGRESS') RETURNING id::text`, tenant, route, `T-${crypto.randomUUID().slice(0, 8)}`);
    trip = t.id;
    Object.assign(fake, { sent: [], failFor: '' });
  });
  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM school_bus_guardian_notifications WHERE student_id = ANY($1::uuid[])`, Object.values(students));
      for (const t of ['school_bus_attendance', 'school_bus_trip_events', 'school_bus_trips', 'school_bus_students', 'school_bus_routes']) {
        await tx.$executeRawUnsafe(`DELETE FROM ${t} WHERE tenant_id = ANY($1::text[])`, [tenant, other]);
      }
      await tx.user.deleteMany({ where: { id: { in: [dana, omar, driver, outsider] } } });
      await tx.tenant.deleteMany({ where: { id: { in: [tenant, other] } } });
    });
  });

  it('holds the report until the office sends its own wording', async () => {
    const id = await incident();
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.sent).toEqual([]);
    expect(await waiting()).toMatchObject([{ id, tripId: trip, routeName: 'Route A', severity: 'HIGH', text: 'Tyre burst, my fault' }]);
    expect(await report(id)).toMatchObject({ students: 2, noContact: 0, decision: null });

    fake.failFor = '+10000000002';
    expect(await (await send(id)).json()).toEqual({ ok: true, students: 2 });
    expect(await settled(id)).toMatchObject({
      students: 2, sent: 1, notSent: [{ id: students.Ali, guardians: [{ name: 'Parent', phone: '+10000000002' }] }],
      decision: { decision: 'send', by: 'Dana Test', text: 'The bus is 10 minutes late.' },
    });
    expect(fake.sent.map((m) => m.to).sort()).toEqual(['+10000000001', '+10000000002']);
    for (const m of fake.sent) { expect(m.body).toContain('The bus is 10 minutes late.'); expect(m.body).not.toContain('my fault'); }

    expect(await waiting()).toEqual([]);
    expect(await sql(`SELECT description FROM school_bus_trip_events WHERE id = $1::uuid`, id)).toEqual([{ description: 'Tyre burst, my fault' }]);
    expect(await decisions(trip)).toMatchObject([{ metadata: { incidentId: id, decision: 'send', decidedBy: { userId: dana, name: 'Dana Test' } } }]);
  });

  it('sends once when two people approve at the same time', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await incident(`Report ${i}`);
      fake.sent.length = 0;
      const statuses = (await Promise.all([send(id, dana), send(id, omar), send(id, dana), send(id, omar)])).map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409, 409, 409]);
      await settled(id);
      expect(fake.sent).toHaveLength(2);
    }
    expect(await decisions(trip)).toHaveLength(5);
  });

  it('waits for a decision still being saved, then refuses the second one', async () => {
    const id = await incident();
    // The second request starts outside this scope: inside it, it would join the
    // same transaction and never meet the lock.
    let locked = () => {};
    let save = () => {};
    const isLocked = new Promise<void>((r) => { locked = r; });
    const maySave = new Promise<void>((r) => { save = r; });
    const first = withPlatformAdmin(prisma, async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM school_bus_trip_events WHERE id = $1::uuid FOR UPDATE`, id);
      locked();
      await maySave;
      await tx.$executeRawUnsafe(
        `INSERT INTO school_bus_trip_events (tenant_id, trip_id, event_type, metadata) VALUES ($1, $2::uuid, 'INCIDENT_DECISION', $3::jsonb)`,
        tenant, trip, JSON.stringify({ incidentId: id, decision: 'dismiss', text: null, studentIds: [], decidedBy: { userId: dana, name: 'Dana Test' } }));
    });
    await isLocked;
    let done = false;
    const second = send(id, omar).finally(() => { done = true; });
    await new Promise((r) => setTimeout(r, 400));
    const waited = !done;
    save();
    await first;
    const res = await second;
    expect(waited).toBe(true);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('Dana Test already decided not to tell guardians');
    expect(fake.sent).toEqual([]);
  });

  it('can decide not to tell guardians', async () => {
    const id = await incident();
    expect(await (await decide(await call(omar, 'POST', { decision: 'dismiss', text: 'ignored' }), at(id))).json()).toEqual({ ok: true, students: 0 });
    expect(await waiting()).toEqual([]);
    expect((await send(id)).status).toBe(409);
    expect(await report(id)).toMatchObject({ students: 0, decision: { decision: 'dismiss', text: null, by: 'Omar Test' } });
    expect(fake.sent).toEqual([]);
  });

  it('refuses a driver login, whatever its role, and does not show another tenant the report', async () => {
    const id = await incident();
    expect((await send(id, driver)).status).toBe(403);
    expect((await list(await call(driver))).status).toBe(403);
    expect(await waiting(outsider)).toEqual([]);
    expect((await send(id, outsider)).status).toBe(404);
    const forged = await postEvent(await call(driver, 'POST', { eventType: 'INCIDENT_DECISION', metadata: { incidentId: id } }), at(trip));
    expect(forged.status).toBe(400);
    expect(await waiting()).toHaveLength(1);
    expect(fake.sent).toEqual([]);
  });
});
