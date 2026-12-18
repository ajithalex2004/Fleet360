/**
 * Tenant-scoped PostgreSQL aggregation engine for the FSM Executive Operations
 * Dashboard & Exportable Report Suite (PR 5).
 *
 * Zero-downtime design:
 *  - Every additive column on `service_tickets` is read via `to_jsonb(st)`.
 *  - Every PR 1–4 table is guarded by `to_regclass('public.<table>')`, so the
 *    dashboard and report exports work smoothly both before and after PR 1–4
 *    migrations are applied.
 *  - Always runs inside `withTenantRls(prisma, tenantId, ...)`.
 */

import type { TxClient } from '@/lib/rls';
import {
  buildExecutiveDashboardPayload,
  buildExecutiveReportSheets,
  resolveDateRange,
  type ExecChecklistRunInput,
  type ExecContractInput,
  type ExecCostLineInput,
  type ExecServiceReportInput,
  type ExecSlaEscalationInput,
  type ExecSlaPauseInput,
  type ExecTeamInput,
  type ExecTechnicianInput,
  type ExecTerritoryInput,
  type ExecTicketInput,
  type ExecTimeLogInput,
  type ExecVisitInput,
  type ExportTabularSheet,
  type FsmExecutiveDashboardPayload,
  type FsmExecutiveFilters,
  type FsmReportKey,
} from './executive-analytics';

async function checkTableExists(tx: TxClient, tableName: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ reg: string | null }>>(
    `SELECT to_regclass($1)::text AS reg`,
    `public.${tableName}`
  );
  return Boolean(rows[0]?.reg);
}

interface RawTicketRow {
  id: string;
  readable_id: string | null;
  title: string;
  ticket_type: string;
  priority: string;
  status: string;
  assigned_to: string | null;
  vehicle_id: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  custom_fields: unknown;
  history: unknown;
  customer_id: string | null;
  asset_id: string | null;
  entitlement_type: string | null;
  primary_technician_id: string | null;
  assigned_team_id: string | null;
  territory_id: string | null;
  contract_id: string | null;
  acknowledged_at: string | null;
  arrived_on_site_at: string | null;
  resolved_at: string | null;
  sla_paused_at: string | null;
  sla_pause_reason: string | null;
  sla_total_paused_mins: string | number | null;
  sla_response_due_at: string | null;
  sla_onsite_due_at: string | null;
  sla_resolution_due_at: string | null;
  first_time_fix: string | boolean | null;
}

const TICKET_SELECT_SQL = `
  st.id::text,
  st.readable_id,
  st.title,
  st.ticket_type,
  st.priority,
  st.status,
  st.assigned_to,
  st.vehicle_id,
  st.due_date::text,
  st.created_at::text,
  st.updated_at::text,
  st.custom_fields,
  st.history,
  to_jsonb(st) ->> 'customer_id'           AS customer_id,
  to_jsonb(st) ->> 'asset_id'              AS asset_id,
  to_jsonb(st) ->> 'entitlement_type'      AS entitlement_type,
  to_jsonb(st) ->> 'primary_technician_id' AS primary_technician_id,
  to_jsonb(st) ->> 'assigned_team_id'      AS assigned_team_id,
  to_jsonb(st) ->> 'territory_id'          AS territory_id,
  to_jsonb(st) ->> 'contract_id'           AS contract_id,
  to_jsonb(st) ->> 'acknowledged_at'       AS acknowledged_at,
  to_jsonb(st) ->> 'arrived_on_site_at'    AS arrived_on_site_at,
  to_jsonb(st) ->> 'resolved_at'           AS resolved_at,
  to_jsonb(st) ->> 'sla_paused_at'         AS sla_paused_at,
  to_jsonb(st) ->> 'sla_pause_reason'      AS sla_pause_reason,
  to_jsonb(st) ->> 'sla_total_paused_mins' AS sla_total_paused_mins,
  to_jsonb(st) ->> 'sla_response_due_at'   AS sla_response_due_at,
  to_jsonb(st) ->> 'sla_onsite_due_at'     AS sla_onsite_due_at,
  to_jsonb(st) ->> 'sla_resolution_due_at' AS sla_resolution_due_at,
  to_jsonb(st) ->> 'first_time_fix'        AS first_time_fix
`;

function mapRawTicket(r: RawTicketRow, customerNames: Map<string, string>): ExecTicketInput {
  const cf = r.custom_fields && typeof r.custom_fields === 'object' ? (r.custom_fields as Record<string, unknown>) : {};
  const department = typeof cf.assignedDepartment === 'string' && cf.assignedDepartment ? cf.assignedDepartment : 'OPERATIONS_TRIAGE';
  const source = typeof cf.source === 'string' && cf.source ? cf.source : 'WEB';

  // Extract CSAT rating from custom_fields.csatFeedback.rating or custom_fields.csat.rating
  let csatRating: number | null = null;
  const csatObj = (cf.csatFeedback ?? cf.csat) as Record<string, unknown> | undefined;
  if (csatObj && typeof csatObj === 'object' && csatObj.rating !== undefined) {
    const n = Number(csatObj.rating);
    if (Number.isFinite(n) && n >= 1 && n <= 5) csatRating = n;
  }

  // Scan history for escalation / reopen markers
  let wasEscalated = r.status === 'Escalated';
  let wasReopened = false;
  if (Array.isArray(r.history)) {
    let sawResolved = false;
    for (const entry of r.history) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const action = String(e.action ?? e.status ?? '').toLowerCase();
      if (action.includes('escalat')) wasEscalated = true;
      if (action.includes('resolv') || action.includes('complet')) {
        sawResolved = true;
      } else if (sawResolved && (action.includes('reopen') || action.includes('in progress'))) {
        wasReopened = true;
      }
    }
  }

  let ftf: boolean | null = null;
  if (r.first_time_fix === true || r.first_time_fix === 'true') ftf = true;
  else if (r.first_time_fix === false || r.first_time_fix === 'false') ftf = false;

  return {
    id: r.id,
    readableId: r.readable_id,
    title: r.title,
    ticketType: r.ticket_type,
    priority: r.priority || 'Medium',
    status: r.status,
    department,
    source,
    assignedTo: r.assigned_to,
    primaryTechnicianId: r.primary_technician_id,
    assignedTeamId: r.assigned_team_id,
    territoryId: r.territory_id,
    customerId: r.customer_id,
    customerName: r.customer_id ? (customerNames.get(r.customer_id) ?? null) : null,
    contractId: r.contract_id,
    entitlementType: r.entitlement_type,
    vehicleId: r.vehicle_id,
    assetId: r.asset_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    dueDate: r.due_date,
    acknowledgedAt: r.acknowledged_at,
    arrivedOnSiteAt: r.arrived_on_site_at,
    resolvedAt: r.resolved_at,
    slaPausedAt: r.sla_paused_at,
    slaPauseReason: r.sla_pause_reason,
    slaTotalPausedMins: Number(r.sla_total_paused_mins ?? 0) || 0,
    slaResponseDueAt: r.sla_response_due_at,
    slaOnsiteDueAt: r.sla_onsite_due_at,
    slaResolutionDueAt: r.sla_resolution_due_at,
    firstTimeFix: ftf,
    csatRating,
    wasEscalated,
    wasReopened,
  };
}

function matchesFilters(t: ExecTicketInput, filters: FsmExecutiveFilters): boolean {
  if (filters.territoryId && t.territoryId !== filters.territoryId) return false;
  if (filters.teamId && t.assignedTeamId !== filters.teamId) return false;
  if (filters.department && t.department !== filters.department) return false;
  if (filters.ticketType && t.ticketType !== filters.ticketType) return false;
  if (filters.priority && t.priority !== filters.priority) return false;
  if (filters.customerId && t.customerId !== filters.customerId) return false;
  if (filters.contractId && t.contractId !== filters.contractId) return false;
  if (filters.entitlementType) {
    const effEnt = t.entitlementType || (t.contractId ? 'CONTRACT_COVERED' : 'CHARGEABLE');
    if (effEnt !== filters.entitlementType) return false;
  }
  return true;
}

export interface LoadedExecutiveDataset {
  payload: FsmExecutiveDashboardPayload;
  tickets: ExecTicketInput[];
  costLines: ExecCostLineInput[];
  sheetsByReport: Record<FsmReportKey, ExportTabularSheet[]>;
}

export async function loadFsmExecutiveAnalytics(
  tx: TxClient,
  tenantId: string,
  rawParams: {
    preset?: string | null;
    from?: string | null;
    to?: string | null;
    territoryId?: string | null;
    teamId?: string | null;
    department?: string | null;
    ticketType?: string | null;
    priority?: string | null;
    customerId?: string | null;
    contractId?: string | null;
    entitlementType?: string | null;
  }
): Promise<LoadedExecutiveDataset> {
  const range = resolveDateRange(rawParams.preset, rawParams.from, rawParams.to);
  const filters: FsmExecutiveFilters = {
    from: range.from,
    to: range.to,
    preset: range.preset,
    territoryId: rawParams.territoryId || null,
    teamId: rawParams.teamId || null,
    department: rawParams.department || null,
    ticketType: rawParams.ticketType || null,
    priority: rawParams.priority || null,
    customerId: rawParams.customerId || null,
    contractId: rawParams.contractId || null,
    entitlementType: rawParams.entitlementType || null,
  };

  // Detect deployed capability tables in parallel
  const [
    hasTechnicians,
    hasTeams,
    hasTerritories,
    hasTechSkills,
    hasVisits,
    hasVisitCrew,
    hasTimeLogs,
    hasChecklists,
    hasFsr,
    hasContracts,
    hasContractUsage,
    hasSlaPauses,
    hasSlaEsc,
    hasCosts,
    hasCustomers,
  ] = await Promise.all([
    checkTableExists(tx, 'fsm_technicians'),
    checkTableExists(tx, 'fsm_teams'),
    checkTableExists(tx, 'fsm_territories'),
    checkTableExists(tx, 'fsm_technician_skills'),
    checkTableExists(tx, 'fsm_work_visits'),
    checkTableExists(tx, 'fsm_visit_crew'),
    checkTableExists(tx, 'fsm_visit_time_logs'),
    checkTableExists(tx, 'fsm_checklist_runs'),
    checkTableExists(tx, 'fsm_service_reports'),
    checkTableExists(tx, 'fsm_service_contracts'),
    checkTableExists(tx, 'fsm_contract_usage_ledger'),
    checkTableExists(tx, 'fsm_sla_pauses'),
    checkTableExists(tx, 'fsm_sla_escalation_logs'),
    checkTableExists(tx, 'service_case_costs'),
    checkTableExists(tx, 'customers'),
  ]);

  // Load customer names map
  const customerNames = new Map<string, string>();
  const customerOptions: Array<{ id: string; label: string }> = [];
  if (hasCustomers) {
    const custRows = await tx.$queryRawUnsafe<Array<{ id: string; name_en: string | null }>>(
      `SELECT id::text, name_en FROM customers WHERE tenant_id = $1 ORDER BY name_en ASC LIMIT 500`,
      tenantId
    );
    for (const c of custRows) {
      const label = c.name_en || c.id;
      customerNames.set(c.id, label);
      customerOptions.push({ id: c.id, label });
    }
  }

  // Load tickets: current period, previous period, and all currently open backlog tickets
  const fromTs = `${range.from}T00:00:00.000Z`;
  const toTs = `${range.to}T23:59:59.999Z`;
  const prevFromTs = `${range.prevFrom}T00:00:00.000Z`;
  const prevToTs = `${range.prevTo}T23:59:59.999Z`;

  const [rawCurr, rawPrev, rawOpen] = await Promise.all([
    tx.$queryRawUnsafe<RawTicketRow[]>(
      `SELECT ${TICKET_SELECT_SQL}
         FROM service_tickets st
        WHERE st.tenant_id = $1
          AND st.created_at >= $2::timestamptz
          AND st.created_at <= $3::timestamptz
        ORDER BY st.created_at DESC
        LIMIT 5000`,
      tenantId,
      fromTs,
      toTs
    ),
    tx.$queryRawUnsafe<RawTicketRow[]>(
      `SELECT ${TICKET_SELECT_SQL}
         FROM service_tickets st
        WHERE st.tenant_id = $1
          AND st.created_at >= $2::timestamptz
          AND st.created_at <= $3::timestamptz
        ORDER BY st.created_at DESC
        LIMIT 5000`,
      tenantId,
      prevFromTs,
      prevToTs
    ),
    tx.$queryRawUnsafe<RawTicketRow[]>(
      `SELECT ${TICKET_SELECT_SQL}
         FROM service_tickets st
        WHERE st.tenant_id = $1
          AND st.status NOT IN ('Resolved', 'Completed', 'Closed', 'Rejected', 'Cancelled')
        ORDER BY st.created_at ASC
        LIMIT 5000`,
      tenantId
    ),
  ]);

  const allCurrMapped = rawCurr.map((r) => mapRawTicket(r, customerNames));
  const allPrevMapped = rawPrev.map((r) => mapRawTicket(r, customerNames));
  const allOpenMapped = rawOpen.map((r) => mapRawTicket(r, customerNames));

  // Filter options derived from unfiltered tenant data
  const deptSet = new Set<string>();
  const typeSet = new Set<string>();
  for (const t of allCurrMapped) {
    deptSet.add(t.department);
    typeSet.add(t.ticketType);
  }
  for (const t of allOpenMapped) {
    deptSet.add(t.department);
    typeSet.add(t.ticketType);
  }

  // Apply dimension filters consistently to current, previous & open backlog
  const tickets = allCurrMapped.filter((t) => matchesFilters(t, filters));
  const previousTickets = allPrevMapped.filter((t) => matchesFilters(t, filters));
  const allOpenTickets = allOpenMapped.filter((t) => matchesFilters(t, filters));

  const ticketIds = tickets.map((t) => t.id);
  const prevTicketIds = previousTickets.map((t) => t.id);
  const ticketCodeLookup = new Map<string, string>();
  for (const t of tickets) {
    ticketCodeLookup.set(t.id, t.readableId || t.id.slice(0, 8));
  }

  // Load territories, teams, technicians, expiring certs
  let territories: ExecTerritoryInput[] = [];
  if (hasTerritories) {
    const rows = await tx.$queryRawUnsafe<Array<{ id: string; code: string; name: string; city: string | null }>>(
      `SELECT id::text, code, name, city
         FROM fsm_territories
        WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = TRUE
        ORDER BY name ASC`,
      tenantId
    );
    territories = rows;
  }

  let teams: ExecTeamInput[] = [];
  if (hasTeams) {
    const rows = await tx.$queryRawUnsafe<
      Array<{ id: string; code: string; name: string; department_key: string; territory_id: string | null }>
    >(
      `SELECT id::text, code, name, department_key, territory_id::text
         FROM fsm_teams
        WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = TRUE
        ORDER BY name ASC`,
      tenantId
    );
    teams = rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      departmentKey: r.department_key,
      territoryId: r.territory_id,
    }));
  }

  let technicians: ExecTechnicianInput[] = [];
  if (hasTechnicians) {
    const rows = await tx.$queryRawUnsafe<
      Array<{
        id: string;
        employee_code: string;
        full_name: string;
        email: string;
        primary_department: string;
        employment_type: string;
        availability_status: string;
        hourly_cost_rate: string | number;
        hourly_billable_rate: string | number;
        max_daily_jobs: number;
        is_active: boolean;
      }>
    >(
      `SELECT id::text, employee_code, full_name, email, primary_department,
              employment_type, availability_status, hourly_cost_rate,
              hourly_billable_rate, max_daily_jobs, is_active
         FROM fsm_technicians
        WHERE tenant_id = $1 AND deleted_at IS NULL
        ORDER BY full_name ASC`,
      tenantId
    );
    technicians = rows.map((r) => ({
      id: r.id,
      employeeCode: r.employee_code,
      fullName: r.full_name,
      email: r.email,
      primaryDepartment: r.primary_department,
      employmentType: r.employment_type,
      availabilityStatus: r.availability_status,
      hourlyCostRate: Number(r.hourly_cost_rate ?? 0),
      hourlyBillableRate: Number(r.hourly_billable_rate ?? 0),
      maxDailyJobs: Number(r.max_daily_jobs ?? 8),
      isActive: r.is_active,
      territoryIds: [],
      teamIds: [],
    }));
  }

  let expiringCertifications30d = 0;
  if (hasTechSkills) {
    const rows = await tx.$queryRawUnsafe<Array<{ cnt: string | number }>>(
      `SELECT COUNT(*)::int AS cnt
         FROM fsm_technician_skills
        WHERE tenant_id = $1
          AND is_certification = TRUE
          AND expires_at IS NOT NULL
          AND expires_at <= (CURRENT_DATE + INTERVAL '30 days')`,
      tenantId
    );
    expiringCertifications30d = Number(rows[0]?.cnt ?? 0);
  }

  // Load visits, crew, time logs, checklists, signed FSRs for filtered tickets
  let visits: ExecVisitInput[] = [];
  let timeLogs: ExecTimeLogInput[] = [];
  let checklistRuns: ExecChecklistRunInput[] = [];
  let serviceReports: ExecServiceReportInput[] = [];

  if (hasVisits && ticketIds.length > 0) {
    const visitRows = await tx.$queryRawUnsafe<
      Array<{
        id: string;
        ticket_id: string;
        visit_number: number;
        team_id: string | null;
        status: string;
        scheduled_start_at: string;
        scheduled_end_at: string;
        actual_travel_mins: number;
        actual_work_mins: number;
        completed_at: string | null;
      }>
    >(
      `SELECT id::text, ticket_id::text, visit_number, team_id::text, status,
              scheduled_start_at::text, scheduled_end_at::text,
              actual_travel_mins, actual_work_mins, completed_at::text
         FROM fsm_work_visits
        WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
      tenantId,
      ticketIds
    );

    const visitIds = visitRows.map((v) => v.id);
    const crewByVisit = new Map<string, { lead: string | null; members: string[] }>();
    if (hasVisitCrew && visitIds.length > 0) {
      const crewRows = await tx.$queryRawUnsafe<
        Array<{ visit_id: string; technician_id: string; role: string }>
      >(
        `SELECT visit_id::text, technician_id::text, role
           FROM fsm_visit_crew
          WHERE tenant_id = $1 AND visit_id = ANY($2::uuid[])`,
        tenantId,
        visitIds
      );
      for (const c of crewRows) {
        const cur = crewByVisit.get(c.visit_id) ?? { lead: null, members: [] };
        cur.members.push(c.technician_id);
        if (c.role === 'LEAD' || !cur.lead) cur.lead = c.technician_id;
        crewByVisit.set(c.visit_id, cur);
      }
    }

    visits = visitRows.map((v) => {
      const crew = crewByVisit.get(v.id);
      return {
        id: v.id,
        ticketId: v.ticket_id,
        visitNumber: Number(v.visit_number ?? 1),
        teamId: v.team_id,
        status: v.status,
        scheduledStartAt: v.scheduled_start_at,
        scheduledEndAt: v.scheduled_end_at,
        actualTravelMins: Number(v.actual_travel_mins ?? 0),
        actualWorkMins: Number(v.actual_work_mins ?? 0),
        completedAt: v.completed_at,
        leadTechnicianId: crew?.lead ?? null,
        crewTechnicianIds: crew?.members ?? [],
      };
    });

    if (hasTimeLogs && visitIds.length > 0) {
      const tlRows = await tx.$queryRawUnsafe<
        Array<{
          visit_id: string;
          technician_id: string;
          log_type: string;
          duration_mins: number | null;
          billable: boolean;
        }>
      >(
        `SELECT visit_id::text, technician_id::text, log_type,
                COALESCE(duration_mins, EXTRACT(EPOCH FROM (COALESCE(ended_at, NOW()) - started_at))::int / 60) AS duration_mins,
                billable
           FROM fsm_visit_time_logs
          WHERE tenant_id = $1 AND visit_id = ANY($2::uuid[])`,
        tenantId,
        visitIds
      );
      timeLogs = tlRows.map((l) => ({
        visitId: l.visit_id,
        technicianId: l.technician_id,
        logType: (['TRAVEL', 'WORK', 'BREAK', 'WAITING'].includes(l.log_type)
          ? l.log_type
          : 'WORK') as ExecTimeLogInput['logType'],
        durationMins: Math.max(0, Number(l.duration_mins ?? 0)),
        billable: Boolean(l.billable),
      }));
    }
  }

  if (hasChecklists && ticketIds.length > 0) {
    const chkRows = await tx.$queryRawUnsafe<Array<{ id: string; ticket_id: string; status: string }>>(
      `SELECT id::text, ticket_id::text, status
         FROM fsm_checklist_runs
        WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
      tenantId,
      ticketIds
    );
    checklistRuns = chkRows.map((c) => ({
      id: c.id,
      ticketId: c.ticket_id,
      status: (c.status === 'PASSED' || c.status === 'FAILED' ? c.status : 'IN_PROGRESS'),
    }));
  }

  if (hasFsr && ticketIds.length > 0) {
    const fsrRows = await tx.$queryRawUnsafe<Array<{ id: string; ticket_id: string; signed_at: string | null }>>(
      `SELECT id::text, ticket_id::text, signed_at::text
         FROM fsm_service_reports
        WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
      tenantId,
      ticketIds
    );
    serviceReports = fsrRows.map((f) => ({ id: f.id, ticketId: f.ticket_id, signedAt: f.signed_at }));
  }

  // Cost lines for current period & aggregate cost for previous period
  let costLines: ExecCostLineInput[] = [];
  let previousCostTotal = 0;
  const ticketCostLookup = new Map<string, number>();

  if (hasCosts) {
    if (ticketIds.length > 0) {
      const cRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          ticket_id: string;
          cost_type: string;
          payer_type: string;
          estimated_amount: string | number;
          approved_amount: string | number;
          actual_amount: string | number;
          currency: string;
          customer_recharge_status: string;
          vendor_name: string | null;
          invoice_reference: string | null;
          created_at: string;
        }>
      >(
        `SELECT id::text, ticket_id::text, cost_type, payer_type,
                estimated_amount, approved_amount, actual_amount, currency,
                customer_recharge_status, vendor_name, invoice_reference, created_at::text
           FROM service_case_costs
          WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])
          ORDER BY created_at DESC`,
        tenantId,
        ticketIds
      );
      costLines = cRows.map((c) => {
        const est = Number(c.estimated_amount ?? 0);
        const app = Number(c.approved_amount ?? 0);
        const act = Number(c.actual_amount ?? 0);
        const eff = act > 0 ? act : app > 0 ? app : est;
        ticketCostLookup.set(c.ticket_id, (ticketCostLookup.get(c.ticket_id) ?? 0) + eff);
        return {
          id: c.id,
          ticketId: c.ticket_id,
          costType: c.cost_type || 'OTHER',
          payerType: c.payer_type || 'TENANT',
          estimatedAmount: est,
          approvedAmount: app,
          actualAmount: act,
          currency: c.currency || 'AED',
          customerRechargeStatus: c.customer_recharge_status || 'NOT_APPLICABLE',
          vendorName: c.vendor_name,
          invoiceReference: c.invoice_reference,
          createdAt: c.created_at,
        };
      });
    }

    if (prevTicketIds.length > 0) {
      const prevCostRows = await tx.$queryRawUnsafe<Array<{ total: string | number }>>(
        `SELECT COALESCE(SUM(CASE WHEN actual_amount > 0 THEN actual_amount WHEN approved_amount > 0 THEN approved_amount ELSE estimated_amount END), 0) AS total
           FROM service_case_costs
          WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
        tenantId,
        prevTicketIds
      );
      previousCostTotal = Number(prevCostRows[0]?.total ?? 0);
    }
  }

  // Contracts & profitability rollups
  let contracts: ExecContractInput[] = [];
  const contractOptions: Array<{ id: string; label: string }> = [];
  if (hasContracts) {
    const cRows = await tx.$queryRawUnsafe<
      Array<{
        id: string;
        contract_number: string;
        customer_id: string;
        title: string;
        contract_type: string;
        status: string;
        start_date: string;
        end_date: string;
        contract_value: string | number;
        currency: string;
        included_pm_visits: number | null;
        included_reactive_visits: number | null;
        included_emergency_visits: number | null;
      }>
    >(
      `SELECT id::text, contract_number, customer_id, title, contract_type, status,
              start_date::text, end_date::text, contract_value, currency,
              included_pm_visits, included_reactive_visits, included_emergency_visits
         FROM fsm_service_contracts
        WHERE tenant_id = $1 AND deleted_at IS NULL
        ORDER BY end_date ASC`,
      tenantId
    );

    const usageMap = new Map<string, { pm: number; reactive: number; emergency: number; coveredAmt: number; tickets: number }>();
    if (hasContractUsage && cRows.length > 0) {
      const uRows = await tx.$queryRawUnsafe<
        Array<{
          contract_id: string;
          usage_category: string;
          visits: string | number;
          covered_amount: string | number;
          tickets: string | number;
        }>
      >(
        `SELECT contract_id::text, usage_category,
                COALESCE(SUM(visits_consumed), 0) AS visits,
                COALESCE(SUM(covered_amount), 0) AS covered_amount,
                COUNT(DISTINCT ticket_id)::int AS tickets
           FROM fsm_contract_usage_ledger
          WHERE tenant_id = $1
          GROUP BY contract_id, usage_category`,
        tenantId
      );
      for (const u of uRows) {
        const cur = usageMap.get(u.contract_id) ?? { pm: 0, reactive: 0, emergency: 0, coveredAmt: 0, tickets: 0 };
        const v = Number(u.visits ?? 0);
        if (u.usage_category === 'PM') cur.pm += v;
        else if (u.usage_category === 'EMERGENCY') cur.emergency += v;
        else cur.reactive += v;
        cur.coveredAmt += Number(u.covered_amount ?? 0);
        cur.tickets += Number(u.tickets ?? 0);
        usageMap.set(u.contract_id, cur);
      }
    }

    for (const r of cRows) {
      contractOptions.push({ id: r.id, label: `${r.contract_number} — ${r.title}` });
    }

    contracts = cRows
      .filter((r) => (!filters.customerId || r.customer_id === filters.customerId) && (!filters.contractId || r.id === filters.contractId))
      .map((r) => {
        const u = usageMap.get(r.id);
        // Also fold in actual ticket costs for tickets linked to this contract
        const linkedTickets = tickets.filter((t) => t.contractId === r.id);
        const linkedCost = linkedTickets.reduce((s, t) => s + (ticketCostLookup.get(t.id) ?? 0), 0);
        return {
          id: r.id,
          contractNumber: r.contract_number,
          customerId: r.customer_id,
          customerName: customerNames.get(r.customer_id) ?? null,
          title: r.title,
          contractType: r.contract_type,
          status: r.status,
          startDate: r.start_date.slice(0, 10),
          endDate: r.end_date.slice(0, 10),
          contractValue: Number(r.contract_value ?? 0),
          currency: r.currency || 'AED',
          includedPmVisits: r.included_pm_visits !== null ? Number(r.included_pm_visits) : null,
          includedReactiveVisits: r.included_reactive_visits !== null ? Number(r.included_reactive_visits) : null,
          includedEmergencyVisits: r.included_emergency_visits !== null ? Number(r.included_emergency_visits) : null,
          usedPmVisits: u?.pm ?? 0,
          usedReactiveVisits: u?.reactive ?? 0,
          usedEmergencyVisits: u?.emergency ?? 0,
          coveredAmountConsumed: Math.max(u?.coveredAmt ?? 0, linkedCost),
          ticketsCount: Math.max(u?.tickets ?? 0, linkedTickets.length),
        };
      });
  }

  // SLA pauses & escalation logs
  let slaPauses: ExecSlaPauseInput[] = [];
  if (hasSlaPauses && ticketIds.length > 0) {
    const pRows = await tx.$queryRawUnsafe<
      Array<{
        ticket_id: string;
        reason_code: string;
        paused_at: string;
        resumed_at: string | null;
        paused_minutes: number | null;
      }>
    >(
      `SELECT ticket_id::text, reason_code, paused_at::text, resumed_at::text, paused_minutes
         FROM fsm_sla_pauses
        WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
      tenantId,
      ticketIds
    );
    slaPauses = pRows.map((p) => ({
      ticketId: p.ticket_id,
      reasonCode: p.reason_code,
      pausedAt: p.paused_at,
      resumedAt: p.resumed_at,
      pausedMinutes: Number(p.paused_minutes ?? 0),
    }));
  }

  let slaEscalations: ExecSlaEscalationInput[] = [];
  if (hasSlaEsc && ticketIds.length > 0) {
    const eRows = await tx.$queryRawUnsafe<
      Array<{ ticket_id: string; milestone: string; tier: string; channel: string; sent_at: string }>
    >(
      `SELECT ticket_id::text, milestone, tier, channel, sent_at::text
         FROM fsm_sla_escalation_logs
        WHERE tenant_id = $1 AND ticket_id = ANY($2::uuid[])`,
      tenantId,
      ticketIds
    );
    slaEscalations = eRows.map((e) => ({
      ticketId: e.ticket_id,
      milestone: (['RESPONSE', 'ON_SITE', 'RESOLUTION'].includes(e.milestone)
        ? e.milestone
        : 'RESOLUTION') as ExecSlaEscalationInput['milestone'],
      tier: (['WARNING_80', 'TIER_2_ESCALATED', 'TIER_3_BREACHED'].includes(e.tier)
        ? e.tier
        : 'WARNING_80') as ExecSlaEscalationInput['tier'],
      channel: e.channel,
      sentAt: e.sent_at,
    }));
  }

  const payload = buildExecutiveDashboardPayload({
    filters,
    previousRange: { from: range.prevFrom, to: range.prevTo },
    tickets,
    previousTickets,
    allOpenTickets,
    technicians,
    visits,
    timeLogs,
    checklistRuns,
    serviceReports,
    costLines,
    previousCostTotal,
    contracts,
    slaPauses,
    slaEscalations,
    territories,
    teams,
    expiringCertifications30d,
    capabilities: {
      hasWorkforce: hasTechnicians && hasTeams && hasTerritories,
      hasDispatchVisits: hasVisits,
      hasContracts,
      hasDynamicSla: hasSlaPauses && hasSlaEsc,
      hasCosts,
    },
    filterOptions: {
      territories: territories.map((t) => ({ id: t.id, label: `${t.code} — ${t.name}` })),
      teams: teams.map((t) => ({ id: t.id, label: `${t.code} — ${t.name}` })),
      departments: Array.from(deptSet).sort(),
      ticketTypes: Array.from(typeSet).sort(),
      customers: customerOptions,
      contracts: contractOptions,
    },
  });

  const sheetsByReport = buildExecutiveReportSheets(
    payload,
    tickets,
    costLines,
    ticketCostLookup,
    ticketCodeLookup
  );

  return { payload, tickets, costLines, sheetsByReport };
}
