/**
 * A bus trip disruption alerts the control room, over the real routes and
 * PostgreSQL with RLS. Cleanup deletes only the records created here.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const after = vi.hoisted(() => ({ jobs: [] as Array<() => Promise<unknown>> }));
vi.mock('next/server', async () => ({ ...(await import('next/server.js')), after: (job: () => Promise<unknown>) => { after.jobs.push(job); } }));
vi.mock('@/lib/bus-ops/access', () => ({ requireBusOpsRequest: async () => null }));
vi.mock('@/lib/module-policies', async (orig) => ({ ...(await orig<object>()), tenantHasModule: async () => true }));
const sent = vi.hoisted(() => ({ messages: [] as Array<{ subject: string; body: string }>, runs: [] as unknown[] }));
vi.mock('@/lib/notification-delivery', () => ({ deliverNotification: async (m: { subject: string; body: string }) => { sent.messages.push(m); return ['Sent']; } }));
vi.mock('@/lib/workflow-db', async (orig) => ({ ...(await orig<object>()), getRoleHoldersWithContacts: async (_t: string, r: string) => (r === 'DISPATCHER' ? [{ userId: 'u-dispatch' }] : []) }));
vi.mock('@/lib/agents/orchestrator', () => ({ startRun: async (e: unknown) => { sent.runs.push(e); return { kind: 'started', settled: Promise.resolve() }; } }));

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin } from '@/lib/rls';
import { POST as report } from '@/app/api/bus-ops/schedules/[id]/disruptions/route';
import { POST as command } from '@/app/api/bus-ops/schedules/[id]/disruptions/[disruptionId]/route';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const [tenant, tripId, vehicleId, routeId, requestKey] = Array.from({ length: 5 }, () => crypto.randomUUID());
const tag = Date.now().toString().slice(-7);
const call = (body: unknown) => new NextRequest('http://localhost/api/x', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'x-tenant-id': tenant, 'x-user-id': 'it-user', 'x-user-role': 'TENANT_ADMIN', 'content-type': 'application/json' },
});
const flush = async () => { for (const job of after.jobs.splice(0)) await job(); };
const alerts = () => withPlatformAdmin(prisma, (tx) => tx.$queryRawUnsafe<Array<{ payload: unknown }>>(
  `SELECT row_to_json(o)::text AS payload FROM event_outbox o WHERE tenant_id::text = $1 AND event_type = 'alert.condition_detected'`, tenant));

describe.skipIf(!hasDb)('bus disruption alerts (Postgres)', () => {
  beforeAll(() => withPlatformAdmin(prisma, async (tx) => {
    await tx.tenant.create({ data: { id: tenant, name: `BDA ${tag}`, code: `BDA${tag}`, domain: `bda-${tag}.example.com`, isActive: true } });
    await tx.vehicle.create({ data: { id: vehicleId, tenantId: tenant, licensePlate: `BDA-${tag}`, plateNumber: `BDA-${tag}`, vin: `BDA-${tag}`, status: 'AVAILABLE', isActive: true } });
    await tx.busRoute.create({ data: { id: routeId, tenantId: tenant, name: 'Test route', origin: 'A', destination: 'B' } });
    await tx.tripSchedule.create({ data: { id: tripId, tenantId: tenant, tripNumber: `TR-${tag}`, routeId, vehicleId, status: 'STARTED', departureTime: new Date(Date.now() - 3_600_000), arrivalTime: new Date(Date.now() + 3_600_000) } });
  }));
  afterAll(() => withPlatformAdmin(prisma, async (tx) => {
    const where = { tenantId: tenant };
    await tx.$executeRawUnsafe(`DELETE FROM event_outbox WHERE tenant_id::text = $1`, tenant);
    await tx.busTripDisruption.deleteMany({ where });
    await tx.tripIncident.deleteMany({ where });
    await tx.tripSchedule.deleteMany({ where });
    await tx.busRoute.deleteMany({ where });
    await tx.vehicle.deleteMany({ where });
  }));

  it('tells staff, starts triage and raises an alert once, then announces the closure', async () => {
    const body = { requestKey, reason: 'Engine failure on the highway', location: 'E11 km 40', severity: 'HIGH' };
    const at = { params: Promise.resolve({ id: tripId }) };
    const res = await report(call(body), at);
    expect(res.status).toBe(201);
    const disruption = await res.json();
    expect((await report(call(body), at)).status).toBe(201); // the same report sent twice
    await flush();

    expect(sent.runs).toEqual([expect.objectContaining({ agent_id: 'incident-triage', entity_id: disruption.incidentId })]);
    const subjects = new Set(sent.messages.map((m) => m.subject));
    expect([...subjects]).toEqual([expect.stringMatching(/^Incident reported: DIS-\d{8}-[0-9A-F]{6}$/)]);
    for (const part of [`Trip: TR-${tag}`, `Vehicle: BDA-${tag}`, 'E11 km 40']) expect(sent.messages[0].body).toContain(part);
    const raised = await alerts();
    expect(raised).toHaveLength(1);
    expect(String(raised[0].payload)).toContain(`bus-disruption:${disruption.id}`);

    sent.messages.length = 0;
    await withPlatformAdmin(prisma, (tx) => tx.tripSchedule.update({ where: { id: tripId }, data: { status: 'CANCELLED' } }));
    const done = await command(call({ action: 'resolve', expectedVersion: 1, notes: 'Trip cancelled, riders assisted' }), { params: Promise.resolve({ id: tripId, disruptionId: disruption.id }) });
    expect(done.status).toBe(200);
    await flush();
    expect(sent.messages[0].subject).toMatch(/^Incident closed: DIS-/);
  });
});
