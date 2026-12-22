export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/kpi?report=response|clearance&from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]
 *
 * Response KPI (IMS guide 6.6) and Clearing KPI (6.1) for incidents dated in
 * the range (default: the last 30 days), one input per dispatched vehicle.
 * Targets come from the tenant's incident types (src/lib/incidents/types.ts);
 * the zone from incidents.in_zone. format=csv downloads it for Excel.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { dispatchAvailable } from '@/lib/incidents/dispatch-db';
import { clearingKpi, kpiCsv, responseKpi, type KpiDispatchRow } from '@/lib/incidents/kpi';
import { listIncidentTypes } from '@/lib/incidents/types';
import { incidentZoneColumnsExist } from '@/lib/incidents/zone';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 50_000;

function range(sp: URLSearchParams): { from: string; to: string } | { error: string } {
  const today = new Date();
  const to = sp.get('to') || today.toISOString().slice(0, 10);
  const from = sp.get('from') || new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to)) return { error: 'from and to must be dates (YYYY-MM-DD)' };
  if (from > to) return { error: 'from must not be after to' };
  return { from, to };
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const sp = req.nextUrl.searchParams;
  const report = sp.get('report') === 'clearance' ? 'clearance' : 'response';
  const r = range(sp);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      if (!(await dispatchAvailable(tx))) {
        return NextResponse.json({ available: false, error: 'KPI reports need the incident dispatch migration (20261223090000_incident_dispatches)' });
      }
      const withZone = await incidentZoneColumnsExist(tx);
      const rows = await tx.$queryRawUnsafe<KpiDispatchRow[]>(
        `SELECT i.incident_type, ${withZone ? 'i.in_zone' : 'NULL::boolean AS in_zone'},
                d.moving_at, d.reached_at, d.completed_at
           FROM operations.incident_dispatches d
           JOIN operations.incidents i ON i.id::text = d.incident_id AND i.tenant_id::text = $1
          WHERE d.tenant_id = $1
            AND d.reached_at IS NOT NULL
            AND i.incident_date >= $2::date
            AND i.incident_date <  ($3::date + INTERVAL '1 day')
          LIMIT ${MAX_ROWS}`,
        tenantId, r.from, r.to,
      );
      const { types } = await listIncidentTypes(tx, tenantId);
      const result = report === 'clearance' ? clearingKpi(rows, types) : responseKpi(rows, types);

      if (sp.get('format') === 'csv') {
        // Leading BOM so Excel reads the file as UTF-8.
        return new NextResponse('\uFEFF' + kpiCsv(report, result), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${report === 'clearance' ? 'clearing' : 'response'}-kpi-${r.from}-to-${r.to}.csv"`,
          },
        });
      }
      return NextResponse.json({
        available: true, report, from: r.from, to: r.to, zoneTracked: withZone,
        truncated: rows.length >= MAX_ROWS, ...result,
      });
    } catch (err) {
      console.error('[incidents kpi GET]', err);
      return NextResponse.json({ error: 'Failed to build the KPI report' }, { status: 500 });
    }
  });
}
