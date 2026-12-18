import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  buildCsvReport,
  buildExecutiveDashboardPayload,
  buildExecutiveReportSheets,
  classifyContractHealth,
  computePctDelta,
  resolveDateRange,
  sanitizeCsvCell,
  tabularSheetToCsv,
  type ExecContractInput,
  type ExecCostLineInput,
  type ExecTechnicianInput,
  type ExecTicketInput,
  type ExecTimeLogInput,
  type ExecVisitInput,
} from '@/lib/service-tickets/executive-analytics';
import { buildXlsxWorkbookBuffer } from '@/lib/service-tickets/executive-export';

function makeTicket(overrides: Partial<ExecTicketInput> = {}): ExecTicketInput {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    readableId: 'WO-1001',
    title: 'Chiller compressor trip',
    ticketType: 'HVAC',
    priority: 'High',
    status: 'Resolved',
    department: 'HVAC_OPS',
    source: 'PORTAL',
    assignedTo: 'ali@acme.ae',
    primaryTechnicianId: 'tech-1',
    assignedTeamId: 'team-1',
    territoryId: 'terr-1',
    customerId: 'cust-1',
    customerName: 'Marina Towers LLC',
    contractId: 'amc-1',
    entitlementType: 'CONTRACT_COVERED',
    vehicleId: null,
    assetId: 'CHILLER-01',
    createdAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T12:00:00.000Z',
    dueDate: '2026-11-10T16:00:00.000Z',
    acknowledgedAt: '2026-11-10T08:30:00.000Z',
    arrivedOnSiteAt: '2026-11-10T10:00:00.000Z',
    resolvedAt: '2026-11-10T12:00:00.000Z',
    slaPausedAt: null,
    slaPauseReason: null,
    slaTotalPausedMins: 60, // 4h wall clock - 1h paused = 3h net MTTR
    slaResponseDueAt: '2026-11-10T09:00:00.000Z',
    slaOnsiteDueAt: '2026-11-10T12:00:00.000Z',
    slaResolutionDueAt: '2026-11-10T16:00:00.000Z',
    firstTimeFix: true,
    csatRating: 5,
    wasEscalated: false,
    wasReopened: false,
    ...overrides,
  };
}

describe('FSM Executive Operations Dashboard & Report Suite (PR 5)', () => {
  it('resolves preset and custom date ranges with contiguous prior periods', () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    const r30 = resolveDateRange('30d', null, null, now);
    expect(r30.preset).toBe('30d');
    expect(r30.from).toBe('2026-10-30');
    expect(r30.to).toBe('2026-11-28');
    expect(r30.prevTo).toBe('2026-10-29');

    const ytd = resolveDateRange('ytd', null, null, now);
    expect(ytd.from).toBe('2026-01-01');
    expect(ytd.to).toBe('2026-11-28');

    const custom = resolveDateRange('custom', '2026-11-01', '2026-11-10', now);
    expect(custom.from).toBe('2026-11-01');
    expect(custom.to).toBe('2026-11-10');
    expect(custom.prevFrom).toBe('2026-10-22');
    expect(custom.prevTo).toBe('2026-10-31');
  });

  it('computes safe percentage deltas without NaN or divide-by-zero', () => {
    expect(computePctDelta(120, 100)).toBe(20);
    expect(computePctDelta(75, 100)).toBe(-25);
    expect(computePctDelta(0, 0)).toBe(0);
    expect(computePctDelta(5, 0)).toBeNull();
  });

  it('classifies AMC contract health across expiry, margin erosion, and quota burn', () => {
    expect(classifyContractHealth('EXPIRED', -5, 50, 40)).toBe('EXPIRED');
    expect(classifyContractHealth('ACTIVE', 10, 60, 40)).toBe('AT_RISK');
    expect(classifyContractHealth('ACTIVE', 180, 10, 40)).toBe('AT_RISK');
    expect(classifyContractHealth('ACTIVE', 180, 65, 96)).toBe('AT_RISK');
    expect(classifyContractHealth('ACTIVE', 45, 55, 50)).toBe('WATCH');
    expect(classifyContractHealth('ACTIVE', 180, 28, 50)).toBe('WATCH');
    expect(classifyContractHealth('ACTIVE', 180, 72, 40)).toBe('HEALTHY');
  });

  it('aggregates executive KPIs, FTFR, 3-milestone SLA, pause deductions, technician scorecard & repeat assets', () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    const t1 = makeTicket(); // Resolved on-time, FTF=true, CSAT=5, net MTTR=3.0h
    const t2 = makeTicket({
      id: '00000000-0000-4000-8000-000000000002',
      readableId: 'WO-1002',
      priority: 'Critical',
      status: 'Resolved',
      createdAt: '2026-11-12T08:00:00.000Z',
      acknowledgedAt: '2026-11-12T09:00:00.000Z', // 1h > 0.5h breached response
      arrivedOnSiteAt: '2026-11-12T11:00:00.000Z', // 3h > 2h breached onsite
      resolvedAt: '2026-11-12T15:00:00.000Z', // 7h > 4h breached resolution
      slaResponseDueAt: '2026-11-12T08:30:00.000Z',
      slaOnsiteDueAt: '2026-11-12T10:00:00.000Z',
      slaResolutionDueAt: '2026-11-12T12:00:00.000Z',
      slaTotalPausedMins: 0,
      firstTimeFix: false,
      csatRating: 3, // detractor
      wasEscalated: true,
    });
    const t3OpenOld = makeTicket({
      id: '00000000-0000-4000-8000-000000000003',
      readableId: 'WO-1003',
      priority: 'High',
      status: 'In Progress',
      createdAt: '2026-11-20T12:00:00.000Z', // 8 days old -> D7_TO_14
      acknowledgedAt: '2026-11-20T12:30:00.000Z',
      arrivedOnSiteAt: null,
      resolvedAt: null,
      slaPausedAt: '2026-11-22T09:00:00.000Z',
      slaPauseReason: 'PENDING_PARTS',
      slaTotalPausedMins: 120,
      slaResponseDueAt: '2026-11-20T13:00:00.000Z',
      slaOnsiteDueAt: '2026-11-20T16:00:00.000Z',
      slaResolutionDueAt: '2026-11-21T08:00:00.000Z',
      firstTimeFix: null,
      csatRating: null,
      entitlementType: 'CHARGEABLE',
      contractId: null,
    });

    const tech: ExecTechnicianInput = {
      id: 'tech-1',
      employeeCode: 'TECH-01',
      fullName: 'Ali Hassan',
      email: 'ali@acme.ae',
      primaryDepartment: 'HVAC_OPS',
      employmentType: 'INTERNAL',
      availabilityStatus: 'ON_JOB',
      hourlyCostRate: 80,
      hourlyBillableRate: 180,
      maxDailyJobs: 6,
      isActive: true,
      territoryIds: ['terr-1'],
      teamIds: ['team-1'],
    };

    const visits: ExecVisitInput[] = [
      {
        id: 'v-1',
        ticketId: t1.id,
        visitNumber: 1,
        teamId: 'team-1',
        status: 'COMPLETED',
        scheduledStartAt: '2026-11-10T09:00:00.000Z',
        scheduledEndAt: '2026-11-10T12:00:00.000Z',
        actualTravelMins: 30,
        actualWorkMins: 120,
        completedAt: '2026-11-10T12:00:00.000Z',
        leadTechnicianId: 'tech-1',
        crewTechnicianIds: ['tech-1'],
      },
      {
        id: 'v-2',
        ticketId: t3OpenOld.id,
        visitNumber: 1,
        teamId: 'team-1',
        status: 'IN_PROGRESS',
        scheduledStartAt: '2026-11-28T09:00:00.000Z',
        scheduledEndAt: '2026-11-28T13:00:00.000Z',
        actualTravelMins: 30,
        actualWorkMins: 60,
        completedAt: null,
        leadTechnicianId: 'tech-1',
        crewTechnicianIds: ['tech-1'],
      },
    ];

    const timeLogs: ExecTimeLogInput[] = [
      { visitId: 'v-1', technicianId: 'tech-1', logType: 'WORK', durationMins: 180, billable: true },
      { visitId: 'v-1', technicianId: 'tech-1', logType: 'TRAVEL', durationMins: 60, billable: false },
    ];

    const costLines: ExecCostLineInput[] = [
      {
        id: 'c-1',
        ticketId: t1.id,
        costType: 'PARTS',
        payerType: 'TENANT',
        estimatedAmount: 1000,
        approvedAmount: 1000,
        actualAmount: 1200,
        currency: 'AED',
        customerRechargeStatus: 'NOT_APPLICABLE',
        vendorName: 'Carrier Parts',
        invoiceReference: 'INV-1',
        createdAt: '2026-11-10T12:00:00.000Z',
      },
      {
        id: 'c-2',
        ticketId: t3OpenOld.id,
        costType: 'LABOUR',
        payerType: 'CUSTOMER',
        estimatedAmount: 500,
        approvedAmount: 500,
        actualAmount: 650,
        currency: 'AED',
        customerRechargeStatus: 'PENDING',
        vendorName: null,
        invoiceReference: null,
        createdAt: '2026-11-21T10:00:00.000Z',
      },
    ];

    const contracts: ExecContractInput[] = [
      {
        id: 'amc-1',
        contractNumber: 'AMC-2026-001',
        customerId: 'cust-1',
        customerName: 'Marina Towers LLC',
        title: 'Comprehensive Chiller AMC',
        contractType: 'AMC_COMPREHENSIVE',
        status: 'ACTIVE',
        startDate: '2026-01-01',
        endDate: '2026-12-31', // 33 days left -> WATCH
        contractValue: 50000,
        currency: 'AED',
        includedPmVisits: 12,
        includedReactiveVisits: 10,
        includedEmergencyVisits: 2,
        usedPmVisits: 8,
        usedReactiveVisits: 4,
        usedEmergencyVisits: 1,
        coveredAmountConsumed: 12000,
        ticketsCount: 2,
      },
    ];

    const payload = buildExecutiveDashboardPayload({
      filters: { from: '2026-11-01', to: '2026-11-28', preset: '30d' },
      previousRange: { from: '2026-10-04', to: '2026-10-31' },
      tickets: [t1, t2, t3OpenOld],
      previousTickets: [makeTicket({ id: 'prev-1', firstTimeFix: true })],
      allOpenTickets: [t3OpenOld],
      technicians: [tech],
      visits,
      timeLogs,
      checklistRuns: [
        { id: 'cr-1', ticketId: t1.id, status: 'PASSED' },
        { id: 'cr-2', ticketId: t2.id, status: 'FAILED' },
      ],
      serviceReports: [{ id: 'fsr-1', ticketId: t1.id, signedAt: '2026-11-10T12:05:00.000Z' }],
      costLines,
      previousCostTotal: 1000,
      contracts,
      slaPauses: [
        {
          ticketId: t3OpenOld.id,
          reasonCode: 'PENDING_PARTS',
          pausedAt: '2026-11-22T09:00:00.000Z',
          resumedAt: null,
          pausedMinutes: 0,
        },
      ],
      slaEscalations: [
        {
          ticketId: t2.id,
          milestone: 'RESOLUTION',
          tier: 'TIER_3_BREACHED',
          channel: 'EMAIL',
          sentAt: '2026-11-28T06:00:00.000Z',
        },
      ],
      territories: [{ id: 'terr-1', code: 'DXB-MARINA', name: 'Dubai Marina', city: 'Dubai' }],
      teams: [{ id: 'team-1', code: 'HVAC-A', name: 'HVAC Squad A', departmentKey: 'HVAC_OPS', territoryId: 'terr-1' }],
      expiringCertifications30d: 2,
      capabilities: {
        hasWorkforce: true,
        hasDispatchVisits: true,
        hasContracts: true,
        hasDynamicSla: true,
        hasCosts: true,
      },
      filterOptions: {
        territories: [],
        teams: [],
        departments: ['HVAC_OPS'],
        ticketTypes: ['HVAC'],
        customers: [],
        contracts: [],
      },
      now,
    });

    // Core KPIs
    expect(payload.kpis.totalTickets).toBe(3);
    expect(payload.kpis.openTickets).toBe(1);
    expect(payload.kpis.resolvedTickets).toBe(2);
    expect(payload.kpis.ftfrPct).toBe(50); // 1 of 2 resolved
    expect(payload.kpis.avgMttrHours).toBe(5); // (3h + 7h) / 2
    expect(payload.kpis.technicianUtilizationPct).toBe(75); // 180 / (180 + 60)
    expect(payload.kpis.avgCsat).toBe(4); // (5 + 3) / 2
    expect(payload.kpis.npsScore).toBe(0); // 1 promoter - 1 detractor / 2 = 0
    expect(payload.kpis.totalActualCost).toBe(1850);
    expect(payload.kpis.customerRechargePending).toBe(650);
    expect(payload.kpis.checklistPassRatePct).toBe(50);
    expect(payload.kpis.signedFsrRatePct).toBe(50);
    expect(payload.kpis.activeFieldVisits).toBe(1);
    expect(payload.kpis.escalationsLast24h).toBe(1);
    expect(payload.kpis.expiringCertifications30d).toBe(2);

    // Paused ticket is NOT counted as breached on resolution
    expect(payload.slaBreakdown.resolution.met).toBe(2); // t1 + paused t3OpenOld
    expect(payload.slaBreakdown.resolution.breached).toBe(1); // t2

    // Backlog aging classifies 8-day-old ticket into D7_TO_14 with 1 paused & 1 critical/high
    const d7 = payload.backlogAging.find((b) => b.key === 'D7_TO_14');
    expect(d7?.count).toBe(1);
    expect(d7?.paused).toBe(1);
    expect(d7?.criticalOrHigh).toBe(1);

    // Technician scorecard
    expect(payload.technicianScorecards).toHaveLength(1);
    expect(payload.technicianScorecards[0].utilizationPct).toBe(75);
    expect(payload.technicianScorecards[0].billableRatioPct).toBe(75);
    expect(payload.technicianScorecards[0].laborCostEstimate).toBe(320); // 4h * 80

    // AMC contract health & margin
    expect(payload.contractProfitability[0].grossMargin).toBe(38000);
    expect(payload.contractProfitability[0].grossMarginPct).toBe(76);
    expect(payload.contractProfitability[0].health).toBe('WATCH'); // 33 days left

    // Repeat-failure asset watchlist
    expect(payload.repeatAssets[0].assetKey).toBe('CHILLER-01');
    expect(payload.repeatAssets[0].ticketCount).toBe(3);

    // Report sheets + XLSX workbook verification
    const ticketCostMap = new Map<string, number>([
      [t1.id, 1200],
      [t3OpenOld.id, 650],
    ]);
    const ticketCodeMap = new Map<string, string>([
      [t1.id, 'WO-1001'],
      [t2.id, 'WO-1002'],
      [t3OpenOld.id, 'WO-1003'],
    ]);
    const sheets = buildExecutiveReportSheets(
      payload,
      [t1, t2, t3OpenOld],
      costLines,
      ticketCostMap,
      ticketCodeMap
    );

    expect(sheets.executive_pack).toHaveLength(8);
    const xlsxBuf = buildXlsxWorkbookBuffer(sheets.executive_pack);
    expect(xlsxBuf.length).toBeGreaterThan(2000);

    const parsed = XLSX.read(xlsxBuf, { type: 'buffer' });
    expect(parsed.SheetNames).toContain('Executive Summary');
    expect(parsed.SheetNames).toContain('Work Orders');
    expect(parsed.SheetNames).toContain('Technician Scorecard');
    expect(parsed.SheetNames).toContain('AMC Profitability');
    const woRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(parsed.Sheets['Work Orders']);
    expect(woRows).toHaveLength(3);
    expect(woRows[0]['Request ID']).toBe('WO-1001');
  });

  it('neutralizes Excel formula-injection payloads and escapes RFC 4180 CSV cells', () => {
    expect(sanitizeCsvCell('=HYPERLINK("http://evil","click")')).toBe(`"'=HYPERLINK(""http://evil"",""click"")"`);
    expect(sanitizeCsvCell('+cmd|/C calc')).toBe(`'+cmd|/C calc`);
    expect(sanitizeCsvCell('-1+1')).toBe(`'-1+1`);
    expect(sanitizeCsvCell('@SUM(A1:A5)')).toBe(`'@SUM(A1:A5)`);
    expect(sanitizeCsvCell('Dubai, Marina "Tower A"')).toBe(`"Dubai, Marina ""Tower A"""`);

    const csv = buildCsvReport(
      [
        { header: 'Ticket', accessor: (r: { id: string; note: string }) => r.id },
        { header: 'Note', accessor: (r: { id: string; note: string }) => r.note },
      ],
      [{ id: 'WO-1', note: '=SUM(A1:A2), urgent' }]
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain(`"'=SUM(A1:A2), urgent"`);

    const sheetCsv = tabularSheetToCsv({
      name: 'Test',
      headers: ['A', 'B'],
      rows: [['safe', '=1+1']],
    });
    expect(sheetCsv).toContain("'=1+1");
  });
});
