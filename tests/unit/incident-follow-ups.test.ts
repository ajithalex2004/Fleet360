/**
 * tests/unit/incident-follow-ups.test.ts
 *
 * What an incident sets off once it is saved:
 *  - the notification settings decide the channels; staff get one message each
 *  - a dispatched driver gets a push; the timeline says when none got through
 *  - a new incident starts a triage run for that incident only
 *  - SOS opens one incident per emergency; MEDICAL opens an ambulance call
 *  - the routes announce only changes that were saved
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('next/server', async () => await import('next/server.js'));

const m = vi.hoisted(() => ({
  prefs: null as string | null,
  rows: [] as Array<[RegExp, unknown[]]>,
  executes: [] as Array<{ sql: string; args: unknown[] }>,
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  modules: new Set(['incidents', 'ambulance-mgmt']),
  deliver: vi.fn<[a: Record<string, unknown>], Promise<string[]>>(async () => ['Sent']),
  pushDriver: vi.fn<[id: string, payload: unknown, opts: unknown], Promise<{ sent: number; reason?: string }>>(async () => ({ sent: 1 })),
  startRun: vi.fn<[e: unknown], Promise<unknown>>(async () => ({ kind: 'started', settled: Promise.resolve() })),
  raise: vi.fn<[a: unknown], Promise<object>>(async () => ({})),
  roles: {} as Record<string, string[]>,
}));

const tx = {
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    m.queries.push({ sql, args });
    if (/information_schema/.test(sql)) return [{ n: (args[2] as string[]).length }];
    return m.rows.find(([re]) => re.test(sql))?.[1] ?? [];
  },
  $executeRawUnsafe: async (sql: string, ...args: unknown[]) => { m.executes.push({ sql, args }); return 1; },
};
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: unknown) => Promise<T>) => fn(tx),
  withPlatformAdmin: <T>(_p: unknown, fn: (t: unknown) => Promise<T>) => fn({ $queryRawUnsafe: async () => (m.prefs === null ? [] : [{ value: m.prefs }]) }),
}));
vi.mock('@/lib/rls-scope', () => ({
  runOutsideRlsScope: <T>(fn: () => Promise<T>) => fn(),
  runWithTenantContext: <T>(_t: string, fn: () => Promise<T>) => fn(),
  activeRlsScope: () => undefined,
}));
vi.mock('@/lib/module-policies', () => ({ tenantHasModule: async (_t: string, mod: string) => m.modules.has(mod) }));
vi.mock('@/lib/notification-delivery', () => ({ deliverNotification: m.deliver }));
vi.mock('@/lib/workflow-db', () => ({
  getRoleHoldersWithContacts: async (_t: string, role: string) => (m.roles[role] ?? []).map((userId) => ({ userId, email: null, mobileNumber: null })),
}));
vi.mock('@/lib/push/unified-dispatcher', () => ({ sendPushToDriver: m.pushDriver }));
vi.mock('@/lib/agents/orchestrator', () => ({ startRun: m.startRun }));
vi.mock('@/lib/alerts/raise', () => ({ raiseAlert: m.raise }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/driver-session', () => ({ requireDriverSessionForTenant: async () => ({ tenantId: 'tenant-a', userId: 'drv-1' }) }));
vi.mock('@/lib/driver-app-actor', () => ({
  requireDriverActor: async () => ({ tenantId: 'tenant-a', driverId: 'drv-1', driverName: 'Omar', activeTrip: null, shiftVehicle: { id: 'veh-1', plate: 'AD 1' } }),
}));

import { NextRequest } from 'next/server';
import { channelsFor } from '@/lib/incidents/notification-events';
import { notifyAmbulanceStep, notifyDispatchedDriver, notifyIncident } from '@/lib/incidents/notify';
import { afterIncidentReported } from '@/lib/incidents/follow-up';

const INCIDENT = {
  incident_no: 'INC-1', incident_type: 'ACCIDENT', severity: 'HIGH', status: 'NEW',
  location: 'E11 <km 5>', description: 'Two cars & a van', vehicle: 'RSP-4',
};
const DISPATCH = { id: 'disp-1', incident_id: 'inc-1', vehicle_id: 'veh-1', driver_id: 'drv-1', vehicle_code: 'RSP-4', driver_name: 'Omar' };
const sent = () => m.deliver.mock.calls.map(([a]) => `${a.channel}:${a.recipient}`).sort();
const notes = () => m.executes.filter((e) => /INSERT INTO incident_notes/.test(e.sql)).map((e) => String(e.args[2]));
const inserts = (table: RegExp) => [...m.queries, ...m.executes].filter((e) => /INSERT INTO/.test(e.sql) && table.test(e.sql));
const settle = () => new Promise((r) => setTimeout(r, 20));
const post = (url: string, body: unknown) => new NextRequest(`http://x${url}`, { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  m.prefs = null; m.rows = []; m.executes = []; m.queries = [];
  m.modules = new Set(['incidents', 'ambulance-mgmt']);
  m.roles = { DISPATCHER: ['user-dispatch'], TENANT_ADMIN: ['user-admin', 'user-dispatch'] };
  m.deliver.mockClear(); m.startRun.mockClear(); m.raise.mockClear();
  m.pushDriver.mockReset().mockResolvedValue({ sent: 1, reason: undefined });
});

describe('notification settings', () => {
  it('use saved switches, and defaults where nothing usable is saved', () => {
    expect(channelsFor('incident.closed', null)).toEqual({ email: true, sms: false, push: true, whatsapp: false });
    expect(channelsFor('incident.closed', '{broken')).toEqual({ email: true, sms: false, push: true, whatsapp: false });
    expect(channelsFor('incident.closed', JSON.stringify({ 'incident.closed': { email: false, sms: true } })))
      .toEqual({ email: false, sms: true, push: true, whatsapp: false });
  });

  it('send Incident Reported on the enabled channels, once per person', async () => {
    m.rows = [[/FROM operations\.incidents i/, [INCIDENT]]];
    m.prefs = JSON.stringify({ 'incident.reported': { email: true, sms: false, push: true, whatsapp: false } });
    await notifyIncident('tenant-a', 'inc-1', 'incident.reported');
    expect(sent()).toEqual(['EMAIL:user-admin', 'EMAIL:user-dispatch', 'PUSH:user-admin', 'PUSH:user-dispatch']);
    const by = (ch: string) => m.deliver.mock.calls.find(([a]) => a.channel === ch)![0];
    expect(by('EMAIL').body).toContain('E11 &lt;km 5&gt;');
    expect(by('PUSH')).toMatchObject({ subject: 'Incident reported: INC-1', url: '/incidents/active?incident=inc-1' });
  });

  it('send nothing when every channel is off', async () => {
    m.rows = [[/FROM operations\.incidents i/, [INCIDENT]]];
    m.prefs = JSON.stringify({ 'incident.reported': { email: false, sms: false, push: false, whatsapp: false } });
    await notifyIncident('tenant-a', 'inc-1', 'incident.reported');
    expect(m.deliver).not.toHaveBeenCalled();
  });

  it('Incident Closed says when it was cancelled', async () => {
    m.rows = [[/FROM operations\.incidents i/, [{ ...INCIDENT, status: 'CANCELLED' }]]];
    await notifyIncident('tenant-a', 'inc-1', 'incident.closed');
    expect(m.deliver.mock.calls[0][0].subject).toBe('Incident cancelled: INC-1');
  });

  it('Ambulance Dispatched goes to staff and the ambulance driver', async () => {
    m.rows = [[/FROM ambulance_calls/, [{ call_no: 'AMB-1', priority: 'HIGH', pickup_location: 'Mall', destination: null, driver_id: 'drv-7', vehicle: 'A-1' }]]];
    await notifyAmbulanceStep('tenant-a', 'call-1', 'incident.dispatched');
    expect(m.pushDriver.mock.calls[0][0]).toBe('drv-7');
    expect(sent()).toContain('SMS:user-dispatch');
    expect(sent().some((s) => s.startsWith('EMAIL'))).toBe(false);
  });
});

describe('ambulance step messages', () => {
  const CALL = { call_no: 'AMB-1', priority: 'HIGH', pickup_location: 'Mall', destination: null, driver_id: 'drv-7', vehicle: 'A-1' };

  it.each([
    ['incident.enroute', 'Ambulance en route: AMB-1'],
    ['incident.patient_pickup', 'Patient picked up: AMB-1'],
    ['incident.hospital', 'Ambulance arrived at hospital: AMB-1'],
  ] as const)('%s goes to staff on its own switches, not to the driver', async (event, subject) => {
    m.rows = [[/FROM ambulance_calls/, [CALL]]];
    m.prefs = JSON.stringify({ [event]: { email: true, sms: false, push: false, whatsapp: false } });
    await notifyAmbulanceStep('tenant-a', 'call-1', event);
    expect(sent()).toEqual(['EMAIL:user-admin', 'EMAIL:user-dispatch']);
    expect(m.deliver.mock.calls[0][0].subject).toBe(subject);
    expect(m.pushDriver).not.toHaveBeenCalled();
  });
});

describe('driver alert on dispatch', () => {
  it('pushes to the assigned driver and whoever is on shift with the vehicle', async () => {
    m.rows = [[/incident_dispatches d/, [DISPATCH]], [/FROM operations\.incidents/, [INCIDENT]], [/FROM shifts/, [{ driver_id: 'drv-2' }, { driver_id: 'drv-1' }]]];
    await notifyDispatchedDriver('tenant-a', 'disp-1');
    expect(m.pushDriver.mock.calls.map((c) => c[0])).toEqual(['drv-1', 'drv-2']);
    expect(m.pushDriver.mock.calls[0][1]).toMatchObject({ title: 'New incident job: INC-1', url: '/driver-app/today' });
    expect(notes()).toEqual([]);
  });

  it('notes on the timeline when no phone was reached, or nobody has the vehicle', async () => {
    m.rows = [[/incident_dispatches d/, [DISPATCH]], [/FROM operations\.incidents/, [INCIDENT]]];
    m.pushDriver.mockResolvedValue({ sent: 0, reason: 'no_devices' });
    await notifyDispatchedDriver('tenant-a', 'disp-1');
    expect(notes()[0]).toContain('Please call them');
    m.executes = [];
    m.rows = [[/incident_dispatches d/, [{ ...DISPATCH, driver_id: null }]]];
    await notifyDispatchedDriver('tenant-a', 'disp-1');
    expect(notes()[0]).toContain('No driver to alert');
  });
});

describe('a new incident', () => {
  it('starts a triage run for that incident and tells staff', async () => {
    m.rows = [[/FROM operations\.incidents i/, [INCIDENT]]];
    afterIncidentReported('tenant-a', 'inc-1');
    await vi.waitFor(() => expect(m.startRun).toHaveBeenCalled());
    expect(m.startRun).toHaveBeenCalledWith({ tenant_id: 'tenant-a', agent_id: 'incident-triage', event_type: 'incident.created', entity_id: 'inc-1' });
    await vi.waitFor(() => expect(m.deliver).toHaveBeenCalled());
  });

  it('does neither for a tenant without the Incidents module', async () => {
    m.modules = new Set();
    afterIncidentReported('tenant-a', 'inc-1');
    await settle();
    expect(m.startRun).not.toHaveBeenCalled();
    expect(m.deliver).not.toHaveBeenCalled();
  });

  const report = async (body: Record<string, unknown>) => {
    m.rows.push([/INSERT INTO operations\.incidents/, [{ id: 'inc-9' }]]);
    const { POST } = await import('@/app/api/incidents/route');
    const res = await POST(post('/api/incidents', body));
    await settle();
    return { status: res.status, body: await res.json() };
  };

  it('is stored with the tenant cast to UUID, as the column requires', async () => {
    const { insertIncident } = await import('@/lib/incidents/create');
    m.rows = [[/INSERT INTO operations\.incidents/, [{ id: 'inc-9' }]]];
    await insertIncident(tx as Parameters<typeof insertIncident>[0], {
      tenantId: '3f2b6c1e-8a4d-4c55-9a1e-2b7d0f6a9c11', incidentType: 'DELAY', severity: 'LOW',
    });
    expect(inserts(/operations\.incidents/)[0].sql).toContain('$1::uuid');
  });

  it('of type MEDICAL also opens an ambulance call linked by a note', async () => {
    const r = await report({ incidentType: 'MEDICAL', severity: 'HIGH', location: 'Gate 3', callerMobile: '+971501234567' });
    expect(r.status).toBe(201);
    expect(r.body.ambulanceCallNo).toMatch(/^AMB-\d{8}-\d{4}$/);
    const call = inserts(/ambulance_calls/)[0];
    expect(call.args).toEqual(expect.arrayContaining(['tenant-a', 'HIGH', 'Gate 3', '+971501234567']));
    expect(notes().some((n) => n.includes(r.body.ambulanceCallNo))).toBe(true);
    expect(m.startRun).toHaveBeenCalledWith(expect.objectContaining({ entity_id: 'inc-9' }));
  });

  it('opens no call for other types or without Ambulance Management, and announces nothing when refused', async () => {
    expect((await report({ incidentType: 'ACCIDENT' })).body.ambulanceCallNo).toBeNull();
    m.modules = new Set(['incidents']);
    expect((await report({ incidentType: 'MEDICAL' })).body.ambulanceCallNo).toBeNull();
    expect(inserts(/ambulance_calls/)).toHaveLength(0);
    m.startRun.mockClear();
    expect((await report({})).status).toBe(400);
    expect(m.startRun).not.toHaveBeenCalled();
  });
});

describe('driver SOS', () => {
  const sos = async (body: unknown) => {
    const { POST } = await import('@/app/api/driver-app/emergency-sos/route');
    const res = await POST(post('/api/driver-app/emergency-sos', body));
    await settle();
    return { status: res.status, body: await res.json() };
  };
  const created: [RegExp, unknown[]] = [/INSERT INTO operations\.incidents/, [{ id: 'inc-5' }]];

  it('raises the alert and opens a CRITICAL incident with the position', async () => {
    m.rows = [created];
    const r = await sos({ lat: 24.4, lng: 54.4 });
    expect(m.raise).toHaveBeenCalledTimes(1);
    expect(r.body.incidentNo).toMatch(/^INC-/);
    const ins = inserts(/operations\.incidents/)[0];
    expect(ins.args).toEqual(expect.arrayContaining(['OTHER', 'CRITICAL', 'veh-1', 'drv-1', 24.4, 54.4, 'DRIVER']));
    expect(inserts(/ambulance_calls/)).toHaveLength(0);
    expect(m.startRun).toHaveBeenCalled();
  });

  it('a medical SOS also opens an ambulance call', async () => {
    m.rows = [created];
    await sos({ lat: 24.4, lng: 54.4, emergencyType: 'MEDICAL_EMERGENCY' });
    expect(inserts(/ambulance_calls/)).toHaveLength(1);
  });

  it('a repeated press notes the open incident instead of opening another', async () => {
    m.rows = [[/description LIKE 'Driver SOS%'/, [{ id: 'inc-5', incident_no: 'INC-5', incident_type: 'OTHER', location: null }]]];
    const r = await sos({ lat: 24.4, lng: 54.4 });
    expect(r.body.incidentNo).toBe('INC-5');
    expect(inserts(/operations\.incidents/)).toHaveLength(0);
    expect(notes()[0]).toContain('SOS pressed again');
    expect(m.startRun).not.toHaveBeenCalled();
  });

  it('a medical press on an open general SOS makes it MEDICAL and opens one ambulance call', async () => {
    const open = (type: string): [RegExp, unknown[]] =>
      [/description LIKE 'Driver SOS%'/, [{ id: 'inc-5', incident_no: 'INC-5', incident_type: type, location: 'old place' }]];
    // A repeat was noted seconds ago: the medical press must still get through.
    m.rows = [open('OTHER'), [/SOS pressed again/, [{ n: 1 }]]];
    const r = await sos({ lat: 24.4, lng: 54.4, emergencyType: 'MEDICAL_EMERGENCY' });
    expect(r.body.incidentNo).toBe('INC-5');
    expect(inserts(/operations\.incidents/)).toHaveLength(0);
    expect(m.executes.filter((e) => /UPDATE operations\.incidents SET incident_type = 'MEDICAL'/.test(e.sql))).toHaveLength(1);
    expect(notes()[0]).toContain('medical emergency');
    expect(inserts(/ambulance_calls/)).toHaveLength(1);
    expect(inserts(/ambulance_calls/)[0].args).toContain('24.40000, 54.40000');

    m.executes.length = 0;
    m.rows = [open('MEDICAL')];
    await sos({ emergencyType: 'MEDICAL_EMERGENCY' });
    expect(inserts(/ambulance_calls/)).toHaveLength(0);
  });

  it('the alert says so when there is no position, and a medical one is not a duplicate of a general one', async () => {
    m.rows = [created];
    await sos({ notes: 'help' });
    await sos({ emergencyType: 'MEDICAL_EMERGENCY' });
    const [general, medical] = m.raise.mock.calls.map(([a]) => a as { description: string; dedupeKey: string });
    expect(general.description).toContain('Location: not available.');
    expect(general.description).not.toContain('NaN');
    expect(medical.dedupeKey).toMatch(/^SOS_PANIC:MEDICAL:/);
    expect(general.dedupeKey).not.toContain('MEDICAL');
  });

  it('is not confirmed when the alert cannot be saved, but the incident is kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.rows = [created];
    m.raise.mockRejectedValueOnce(new Error('outbox down'));
    const r = await sos({ lat: 24.4, lng: 54.4, emergencyType: 'MEDICAL_EMERGENCY' });
    expect(m.raise.mock.calls[0][0]).toMatchObject({ throwOnError: true });
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    // The failed write is undone on its own, so the rest of the transaction still commits.
    expect(m.executes.some((e) => /^ROLLBACK TO SAVEPOINT/.test(e.sql))).toBe(true);
    expect(inserts(/operations\.incidents/)).toHaveLength(1);
    expect(inserts(/ambulance_calls/)).toHaveLength(1);
    expect(m.startRun).toHaveBeenCalled();
  });

  it('is not confirmed when the alert fails and the company has no Incidents module', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.modules.delete('incidents');
    try {
      m.raise.mockRejectedValueOnce(new Error('outbox down'));
      expect(await sos({ lat: 24.4, lng: 54.4 })).toMatchObject({ status: 503, body: { ok: false } });
    } finally {
      m.modules.add('incidents');
    }
  });

  it('still succeeds when the incident cannot be saved, or the position is unusable', async () => {
    m.rows = [created];
    expect((await sos({ lat: 'x', lng: null })).status).toBe(200);
    const spy = vi.spyOn(tx, '$queryRawUnsafe').mockRejectedValue(new Error('db'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await sos({ lat: 24.4, lng: 54.4 });
    spy.mockRestore();
    expect(r).toMatchObject({ status: 200, body: { ok: true, incidentNo: null } });
    expect(m.raise).toHaveBeenCalledTimes(2);
  });
});

describe('driver app job button', () => {
  it('reads "Proceed to Next Action" in both copies, with translations', async () => {
    for (const f of ['src/app/(driver)/driver-app/today/page.tsx', 'mobile-app/src/app/driver-app/today/page.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src).toContain("tr('Proceed to Next Action')");
      expect(src).not.toContain("tr('Next Action:')");
    }
    expect(readFileSync('src/lib/i18n/driver-jobs-i18n.ts', 'utf8')).toMatch(/'Proceed to Next Action': \{ ar: '.+', hi: '.+' \}/);
  });
});
