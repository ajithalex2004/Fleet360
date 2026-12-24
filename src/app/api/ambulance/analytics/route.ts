export const dynamic = 'force-dynamic';

/**
 * Dedicated Ambulance & EMS Analytics API
 * ---------------------------------------
 * Scoped under `/api/ambulance/*` so Ambulance-only tenants can inspect EMS
 * KPIs, p90 response fractiles, SLA compliance, disposition mix, and priority
 * breakdown without needing permissions in the `incidents` module.
 *
 * GET /api/ambulance/analytics?dateFrom=&dateTo=
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { requireAuthorizedTenant } from '@/lib/tenant-context';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const sp = new URL(req.url).searchParams;
      const dateFrom = sp.get('dateFrom') ?? '';
      const dateTo = sp.get('dateTo') ?? '';

      const ambConds: string[] = ['c.tenant_id = $1'];
      const ambVals: unknown[] = [tenantId];
      if (dateFrom) {
        ambVals.push(dateFrom);
        ambConds.push(`c.call_received_at >= $${ambVals.length}::date`);
      }
      if (dateTo) {
        ambVals.push(dateTo);
        ambConds.push(`c.call_received_at < ($${ambVals.length}::date + INTERVAL '1 day')`);
      }
      const ambWhere = `WHERE ${ambConds.join(' AND ')}`;

      type EmsSummaryRow = {
        total_calls: bigint;
        active_calls: bigint;
        cleared_calls: bigint;
        cancelled_calls: bigint;
        avg_resp: number | null;
        p90_resp: number | null;
        avg_scene: number | null;
        avg_transport: number | null;
        sla_met: bigint;
        sla_measured: bigint;
        sla_breached: bigint;
      };
      type BucketRow = { key: string; count: bigint };
      type MonthRow = { month: string; total: bigint; p1_emergency: bigint };
      type UnitUtilRow = { vehicle_id: string; plate: string; calls: bigint; avg_resp: number | null };

      const [summaryRows, byDispositionRows, byPriorityRows, byLevelRows, monthlyRows, topUnitsRows] =
        await Promise.all([
          bestEffortInTx(tx, 'ambulance.analytics.summary', () =>
            tx.$queryRawUnsafe<EmsSummaryRow[]>(
              `SELECT
                 COUNT(*) AS total_calls,
                 COUNT(*) FILTER (WHERE c.status NOT IN ('CLEARED', 'CANCELLED')) AS active_calls,
                 COUNT(*) FILTER (WHERE c.status = 'CLEARED') AS cleared_calls,
                 COUNT(*) FILTER (WHERE c.status = 'CANCELLED') AS cancelled_calls,
                 AVG(c.response_time_min)::float8 AS avg_resp,
                 PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY c.response_time_min)::float8 AS p90_resp,
                 AVG(c.scene_time_min)::float8 AS avg_scene,
                 AVG(c.transport_time_min)::float8 AS avg_transport,
                 COUNT(*) FILTER (
                   WHERE c.response_time_min IS NOT NULL AND (
                     (c.priority IN ('CRITICAL', 'EMERGENCY', 'P1') AND c.response_time_min <= 8) OR
                     (c.priority IN ('HIGH', 'P2') AND c.response_time_min <= 15) OR
                     (c.priority NOT IN ('CRITICAL', 'EMERGENCY', 'P1', 'HIGH', 'P2') AND c.response_time_min <= 45)
                   )
                 ) AS sla_met,
                 COUNT(*) FILTER (WHERE c.response_time_min IS NOT NULL) AS sla_measured,
                 COUNT(*) FILTER (WHERE c.sla_breached_at IS NOT NULL) AS sla_breached
               FROM ambulance_calls c
               ${ambWhere}`,
              ...ambVals,
            ),
          ),
          bestEffortInTx(tx, 'ambulance.analytics.byDisposition', () =>
            tx.$queryRawUnsafe<BucketRow[]>(
              `SELECT COALESCE(c.disposition, CASE WHEN c.status = 'CLEARED' THEN 'TRANSPORTED' WHEN c.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'ACTIVE' END) AS key,
                      COUNT(*) AS count
                 FROM ambulance_calls c ${ambWhere}
                GROUP BY 1 ORDER BY count DESC`,
              ...ambVals,
            ),
          ),
          bestEffortInTx(tx, 'ambulance.analytics.byPriority', () =>
            tx.$queryRawUnsafe<BucketRow[]>(
              `SELECT COALESCE(c.priority, 'MEDIUM') AS key, COUNT(*) AS count
                 FROM ambulance_calls c ${ambWhere}
                GROUP BY 1 ORDER BY count DESC`,
              ...ambVals,
            ),
          ),
          bestEffortInTx(tx, 'ambulance.analytics.byLevel', () =>
            tx.$queryRawUnsafe<BucketRow[]>(
              `SELECT COALESCE(c.required_level, 'BLS') AS key, COUNT(*) AS count
                 FROM ambulance_calls c ${ambWhere}
                GROUP BY 1 ORDER BY count DESC`,
              ...ambVals,
            ),
          ),
          bestEffortInTx(tx, 'ambulance.analytics.monthly', () =>
            tx.$queryRawUnsafe<MonthRow[]>(
              `SELECT TO_CHAR(DATE_TRUNC('month', c.call_received_at), 'YYYY-MM') AS month,
                      COUNT(*) AS total,
                      COUNT(*) FILTER (WHERE c.priority IN ('CRITICAL', 'EMERGENCY', 'P1')) AS p1_emergency
                 FROM ambulance_calls c
                WHERE c.tenant_id = $1
                  AND c.call_received_at >= DATE_TRUNC('month', NOW()) - INTERVAL '5 months'
                GROUP BY 1 ORDER BY 1 ASC`,
              tenantId,
            ),
          ),
          bestEffortInTx(tx, 'ambulance.analytics.topUnits', () =>
            tx.$queryRawUnsafe<UnitUtilRow[]>(
              `SELECT c.vehicle_id,
                      COALESCE(v.plate_number, v.license_plate, v.registration_no, c.vehicle_id) AS plate,
                      COUNT(*) AS calls,
                      AVG(c.response_time_min)::float8 AS avg_resp
                 FROM ambulance_calls c
                 LEFT JOIN vehicles v ON v.id::text = c.vehicle_id AND v.tenant_id::text = $1
                ${ambWhere} AND c.vehicle_id IS NOT NULL
                GROUP BY 1, 2
                ORDER BY calls DESC
                LIMIT 6`,
              ...ambVals,
            ),
          ),
        ]);

      const s = summaryRows?.[0];
      const slaMeasured = Number(s?.sla_measured ?? 0);
      const slaMet = Number(s?.sla_met ?? 0);

      return NextResponse.json({
        generatedAt: new Date().toISOString(),
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        totalCalls: Number(s?.total_calls ?? 0),
        activeCalls: Number(s?.active_calls ?? 0),
        clearedCalls: Number(s?.cleared_calls ?? 0),
        cancelledCalls: Number(s?.cancelled_calls ?? 0),
        avgResponseMin: s?.avg_resp != null ? Number(s.avg_resp.toFixed(1)) : 0,
        p90ResponseMin: s?.p90_resp != null ? Number(s.p90_resp.toFixed(1)) : 0,
        avgSceneMin: s?.avg_scene != null ? Number(s.avg_scene.toFixed(1)) : 0,
        avgTransportMin: s?.avg_transport != null ? Number(s.avg_transport.toFixed(1)) : 0,
        slaCompliancePct: slaMeasured > 0 ? Math.round((slaMet / slaMeasured) * 100) : 100,
        slaMeasuredCalls: slaMeasured,
        slaBreachedCalls: Number(s?.sla_breached ?? 0),
        byDisposition: (byDispositionRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
        byPriority: (byPriorityRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
        byLevel: (byLevelRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
        monthlyTrend: (monthlyRows ?? []).map((r) => ({
          month: r.month,
          total: Number(r.total),
          p1Emergency: Number(r.p1_emergency),
        })),
        topUnits: (topUnitsRows ?? []).map((u) => ({
          vehicleId: u.vehicle_id,
          plate: u.plate,
          calls: Number(u.calls),
          avgResponseMin: u.avg_resp != null ? Number(u.avg_resp.toFixed(1)) : 0,
        })),
      });
    } catch (err) {
      console.error('[ambulance/analytics GET]', err);
      return NextResponse.json({ error: 'Failed to compute ambulance analytics' }, { status: 500 });
    }
  });
}
