/**
 * predictive-maintenance-nightly: the scheduled run of the Predictive
 * Maintenance agent, and the age limit on the predictions it writes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobContext } from '@/lib/jobs/registry';

const st = vi.hoisted(() => ({
  vehicles: {} as Record<string, number>,
  sweepOpts: [] as Array<Record<string, unknown>>,
  acting: null as string | null,
  runs: [] as Array<{ event: Record<string, unknown>; acting: string | null }>,
  behaviour: {} as Record<string, 'failed' | 'rejected' | 'throws'>,
  settled: [] as string[],
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/prisma-sweep', () => ({
  runSweep: async (fn: (c: { tx: unknown; tenantId: string }) => Promise<unknown>, opts: Record<string, unknown>) => {
    st.sweepOpts.push(opts);
    const ids = opts.tenantHeader ? [opts.tenantHeader as string] : Object.keys(st.vehicles);
    return Promise.all(ids.map(async (tenantId) => ({
      tenantId,
      result: await fn({ tenantId, tx: { vehicle: { count: async () => st.vehicles[tenantId] ?? 0 } } }),
    })));
  },
}));
vi.mock('@/lib/rls-scope', async (orig) => ({
  ...(await orig<typeof import('@/lib/rls-scope')>()),
  runAsTenant: async (tenantId: string, fn: () => Promise<unknown>) => {
    st.acting = tenantId;
    try { return await fn(); } finally { st.acting = null; }
  },
}));
vi.mock('@/lib/agents/orchestrator', () => ({
  startRun: async (event: { tenant_id: string }) => {
    st.runs.push({ event, acting: st.acting });
    const mode = st.behaviour[event.tenant_id];
    if (mode === 'throws') throw new Error('database unavailable');
    if (mode === 'rejected') return { kind: 'rejected', result: { status: 'FAILED', error: 'disabled by tenant policy' } };
    return {
      kind: 'started',
      runId: 'r',
      result: Promise.resolve(mode === 'failed'
        ? { status: 'FAILED', itemsProcessed: 0, actionsCreated: 0, error: 'boom' }
        : { status: 'COMPLETED', itemsProcessed: st.vehicles[event.tenant_id], actionsCreated: 1 }),
      settled: new Promise<void>((r) => setTimeout(() => { st.settled.push(event.tenant_id); r(); }, 5)),
    };
  },
}));

import { runPredictiveMaintenanceNightly } from '@/lib/jobs/predictive-maintenance-nightly';
import { JOB_MAP } from '@/lib/jobs/registry';
import { getSchedulerState } from '@/lib/jobs/scheduler';
import { AI_RISK_MAX_AGE_DAYS, aiRiskCutoff } from '@/lib/maintenance/risk-score';

const ctx = (tenantId: string | null, qs = ''): JobContext =>
  ({ tenantId, userId: 'system:cron', searchParams: new URLSearchParams(qs) });

beforeEach(() => {
  st.vehicles = { a: 5, empty: 0, b: 3 };
  st.sweepOpts = []; st.runs = []; st.behaviour = {}; st.settled = []; st.acting = null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('predictive-maintenance-nightly', () => {
  it('is registered and scheduled once a day', () => {
    expect(JOB_MAP.get('predictive-maintenance-nightly')?.handler).toBe(runPredictiveMaintenanceNightly);
    expect(getSchedulerState().configuredJobs)
      .toContainEqual({ name: 'predictive-maintenance-nightly', schedule: '15 3 * * *' });
  });

  it('runs the agent for each tenant with vehicles, in that tenant’s context', async () => {
    const r = await runPredictiveMaintenanceNightly(ctx(null));
    expect(st.runs).toEqual(['a', 'b'].map((t) => ({
      acting: t,
      event: { tenant_id: t, agent_id: 'predictive-maintenance', event_type: 'schedule.nightly' },
    })));
    expect(r.status).toBe('ok');
    expect(r.data).toMatchObject({ tenantCount: 2, vehiclesScored: 8, actionsCreated: 2, failed: 0 });
  });

  it('waits until each run is recorded before finishing', async () => {
    await runPredictiveMaintenanceNightly(ctx(null));
    expect(st.settled).toEqual(['a', 'b']);
  });

  it.each(['failed', 'throws'] as const)('carries on after a tenant that %s, and reports the job as failed', async (mode) => {
    st.behaviour = { a: mode };
    const r = await runPredictiveMaintenanceNightly(ctx(null));
    expect(r.status).toBe('error');
    expect(r.data).toMatchObject({ failed: 1, vehiclesScored: 3 });
  });

  it('a tenant that switched the agent off is reported, not failed', async () => {
    st.behaviour = { a: 'rejected' };
    const r = await runPredictiveMaintenanceNightly(ctx(null));
    expect(r.status).toBe('ok');
    expect(r.data).toMatchObject({ refused: 1, failed: 0, vehiclesScored: 3 });
  });

  it('a manual run covers only the caller’s tenant', async () => {
    await runPredictiveMaintenanceNightly(ctx('b'));
    expect(st.sweepOpts[0]).toMatchObject({ tenantHeader: 'b' });
    expect(st.runs.map((x) => x.acting)).toEqual(['b']);
  });

  it('a dry run lists the tenants and runs nothing', async () => {
    const r = await runPredictiveMaintenanceNightly(ctx(null, 'dryRun=1'));
    expect(r.data).toMatchObject({ tenants: ['a', 'b'] });
    expect(st.runs).toEqual([]);
  });
});

describe('AI prediction age limit', () => {
  it('counts predictions from the last 7 days', () => {
    expect(AI_RISK_MAX_AGE_DAYS).toBe(7);
    expect(aiRiskCutoff(new Date('2026-12-24T10:00:00Z')).toISOString()).toBe('2026-12-17T10:00:00.000Z');
  });
});
