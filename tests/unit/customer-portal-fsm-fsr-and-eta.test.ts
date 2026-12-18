/**
 * Unit tests for Customer Portal signed FSR PDF downloads (tenant & customer isolation)
 * and Customer Portal live ETA / Field Service Report request hydration.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

import { NextRequest, NextResponse } from 'next/server';

const mockRequireCustomerPortal = vi.fn();
const mockQueryRawUnsafe = vi.fn();
const mockExecuteRawUnsafe = vi.fn();
const mockGetServiceReportPdfBundle = vi.fn();
const mockRenderPdf = vi.fn();
const mockLogAudit = vi.fn();

vi.mock('@/lib/customer-portal/session', () => ({
  requireCustomerPortal: (...args: unknown[]) => mockRequireCustomerPortal(...args),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {},
}));

vi.mock('@/lib/rls', () => ({
  withTenantRls: async (_prisma: unknown, _tenantId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRawUnsafe: (...args: unknown[]) => mockQueryRawUnsafe(...args),
      $executeRawUnsafe: (...args: unknown[]) => mockExecuteRawUnsafe(...args),
    }),
}));

vi.mock('@/lib/service-tickets/dispatch-db', () => ({
  getServiceReportPdfBundle: (...args: unknown[]) => mockGetServiceReportPdfBundle(...args),
}));

vi.mock('@/lib/pdf/render', () => ({
  renderPdf: (...args: unknown[]) => mockRenderPdf(...args),
}));

vi.mock('@/lib/pdf/templates/field-service-report', () => ({
  FieldServiceReportPdf: () => null,
}));

vi.mock('@/lib/audit', () => ({
  logAudit: (...args: unknown[]) => mockLogAudit(...args),
}));

vi.mock('@/lib/sentry', () => ({
  captureException: vi.fn(),
}));

vi.mock('@/lib/service-tickets/history-actors', () => ({
  resolveHistoryActors: async (_tx: unknown, tickets: unknown[]) => tickets,
}));

vi.mock('@/lib/service-tickets/customer-context', () => ({
  resolveTechnician: async () => ({ name: 'Alex', email: 'alex@exlsolutions.ae', mobile: '+971501112233' }),
}));

import { GET as portalFsrPdfGET } from '@/app/api/customer-portal/fsm/reports/[id]/pdf/route';
import { getCustomerRequest, listCustomerRequests } from '@/lib/customer-portal/requests';

const TENANT_ID = '35ad69c6-0451-4210-8ec3-01472c902e15';
const CUST_SAFEWAY = 'e0aca62b-bd70-420e-8cef-6674d0dbbe71';
const CUST_EIN360 = 'fefec971-841c-4cd8-8b3a-f1eb8119a624';
const REPORT_ID = '5ca552cb-6f99-4147-9b05-2da9154adc3c';
const TICKET_ID = '43b89e77-9ed8-45d3-9d25-3ed1f48c1664';

describe('Customer Portal FSR PDF download (/api/customer-portal/fsm/reports/[id]/pdf)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 when unauthenticated', async () => {
    mockRequireCustomerPortal.mockResolvedValue(
      NextResponse.json({ ok: false, error: 'Not signed in' }, { status: 401 }),
    );
    const req = new NextRequest(`http://localhost:3000/api/customer-portal/fsm/reports/${REPORT_ID}/pdf`);
    const res = await portalFsrPdfGET(req, { params: Promise.resolve({ id: REPORT_ID }) });
    expect(res.status).toBe(401);
    expect(mockQueryRawUnsafe).not.toHaveBeenCalled();
  });

  it('rejects non-UUID report IDs with 404 before querying DB', async () => {
    mockRequireCustomerPortal.mockResolvedValue({
      tenantId: TENANT_ID,
      customerId: CUST_SAFEWAY,
      user: { id: 'u1', email: 'info@stsae.com', fullName: 'Renju', role: 'ADMIN' },
    });
    const req = new NextRequest('http://localhost:3000/api/customer-portal/fsm/reports/not-a-uuid/pdf');
    const res = await portalFsrPdfGET(req, { params: Promise.resolve({ id: 'not-a-uuid' }) });
    expect(res.status).toBe(404);
    expect(mockQueryRawUnsafe).not.toHaveBeenCalled();
  });

  it('blocks cross-customer access with 404 (EIN360 cannot download Safeway FSR)', async () => {
    mockRequireCustomerPortal.mockResolvedValue({
      tenantId: TENANT_ID,
      customerId: CUST_EIN360,
      user: { id: 'u2', email: 'fsm@ein360.ae', fullName: 'EIN360 Ops', role: 'ADMIN' },
    });
    // Ownership SQL returns empty because ticket.customer_id !== CUST_EIN360
    mockQueryRawUnsafe.mockResolvedValueOnce([]);

    const req = new NextRequest(`http://localhost:3000/api/customer-portal/fsm/reports/${REPORT_ID}/pdf?download=1`);
    const res = await portalFsrPdfGET(req, { params: Promise.resolve({ id: REPORT_ID }) });
    expect(res.status).toBe(404);
    expect(mockGetServiceReportPdfBundle).not.toHaveBeenCalled();
    expect(mockRenderPdf).not.toHaveBeenCalled();
  });

  it('streams binary PDF with attachment filename when customer owns the report', async () => {
    mockRequireCustomerPortal.mockResolvedValue({
      tenantId: TENANT_ID,
      customerId: CUST_SAFEWAY,
      user: { id: 'u1', email: 'info@stsae.com', fullName: 'Renju', role: 'ADMIN' },
    });
    mockQueryRawUnsafe.mockResolvedValueOnce([{ id: REPORT_ID }]);
    mockGetServiceReportPdfBundle.mockResolvedValueOnce({
      report: { id: REPORT_ID, reportNumber: 'FSR-2026-0002-UC1' },
      pdfData: { id: REPORT_ID, reportNumber: 'FSR-2026-0002-UC1' },
      customerEmail: 'info@stsae.com',
    });
    mockRenderPdf.mockResolvedValueOnce(Buffer.from('%PDF-1.4\n%fake-pdf-body'));

    const req = new NextRequest(`http://localhost:3000/api/customer-portal/fsm/reports/${REPORT_ID}/pdf?download=1`);
    const res = await portalFsrPdfGET(req, { params: Promise.resolve({ id: REPORT_ID }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="FSR-2026-0002-UC1.pdf"');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.toString('utf8').startsWith('%PDF-')).toBe(true);
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        entityType: 'FsmServiceReport',
        entityId: REPORT_ID,
        action: 'EXPORT',
      }),
    );
  });
});

describe('Customer Portal request hydration (trackingUrl, live ETA, signed FSRs)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sampleTicketRow = {
    id: TICKET_ID,
    tenant_id: TENANT_ID,
    ticket_type: 'FSM_REACT_DIAGNOSTIC',
    readable_id: 'FSM-SR-CORP0001-260001',
    requestor_id: 'req-1',
    requestor_name: 'Renju',
    vehicle_id: null,
    related_driver_id: null,
    title: 'MDB-04 Chiller Feeder Breaker Tripped',
    description: 'Emergency repair',
    priority: 'Critical',
    status: 'In Progress',
    due_date: null,
    assigned_to: 'alex@exlsolutions.ae',
    maintenance_request_id: null,
    history: [{ status: 'In Progress', date: '2026-12-03T08:00:00Z', actorName: 'Alex' }],
    attachments: [],
    comments: [],
    custom_fields: {
      trackingToken: '55555a1cf35244cc8d56a8ef6f47d21c',
      siteName: 'Safeway Deira Main Depot',
    },
    created_at: '2026-12-03T07:00:00Z',
    updated_at: '2026-12-03T08:15:00Z',
    customer_id: CUST_SAFEWAY,
    customer_site_id: 'site-1',
    asset_id: null,
    request_channel: 'CUSTOMER_PORTAL',
    service_needed_at: null,
    entitlement_type: 'AMC',
    contract_id: null,
    entitlement_resolution: null,
  };

  it('attaches trackingUrl and signed FSR PDF links on listCustomerRequests', async () => {
    mockQueryRawUnsafe
      .mockResolvedValueOnce([sampleTicketRow])
      .mockResolvedValueOnce([
        {
          id: REPORT_ID,
          ticket_id: TICKET_ID,
          visit_id: 'visit-1',
          report_number: 'FSR-2026-0002-UC1',
          work_performed: 'Replaced MCB and tested load',
          customer_signer_name: 'Renju',
          signed_at: '2026-12-03T09:00:00Z',
          created_at: '2026-12-03T09:00:00Z',
        },
      ]);

    const list = await listCustomerRequests(TENANT_ID, CUST_SAFEWAY, { scope: 'all' });
    expect(list).toHaveLength(1);
    expect(list[0].trackingUrl).toBe('/track-ticket/55555a1cf35244cc8d56a8ef6f47d21c');
    expect(list[0].serviceReports).toHaveLength(1);
    expect(list[0].serviceReports[0]).toMatchObject({
      reportNumber: 'FSR-2026-0002-UC1',
      customerSignerName: 'Renju',
      pdfUrl: `/api/customer-portal/fsm/reports/${REPORT_ID}/pdf`,
    });
  });

  it('computes liveEtaMinutes on getCustomerRequest when lead technician is EN_ROUTE with fresh GPS', async () => {
    mockQueryRawUnsafe
      .mockResolvedValueOnce([sampleTicketRow]) // readTickets
      .mockResolvedValueOnce([]) // loadReportsForTickets
      .mockResolvedValueOnce([
        {
          id: 'visit-1',
          visit_number: 1,
          status: 'EN_ROUTE',
          scheduled_start_at: '2026-12-03T09:00:00Z',
          scheduled_end_at: '2026-12-03T11:00:00Z',
          arrival_window_start: null,
          arrival_window_end: null,
          en_route_at: '2026-12-03T08:40:00Z',
          arrived_at: null,
          completed_at: null,
          site_lat: 25.2697,
          site_lng: 55.3095,
          lead_tech_name: 'Alex',
          tech_lat: 25.2048,
          tech_lng: 55.2708,
          tech_loc_at: new Date().toISOString(),
        },
      ]);

    const detail = await getCustomerRequest(TENANT_ID, CUST_SAFEWAY, TICKET_ID);
    expect(detail).not.toBeNull();
    expect(detail?.trackingUrl).toBe('/track-ticket/55555a1cf35244cc8d56a8ef6f47d21c');
    expect(detail?.latestVisit?.status).toBe('EN_ROUTE');
    expect(detail?.latestVisit?.leadTechnicianName).toBe('Alex');
    expect(detail?.latestVisit?.distanceKm).toBeGreaterThan(5);
    expect(detail?.latestVisit?.liveEtaMinutes).toBeGreaterThan(10);
  });
});
