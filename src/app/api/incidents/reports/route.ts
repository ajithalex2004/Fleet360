export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/reports?report=daily|delayed|incident|source|vehicle|shift
 *                           &from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv][&tz=Asia/Dubai]
 *                           [&shifts=Morning@06:00,Evening@14:00,Night@22:00]
 *
 * The IMS Operator User Guide's incident reports (section 6; the KPI reports
 * are /api/incidents/kpi), for incidents dated in the range (default: the
 * last 30 days). Built by src/lib/incidents/reports.ts from one row per
 * dispatched vehicle; columns from migrations not yet applied read as empty.
 * format=csv downloads the table for Excel.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { dispatchAvailable } from '@/lib/incidents/dispatch-db';
import { listIncidentTypes } from '@/lib/incidents/types';
import { incidentZoneColumnsExist } from '@/lib/incidents/zone';
import { incidentSourceColumnsExist } from '@/lib/incidents/source';
import {
  DEFAULT_TIMEZONE, REPORT_KINDS, buildReport, parseShifts, tableCsv, type ReportDataRow, type ReportKind,
} from '@/lib/incidents/reports';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 50_000;

function validTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; }
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const sp = req.nextUrl.searchParams;

  const kind = (sp.get('report') ?? '') as ReportKind;
  if (!(REPORT_KINDS as readonly string[]).includes(kind)) {
    return NextResponse.json({ error: `report must be one of ${REPORT_KINDS.join(', ')}` }, { status: 400 });
  }
  const today = new Date();
  const to = sp.get('to') || today.toISOString().slice(0, 10);
  const from = sp.get('from') || new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to)) return NextResponse.json({ error: 'from and to must be dates (YYYY-MM-DD)' }, { status: 400 });
  if (from > to) return NextResponse.json({ error: 'from must not be after to' }, { status: 400 });
  const timeZone = sp.get('tz') || DEFAULT_TIMEZONE;
  if (!validTimeZone(timeZone)) return NextResponse.json({ error: 'tz must be an IANA time zone, e.g. Asia/Dubai' }, { status: 400 });
  const shifts = parseShifts(sp.get('shifts'));
  if (!shifts.ok) return NextResponse.json({ error: shifts.error }, { status: 400 });

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [withDispatch, withZone, withSource] = await Promise.all([
        dispatchAvailable(tx), incidentZoneColumnsExist(tx), incidentSourceColumnsExist(tx),
      ]);
      const lifecycle = withDispatch
        ? 'i.completed_at AS incident_completed_at, i.cancelled_at, i.cancel_reason'
        : 'NULL::timestamptz AS incident_completed_at, NULL::timestamptz AS cancelled_at, NULL::text AS cancel_reason';
      const dispatchCols = withDispatch
        ? `d.id::text AS dispatch_id, d.vehicle_id, COALESCE(v.vehicle_code, v.plate_number, d.vehicle_id) AS vehicle_label,
           d.status AS dispatch_status, d.dispatched_at, d.job_received_at, d.accepted_at, d.moving_at, d.reached_at,
           d.completed_at, d.delay_reason`
        : `NULL::text AS dispatch_id, NULL::text AS vehicle_id, NULL::text AS vehicle_label, NULL::text AS dispatch_status,
           NULL::timestamptz AS dispatched_at, NULL::timestamptz AS job_received_at, NULL::timestamptz AS accepted_at,
           NULL::timestamptz AS moving_at, NULL::timestamptz AS reached_at, NULL::timestamptz AS completed_at, NULL::text AS delay_reason`;
      const joins = withDispatch
        ? `LEFT JOIN operations.incident_dispatches d ON d.incident_id = i.id::text AND d.tenant_id = $1
           LEFT JOIN vehicles v ON v.id::text = d.vehicle_id`
        : '';

      const rows = await tx.$queryRawUnsafe<ReportDataRow[]>(
        `SELECT i.id::text AS incident_id, i.incident_no, i.incident_type,
                ${withSource ? 'i.incident_source' : 'NULL::text AS incident_source'},
                i.status AS incident_status,
                ${withZone ? 'i.in_zone' : 'NULL::boolean AS in_zone'},
                i.incident_date, i.created_at, ${lifecycle},
                ${dispatchCols}
           FROM operations.incidents i
           ${joins}
          WHERE i.tenant_id::text = $1
            AND i.incident_date >= $2::date
            AND i.incident_date <  ($3::date + INTERVAL '1 day')
          ORDER BY i.incident_date, i.created_at
          LIMIT ${MAX_ROWS}`,
        tenantId, from, to,
      );
      const { types } = await listIncidentTypes(tx, tenantId);
      const table = buildReport(kind, rows, types, { timeZone, shifts: shifts.shifts });

      if (sp.get('format') === 'csv') {
        // Leading BOM so Excel reads the file as UTF-8.
        return new NextResponse('\uFEFF' + tableCsv(table), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="incident-${kind}-report-${from}-to-${to}.csv"`,
          },
        });
      }
      return NextResponse.json({
        ...table, from, to, timeZone,
        truncated: rows.length >= MAX_ROWS,
        notes: [
          !withDispatch && 'Vehicle and timing columns need the incident dispatch migration (20261223090000_incident_dispatches).',
          !withSource && (kind === 'source' || kind === 'incident') && 'Incident source needs migration 20261225090000_incident_source_caller.',
          !withZone && kind === 'delayed' && 'Zone needs migration 20261224090000_incident_types_kpi; until then the outside-zone target is used.',
        ].filter(Boolean),
      });
    } catch (err) {
      console.error('[incidents reports GET]', err);
      return NextResponse.json({ error: 'Failed to build the report' }, { status: 500 });
    }
  });
}
