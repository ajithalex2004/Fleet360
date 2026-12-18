export const dynamic = 'force-dynamic';

/**
 * GET  /api/service-tickets/sla/dynamic-sweep — live 3-milestone SLA evaluations + recent escalation log
 * POST /api/service-tickets/sla/dynamic-sweep — execute 3-milestone escalation sweep & webhook alerts
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import { captureException } from '@/lib/sentry';
import {
  evaluateOpenTicketsDynamicSla,
  listRecentEscalationLogs,
  runDynamicSlaSweep,
} from '@/lib/service-tickets/dynamic-sla-db';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [evaluations, escalationLogs] = await Promise.all([
        evaluateOpenTicketsDynamicSla(tx, tenantId),
        listRecentEscalationLogs(tx, tenantId, 60),
      ]);
      return NextResponse.json({
        ok: true,
        summary: {
          totalOpen: evaluations.length,
          paused: evaluations.filter((e) => e.isPaused).length,
          warning80: evaluations.filter((e) => e.overallTier === 'WARNING_80').length,
          tier2Escalated: evaluations.filter((e) => e.overallTier === 'TIER_2_ESCALATED').length,
          tier3Breached: evaluations.filter((e) => e.overallTier === 'TIER_3_BREACHED').length,
        },
        evaluations,
        escalationLogs,
      });
    } catch (err) {
      captureException(err, { context: 'fsm.sla.dynamic-sweep.get', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to evaluate dynamic 3-milestone SLAs.' }, { status: 500 });
    }
  });
}

async function handlePOST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const dryRun = req.nextUrl.searchParams.get('dryRun') === 'true';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const report = await runDynamicSlaSweep(tx, tenantId, { dryRun, actor: userId ?? 'Dynamic SLA Sweep' });
      return NextResponse.json({ ok: true, report });
    } catch (err) {
      captureException(err, { context: 'fsm.sla.dynamic-sweep.post', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to execute dynamic SLA sweep.' }, { status: 500 });
    }
  });
}

export const POST = withAuditedAction(handlePOST);
