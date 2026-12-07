/**
 * Fleet360 FSM — Executive Operations Analytics & Report Engine (PR 5)
 *
 * Pure, browser-safe aggregation & export formatting engine powering:
 *  - /service-tickets/dashboard  (Unified FSM Executive Operations Dashboard)
 *  - /service-tickets/reports    (Exportable Operational & Executive Report Suite)
 *  - /api/service-tickets/analytics/executive
 *  - /api/service-tickets/reports/export
 */

export type FsmDatePreset = '7d' | '30d' | '90d' | '365d' | 'ytd' | 'custom';

export type FsmReportKey =
  | 'work_orders'
  | 'technician_scorecard'
  | 'sla_compliance'
  | 'amc_profitability'
  | 'territory_team'
  | 'cost_ledger'
  | 'executive_pack';

export interface FsmExecutiveFilters {
  from: string; // ISO date YYYY-MM-DD
  to: string;   // ISO date YYYY-MM-DD
  preset?: FsmDatePreset;
  territoryId?: string | null;
  teamId?: string | null;
  department?: string | null;
  ticketType?: string | null;
  priority?: string | null;
  customerId?: string | null;
  contractId?: string | null;
  entitlementType?: string | null;
}

// ── Normalized input shapes fed from SQL repository or tests ─────────────────

export interface ExecTicketInput {
  id: string;
  readableId: string | null;
  title: string;
  ticketType: string;
  priority: string;
  status: string;
  department: string;
  source: string;
  assignedTo: string | null;
  primaryTechnicianId: string | null;
  assignedTeamId: string | null;
  territoryId: string | null;
  customerId: string | null;
  customerName: string | null;
  contractId: string | null;
  entitlementType: string | null;
  vehicleId: string | null;
  assetId: string | null;
  createdAt: string;
  updatedAt: string;
  dueDate: string | null;
  acknowledgedAt: string | null;
  arrivedOnSiteAt: string | null;
  resolvedAt: string | null;
  slaPausedAt: string | null;
  slaPauseReason: string | null;
  slaTotalPausedMins: number;
  slaResponseDueAt: string | null;
  slaOnsiteDueAt: string | null;
  slaResolutionDueAt: string | null;
  firstTimeFix: boolean | null;
  csatRating: number | null;
  wasEscalated: boolean;
  wasReopened: boolean;
}

export interface ExecTechnicianInput {
  id: string;
  employeeCode: string;
  fullName: string;
  email: string;
  primaryDepartment: string;
  employmentType: string;
  availabilityStatus: string;
  hourlyCostRate: number;
  hourlyBillableRate: number;
  maxDailyJobs: number;
  isActive: boolean;
  territoryIds: string[];
  teamIds: string[];
}

export interface ExecVisitInput {
  id: string;
  ticketId: string;
  visitNumber: number;
  teamId: string | null;
  status: string;
  scheduledStartAt: string;
  scheduledEndAt: string;
  actualTravelMins: number;
  actualWorkMins: number;
  completedAt: string | null;
  leadTechnicianId: string | null;
  crewTechnicianIds: string[];
}

export interface ExecTimeLogInput {
  visitId: string;
  technicianId: string;
  logType: 'TRAVEL' | 'WORK' | 'BREAK' | 'WAITING';
  durationMins: number;
  billable: boolean;
}

export interface ExecChecklistRunInput {
  id: string;
  ticketId: string;
  status: 'IN_PROGRESS' | 'PASSED' | 'FAILED';
}

export interface ExecServiceReportInput {
  id: string;
  ticketId: string;
  signedAt: string | null;
}

export interface ExecCostLineInput {
  id: string;
  ticketId: string;
  costType: string;
  payerType: string;
  estimatedAmount: number;
  approvedAmount: number;
  actualAmount: number;
  currency: string;
  customerRechargeStatus: string;
  vendorName: string | null;
  invoiceReference: string | null;
  createdAt: string;
}

export interface ExecContractInput {
  id: string;
  contractNumber: string;
  customerId: string;
  customerName: string | null;
  title: string;
  contractType: string;
  status: string;
  startDate: string;
  endDate: string;
  contractValue: number;
  currency: string;
  includedPmVisits: number | null;
  includedReactiveVisits: number | null;
  includedEmergencyVisits: number | null;
  usedPmVisits: number;
  usedReactiveVisits: number;
  usedEmergencyVisits: number;
  coveredAmountConsumed: number;
  ticketsCount: number;
}

export interface ExecSlaPauseInput {
  ticketId: string;
  reasonCode: string;
  pausedAt: string;
  resumedAt: string | null;
  pausedMinutes: number;
}

export interface ExecSlaEscalationInput {
  ticketId: string;
  milestone: 'RESPONSE' | 'ON_SITE' | 'RESOLUTION';
  tier: 'WARNING_80' | 'TIER_2_ESCALATED' | 'TIER_3_BREACHED';
  channel: string;
  sentAt: string;
}

export interface ExecTerritoryInput {
  id: string;
  code: string;
  name: string;
  city: string | null;
}

export interface ExecTeamInput {
  id: string;
  code: string;
  name: string;
  departmentKey: string;
  territoryId: string | null;
}

// ── Output dashboard & report structures ─────────────────────────────────────

export interface ExecutiveKpiSummary {
  totalTickets: number;
  openTickets: number;
  resolvedTickets: number;
  escalatedTickets: number;
  pausedTickets: number;
  ftfrPct: number;                  // First-Time Fix Rate %
  ftfrEligibleCount: number;
  slaCompliancePct: number;         // Overall on-time resolution %
  responseSlaPct: number;
  onsiteSlaPct: number;
  resolutionSlaPct: number;
  avgMttaHours: number;             // Mean Time to Acknowledge (net working hrs)
  avgMttaSiteHours: number;         // Mean Time to Arrive On-Site
  avgMttrHours: number;             // Mean Time to Resolve (excluding pauses)
  technicianUtilizationPct: number; // Wrench time / (Wrench + Travel) or vs capacity
  wrenchHours: number;
  travelHours: number;
  avgCsat: number | null;
  npsScore: number | null;
  csatResponses: number;
  totalActualCost: number;
  totalEstimatedCost: number;
  customerChargeableCost: number;
  customerRechargePending: number;
  amcCoveredCost: number;
  warrantyCost: number;
  activeContractCount: number;
  activeContractValue: number;
  contractGrossMarginPct: number | null;
  expiringContracts60d: number;
  checklistPassRatePct: number | null;
  signedFsrRatePct: number | null;
  expiringCertifications30d: number;
  activeFieldVisits: number;
  escalationsLast24h: number;
  currency: string;
}

export interface ExecutivePeriodDeltas {
  totalTicketsPct: number | null;
  resolvedTicketsPct: number | null;
  ftfrPts: number | null;           // percentage point delta
  slaCompliancePts: number | null;  // percentage point delta
  avgMttrHoursDelta: number | null; // negative = faster (improvement)
  totalActualCostPct: number | null;
}

export interface TrendBucket {
  bucketKey: string; // YYYY-MM-DD
  label: string;
  created: number;
  resolved: number;
  breached: number;
  escalated: number;
}

export interface BacklogAgingBucket {
  key: 'UNDER_24H' | 'D1_TO_3' | 'D3_TO_7' | 'D7_TO_14' | 'OVER_14D';
  label: string;
  count: number;
  criticalOrHigh: number;
  paused: number;
}

export interface DistributionSlice {
  key: string;
  label: string;
  count: number;
  pct: number;
  cost?: number;
}

export interface TechnicianScorecardRow {
  technicianId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  employmentType: string;
  availabilityStatus: string;
  assignedTickets: number;
  resolvedTickets: number;
  completedVisits: number;
  ftfrPct: number;
  slaCompliancePct: number;
  avgMttrHours: number;
  wrenchHours: number;
  travelHours: number;
  utilizationPct: number;
  billableRatioPct: number;
  avgCsat: number | null;
  laborCostEstimate: number;
}

export interface TerritoryTeamRow {
  entityType: 'TERRITORY' | 'TEAM';
  id: string;
  code: string;
  name: string;
  subLabel: string;
  totalTickets: number;
  openTickets: number;
  resolvedTickets: number;
  backlogOver72h: number;
  slaCompliancePct: number;
  ftfrPct: number;
  avgMttrHours: number;
  totalCost: number;
}

export interface ServiceTypeBreakdownRow {
  ticketType: string;
  totalTickets: number;
  openTickets: number;
  resolvedTickets: number;
  slaCompliancePct: number;
  ftfrPct: number;
  avgMttrHours: number;
  totalCost: number;
  avgCostPerTicket: number;
}

export interface ContractProfitabilityRow {
  contractId: string;
  contractNumber: string;
  title: string;
  customerName: string;
  contractType: string;
  status: string;
  startDate: string;
  endDate: string;
  daysToExpiry: number;
  contractValue: number;
  currency: string;
  ticketsCovered: number;
  visitsUsed: number;
  visitsIncluded: number | null;
  quotaBurnPct: number | null;
  actualCost: number;
  grossMargin: number;
  grossMarginPct: number | null;
  health: 'HEALTHY' | 'WATCH' | 'AT_RISK' | 'EXPIRED';
}

export interface RepeatAssetRow {
  assetKey: string;
  assetKind: 'VEHICLE' | 'EQUIPMENT';
  ticketCount: number;
  openCount: number;
  visitCount: number;
  totalCost: number;
  lastTicketAt: string;
  topTicketType: string;
}

export interface SlaBreakdownSummary {
  response: { evaluated: number; met: number; breached: number; pct: number };
  onsite: { evaluated: number; met: number; breached: number; pct: number };
  resolution: { evaluated: number; met: number; breached: number; pct: number };
  totalPausedMinutes: number;
  activePauseCount: number;
  pauseByReason: Array<{ reasonCode: string; count: number; totalMinutes: number }>;
  escalationsByTier: Array<{ tier: string; count: number }>;
  escalationsByMilestone: Array<{ milestone: string; count: number }>;
}

export interface FsmExecutiveDashboardPayload {
  generatedAt: string;
  filters: FsmExecutiveFilters;
  previousRange: { from: string; to: string };
  kpis: ExecutiveKpiSummary;
  previousKpis: Pick<
    ExecutiveKpiSummary,
    'totalTickets' | 'resolvedTickets' | 'ftfrPct' | 'slaCompliancePct' | 'avgMttrHours' | 'totalActualCost'
  >;
  deltas: ExecutivePeriodDeltas;
  dailyTrend: TrendBucket[];
  backlogAging: BacklogAgingBucket[];
  statusFunnel: DistributionSlice[];
  priorityDistribution: DistributionSlice[];
  channelMix: DistributionSlice[];
  entitlementMix: DistributionSlice[];
  technicianScorecards: TechnicianScorecardRow[];
  territoryBreakdown: TerritoryTeamRow[];
  teamBreakdown: TerritoryTeamRow[];
  serviceTypeBreakdown: ServiceTypeBreakdownRow[];
  contractProfitability: ContractProfitabilityRow[];
  slaBreakdown: SlaBreakdownSummary;
  repeatAssets: RepeatAssetRow[];
  capabilities: {
    hasWorkforce: boolean;
    hasDispatchVisits: boolean;
    hasContracts: boolean;
    hasDynamicSla: boolean;
    hasCosts: boolean;
  };
  filterOptions: {
    territories: Array<{ id: string; label: string }>;
    teams: Array<{ id: string; label: string }>;
    departments: string[];
    ticketTypes: string[];
    customers: Array<{ id: string; label: string }>;
    contracts: Array<{ id: string; label: string }>;
  };
}

// ── Constants & Helpers ──────────────────────────────────────────────────────

const RESOLVED_STATUSES = new Set(['Resolved', 'Completed', 'Closed']);
const TERMINAL_STATUSES = new Set(['Resolved', 'Completed', 'Closed', 'Rejected', 'Cancelled']);

const PRIORITY_FALLBACK_SLA_HOURS: Record<string, { response: number; onsite: number; resolution: number }> = {
  Critical: { response: 0.5, onsite: 2, resolution: 4 },
  High: { response: 1, onsite: 4, resolution: 8 },
  Medium: { response: 4, onsite: 12, resolution: 24 },
  Low: { response: 8, onsite: 24, resolution: 72 },
};

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isResolvedStatus(status: string): boolean {
  return RESOLVED_STATUSES.has(status);
}

export function isOpenStatus(status: string): boolean {
  return !TERMINAL_STATUSES.has(status);
}

export function resolveDateRange(
  presetInput?: string | null,
  fromInput?: string | null,
  toInput?: string | null,
  now: Date = new Date()
): { from: string; to: string; preset: FsmDatePreset; prevFrom: string; prevTo: string } {
  const isoDay = (d: Date) => d.toISOString().slice(0, 10);
  const validIso = (s?: string | null): string | null =>
    s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;

  const preset = (
    ['7d', '30d', '90d', '365d', 'ytd', 'custom'].includes(presetInput || '')
      ? presetInput
      : fromInput && toInput
        ? 'custom'
        : '30d'
  ) as FsmDatePreset;

  const end = validIso(toInput) ? new Date(`${toInput}T23:59:59.999Z`) : new Date(now);
  let start: Date;

  if (preset === 'custom' && validIso(fromInput)) {
    start = new Date(`${fromInput}T00:00:00.000Z`);
  } else if (preset === 'ytd') {
    start = new Date(Date.UTC(end.getUTCFullYear(), 0, 1));
  } else {
    const days = preset === '7d' ? 7 : preset === '90d' ? 90 : preset === '365d' ? 365 : 30;
    start = new Date(end.getTime() - (days - 1) * 86_400_000);
  }

  if (start.getTime() > end.getTime()) {
    const tmp = start;
    start = end;
    end.setTime(tmp.getTime());
  }

  const startMidnight = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const endMidnight = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const spanDays = Math.max(1, Math.round((endMidnight - startMidnight) / 86_400_000) + 1);
  const prevEnd = new Date(startMidnight - 86_400_000);
  const prevStart = new Date(prevEnd.getTime() - (spanDays - 1) * 86_400_000);

  return {
    from: isoDay(start),
    to: isoDay(end),
    preset,
    prevFrom: isoDay(prevStart),
    prevTo: isoDay(prevEnd),
  };
}

function safeHoursDiff(startIso: string | null, endIso: string | null, subtractMins = 0): number | null {
  if (!startIso || !endIso) return null;
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return null;
  const netMins = Math.max(0, (e - s) / 60_000 - Math.max(0, subtractMins));
  return netMins / 60;
}

function evaluateTicketMilestones(t: ExecTicketInput, nowMs: number) {
  const fallback = PRIORITY_FALLBACK_SLA_HOURS[t.priority] ?? PRIORITY_FALLBACK_SLA_HOURS.Medium;
  const createdMs = new Date(t.createdAt).getTime();
  const pauseMs = Math.max(0, t.slaTotalPausedMins) * 60_000;

  // Response milestone
  const responseDueMs = t.slaResponseDueAt
    ? new Date(t.slaResponseDueAt).getTime()
    : createdMs + fallback.response * 3_600_000 + pauseMs;
  const ackMs = t.acknowledgedAt
    ? new Date(t.acknowledgedAt).getTime()
    : t.status !== 'Pending' && t.status !== 'Awaiting Approval'
      ? new Date(t.updatedAt).getTime()
      : null;
  const responseEvaluated = ackMs !== null || nowMs > responseDueMs;
  const responseBreached = ackMs !== null ? ackMs > responseDueMs : nowMs > responseDueMs && !t.slaPausedAt;

  // On-site milestone
  const onsiteDueMs = t.slaOnsiteDueAt
    ? new Date(t.slaOnsiteDueAt).getTime()
    : createdMs + fallback.onsite * 3_600_000 + pauseMs;
  const arrivedMs = t.arrivedOnSiteAt ? new Date(t.arrivedOnSiteAt).getTime() : null;
  const resolvedMs = t.resolvedAt
    ? new Date(t.resolvedAt).getTime()
    : isResolvedStatus(t.status)
      ? new Date(t.updatedAt).getTime()
      : null;
  const effectiveOnsiteMs = arrivedMs ?? resolvedMs;
  const onsiteEvaluated = effectiveOnsiteMs !== null || nowMs > onsiteDueMs;
  const onsiteBreached =
    effectiveOnsiteMs !== null
      ? effectiveOnsiteMs > onsiteDueMs
      : nowMs > onsiteDueMs && !t.slaPausedAt;

  // Resolution milestone
  const resolutionDueMs = t.slaResolutionDueAt
    ? new Date(t.slaResolutionDueAt).getTime()
    : t.dueDate
      ? new Date(t.dueDate).getTime() + pauseMs
      : createdMs + fallback.resolution * 3_600_000 + pauseMs;
  const resolutionEvaluated = resolvedMs !== null || nowMs > resolutionDueMs;
  const resolutionBreached =
    resolvedMs !== null
      ? resolvedMs > resolutionDueMs
      : nowMs > resolutionDueMs && !t.slaPausedAt;

  return {
    responseEvaluated,
    responseBreached,
    onsiteEvaluated,
    onsiteBreached,
    resolutionEvaluated,
    resolutionBreached,
    mttaHours: safeHoursDiff(t.createdAt, t.acknowledgedAt),
    mttaSiteHours: safeHoursDiff(t.createdAt, t.arrivedOnSiteAt, t.slaTotalPausedMins),
    mttrHours: resolvedMs !== null
      ? safeHoursDiff(t.createdAt, new Date(resolvedMs).toISOString(), t.slaTotalPausedMins)
      : null,
  };
}

export function computePctDelta(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return round1(((current - previous) / previous) * 100);
}

export function classifyContractHealth(
  status: string,
  daysToExpiry: number,
  grossMarginPct: number | null,
  quotaBurnPct: number | null
): 'HEALTHY' | 'WATCH' | 'AT_RISK' | 'EXPIRED' {
  if (status === 'EXPIRED' || status === 'CANCELLED' || daysToExpiry < 0) return 'EXPIRED';
  if (
    (grossMarginPct !== null && grossMarginPct < 15) ||
    (quotaBurnPct !== null && quotaBurnPct >= 95) ||
    daysToExpiry <= 15
  ) {
    return 'AT_RISK';
  }
  if (
    (grossMarginPct !== null && grossMarginPct < 35) ||
    (quotaBurnPct !== null && quotaBurnPct >= 75) ||
    daysToExpiry <= 60
  ) {
    return 'WATCH';
  }
  return 'HEALTHY';
}

// ── Core Aggregation Function ────────────────────────────────────────────────

export interface BuildExecutiveDashboardInput {
  filters: FsmExecutiveFilters;
  previousRange: { from: string; to: string };
  tickets: ExecTicketInput[];
  previousTickets: ExecTicketInput[];
  allOpenTickets: ExecTicketInput[];
  technicians: ExecTechnicianInput[];
  visits: ExecVisitInput[];
  timeLogs: ExecTimeLogInput[];
  checklistRuns: ExecChecklistRunInput[];
  serviceReports: ExecServiceReportInput[];
  costLines: ExecCostLineInput[];
  previousCostTotal: number;
  contracts: ExecContractInput[];
  slaPauses: ExecSlaPauseInput[];
  slaEscalations: ExecSlaEscalationInput[];
  territories: ExecTerritoryInput[];
  teams: ExecTeamInput[];
  expiringCertifications30d: number;
  capabilities: FsmExecutiveDashboardPayload['capabilities'];
  filterOptions: FsmExecutiveDashboardPayload['filterOptions'];
  now?: Date;
}

export function buildExecutiveDashboardPayload(
  input: BuildExecutiveDashboardInput
): FsmExecutiveDashboardPayload {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const {
    tickets,
    previousTickets,
    allOpenTickets,
    technicians,
    visits,
    timeLogs,
    checklistRuns,
    serviceReports,
    costLines,
    contracts,
    slaPauses,
    slaEscalations,
    territories,
    teams,
  } = input;

  // Map visits & costs per ticket for O(1) lookup
  const visitsByTicket = new Map<string, ExecVisitInput[]>();
  for (const v of visits) {
    const arr = visitsByTicket.get(v.ticketId) ?? [];
    arr.push(v);
    visitsByTicket.set(v.ticketId, arr);
  }

  const costByTicket = new Map<string, number>();
  let totalActualCost = 0;
  let totalEstimatedCost = 0;
  let customerChargeableCost = 0;
  let customerRechargePending = 0;
  let amcCoveredCost = 0;
  let warrantyCost = 0;
  let primaryCurrency = 'AED';

  for (const c of costLines) {
    const eff = c.actualAmount > 0 ? c.actualAmount : c.approvedAmount > 0 ? c.approvedAmount : c.estimatedAmount;
    costByTicket.set(c.ticketId, (costByTicket.get(c.ticketId) ?? 0) + eff);
    totalActualCost += eff;
    totalEstimatedCost += c.estimatedAmount;
    if (c.currency) primaryCurrency = c.currency;
    if (c.payerType === 'CUSTOMER') {
      customerChargeableCost += eff;
      if (c.customerRechargeStatus === 'PENDING') customerRechargePending += eff;
    } else if (c.payerType === 'WARRANTY') {
      warrantyCost += eff;
    } else if (c.payerType === 'TENANT') {
      amcCoveredCost += eff;
    }
  }

  // Evaluate all tickets in period
  let openTickets = 0;
  let resolvedTickets = 0;
  let escalatedTickets = 0;
  let pausedTickets = 0;
  let ftfrCount = 0;
  let ftfrEligibleCount = 0;

  let respEval = 0, respMet = 0;
  let onsiteEval = 0, onsiteMet = 0;
  let resEval = 0, resMet = 0;

  const mttaVals: number[] = [];
  const mttaSiteVals: number[] = [];
  const mttrVals: number[] = [];

  let csatSum = 0;
  let csatCount = 0;
  let npsPromoters = 0;
  let npsDetractors = 0;

  const statusCounts = new Map<string, number>();
  const priorityCounts = new Map<string, number>();
  const channelCounts = new Map<string, number>();
  const entitlementCounts = new Map<string, { count: number; cost: number }>();

  // Helper to determine FTFR for a resolved ticket
  const isFirstTimeFix = (t: ExecTicketInput): boolean => {
    if (typeof t.firstTimeFix === 'boolean') return t.firstTimeFix;
    if (t.wasReopened) return false;
    const tVisits = visitsByTicket.get(t.id) ?? [];
    const completedVisits = tVisits.filter((v) => v.status === 'COMPLETED').length;
    if (tVisits.length > 0) return completedVisits <= 1 && tVisits.length <= 1;
    return !t.wasEscalated;
  };

  const ticketMilestoneCache = new Map<string, ReturnType<typeof evaluateTicketMilestones>>();

  for (const t of tickets) {
    const m = evaluateTicketMilestones(t, nowMs);
    ticketMilestoneCache.set(t.id, m);

    if (isOpenStatus(t.status)) openTickets++;
    if (isResolvedStatus(t.status)) {
      resolvedTickets++;
      ftfrEligibleCount++;
      if (isFirstTimeFix(t)) ftfrCount++;
    }
    if (t.status === 'Escalated' || t.wasEscalated) escalatedTickets++;
    if (t.slaPausedAt) pausedTickets++;

    if (m.responseEvaluated) {
      respEval++;
      if (!m.responseBreached) respMet++;
    }
    if (m.onsiteEvaluated) {
      onsiteEval++;
      if (!m.onsiteBreached) onsiteMet++;
    }
    if (m.resolutionEvaluated) {
      resEval++;
      if (!m.resolutionBreached) resMet++;
    }

    if (m.mttaHours !== null) mttaVals.push(m.mttaHours);
    if (m.mttaSiteHours !== null) mttaSiteVals.push(m.mttaSiteHours);
    if (m.mttrHours !== null) mttrVals.push(m.mttrHours);

    if (typeof t.csatRating === 'number' && t.csatRating >= 1 && t.csatRating <= 5) {
      csatSum += t.csatRating;
      csatCount++;
      if (t.csatRating === 5) npsPromoters++;
      else if (t.csatRating <= 3) npsDetractors++;
    }

    statusCounts.set(t.status, (statusCounts.get(t.status) ?? 0) + 1);
    priorityCounts.set(t.priority || 'Medium', (priorityCounts.get(t.priority || 'Medium') ?? 0) + 1);
    const ch = t.source || 'WEB';
    channelCounts.set(ch, (channelCounts.get(ch) ?? 0) + 1);

    const entKey = t.entitlementType || (t.contractId ? 'CONTRACT_COVERED' : 'CHARGEABLE');
    const entEntry = entitlementCounts.get(entKey) ?? { count: 0, cost: 0 };
    entEntry.count++;
    entEntry.cost += costByTicket.get(t.id) ?? 0;
    entitlementCounts.set(entKey, entEntry);
  }

  // Previous period summary for delta badges
  let prevResolved = 0;
  let prevFtfr = 0;
  let prevResEval = 0;
  let prevResMet = 0;
  const prevMttrVals: number[] = [];
  const prevRefMs = new Date(`${input.previousRange.to}T23:59:59.999Z`).getTime();
  for (const pt of previousTickets) {
    const pm = evaluateTicketMilestones(pt, prevRefMs);
    if (isResolvedStatus(pt.status)) {
      prevResolved++;
      if (pt.firstTimeFix === true || (pt.firstTimeFix === null && !pt.wasReopened && !pt.wasEscalated)) {
        prevFtfr++;
      }
    }
    if (pm.resolutionEvaluated) {
      prevResEval++;
      if (!pm.resolutionBreached) prevResMet++;
    }
    if (pm.mttrHours !== null) prevMttrVals.push(pm.mttrHours);
  }

  const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const pct = (num: number, den: number) => (den > 0 ? round1((num / den) * 100) : 100);

  // Technician utilization (from time logs or fallback to visit actual mins)
  let totalWrenchMins = 0;
  let totalTravelMins = 0;
  if (timeLogs.length > 0) {
    for (const tl of timeLogs) {
      if (tl.logType === 'WORK') totalWrenchMins += Math.max(0, tl.durationMins);
      else if (tl.logType === 'TRAVEL') totalTravelMins += Math.max(0, tl.durationMins);
    }
  } else {
    for (const v of visits) {
      totalWrenchMins += Math.max(0, v.actualWorkMins);
      totalTravelMins += Math.max(0, v.actualTravelMins);
    }
  }
  const activeFieldMins = totalWrenchMins + totalTravelMins;
  const technicianUtilizationPct = activeFieldMins > 0 ? round1((totalWrenchMins / activeFieldMins) * 100) : 0;

  // Field compliance (checklists & signed FSRs)
  const completedChecklists = checklistRuns.filter((c) => c.status === 'PASSED' || c.status === 'FAILED');
  const passedChecklists = completedChecklists.filter((c) => c.status === 'PASSED').length;
  const checklistPassRatePct =
    completedChecklists.length > 0 ? round1((passedChecklists / completedChecklists.length) * 100) : null;

  const signedFsrTickets = new Set(serviceReports.filter((r) => r.signedAt).map((r) => r.ticketId));
  const signedFsrRatePct =
    resolvedTickets > 0 && serviceReports.length > 0
      ? round1((Math.min(signedFsrTickets.size, resolvedTickets) / resolvedTickets) * 100)
      : null;

  // Active field visits & 24h escalations
  const activeFieldVisits = visits.filter((v) =>
    ['DISPATCHED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'].includes(v.status)
  ).length;
  const cutoff24h = nowMs - 86_400_000;
  const escalationsLast24h = slaEscalations.filter((e) => new Date(e.sentAt).getTime() >= cutoff24h).length;

  // Contract profitability
  const contractProfitability: ContractProfitabilityRow[] = contracts.map((c) => {
    const endMs = new Date(`${c.endDate}T23:59:59.999Z`).getTime();
    const daysToExpiry = Math.ceil((endMs - nowMs) / 86_400_000);
    const visitsUsed = c.usedPmVisits + c.usedReactiveVisits + c.usedEmergencyVisits;
    const hasQuota =
      c.includedPmVisits !== null || c.includedReactiveVisits !== null || c.includedEmergencyVisits !== null;
    const visitsIncluded = hasQuota
      ? (c.includedPmVisits ?? 0) + (c.includedReactiveVisits ?? 0) + (c.includedEmergencyVisits ?? 0)
      : null;
    const quotaBurnPct =
      visitsIncluded !== null && visitsIncluded > 0 ? round1((visitsUsed / visitsIncluded) * 100) : null;
    const actualCost = round2(c.coveredAmountConsumed);
    const grossMargin = round2(c.contractValue - actualCost);
    const grossMarginPct = c.contractValue > 0 ? round1((grossMargin / c.contractValue) * 100) : null;
    return {
      contractId: c.id,
      contractNumber: c.contractNumber,
      title: c.title,
      customerName: c.customerName || c.customerId,
      contractType: c.contractType,
      status: c.status,
      startDate: c.startDate,
      endDate: c.endDate,
      daysToExpiry,
      contractValue: round2(c.contractValue),
      currency: c.currency || primaryCurrency,
      ticketsCovered: c.ticketsCount,
      visitsUsed,
      visitsIncluded,
      quotaBurnPct,
      actualCost,
      grossMargin,
      grossMarginPct,
      health: classifyContractHealth(c.status, daysToExpiry, grossMarginPct, quotaBurnPct),
    };
  }).sort((a, b) => {
    const rank = { AT_RISK: 0, WATCH: 1, EXPIRED: 2, HEALTHY: 3 };
    return rank[a.health] - rank[b.health] || b.contractValue - a.contractValue;
  });

  const activeContracts = contractProfitability.filter((c) => c.status === 'ACTIVE');
  const activeContractValue = round2(activeContracts.reduce((s, c) => s + c.contractValue, 0));
  const activeContractCost = round2(activeContracts.reduce((s, c) => s + c.actualCost, 0));
  const contractGrossMarginPct =
    activeContractValue > 0 ? round1(((activeContractValue - activeContractCost) / activeContractValue) * 100) : null;
  const expiringContracts60d = activeContracts.filter((c) => c.daysToExpiry >= 0 && c.daysToExpiry <= 60).length;

  const ftfrPct = ftfrEligibleCount > 0 ? round1((ftfrCount / ftfrEligibleCount) * 100) : 0;
  const slaCompliancePct = resEval > 0 ? round1((resMet / resEval) * 100) : 100;
  const avgMttrHours = round1(avg(mttrVals));

  const prevFtfrPct = prevResolved > 0 ? round1((prevFtfr / prevResolved) * 100) : 0;
  const prevSlaPct = prevResEval > 0 ? round1((prevResMet / prevResEval) * 100) : 100;
  const prevAvgMttr = round1(avg(prevMttrVals));

  const kpis: ExecutiveKpiSummary = {
    totalTickets: tickets.length,
    openTickets,
    resolvedTickets,
    escalatedTickets,
    pausedTickets,
    ftfrPct,
    ftfrEligibleCount,
    slaCompliancePct,
    responseSlaPct: pct(respMet, respEval),
    onsiteSlaPct: pct(onsiteMet, onsiteEval),
    resolutionSlaPct: slaCompliancePct,
    avgMttaHours: round1(avg(mttaVals)),
    avgMttaSiteHours: round1(avg(mttaSiteVals)),
    avgMttrHours,
    technicianUtilizationPct,
    wrenchHours: round1(totalWrenchMins / 60),
    travelHours: round1(totalTravelMins / 60),
    avgCsat: csatCount > 0 ? round2(csatSum / csatCount) : null,
    npsScore: csatCount > 0 ? Math.round(((npsPromoters - npsDetractors) / csatCount) * 100) : null,
    csatResponses: csatCount,
    totalActualCost: round2(totalActualCost),
    totalEstimatedCost: round2(totalEstimatedCost),
    customerChargeableCost: round2(customerChargeableCost),
    customerRechargePending: round2(customerRechargePending),
    amcCoveredCost: round2(amcCoveredCost),
    warrantyCost: round2(warrantyCost),
    activeContractCount: activeContracts.length,
    activeContractValue,
    contractGrossMarginPct,
    expiringContracts60d,
    checklistPassRatePct,
    signedFsrRatePct,
    expiringCertifications30d: input.expiringCertifications30d,
    activeFieldVisits,
    escalationsLast24h,
    currency: primaryCurrency,
  };

  const previousKpis = {
    totalTickets: previousTickets.length,
    resolvedTickets: prevResolved,
    ftfrPct: prevFtfrPct,
    slaCompliancePct: prevSlaPct,
    avgMttrHours: prevAvgMttr,
    totalActualCost: round2(input.previousCostTotal),
  };

  const deltas: ExecutivePeriodDeltas = {
    totalTicketsPct: computePctDelta(kpis.totalTickets, previousKpis.totalTickets),
    resolvedTicketsPct: computePctDelta(kpis.resolvedTickets, previousKpis.resolvedTickets),
    ftfrPts: prevResolved > 0 && ftfrEligibleCount > 0 ? round1(kpis.ftfrPct - prevFtfrPct) : null,
    slaCompliancePts: prevResEval > 0 && resEval > 0 ? round1(kpis.slaCompliancePct - prevSlaPct) : null,
    avgMttrHoursDelta: prevMttrVals.length > 0 && mttrVals.length > 0 ? round1(avgMttrHours - prevAvgMttr) : null,
    totalActualCostPct: computePctDelta(kpis.totalActualCost, previousKpis.totalActualCost),
  };

  // ── Time-series trend buckets (day if <= 45d else week) ────────────────────
  const fromDate = new Date(`${input.filters.from}T00:00:00.000Z`);
  const toDate = new Date(`${input.filters.to}T23:59:59.999Z`);
  const spanDays = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000) + 1);
  const useWeekly = spanDays > 45;

  const bucketKeyFor = (iso: string): string => {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return input.filters.from;
    if (!useWeekly) return d.toISOString().slice(0, 10);
    // Align to Monday UTC
    const day = d.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diff));
    return mon.toISOString().slice(0, 10);
  };

  const trendMap = new Map<string, TrendBucket>();
  // Pre-seed buckets across the selected date range so empty days/weeks show cleanly
  const cursor = new Date(fromDate);
  while (cursor.getTime() <= toDate.getTime()) {
    const k = bucketKeyFor(cursor.toISOString());
    if (!trendMap.has(k)) {
      const dt = new Date(`${k}T00:00:00.000Z`);
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      trendMap.set(k, { bucketKey: k, label: useWeekly ? `Wk ${label}` : label, created: 0, resolved: 0, breached: 0, escalated: 0 });
    }
    cursor.setUTCDate(cursor.getUTCDate() + (useWeekly ? 7 : 1));
  }

  for (const t of tickets) {
    const ck = bucketKeyFor(t.createdAt);
    const cb = trendMap.get(ck);
    if (cb) {
      cb.created++;
      const m = ticketMilestoneCache.get(t.id);
      if (m?.resolutionBreached) cb.breached++;
      if (t.status === 'Escalated' || t.wasEscalated) cb.escalated++;
    }
    const resIso = t.resolvedAt ?? (isResolvedStatus(t.status) ? t.updatedAt : null);
    if (resIso) {
      const rk = bucketKeyFor(resIso);
      const rb = trendMap.get(rk);
      if (rb) rb.resolved++;
    }
  }
  const dailyTrend = Array.from(trendMap.values()).sort((a, b) => a.bucketKey.localeCompare(b.bucketKey));

  // ── Backlog Aging Buckets (across all currently open tickets) ──────────────
  const backlogAging: BacklogAgingBucket[] = [
    { key: 'UNDER_24H', label: '< 24 hrs', count: 0, criticalOrHigh: 0, paused: 0 },
    { key: 'D1_TO_3', label: '1 – 3 days', count: 0, criticalOrHigh: 0, paused: 0 },
    { key: 'D3_TO_7', label: '3 – 7 days', count: 0, criticalOrHigh: 0, paused: 0 },
    { key: 'D7_TO_14', label: '7 – 14 days', count: 0, criticalOrHigh: 0, paused: 0 },
    { key: 'OVER_14D', label: '> 14 days', count: 0, criticalOrHigh: 0, paused: 0 },
  ];
  for (const ot of allOpenTickets) {
    if (!isOpenStatus(ot.status)) continue;
    const ageHours = Math.max(0, (nowMs - new Date(ot.createdAt).getTime()) / 3_600_000);
    const idx = ageHours < 24 ? 0 : ageHours < 72 ? 1 : ageHours < 168 ? 2 : ageHours < 336 ? 3 : 4;
    backlogAging[idx].count++;
    if (ot.priority === 'Critical' || ot.priority === 'High') backlogAging[idx].criticalOrHigh++;
    if (ot.slaPausedAt) backlogAging[idx].paused++;
  }

  // ── Distribution Slices ────────────────────────────────────────────────────
  const toSlices = (m: Map<string, number>, total: number): DistributionSlice[] =>
    Array.from(m.entries())
      .map(([key, count]) => ({ key, label: key, count, pct: total > 0 ? round1((count / total) * 100) : 0 }))
      .sort((a, b) => b.count - a.count);

  const statusFunnel = toSlices(statusCounts, tickets.length);
  const priorityOrder = ['Critical', 'High', 'Medium', 'Low'];
  const priorityDistribution: DistributionSlice[] = priorityOrder.map((p) => {
    const count = priorityCounts.get(p) ?? 0;
    return { key: p, label: p, count, pct: tickets.length > 0 ? round1((count / tickets.length) * 100) : 0 };
  });
  const channelMix = toSlices(channelCounts, tickets.length);
  const entitlementMix: DistributionSlice[] = Array.from(entitlementCounts.entries())
    .map(([key, v]) => ({
      key,
      label: key.replace(/_/g, ' '),
      count: v.count,
      pct: tickets.length > 0 ? round1((v.count / tickets.length) * 100) : 0,
      cost: round2(v.cost),
    }))
    .sort((a, b) => b.count - a.count);

  // ── Technician Performance Scorecard ───────────────────────────────────────
  const technicianScorecards: TechnicianScorecardRow[] = technicians.map((tech) => {
    const techEmailLower = tech.email.toLowerCase();
    const myTickets = tickets.filter(
      (t) =>
        t.primaryTechnicianId === tech.id ||
        (t.assignedTo && t.assignedTo.toLowerCase() === techEmailLower)
    );
    const myVisits = visits.filter(
      (v) => v.leadTechnicianId === tech.id || v.crewTechnicianIds.includes(tech.id)
    );
    const myLogs = timeLogs.filter((tl) => tl.technicianId === tech.id);

    let tWrench = 0;
    let tTravel = 0;
    let tBillable = 0;
    let tTotalLog = 0;
    if (myLogs.length > 0) {
      for (const l of myLogs) {
        const mins = Math.max(0, l.durationMins);
        tTotalLog += mins;
        if (l.billable) tBillable += mins;
        if (l.logType === 'WORK') tWrench += mins;
        else if (l.logType === 'TRAVEL') tTravel += mins;
      }
    } else {
      for (const v of myVisits) {
        tWrench += Math.max(0, v.actualWorkMins);
        tTravel += Math.max(0, v.actualTravelMins);
        tTotalLog += Math.max(0, v.actualWorkMins + v.actualTravelMins);
        tBillable += Math.max(0, v.actualWorkMins);
      }
    }

    const myResolved = myTickets.filter((t) => isResolvedStatus(t.status));
    const myFtfr = myResolved.filter((t) => isFirstTimeFix(t)).length;
    let mySlaEval = 0;
    let mySlaMet = 0;
    const myMttrs: number[] = [];
    const myCsats: number[] = [];
    for (const t of myTickets) {
      const m = ticketMilestoneCache.get(t.id);
      if (m) {
        if (m.resolutionEvaluated) {
          mySlaEval++;
          if (!m.resolutionBreached) mySlaMet++;
        }
        if (m.mttrHours !== null) myMttrs.push(m.mttrHours);
      }
      if (typeof t.csatRating === 'number') myCsats.push(t.csatRating);
    }

    const activeMins = tWrench + tTravel;
    return {
      technicianId: tech.id,
      employeeCode: tech.employeeCode,
      fullName: tech.fullName,
      department: tech.primaryDepartment,
      employmentType: tech.employmentType,
      availabilityStatus: tech.availabilityStatus,
      assignedTickets: myTickets.length,
      resolvedTickets: myResolved.length,
      completedVisits: myVisits.filter((v) => v.status === 'COMPLETED').length,
      ftfrPct: myResolved.length > 0 ? round1((myFtfr / myResolved.length) * 100) : 0,
      slaCompliancePct: mySlaEval > 0 ? round1((mySlaMet / mySlaEval) * 100) : 100,
      avgMttrHours: round1(avg(myMttrs)),
      wrenchHours: round1(tWrench / 60),
      travelHours: round1(tTravel / 60),
      utilizationPct: activeMins > 0 ? round1((tWrench / activeMins) * 100) : 0,
      billableRatioPct: tTotalLog > 0 ? round1((tBillable / tTotalLog) * 100) : 0,
      avgCsat: myCsats.length > 0 ? round2(avg(myCsats)) : null,
      laborCostEstimate: round2(((tWrench + tTravel) / 60) * tech.hourlyCostRate),
    };
  }).sort((a, b) => b.resolvedTickets - a.resolvedTickets || b.assignedTickets - a.assignedTickets);

  // ── Territory & Team Breakdown ─────────────────────────────────────────────
  const buildGroupRow = (
    entityType: 'TERRITORY' | 'TEAM',
    id: string,
    code: string,
    name: string,
    subLabel: string,
    groupTickets: ExecTicketInput[]
  ): TerritoryTeamRow => {
    let gOpen = 0, gRes = 0, gBacklog72 = 0, gSlaEval = 0, gSlaMet = 0, gFtfr = 0, gCost = 0;
    const gMttrs: number[] = [];
    for (const t of groupTickets) {
      if (isOpenStatus(t.status)) {
        gOpen++;
        if ((nowMs - new Date(t.createdAt).getTime()) / 3_600_000 >= 72) gBacklog72++;
      }
      if (isResolvedStatus(t.status)) {
        gRes++;
        if (isFirstTimeFix(t)) gFtfr++;
      }
      const m = ticketMilestoneCache.get(t.id);
      if (m) {
        if (m.resolutionEvaluated) {
          gSlaEval++;
          if (!m.resolutionBreached) gSlaMet++;
        }
        if (m.mttrHours !== null) gMttrs.push(m.mttrHours);
      }
      gCost += costByTicket.get(t.id) ?? 0;
    }
    return {
      entityType,
      id,
      code,
      name,
      subLabel,
      totalTickets: groupTickets.length,
      openTickets: gOpen,
      resolvedTickets: gRes,
      backlogOver72h: gBacklog72,
      slaCompliancePct: gSlaEval > 0 ? round1((gSlaMet / gSlaEval) * 100) : 100,
      ftfrPct: gRes > 0 ? round1((gFtfr / gRes) * 100) : 0,
      avgMttrHours: round1(avg(gMttrs)),
      totalCost: round2(gCost),
    };
  };

  const territoryBreakdown: TerritoryTeamRow[] = territories.map((ter) =>
    buildGroupRow(
      'TERRITORY',
      ter.id,
      ter.code,
      ter.name,
      ter.city || 'Zone',
      tickets.filter((t) => t.territoryId === ter.id)
    )
  ).sort((a, b) => b.totalTickets - a.totalTickets);

  const unassignedTerrTickets = tickets.filter((t) => !t.territoryId);
  if (unassignedTerrTickets.length > 0) {
    territoryBreakdown.push(
      buildGroupRow('TERRITORY', 'UNASSIGNED', 'UNASSIGNED', 'Unassigned Territory', 'No zone tagged', unassignedTerrTickets)
    );
  }

  const teamBreakdown: TerritoryTeamRow[] = teams.map((tm) =>
    buildGroupRow(
      'TEAM',
      tm.id,
      tm.code,
      tm.name,
      tm.departmentKey,
      tickets.filter((t) => t.assignedTeamId === tm.id)
    )
  ).sort((a, b) => b.totalTickets - a.totalTickets);

  // ── Service Type Breakdown ─────────────────────────────────────────────────
  const byType = new Map<string, ExecTicketInput[]>();
  for (const t of tickets) {
    const arr = byType.get(t.ticketType) ?? [];
    arr.push(t);
    byType.set(t.ticketType, arr);
  }
  const serviceTypeBreakdown: ServiceTypeBreakdownRow[] = Array.from(byType.entries())
    .map(([ticketType, rows]) => {
      let sOpen = 0, sRes = 0, sSlaEval = 0, sSlaMet = 0, sFtfr = 0, sCost = 0;
      const sMttrs: number[] = [];
      for (const t of rows) {
        if (isOpenStatus(t.status)) sOpen++;
        if (isResolvedStatus(t.status)) {
          sRes++;
          if (isFirstTimeFix(t)) sFtfr++;
        }
        const m = ticketMilestoneCache.get(t.id);
        if (m) {
          if (m.resolutionEvaluated) {
            sSlaEval++;
            if (!m.resolutionBreached) sSlaMet++;
          }
          if (m.mttrHours !== null) sMttrs.push(m.mttrHours);
        }
        sCost += costByTicket.get(t.id) ?? 0;
      }
      return {
        ticketType,
        totalTickets: rows.length,
        openTickets: sOpen,
        resolvedTickets: sRes,
        slaCompliancePct: sSlaEval > 0 ? round1((sSlaMet / sSlaEval) * 100) : 100,
        ftfrPct: sRes > 0 ? round1((sFtfr / sRes) * 100) : 0,
        avgMttrHours: round1(avg(sMttrs)),
        totalCost: round2(sCost),
        avgCostPerTicket: rows.length > 0 ? round2(sCost / rows.length) : 0,
      };
    })
    .sort((a, b) => b.totalTickets - a.totalTickets);

  // ── SLA Milestone, Pause & Escalation Breakdown ────────────────────────────
  const pauseReasonMap = new Map<string, { count: number; totalMinutes: number }>();
  let totalPausedMinutes = 0;
  let activePauseCount = 0;
  for (const p of slaPauses) {
    const mins = p.resumedAt
      ? Math.max(0, p.pausedMinutes)
      : Math.max(0, Math.round((nowMs - new Date(p.pausedAt).getTime()) / 60_000));
    if (!p.resumedAt) activePauseCount++;
    totalPausedMinutes += mins;
    const cur = pauseReasonMap.get(p.reasonCode) ?? { count: 0, totalMinutes: 0 };
    cur.count++;
    cur.totalMinutes += mins;
    pauseReasonMap.set(p.reasonCode, cur);
  }

  const escTierMap = new Map<string, number>();
  const escMilestoneMap = new Map<string, number>();
  for (const e of slaEscalations) {
    escTierMap.set(e.tier, (escTierMap.get(e.tier) ?? 0) + 1);
    escMilestoneMap.set(e.milestone, (escMilestoneMap.get(e.milestone) ?? 0) + 1);
  }

  const slaBreakdown: SlaBreakdownSummary = {
    response: { evaluated: respEval, met: respMet, breached: respEval - respMet, pct: pct(respMet, respEval) },
    onsite: { evaluated: onsiteEval, met: onsiteMet, breached: onsiteEval - onsiteMet, pct: pct(onsiteMet, onsiteEval) },
    resolution: { evaluated: resEval, met: resMet, breached: resEval - resMet, pct: pct(resMet, resEval) },
    totalPausedMinutes,
    activePauseCount,
    pauseByReason: Array.from(pauseReasonMap.entries())
      .map(([reasonCode, v]) => ({ reasonCode, count: v.count, totalMinutes: v.totalMinutes }))
      .sort((a, b) => b.totalMinutes - a.totalMinutes),
    escalationsByTier: ['WARNING_80', 'TIER_2_ESCALATED', 'TIER_3_BREACHED'].map((tier) => ({
      tier,
      count: escTierMap.get(tier) ?? 0,
    })),
    escalationsByMilestone: ['RESPONSE', 'ON_SITE', 'RESOLUTION'].map((milestone) => ({
      milestone,
      count: escMilestoneMap.get(milestone) ?? 0,
    })),
  };

  // ── Repeat-Failure Asset / Vehicle Watchlist ───────────────────────────────
  const assetAcc = new Map<
    string,
    { kind: 'VEHICLE' | 'EQUIPMENT'; count: number; open: number; visits: number; cost: number; lastAt: string; types: Map<string, number> }
  >();
  for (const t of tickets) {
    const key = t.assetId ? `ASSET:${t.assetId}` : t.vehicleId ? `VEH:${t.vehicleId}` : null;
    if (!key) continue;
    const rawKey = t.assetId ?? t.vehicleId!;
    const kind: 'VEHICLE' | 'EQUIPMENT' = t.assetId ? 'EQUIPMENT' : 'VEHICLE';
    const cur = assetAcc.get(key) ?? {
      kind,
      count: 0,
      open: 0,
      visits: 0,
      cost: 0,
      lastAt: t.createdAt,
      types: new Map<string, number>(),
    };
    cur.count++;
    if (isOpenStatus(t.status)) cur.open++;
    cur.visits += (visitsByTicket.get(t.id) ?? []).length;
    cur.cost += costByTicket.get(t.id) ?? 0;
    if (t.createdAt > cur.lastAt) cur.lastAt = t.createdAt;
    cur.types.set(t.ticketType, (cur.types.get(t.ticketType) ?? 0) + 1);
    assetAcc.set(key, cur);
    void rawKey;
  }

  const repeatAssets: RepeatAssetRow[] = Array.from(assetAcc.entries())
    .map(([key, v]) => {
      let topType = 'General';
      let topCount = 0;
      for (const [tt, cnt] of v.types.entries()) {
        if (cnt > topCount) {
          topType = tt;
          topCount = cnt;
        }
      }
      return {
        assetKey: key.replace(/^(ASSET|VEH):/, ''),
        assetKind: v.kind,
        ticketCount: v.count,
        openCount: v.open,
        visitCount: v.visits,
        totalCost: round2(v.cost),
        lastTicketAt: v.lastAt,
        topTicketType: topType,
      };
    })
    .sort((a, b) => b.ticketCount - a.ticketCount || b.totalCost - a.totalCost)
    .slice(0, 12);

  return {
    generatedAt: now.toISOString(),
    filters: input.filters,
    previousRange: input.previousRange,
    kpis,
    previousKpis,
    deltas,
    dailyTrend,
    backlogAging,
    statusFunnel,
    priorityDistribution,
    channelMix,
    entitlementMix,
    technicianScorecards,
    territoryBreakdown,
    teamBreakdown,
    serviceTypeBreakdown,
    contractProfitability,
    slaBreakdown,
    repeatAssets,
    capabilities: input.capabilities,
    filterOptions: input.filterOptions,
  };
}

// ── CSV Export Builder (RFC 4180 + Excel Formula-Injection Guard) ────────────

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface CsvColumnDef<T> {
  header: string;
  accessor: (row: T) => unknown;
}

export function buildCsvReport<T>(
  columns: CsvColumnDef<T>[],
  rows: T[],
  includeUtf8Bom = true
): string {
  const headerLine = columns.map((c) => sanitizeCsvCell(c.header)).join(',');
  const bodyLines = rows.map((row) => columns.map((c) => sanitizeCsvCell(c.accessor(row))).join(','));
  const csv = [headerLine, ...bodyLines].join('\r\n');
  return includeUtf8Bom ? `\uFEFF${csv}` : csv;
}

export interface ExportTabularSheet {
  name: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
}

/**
 * Converts flat tabular export sheets into CSV (first sheet) or feeds directly
 * into our server-side multi-sheet XLSX exporter.
 */
export function tabularSheetToCsv(sheet: ExportTabularSheet, includeUtf8Bom = true): string {
  const headerLine = sheet.headers.map((h) => sanitizeCsvCell(h)).join(',');
  const bodyLines = sheet.rows.map((r) => r.map((cell) => sanitizeCsvCell(cell)).join(','));
  const csv = [headerLine, ...bodyLines].join('\r\n');
  return includeUtf8Bom ? `\uFEFF${csv}` : csv;
}

export function buildExecutiveReportSheets(
  payload: FsmExecutiveDashboardPayload,
  tickets: ExecTicketInput[],
  costLines: ExecCostLineInput[],
  ticketCostLookup: Map<string, number>,
  ticketCodeLookup: Map<string, string>
): Record<FsmReportKey, ExportTabularSheet[]> {
  const { kpis } = payload;

  const summarySheet: ExportTabularSheet = {
    name: 'Executive Summary',
    headers: ['Metric', 'Value', 'Period / Context'],
    rows: [
      ['Report Window', `${payload.filters.from} to ${payload.filters.to}`, `Generated ${payload.generatedAt}`],
      ['Total Work Orders', kpis.totalTickets, `Open: ${kpis.openTickets} | Resolved: ${kpis.resolvedTickets}`],
      ['First-Time Fix Rate (FTFR %)', `${kpis.ftfrPct}%`, `${kpis.ftfrEligibleCount} resolved work orders`],
      ['SLA Resolution Compliance %', `${kpis.slaCompliancePct}%`, `Response: ${kpis.responseSlaPct}% | On-Site: ${kpis.onsiteSlaPct}%`],
      ['Mean Time to Acknowledge (MTTA)', `${kpis.avgMttaHours} hrs`, 'Net response speed'],
      ['Mean Time to Arrive On-Site', `${kpis.avgMttaSiteHours} hrs`, 'Excludes SLA pauses'],
      ['Mean Time to Resolve (MTTR)', `${kpis.avgMttrHours} hrs`, 'Excludes SLA pauses'],
      ['Technician Utilization %', `${kpis.technicianUtilizationPct}%`, `Wrench: ${kpis.wrenchHours}h | Travel: ${kpis.travelHours}h`],
      ['Customer Satisfaction (CSAT)', kpis.avgCsat !== null ? `${kpis.avgCsat} / 5.0` : 'N/A', `NPS: ${kpis.npsScore ?? 'N/A'} (${kpis.csatResponses} responses)`],
      ['Total Field Cost', kpis.totalActualCost, `${kpis.currency} (Chargeable: ${kpis.customerChargeableCost}, Pending Recharge: ${kpis.customerRechargePending})`],
      ['Active AMC Portfolio Value', kpis.activeContractValue, `${kpis.activeContractCount} active contracts (Margin: ${kpis.contractGrossMarginPct ?? 'N/A'}%)`],
      ['Contracts Expiring (<=60d)', kpis.expiringContracts60d, 'Renewal attention required'],
      ['Checklist Pass Rate %', kpis.checklistPassRatePct !== null ? `${kpis.checklistPassRatePct}%` : 'N/A', 'Digital field SOP compliance'],
      ['Signed FSR Completion %', kpis.signedFsrRatePct !== null ? `${kpis.signedFsrRatePct}%` : 'N/A', 'Customer e-signed reports'],
    ],
  };

  const workOrdersSheet: ExportTabularSheet = {
    name: 'Work Orders',
    headers: [
      'Request ID', 'Title', 'Service Type', 'Priority', 'Status', 'Department', 'Channel',
      'Customer', 'Entitlement', 'Assignee', 'Created At', 'Acknowledged At', 'Resolved At',
      'SLA Paused Mins', 'First-Time Fix', 'CSAT', 'Total Cost',
    ],
    rows: tickets.map((t) => [
      t.readableId || t.id.slice(0, 8),
      t.title,
      t.ticketType,
      t.priority,
      t.status,
      t.department,
      t.source,
      t.customerName || t.customerId || '',
      t.entitlementType || (t.contractId ? 'CONTRACT_COVERED' : 'CHARGEABLE'),
      t.assignedTo || '',
      t.createdAt,
      t.acknowledgedAt || '',
      t.resolvedAt || '',
      t.slaTotalPausedMins,
      t.firstTimeFix === null ? '' : t.firstTimeFix ? 'Yes' : 'No',
      t.csatRating ?? '',
      round2(ticketCostLookup.get(t.id) ?? 0),
    ]),
  };

  const techSheet: ExportTabularSheet = {
    name: 'Technician Scorecard',
    headers: [
      'Code', 'Technician', 'Department', 'Type', 'Status', 'Assigned', 'Resolved',
      'Completed Visits', 'FTFR %', 'SLA %', 'Avg MTTR (hrs)', 'Wrench (hrs)',
      'Travel (hrs)', 'Utilization %', 'Billable %', 'Avg CSAT', 'Est Labor Cost',
    ],
    rows: payload.technicianScorecards.map((r) => [
      r.employeeCode,
      r.fullName,
      r.department,
      r.employmentType,
      r.availabilityStatus,
      r.assignedTickets,
      r.resolvedTickets,
      r.completedVisits,
      r.ftfrPct,
      r.slaCompliancePct,
      r.avgMttrHours,
      r.wrenchHours,
      r.travelHours,
      r.utilizationPct,
      r.billableRatioPct,
      r.avgCsat ?? '',
      r.laborCostEstimate,
    ]),
  };

  const slaSheet: ExportTabularSheet = {
    name: 'SLA & Escalations',
    headers: ['Section', 'Item', 'Evaluated / Count', 'Met / Minutes', 'Breached', 'Compliance %'],
    rows: [
      ['Milestone', 'Response SLA', payload.slaBreakdown.response.evaluated, payload.slaBreakdown.response.met, payload.slaBreakdown.response.breached, payload.slaBreakdown.response.pct],
      ['Milestone', 'On-Site SLA', payload.slaBreakdown.onsite.evaluated, payload.slaBreakdown.onsite.met, payload.slaBreakdown.onsite.breached, payload.slaBreakdown.onsite.pct],
      ['Milestone', 'Resolution SLA', payload.slaBreakdown.resolution.evaluated, payload.slaBreakdown.resolution.met, payload.slaBreakdown.resolution.breached, payload.slaBreakdown.resolution.pct],
      ...payload.slaBreakdown.pauseByReason.map((p) => ['SLA Pause Reason', p.reasonCode, p.count, p.totalMinutes, 0, ''] as Array<string | number>),
      ...payload.slaBreakdown.escalationsByTier.map((e) => ['Escalation Tier', e.tier, e.count, 0, 0, ''] as Array<string | number>),
      ...payload.backlogAging.map((b) => ['Backlog Aging', b.label, b.count, b.paused, b.criticalOrHigh, ''] as Array<string | number>),
    ],
  };

  const amcSheet: ExportTabularSheet = {
    name: 'AMC Profitability',
    headers: [
      'Contract #', 'Title', 'Customer', 'Type', 'Status', 'Start Date', 'End Date',
      'Days to Expiry', 'Contract Value', 'Currency', 'Requests Covered', 'Visits Used',
      'Visits Included', 'Quota Burn %', 'Actual Cost', 'Gross Margin', 'Margin %', 'Health',
    ],
    rows: payload.contractProfitability.map((c) => [
      c.contractNumber,
      c.title,
      c.customerName,
      c.contractType,
      c.status,
      c.startDate,
      c.endDate,
      c.daysToExpiry,
      c.contractValue,
      c.currency,
      c.ticketsCovered,
      c.visitsUsed,
      c.visitsIncluded ?? 'Unlimited',
      c.quotaBurnPct ?? '',
      c.actualCost,
      c.grossMargin,
      c.grossMarginPct ?? '',
      c.health,
    ]),
  };

  const territoryTeamSheet: ExportTabularSheet = {
    name: 'Territory & Team',
    headers: [
      'Grouping', 'Code', 'Name', 'Sub-label', 'Total Requests', 'Open', 'Resolved',
      'Backlog >72h', 'SLA %', 'FTFR %', 'Avg MTTR (hrs)', 'Total Cost',
    ],
    rows: [...payload.territoryBreakdown, ...payload.teamBreakdown].map((g) => [
      g.entityType,
      g.code,
      g.name,
      g.subLabel,
      g.totalTickets,
      g.openTickets,
      g.resolvedTickets,
      g.backlogOver72h,
      g.slaCompliancePct,
      g.ftfrPct,
      g.avgMttrHours,
      g.totalCost,
    ]),
  };

  const serviceTypesSheet: ExportTabularSheet = {
    name: 'Service Types',
    headers: [
      'Service Type', 'Total Requests', 'Open', 'Resolved', 'SLA %', 'FTFR %',
      'Avg MTTR (hrs)', 'Total Cost', 'Avg Cost / Request',
    ],
    rows: payload.serviceTypeBreakdown.map((s) => [
      s.ticketType,
      s.totalTickets,
      s.openTickets,
      s.resolvedTickets,
      s.slaCompliancePct,
      s.ftfrPct,
      s.avgMttrHours,
      s.totalCost,
      s.avgCostPerTicket,
    ]),
  };

  const costLedgerSheet: ExportTabularSheet = {
    name: 'Cost Ledger',
    headers: [
      'Request ID', 'Cost Type', 'Payer', 'Estimated', 'Approved', 'Actual',
      'Currency', 'Recharge Status', 'Vendor', 'Invoice Ref', 'Created At',
    ],
    rows: costLines.map((c) => [
      ticketCodeLookup.get(c.ticketId) || c.ticketId.slice(0, 8),
      c.costType,
      c.payerType,
      round2(c.estimatedAmount),
      round2(c.approvedAmount),
      round2(c.actualAmount),
      c.currency,
      c.customerRechargeStatus,
      c.vendorName || '',
      c.invoiceReference || '',
      c.createdAt,
    ]),
  };

  return {
    work_orders: [workOrdersSheet],
    technician_scorecard: [techSheet],
    sla_compliance: [slaSheet],
    amc_profitability: [amcSheet],
    territory_team: [territoryTeamSheet, serviceTypesSheet],
    cost_ledger: [costLedgerSheet],
    executive_pack: [
      summarySheet,
      workOrdersSheet,
      techSheet,
      slaSheet,
      amcSheet,
      territoryTeamSheet,
      serviceTypesSheet,
      costLedgerSheet,
    ],
  };
}
