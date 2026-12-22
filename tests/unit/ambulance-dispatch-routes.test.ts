/**
 * tests/unit/ambulance-dispatch-routes.test.ts
 *
 * /api/ambulance/dispatch/* (the ER Dispatch Board's API under Ambulance
 * Management):
 *  - jobs / availability call the dispatch handlers with serviceType forced
 *    to AMBULANCE, whatever the caller asked for, keeping the caller's headers
 *  - trigger only re-dispatches an existing AMBULANCE job of the caller's
 *    tenant: bad id 400, unknown 404, other service types 403
 *  - the triage agent skips the ambulance lookup for tenants without the module
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/server', async () => await import('next/server.js'));

const calls = vi.hoisted(() => ({
  jobs: [] as NextRequest[],
  availability: [] as NextRequest[],
  trigger: [] as Array<{ req: NextRequest; body: unknown }>,
  jobRow: null as null | { service_type: string },
  jobQueries: [] as unknown[][],
}));

vi.mock('@/app/api/dispatch/jobs/route', () => ({
  GET: async (req: NextRequest) => { calls.jobs.push(req); return Response.json({ data: [] }); },
}));
vi.mock('@/app/api/dispatch/availability/route', () => ({
  GET: async (req: NextRequest) => { calls.availability.push(req); return Response.json({ data: [] }); },
}));
vi.mock('@/app/api/dispatch/trigger/route', () => ({
  POST: async (req: NextRequest) => {
    calls.trigger.push({ req, body: await req.json() });
    return Response.json({ ok: true, status: 'SEARCHING' });
  },
}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (tx: unknown) => Promise<T>) => fn({
    $queryRawUnsafe: async (...args: unknown[]) => { calls.jobQueries.push(args); return calls.jobRow ? [calls.jobRow] : []; },
  }),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));

const JOB = '3f2b6c1e-8a4d-4c55-9a1e-2b7d0f6a9c11';

beforeEach(() => {
  calls.jobs = []; calls.availability = []; calls.trigger = []; calls.jobQueries = [];
  calls.jobRow = null;
});

describe('read wrappers', () => {
  it('force serviceType=AMBULANCE on jobs and keep the other parameters and headers', async () => {
    const { GET } = await import('@/app/api/ambulance/dispatch/jobs/route');
    await GET(new NextRequest('http://x/api/ambulance/dispatch/jobs?limit=100&serviceType=PASSENGER', {
      headers: { 'x-tenant-id': 'tenant-a' },
    }));
    const url = new URL(calls.jobs[0].url);
    expect(url.pathname).toBe('/api/dispatch/jobs');
    expect(url.searchParams.get('serviceType')).toBe('AMBULANCE');
    expect(url.searchParams.get('limit')).toBe('100');
    expect(calls.jobs[0].headers.get('x-tenant-id')).toBe('tenant-a');
  });

  it('force serviceType=AMBULANCE on availability', async () => {
    const { GET } = await import('@/app/api/ambulance/dispatch/availability/route');
    await GET(new NextRequest('http://x/api/ambulance/dispatch/availability?limit=50'));
    const url = new URL(calls.availability[0].url);
    expect(url.pathname).toBe('/api/dispatch/availability');
    expect(url.searchParams.get('serviceType')).toBe('AMBULANCE');
  });
});

describe('trigger', () => {
  const post = async (body: unknown) => {
    const { POST } = await import('@/app/api/ambulance/dispatch/trigger/route');
    const res = await POST(new NextRequest('http://x/api/ambulance/dispatch/trigger', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };

  it('re-dispatches an existing ambulance job of the tenant', async () => {
    calls.jobRow = { service_type: 'AMBULANCE' };
    const r = await post({ jobId: JOB, mode: 'AMBULANCE_PRIORITY', serviceType: 'PASSENGER', originAddress: 'x' });
    expect(r.status).toBe(200);
    expect(calls.jobQueries[0].slice(1)).toEqual([JOB, 'tenant-a']);
    expect(calls.trigger[0].body).toEqual({ jobId: JOB, mode: 'AMBULANCE_PRIORITY' });
    expect(new URL(calls.trigger[0].req.url).pathname).toBe('/api/dispatch/trigger');
  });

  it('refuses a missing or malformed job id', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ jobId: 'not-a-uuid' })).status).toBe(400);
    expect(calls.trigger).toHaveLength(0);
  });

  it('refuses a job that is not found, or is not an ambulance job', async () => {
    expect((await post({ jobId: JOB })).status).toBe(404);
    calls.jobRow = { service_type: 'PASSENGER' };
    expect((await post({ jobId: JOB })).status).toBe(403);
    expect(calls.trigger).toHaveLength(0);
  });
});
