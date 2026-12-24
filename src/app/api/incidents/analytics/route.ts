export const dynamic = 'force-dynamic';

/**
 * Incident & Ambulance Safety Analytics API (P1 Operational Parity)
 * ------------------------------------------------------------------
 * GET /api/incidents/analytics?dateFrom=&dateTo=
 *
 * Computes real executive Safety IMS & EMS CAD KPIs inside `withTenantRls`:
 *  - Incident MTTR (hours), grounded vehicles, estimated damage cost (AED), SLA breaches
 *  - Incident breakdown by type, severity, module source, 6-month trend, top repeat vehicles & drivers
 *  - RCA Preventable Rate % and CAPA Closure / Overdue metrics
 *  - EMS Response Time Avg & p90 Fractile (`PERCENTILE_CONT(0.9)`), Scene/Transport avg,
 *    EMS SLA Compliance %, and Non-Linear Disposition distribution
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

      const incConds: string[] = ['i.tenant_id::text = $1'];
      const incVals: unknown[] = [tenantId];
      if (dateFrom) {
        incVals.push(dateFrom);
        incConds.push(`i.incident_date >= $${incVals.length}::date`);
      }
      if (dateTo) {
        incVals.push(dateTo);
        incConds.push(`i.incident_date < ($${incVals.length}::date + INTERVAL '1 day')`);
      }
      const incWhere = `WHERE ${incConds.join(' AND ')}`;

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

      type IncSummaryRow = {
        total: bigint;
        active: bigint;
        resolved: bigint;
        mttr_hours: number | null;
        grounded: bigint;
        est_cost: number | null;
        sla_breached: bigint;
      };
      type BucketRow = { key: string; count: bigint };
      type MonthRow = { month: string; total: bigint; critical: bigint };
      type RepeatRow = { id: string; label: string; count: bigint };
      type RcaSummaryRow = {
        assessed: bigint;
        preventable: bigint;
        non_preventable: bigint;
      };
      type CapaSummaryRow = {
        total: bigint;
        open_cnt: bigint;
        verified: bigint;
        overdue: bigint;
      };
      type EmsSummaryRow = {
        total_calls: bigint;
        active_calls: bigint;
        avg_resp: number | null;
        p90_resp: number | null;
        avg_scene: number | null;
        avg_transport: number | null;
        sla_met: bigint;
        sla_measured: bigint;
      };

      const [
        incSummaryRows,
        byTypeRows,
        bySeverityRows,
        bySourceRows,
        monthlyRows,
        topVehiclesRows,
        topDriversRows,
        rcaRows,
        capaRows,
        emsSummaryRows,
        emsByDispRows,
        emsByPrioRows,
      ] = await Promise.all([
        bestEffortInTx(tx, 'analytics.incSummary', () =>
          tx.$queryRawUnsafe<IncSummaryRow[]>(
            `SELECT
               COUNT(*) AS total,
               COUNT(*) FILTER (WHERE i.status IN ('REPORTED','OPEN','UNDER_INVESTIGATION','INVESTIGATING','IN_PROGRESS','ESCALATED')) AS active,
               COUNT(*) FILTER (WHERE i.status IN ('RESOLVED','CLOSED')) AS resolved,
               AVG(EXTRACT(EPOCH FROM (COALESCE(i.resolved_at, i.updated_at) - i.created_at)) / 3600.0)
                 FILTER (WHERE i.status IN ('RESOLVED','CLOSED'))::float8 AS mttr_hours,
               COUNT(*) FILTER (WHERE COALESCE(i.vehicle_grounded, FALSE) = TRUE) AS grounded,
               COALESCE(SUM(i.estimated_cost_aed), 0)::float8 AS est_cost,
               COUNT(*) FILTER (WHERE i.sla_breached_at IS NOT NULL) AS sla_breached
             FROM operations.incidents i
             ${incWhere}`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.byType', () =>
          tx.$queryRawUnsafe<BucketRow[]>(
            `SELECT COALESCE(i.incident_type, 'OTHER') AS key, COUNT(*) AS count
               FROM operations.incidents i ${incWhere}
              GROUP BY 1 ORDER BY count DESC`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.bySeverity', () =>
          tx.$queryRawUnsafe<BucketRow[]>(
            `SELECT COALESCE(i.severity, 'MEDIUM') AS key, COUNT(*) AS count
               FROM operations.incidents i ${incWhere}
              GROUP BY 1 ORDER BY count DESC`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.bySource', () =>
          tx.$queryRawUnsafe<BucketRow[]>(
            `SELECT COALESCE(i.module_source, 'FLEET_OPS') AS key, COUNT(*) AS count
               FROM operations.incidents i ${incWhere}
              GROUP BY 1 ORDER BY count DESC`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.monthlyTrend', () =>
          tx.$queryRawUnsafe<MonthRow[]>(
            `SELECT TO_CHAR(DATE_TRUNC('month', i.incident_date), 'YYYY-MM') AS month,
                    COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE i.severity IN ('CRITICAL', 'HIGH')) AS critical
               FROM operations.incidents i
              WHERE i.tenant_id::text = $1
                AND i.incident_date >= DATE_TRUNC('month', NOW()) - INTERVAL '5 months'
              GROUP BY 1
              ORDER BY 1 ASC`,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'analytics.topVehicles', () =>
          tx.$queryRawUnsafe<RepeatRow[]>(
            `SELECT i.vehicle_id::text AS id,
                    COALESCE(v.plate_number, v.license_plate, v.registration_no, i.vehicle_id::text) AS label,
                    COUNT(*) AS count
               FROM operations.incidents i
               LEFT JOIN vehicles v ON v.id::text = i.vehicle_id::text AND v.tenant_id::text = $1
              ${incWhere} AND i.vehicle_id IS NOT NULL
              GROUP BY 1, 2
              ORDER BY count DESC
              LIMIT 5`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.topDrivers', () =>
          tx.$queryRawUnsafe<RepeatRow[]>(
            `SELECT i.driver_id::text AS id,
                    COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name, i.driver_id::text) AS label,
                    COUNT(*) AS count
               FROM operations.incidents i
               LEFT JOIN drivers d ON d.id::text = i.driver_id::text AND d.tenant_id::text = $1
              ${incWhere} AND i.driver_id IS NOT NULL
              GROUP BY 1, 2
              ORDER BY count DESC
              LIMIT 5`,
            ...incVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.rcaSummary', () =>
          tx.$queryRawUnsafe<RcaSummaryRow[]>(
            `SELECT
               COUNT(*) AS assessed,
               COUNT(*) FILTER (WHERE preventability = 'PREVENTABLE') AS preventable,
               COUNT(*) FILTER (WHERE preventability = 'NON_PREVENTABLE') AS non_preventable
             FROM incident_rca
            WHERE tenant_id = $1`,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'analytics.capaSummary', () =>
          tx.$queryRawUnsafe<CapaSummaryRow[]>(
            `SELECT
               COUNT(*) AS total,
               COUNT(*) FILTER (WHERE status != 'VERIFIED') AS open_cnt,
               COUNT(*) FILTER (WHERE status = 'VERIFIED') AS verified,
               COUNT(*) FILTER (WHERE status != 'VERIFIED' AND (status = 'OVERDUE' OR (due_date IS NOT NULL AND due_date < CURRENT_DATE))) AS overdue
             FROM incident_capa_actions
            WHERE tenant_id = $1`,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'analytics.emsSummary', () =>
          tx.$queryRawUnsafe<EmsSummaryRow[]>(
            `SELECT
               COUNT(*) AS total_calls,
               COUNT(*) FILTER (WHERE c.status NOT IN ('CLEARED', 'CANCELLED')) AS active_calls,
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
               COUNT(*) FILTER (WHERE c.response_time_min IS NOT NULL) AS sla_measured
             FROM ambulance_calls c
             ${ambWhere}`,
            ...ambVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.emsByDisposition', () =>
          tx.$queryRawUnsafe<BucketRow[]>(
            `SELECT COALESCE(c.disposition, CASE WHEN c.status = 'CLEARED' THEN 'TRANSPORTED' WHEN c.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'ACTIVE' END) AS key,
                    COUNT(*) AS count
               FROM ambulance_calls c ${ambWhere}
              GROUP BY 1 ORDER BY count DESC`,
            ...ambVals,
          ),
        ),
        bestEffortInTx(tx, 'analytics.emsByPriority', () =>
          tx.$queryRawUnsafe<BucketRow[]>(
            `SELECT COALESCE(c.priority, 'MEDIUM') AS key, COUNT(*) AS count
               FROM ambulance_calls c ${ambWhere}
              GROUP BY 1 ORDER BY count DESC`,
            ...ambVals,
          ),
        ),
      ]);

      const incSum = incSummaryRows?.[0];
      const rcaSum = rcaRows?.[0];
      const capaSum = capaRows?.[0];
      const emsSum = emsSummaryRows?.[0];

      const rcaAssessed = Number(rcaSum?.assessed ?? 0);
      const rcaPreventable = Number(rcaSum?.preventable ?? 0);
      const capaTotal = Number(capaSum?.total ?? 0);
      const capaVerified = Number(capaSum?.verified ?? 0);
      const emsMeasured = Number(emsSum?.sla_measured ?? 0);
      const emsMet = Number(emsSum?.sla_met ?? 0);

      return NextResponse.json({
        generatedAt: new Date().toISOString(),
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        incidents: {
          total: Number(incSum?.total ?? 0),
          active: Number(incSum?.active ?? 0),
          resolved: Number(incSum?.resolved ?? 0),
          mttrHours: incSum?.mttr_hours != null ? Number(incSum.mttr_hours.toFixed(1)) : 0,
          groundedVehicles: Number(incSum?.grounded ?? 0),
          totalEstimatedCostAed: Number(incSum?.est_cost ?? 0),
          slaBreachedCount: Number(incSum?.sla_breached ?? 0),
          byType: (byTypeRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
          bySeverity: (bySeverityRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
          bySource: (bySourceRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
          monthlyTrend: (monthlyRows ?? []).map((r) => ({
            month: r.month,
            total: Number(r.total),
            critical: Number(r.critical),
          })),
          topVehicles: (topVehiclesRows ?? []).map((r) => ({ id: r.id, label: r.label, count: Number(r.count) })),
          topDrivers: (topDriversRows ?? []).map((r) => ({ id: r.id, label: r.label, count: Number(r.count) })),
        },
        rcaCapa: {
          assessedCount: rcaAssessed,
          preventableCount: rcaPreventable,
          nonPreventableCount: Number(rcaSum?.non_preventable ?? 0),
          preventableRatePct: rcaAssessed > 0 ? Math.round((rcaPreventable / rcaAssessed) * 100) : 0,
          capaTotal,
          capaOpen: Number(capaSum?.open_cnt ?? 0),
          capaVerified,
          capaOverdue: Number(capaSum?.overdue ?? 0),
          capaClosureRatePct: capaTotal > 0 ? Math.round((capaVerified / capaTotal) * 100) : 0,
        },
        ems: {
          totalCalls: Number(emsSum?.total_calls ?? 0),
          activeCalls: Number(emsSum?.active_calls ?? 0),
          avgResponseMin: emsSum?.avg_resp != null ? Number(emsSum.avg_resp.toFixed(1)) : 0,
          p90ResponseMin: emsSum?.p90_resp != null ? Number(emsSum.p90_resp.toFixed(1)) : 0,
          avgSceneMin: emsSum?.avg_scene != null ? Number(emsSum.avg_scene.toFixed(1)) : 0,
          avgTransportMin: emsSum?.avg_transport != null ? Number(emsSum.avg_transport.toFixed(1)) : 0,
          slaCompliancePct: emsMeasured > 0 ? Math.round((emsMet / emsMeasured) * 100) : 100,
          slaMeasuredCalls: emsMeasured,
          byDisposition: (emsByDispRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
          byPriority: (emsByPrioRows ?? []).map((r) => ({ key: r.key, count: Number(r.count) })),
        },
      });
    } catch (err) {
      console.error('[incidents/analytics GET]', err);
      return NextResponse.json({ error: 'Failed to compute safety & EMS analytics' }, { status: 500 });
    }
  });
}
