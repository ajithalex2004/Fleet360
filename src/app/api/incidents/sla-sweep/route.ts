export const dynamic = 'force-dynamic';

/**
 * Emergency & Incident Server-Side SLA Escalation API (P1 Parity)
 *
 * GET   /api/incidents/sla-sweep — list open SLA escalations + optional live evaluation
 * POST  /api/incidents/sla-sweep — run server-side SLA sweep for current tenant
 * PATCH /api/incidents/sla-sweep — acknowledge or resolve an SLA escalation
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { runEmergencySlaSweepForTenant } from '@/lib/incidents/sla-escalation-engine';
import { notifyEmergencySlaEscalated } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

interface SlaEscRow {
  id: string;
  entity_type: string;
  entity_id: string;
  entity_ref: string | null;
  priority: string;
  sla_target_min: number;
  elapsed_min: number;
  escalation_tier: number;
  channels_notified: unknown;
  status: string;
  acknowledged_by: string | null;
  acknowledged_at: Date | string | null;
  created_at: Date | string;
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const runSweep = new URL(req.url).searchParams.get('sweep') === 'true';

  if (runSweep) {
    await runEmergencySlaSweepForTenant(tenantId).catch(() => {});
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const rows =
        (await bestEffortInTx(tx, 'slaSweep.GET.list', () =>
          tx.$queryRawUnsafe<SlaEscRow[]>(
            `SELECT * FROM emergency_sla_escalations
              WHERE tenant_id = $1
                AND status IN ('OPEN', 'ACKNOWLEDGED')
              ORDER BY escalation_tier DESC, created_at DESC
              LIMIT 50`,
            tenantId,
          ),
        )) ?? [];

      const escalations = rows.map((r) => ({
        id: r.id,
        entityType: r.entity_type,
        entityId: r.entity_id,
        entityRef: r.entity_ref,
        priority: r.priority,
        slaTargetMin: Number(r.sla_target_min),
        elapsedMin: Number(r.elapsed_min),
        escalationTier: Number(r.escalation_tier),
        channelsNotified: Array.isArray(r.channels_notified) ? r.channels_notified : [],
        status: r.status,
        acknowledgedBy: r.acknowledged_by,
        acknowledgedAt: r.acknowledged_at instanceof Date ? r.acknowledged_at.toISOString() : r.acknowledged_at,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      }));

      return NextResponse.json({
        escalations,
        summary: {
          openCount: escalations.filter((e) => e.status === 'OPEN').length,
          tier3Count: escalations.filter((e) => e.escalationTier >= 3 && e.status === 'OPEN').length,
          tier2Count: escalations.filter((e) => e.escalationTier === 2 && e.status === 'OPEN').length,
        },
      });
    } catch (err) {
      console.error('[incidents/sla-sweep GET]', err);
      return NextResponse.json({ escalations: [], summary: { openCount: 0, tier3Count: 0, tier2Count: 0 } });
    }
  });
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async () => {
    try {
      const summary = await runEmergencySlaSweepForTenant(tenantId);
      return NextResponse.json({ ok: true, ...summary });
    } catch (err) {
      console.error('[incidents/sla-sweep POST]', err);
      return NextResponse.json({ error: 'SLA sweep failed' }, { status: 500 });
    }
  });
}

export async function PATCH(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const { escalationId, status = 'ACKNOWLEDGED', acknowledgedBy } = body as {
        escalationId?: string;
        status?: string;
        acknowledgedBy?: string;
      };

      if (!escalationId) {
        return NextResponse.json({ error: 'escalationId is required' }, { status: 400 });
      }
      if (!['ACKNOWLEDGED', 'RESOLVED'].includes(status)) {
        return NextResponse.json({ error: 'status must be ACKNOWLEDGED or RESOLVED' }, { status: 400 });
      }

      const actor = acknowledgedBy || req.headers.get('x-user-id') || 'Dispatch Officer';
      const updated = await tx.$executeRawUnsafe(
        `UPDATE emergency_sla_escalations
            SET status          = $1,
                acknowledged_by = COALESCE($2, acknowledged_by),
                acknowledged_at = COALESCE(acknowledged_at, NOW()),
                updated_at      = NOW()
          WHERE id = $3::uuid AND tenant_id = $4`,
        status,
        actor,
        escalationId,
        tenantId,
      );
      if (updated === 0) {
        return NextResponse.json({ error: 'Escalation not found' }, { status: 404 });
      }

      notifyEmergencySlaEscalated(tenantId, { escalationId, status, acknowledgedBy: actor });
      return NextResponse.json({ ok: true, escalationId, status });
    } catch (err) {
      console.error('[incidents/sla-sweep PATCH]', err);
      return NextResponse.json({ error: 'Failed to update escalation' }, { status: 500 });
    }
  });
}
