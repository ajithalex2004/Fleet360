/**
 * Job: predictive-maintenance-nightly
 *
 * Runs the Predictive Maintenance agent for every active tenant that has
 * vehicles, so fleet_risk_scores stays current. The agent subscribes to
 * `schedule.nightly`, but nothing sent that event: it only ever ran when
 * someone pressed "Run Analysis".
 *
 * - Goes through the orchestrator (startRun), not the agent's run(), so the
 *   tenant's AI budget, circuit breaker and disabled-agent settings apply and
 *   the run is logged in agent_runs. A critical vehicle's work order still
 *   goes through the governance gate (approval by default).
 * - Each tenant runs in its own context (runAsTenant): a scheduled run has no
 *   request tenant, and without one RLS hides every row. The agent is not run
 *   inside the sweep's transaction, because its best-effort reads swallow
 *   errors and one failed statement would abort the whole transaction.
 * - Tenants run one after another; one tenant's failure does not stop the
 *   rest, but it does mark the job as failed so it shows in monitoring.
 *
 * `?dryRun=1` lists the tenants that would run, without running the agent.
 * A signed-in operator's run covers only their own tenant.
 */
import type { JobContext, JobResult } from '@/lib/jobs/registry';
import { runSweep } from '@/lib/prisma-sweep';
import { runAsTenant } from '@/lib/rls-scope';
import type { AgentRunResult } from '@/lib/agents/types';

type TenantOutcome = {
  tenantId: string;
  outcome: 'completed' | 'failed' | 'refused';
  vehiclesScored: number;
  actionsCreated: number;
  reason?: string;
};

async function runForTenant(tenantId: string): Promise<TenantOutcome> {
  // Loaded on first use: it pulls in the agent platform, which the scheduler
  // and the other jobs do not need.
  const { startRun } = await import('@/lib/agents/orchestrator');

  return runAsTenant(tenantId, async () => {
    const run = await startRun({
      tenant_id:  tenantId,
      agent_id:   'predictive-maintenance',
      event_type: 'schedule.nightly',
    });
    if (run.kind === 'rejected') {
      return { tenantId, outcome: 'refused', vehiclesScored: 0, actionsCreated: 0, reason: run.result.error };
    }

    const result: AgentRunResult = await run.result;
    // The agent_runs row is final only once this resolves.
    await run.settled;

    const failed = result.status === 'FAILED';
    return {
      tenantId,
      outcome:        failed ? 'failed' : 'completed',
      vehiclesScored: result.itemsProcessed,
      actionsCreated: result.actionsCreated,
      ...(failed ? { reason: result.error ?? 'unknown error' } : {}),
    };
  });
}

export async function runPredictiveMaintenanceNightly(ctx: JobContext): Promise<JobResult> {
  const dryRun = ctx.searchParams.get('dryRun') === '1';

  const counts = await runSweep(
    ({ tx, tenantId }) => tx.vehicle.count({ where: { tenantId, deletedAt: null } }),
    { tenantHeader: ctx.tenantId ?? undefined },
  );
  const tenants = counts.filter((c) => c.result > 0).map((c) => c.tenantId);

  if (dryRun) {
    return {
      status: 'ok',
      summary: `${tenants.length} tenant(s) with vehicles would be scored (dry run)`,
      data: { dryRun, tenants },
    };
  }

  const outcomes: TenantOutcome[] = [];
  for (const tenantId of tenants) {
    try {
      outcomes.push(await runForTenant(tenantId));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error('[predictive-maintenance-nightly] tenant failed', { tenantId, reason });
      outcomes.push({ tenantId, outcome: 'failed', vehiclesScored: 0, actionsCreated: 0, reason });
    }
  }

  const count = (o: TenantOutcome['outcome']) => outcomes.filter((t) => t.outcome === o).length;
  const vehiclesScored = outcomes.reduce((s, t) => s + t.vehiclesScored, 0);
  const actionsCreated = outcomes.reduce((s, t) => s + t.actionsCreated, 0);
  const failed = count('failed');
  const refused = count('refused');

  return {
    status: failed > 0 ? 'error' : 'ok',
    summary:
      `Scored ${vehiclesScored} vehicle(s) for ${count('completed')} of ${tenants.length} tenant(s); ` +
      `${actionsCreated} work order(s) proposed or created` +
      `${refused ? `; ${refused} refused by AI policy` : ''}${failed ? `; ${failed} failed` : ''}`,
    data: { dryRun, tenantCount: tenants.length, vehiclesScored, actionsCreated, refused, failed, tenants: outcomes },
  };
}
