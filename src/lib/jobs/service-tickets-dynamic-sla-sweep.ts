/**
 * service-tickets-dynamic-sla-sweep — scheduled job executing the 3-Milestone
 * Dynamic SLA Engine (Response / On-Site / Resolution) honoring Operating Calendars,
 * Holidays, and SLA Pause intervals, logging deduplicated escalations, and dispatching
 * HMAC-signed outbound FSM webhooks.
 */

import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { runAsTenant } from '@/lib/rls-scope';
import { runDynamicSlaSweep } from '@/lib/service-tickets/dynamic-sla-db';
import type { JobContext, JobResult } from './registry';

export async function runServiceTicketDynamicSlaSweep(ctx: JobContext): Promise<JobResult> {
  const dryRun = ctx.searchParams.get('dryRun') === 'true';

  if (ctx.tenantId) {
    const report = await withTenantRls(prisma, ctx.tenantId, (tx) =>
      runDynamicSlaSweep(tx, ctx.tenantId!, { dryRun, actor: ctx.userId }),
    );
    return {
      status: 'ok',
      summary: `${dryRun ? '[Dry run] ' : ''}Evaluated ${report.evaluatedCount} ticket(s) (${report.pausedCount} paused): ${report.warningsLogged} warning(s), ${report.breachesLogged} breach(es), ${report.webhooksDispatched} webhook(s)`,
      data: { ...report },
    };
  }

  const distinctTenants = await runAsTenant('*', () =>
    prisma.$queryRawUnsafe<Array<{ tenant_id: string }>>(
      `SELECT DISTINCT tenant_id
         FROM service_tickets
        WHERE deleted_at IS NULL
          AND status NOT IN ('Resolved', 'Completed', 'Closed', 'Rejected')`,
    ),
  ).catch(() => [] as Array<{ tenant_id: string }>);

  let totalEvaluated = 0;
  let totalWarnings = 0;
  let totalBreaches = 0;
  let totalWebhooks = 0;

  for (const row of distinctTenants) {
    if (!row.tenant_id) continue;
    try {
      const report = await withTenantRls(prisma, row.tenant_id, (tx) =>
        runDynamicSlaSweep(tx, row.tenant_id, { dryRun, actor: ctx.userId }),
      );
      totalEvaluated += report.evaluatedCount;
      totalWarnings += report.warningsLogged;
      totalBreaches += report.breachesLogged;
      totalWebhooks += report.webhooksDispatched;
    } catch {
      // Skip tenants whose migration is not yet applied or fail softly per tenant
    }
  }

  return {
    status: 'ok',
    summary: `${dryRun ? '[Dry run] ' : ''}Swept ${distinctTenants.length} tenant(s), ${totalEvaluated} ticket(s): ${totalWarnings} warning(s), ${totalBreaches} breach(es), ${totalWebhooks} webhook(s)`,
    data: {
      dryRun,
      sweptTenantsCount: distinctTenants.length,
      totalEvaluated,
      totalWarnings,
      totalBreaches,
      totalWebhooks,
    },
  };
}
