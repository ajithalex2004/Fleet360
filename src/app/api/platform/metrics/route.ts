export const dynamic = 'force-dynamic';

/**
 * GET /api/platform/metrics
 *
 * Returns real, tenant-scoped operational KPI metrics for the `/platform`
 * module directory, pinned quick-launchers, and live module inspector.
 *
 * Replaces static showcase placeholder numbers with live PostgreSQL aggregates
 * scoped strictly to the authenticated tenant via `requireAuthorizedTenant` +
 * `withTenantRls` + explicit `tenant_id` defense-in-depth predicates.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { privateCacheControl } from '@/lib/server-cache';
import type { PlatformModuleMetric } from '@/app/platform/modules-directory';

type CountRow = { cnt: bigint | number | string | null };

function fmtInt(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.max(0, Math.round(n)));
}

function toNum(v: bigint | number | string | null | undefined): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function safeCount(
  tx: TxClient,
  existingTables: Set<string>,
  fqTable: string,
  sql: string,
  tenantId: string,
): Promise<number> {
  if (!existingTables.has(fqTable)) return 0;
  // Savepoint guards against optional column drift in older test DBs without aborting the outer tx.
  const sp = `sp_pm_${fqTable.replace(/[^a-z0-9]/gi, '_')}_${Math.random().toString(36).slice(2, 7)}`;
  await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
  try {
    const [row] = await tx.$queryRawUnsafe<CountRow[]>(sql, tenantId);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    return toNum(row?.cnt);
  } catch {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    return 0;
  }
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  try {
    const payload = await withTenantRls(prisma, tenantId, async (tx) => {
      const tableRows = await tx.$queryRawUnsafe<Array<{ fq: string }>>(
        `SELECT table_schema || '.' || table_name AS fq
           FROM information_schema.tables
          WHERE table_schema IN ('public', 'finance', 'operations', 'ai')`,
      );
      const tables = new Set(tableRows.map((r) => r.fq));

      // Execute sequentially inside the single RLS transaction (Prisma interactive tx shares one connection)
      const totalVehicles = await safeCount(
        tx,
        tables,
        'public.vehicles',
        `SELECT COUNT(*) AS cnt FROM public.vehicles WHERE tenant_id = $1 AND deleted_at IS NULL`,
        tenantId,
      );
      const readyVehicles = await safeCount(
        tx,
        tables,
        'public.vehicles',
        `SELECT COUNT(*) AS cnt FROM public.vehicles
          WHERE tenant_id = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('ACTIVE', 'AVAILABLE', 'READY', 'IDLE')`,
        tenantId,
      );
      const inWorkshopVehicles = await safeCount(
        tx,
        tables,
        'public.vehicles',
        `SELECT COUNT(*) AS cnt FROM public.vehicles
          WHERE tenant_id = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('MAINTENANCE', 'IN_MAINTENANCE', 'IN_WORKSHOP', 'REPAIR')`,
        tenantId,
      );

      const activeTrips = await safeCount(
        tx,
        tables,
        'public.trip_schedules',
        `SELECT COUNT(*) AS cnt FROM public.trip_schedules
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('SCHEDULED', 'DEPARTED', 'IN_TRANSIT', 'STARTED', 'EN_ROUTE')`,
        tenantId,
      );

      const activeDrayageJobs = await safeCount(
        tx,
        tables,
        'public.logistics_drayage_jobs',
        `SELECT COUNT(*) AS cnt FROM public.logistics_drayage_jobs
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('COMPLETED', 'CLOSED', 'CANCELLED', 'DELIVERED')`,
        tenantId,
      );
      const totalDrayageContainers = await safeCount(
        tx,
        tables,
        'public.logistics_drayage_containers',
        `SELECT COUNT(*) AS cnt FROM public.logistics_drayage_containers
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );

      const activeBusRoutes = await safeCount(
        tx,
        tables,
        'public.bus_routes',
        `SELECT COUNT(*) AS cnt FROM public.bus_routes
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );
      const enrolledBusRiders = await safeCount(
        tx,
        tables,
        'public.transport_enrollments',
        `SELECT COUNT(*) AS cnt FROM public.transport_enrollments
          WHERE tenant_id::text = $1 AND deleted_at IS NULL AND COALESCE(is_active, true) = true`,
        tenantId,
      );

      const schoolBusStudents = await safeCount(
        tx,
        tables,
        'public.school_bus_students',
        `SELECT COUNT(*) AS cnt FROM public.school_bus_students
          WHERE tenant_id::text = $1 AND deleted_at IS NULL AND COALESCE(is_active, true) = true`,
        tenantId,
      );
      const schoolBusRoutes = await safeCount(
        tx,
        tables,
        'public.school_bus_routes',
        `SELECT COUNT(*) AS cnt FROM public.school_bus_routes
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );

      const activeBookings = await safeCount(
        tx,
        tables,
        'public.bookings',
        `SELECT COUNT(*) AS cnt FROM public.bookings
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'COMPLETED', 'CLOSED')`,
        tenantId,
      );

      const activeLeases = await safeCount(
        tx,
        tables,
        'public.lease_contracts_v2',
        `SELECT COUNT(*) AS cnt FROM public.lease_contracts_v2
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('ACTIVE', 'SIGNED', 'LIVE')`,
        tenantId,
      );
      const leasesRenewing30d = await safeCount(
        tx,
        tables,
        'public.lease_contracts_v2',
        `SELECT COUNT(*) AS cnt FROM public.lease_contracts_v2
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('ACTIVE', 'SIGNED', 'LIVE')
            AND end_date IS NOT NULL
            AND end_date >= CURRENT_DATE
            AND end_date <= CURRENT_DATE + INTERVAL '30 days'`,
        tenantId,
      );

      const activeRacBookings = await safeCount(
        tx,
        tables,
        'public.rental_bookings',
        `SELECT COUNT(*) AS cnt FROM public.rental_bookings
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('CONFIRMED', 'ACTIVE', 'CHECKED_OUT', 'IN_PROGRESS', 'PENDING')`,
        tenantId,
      );
      const activeRacAgreements = await safeCount(
        tx,
        tables,
        'public.rental_agreements',
        `SELECT COUNT(*) AS cnt FROM public.rental_agreements
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('ACTIVE', 'OPEN', 'CHECKED_OUT')`,
        tenantId,
      );

      const openServiceTickets = await safeCount(
        tx,
        tables,
        'public.service_tickets',
        `SELECT COUNT(*) AS cnt FROM public.service_tickets
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('RESOLVED', 'CLOSED', 'CANCELLED')`,
        tenantId,
      );
      const pendingTriageTickets = await safeCount(
        tx,
        tables,
        'public.service_tickets',
        `SELECT COUNT(*) AS cnt FROM public.service_tickets
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('PENDING', 'OPEN', 'NEW')`,
        tenantId,
      );

      const openMaintenanceReqs = await safeCount(
        tx,
        tables,
        'public.maintenance_requests',
        `SELECT COUNT(*) AS cnt FROM public.maintenance_requests
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('COMPLETED', 'CLOSED', 'CANCELLED', 'REJECTED')`,
        tenantId,
      );

      const activeDrivers = await safeCount(
        tx,
        tables,
        'public.drivers',
        `SELECT COUNT(*) AS cnt FROM public.drivers
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, 'ACTIVE')) NOT IN ('INACTIVE', 'TERMINATED', 'RETIRING')`,
        tenantId,
      );

      const openIncidents = await safeCount(
        tx,
        tables,
        'operations.incidents',
        `SELECT COUNT(*) AS cnt FROM operations.incidents
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('RESOLVED', 'CLOSED')`,
        tenantId,
      );

      const activeAmbulanceCalls = await safeCount(
        tx,
        tables,
        'public.ambulance_calls',
        `SELECT COUNT(*) AS cnt FROM public.ambulance_calls
          WHERE tenant_id::text = $1
            AND UPPER(COALESCE(status, '')) NOT IN ('CLEARED', 'CANCELLED')`,
        tenantId,
      );

      const readyAmbulances = await safeCount(
        tx,
        tables,
        'public.vehicles',
        `SELECT COUNT(*) AS cnt FROM public.vehicles
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(vehicle_usage, '')) = 'AMBULANCE'
            AND UPPER(COALESCE(status, '')) = 'AVAILABLE'`,
        tenantId,
      );

      const activeCustomers = await safeCount(
        tx,
        tables,
        'public.customers',
        `SELECT COUNT(*) AS cnt FROM public.customers
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );
      const activeSites = await safeCount(
        tx,
        tables,
        'public.customer_sites',
        `SELECT COUNT(*) AS cnt FROM public.customer_sites
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );

      const financeInvoices = await safeCount(
        tx,
        tables,
        'finance.finance_invoices',
        `SELECT COUNT(*) AS cnt FROM finance.finance_invoices
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );
      const unpaidFinanceInvoices = await safeCount(
        tx,
        tables,
        'finance.finance_invoices',
        `SELECT COUNT(*) AS cnt FROM finance.finance_invoices
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) IN ('ISSUED', 'SENT', 'PARTIALLY_PAID', 'OVERDUE', 'UNPAID')`,
        tenantId,
      );

      const openRfqs = await safeCount(
        tx,
        tables,
        'public.outsource_requests',
        `SELECT COUNT(*) AS cnt FROM public.outsource_requests
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND UPPER(COALESCE(status, '')) NOT IN ('CLOSED', 'CANCELLED', 'COMPLETED')`,
        tenantId,
      );
      const trackedAssets = await safeCount(
        tx,
        tables,
        'public.asset_registry',
        `SELECT COUNT(*) AS cnt FROM public.asset_registry
          WHERE tenant_id::text = $1 AND deleted_at IS NULL`,
        tenantId,
      );
      const aiAnomaliesOpen = await safeCount(
        tx,
        tables,
        'ai.agent_anomaly_flags',
        `SELECT COUNT(*) AS cnt FROM ai.agent_anomaly_flags
          WHERE tenant_id::text = $1
            AND UPPER(COALESCE(status, 'OPEN')) IN ('OPEN', 'NEW', 'ACTIVE')`,
        tenantId,
      );
      const activeUsers = await safeCount(
        tx,
        tables,
        'public.user_tenants',
        `SELECT COUNT(*) AS cnt FROM public.user_tenants
          WHERE tenant_id::text = $1 AND COALESCE(is_active, true) = true`,
        tenantId,
      );

      const utilizationPct =
        totalVehicles > 0
          ? `${Math.min(100, Math.round(((totalVehicles - readyVehicles) / totalVehicles) * 100))}%`
          : '0%';

      const metrics: Record<string, PlatformModuleMetric[]> = {
        agents: [
          { label: 'Active Copilots', value: '10 Modules' },
          { label: 'Open AI Flags', value: fmtInt(aiAnomaliesOpen) },
          { label: 'Tenant Scope', value: 'RLS Active' },
        ],
        'ai-platform': [
          { label: 'Open Anomalies', value: fmtInt(aiAnomaliesOpen) },
          { label: 'Active Users', value: fmtInt(activeUsers) },
          { label: 'Policy Guard', value: 'Tenant RLS' },
        ],
        drayage: [
          { label: 'Active Jobs', value: `${fmtInt(activeDrayageJobs)} Jobs` },
          { label: 'Containers', value: fmtInt(totalDrayageContainers) },
          { label: 'Corridor Radar', value: 'Live GPS' },
        ],
        'bus-ops': [
          { label: 'Active Routes', value: `${fmtInt(activeBusRoutes)} Routes` },
          { label: 'Enrolled Riders', value: fmtInt(enrolledBusRiders) },
          { label: 'Active Trips', value: fmtInt(activeTrips) },
        ],
        'school-bus': [
          { label: 'Active Students', value: fmtInt(schoolBusStudents) },
          { label: 'Active Routes', value: fmtInt(schoolBusRoutes) },
        ],
        logistics: [
          { label: 'Active Bookings', value: `${fmtInt(activeBookings)} Active` },
          { label: 'Drayage Jobs', value: fmtInt(activeDrayageJobs) },
        ],
        leasing: [
          { label: 'Active Leases', value: fmtInt(activeLeases) },
          { label: 'Renewals (30D)', value: fmtInt(leasesRenewing30d) },
        ],
        rental: [
          { label: 'Active Bookings', value: fmtInt(activeRacBookings) },
          { label: 'Live Agreements', value: fmtInt(activeRacAgreements) },
          { label: 'Fleet Utilization', value: utilizationPct },
          { label: 'Fleet Size', value: fmtInt(totalVehicles) },
        ],
        dispatch: [
          { label: 'Active Trips', value: `${fmtInt(activeTrips)} Trips` },
          { label: 'Active Bookings', value: fmtInt(activeBookings) },
        ],
        exchange: [
          { label: 'Open RFQs', value: `${fmtInt(openRfqs)} Open` },
          { label: 'Settlement', value: '3-Way Auto' },
        ],
        incidents: [
          { label: 'Open Incidents', value: fmtInt(openIncidents) },
          { label: 'Response Desk', value: '24/7 Active' },
        ],
        ambulance: [
          { label: 'Active Calls', value: fmtInt(activeAmbulanceCalls) },
          { label: 'Ready Units', value: fmtInt(readyAmbulances) },
        ],
        'service-tickets': [
          { label: 'Open Requests', value: `${fmtInt(openServiceTickets)} Open` },
          { label: 'Pending Triage', value: fmtInt(pendingTriageTickets) },
          { label: 'Customer Sites', value: fmtInt(activeSites) },
        ],
        'booking-portal': [
          { label: 'Active Requests', value: fmtInt(activeBookings) },
          { label: 'Portal Status', value: 'Online' },
        ],
        fleet: [
          { label: 'Total Fleet', value: fmtInt(totalVehicles) },
          { label: 'Ready for Dispatch', value: fmtInt(readyVehicles) },
        ],
        maintenance: [
          { label: 'Open Requests', value: fmtInt(openMaintenanceReqs) },
          { label: 'In Workshop', value: fmtInt(inWorkshopVehicles) },
        ],
        'driver-mgmt': [
          { label: 'Active Drivers', value: fmtInt(activeDrivers) },
          { label: 'Compliance', value: 'HOS Active' },
        ],
        assets: [
          { label: 'Tracked Assets', value: fmtInt(trackedAssets) },
          { label: 'Tracking', value: 'BLE Live' },
        ],
        'customer-mgmt': [
          { label: 'Active Customers', value: fmtInt(activeCustomers) },
          { label: 'Entities / Sites', value: fmtInt(activeSites) },
        ],
        finance: [
          { label: 'Total Invoices', value: fmtInt(financeInvoices) },
          { label: 'Open AR', value: fmtInt(unpaidFinanceInvoices) },
        ],
        admin: [
          { label: 'Active Users', value: fmtInt(activeUsers) },
          { label: 'Governance', value: 'RBAC + RLS' },
        ],
      };

      const pinnedSummaries: Record<string, string> = {
        dispatch: `${fmtInt(activeTrips)} Trips · ${fmtInt(readyVehicles)} Ready`,
        drayage: `${fmtInt(activeDrayageJobs)} Active · ${fmtInt(totalDrayageContainers)} Boxes`,
        agents: `${fmtInt(aiAnomaliesOpen)} Open Flags · RLS`,
        'service-tickets': `${fmtInt(openServiceTickets)} Open · ${fmtInt(pendingTriageTickets)} Triage`,
        fleet: `${fmtInt(totalVehicles)} Fleet · ${fmtInt(readyVehicles)} Ready`,
        finance: `${fmtInt(financeInvoices)} Invoices · ${fmtInt(unpaidFinanceInvoices)} Open`,
      };

      return { metrics, pinnedSummaries };
    });

    return NextResponse.json(
      {
        ok: true,
        tenantId,
        generatedAt: new Date().toISOString(),
        ...payload,
      },
      { headers: { 'Cache-Control': privateCacheControl(30, 60) } },
    );
  } catch (err) {
    console.error('[GET /api/platform/metrics]', err);
    return NextResponse.json({ error: 'Failed to load live platform metrics' }, { status: 500 });
  }
}
