export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import {
  tabularSheetToCsv,
  type FsmReportKey,
} from '@/lib/service-tickets/executive-analytics';
import { loadFsmExecutiveAnalytics } from '@/lib/service-tickets/executive-analytics-db';
import { buildXlsxWorkbookBuffer } from '@/lib/service-tickets/executive-export';

const VALID_REPORTS: readonly FsmReportKey[] = [
  'work_orders',
  'technician_scorecard',
  'sla_compliance',
  'amc_profitability',
  'territory_team',
  'cost_ledger',
  'executive_pack',
];

/**
 * GET /api/service-tickets/reports/export
 * Streams CSV, multi-sheet XLSX, or JSON exports for any FSM operational/executive report.
 *
 * Query parameters:
 *   report: work_orders | technician_scorecard | sla_compliance | amc_profitability |
 *           territory_team | cost_ledger | executive_pack
 *   format: csv | xlsx | json
 *   plus standard dashboard dimension filters (preset, from, to, territoryId, teamId, ...)
 */
export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const sp = req.nextUrl.searchParams;

  const rawReport = (sp.get('report') || 'executive_pack').trim().toLowerCase();
  if (!(VALID_REPORTS as readonly string[]).includes(rawReport)) {
    return NextResponse.json(
      { error: `Invalid report type. Expected one of: ${VALID_REPORTS.join(', ')}` },
      { status: 400 }
    );
  }
  const report = rawReport as FsmReportKey;
  const rawFormat = (sp.get('format') || (report === 'executive_pack' ? 'xlsx' : 'csv')).trim().toLowerCase();
  if (!['csv', 'xlsx', 'json'].includes(rawFormat)) {
    return NextResponse.json(
      { error: 'Invalid export format. Expected csv, xlsx, or json.' },
      { status: 400 }
    );
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const loaded = await loadFsmExecutiveAnalytics(tx, tenantId, {
        preset: sp.get('preset'),
        from: sp.get('from'),
        to: sp.get('to'),
        territoryId: sp.get('territoryId'),
        teamId: sp.get('teamId'),
        department: sp.get('department'),
        ticketType: sp.get('ticketType'),
        priority: sp.get('priority'),
        customerId: sp.get('customerId'),
        contractId: sp.get('contractId'),
        entitlementType: sp.get('entitlementType'),
      });

      const sheets = loaded.sheetsByReport[report];
      const dateStamp = `${loaded.payload.filters.from}_to_${loaded.payload.filters.to}`;
      const baseFilename = `fleet360-fsm-${report.replace(/_/g, '-')}-${dateStamp}`;

      if (rawFormat === 'json') {
        return NextResponse.json({
          ok: true,
          report,
          filters: loaded.payload.filters,
          generatedAt: loaded.payload.generatedAt,
          sheets,
        });
      }

      if (rawFormat === 'csv') {
        const primarySheet = sheets[0];
        const csv = tabularSheetToCsv(primarySheet, true);
        return new NextResponse(csv, {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${baseFilename}.csv"`,
            'Cache-Control': 'no-store',
          },
        });
      }

      // Multi-sheet XLSX workbook
      const buffer = buildXlsxWorkbookBuffer(sheets);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${baseFilename}.xlsx"`,
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      console.error('GET /api/service-tickets/reports/export error:', err);
      return NextResponse.json(
        { error: 'Failed to generate FSM report export' },
        { status: 500 }
      );
    }
  });
}
