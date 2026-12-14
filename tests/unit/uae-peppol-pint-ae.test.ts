import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  evaluatePintAeReadiness,
  generatePeppolUaeInvoiceXml,
  validatePintAeInvoice,
  type PeppolInvoiceData,
} from '@/lib/finance/peppol-e-invoice';
import {
  PEPPOL_ASP_CATALOG,
  decryptAspSecret,
  encryptAspSecret,
  generateAspWebhookSecret,
  hashAspWebhookSecret,
  parseAspWebhookPayload,
  pollAspTransmissionStatus,
  testAspConnection,
  transmitViaAspConnector,
  type AspConnectorRuntimeConfig,
} from '@/lib/finance/peppol-asp-connector';

const {
  mockRequireAuthorizedTenant,
  mockWithTenantRls,
  mockWithWebhookTenant,
  mockUpsertConnector,
  mockApplyStatusUpdate,
} = vi.hoisted(() => ({
  mockRequireAuthorizedTenant: vi.fn(),
  mockWithTenantRls: vi.fn(),
  mockWithWebhookTenant: vi.fn(),
  mockUpsertConnector: vi.fn(),
  mockApplyStatusUpdate: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: mockWithTenantRls,
  withWebhookTenant: mockWithWebhookTenant,
}));
vi.mock('@/lib/tenant-context', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant-context')>('@/lib/tenant-context');
  return {
    ...actual,
    requireAuthorizedTenant: mockRequireAuthorizedTenant,
  };
});
vi.mock('@/lib/finance/peppol-db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/finance/peppol-db')>('@/lib/finance/peppol-db');
  return {
    ...actual,
    upsertActiveAspConnector: mockUpsertConnector,
    applyTransmissionStatusUpdate: mockApplyStatusUpdate,
  };
});

import { PUT as connectorPut } from '@/app/api/finance/peppol/connector/route';
import { POST as webhookPost } from '@/app/api/finance/peppol/webhook/[provider]/route';

const validUaeInvoice: PeppolInvoiceData = {
  invoiceNumber: 'INV-202612-0042',
  issueDate: '2026-12-14',
  supplyDate: '2026-12-14',
  dueDate: '2027-01-13',
  invoiceTypeCode: '380',
  currency: 'AED',
  seller: {
    name: 'EXL Fleet Logistics LLC',
    nameAr: 'إي إكس إل لوجستيكس ذ.م.م',
    trn: '100456789012345',
    crn: 'CN-778899',
    crnSchemeId: 'DED Dubai',
    endpointId: '100456789012345',
    endpointSchemeId: '0235',
    address: {
      street: 'Sheikh Zayed Road, Business Bay Tower',
      city: 'Dubai',
      state: 'AE-DU',
      postalCode: '12345',
      countryCode: 'AE',
    },
  },
  buyer: {
    name: 'Al Futtaim Logistics LLC',
    trn: '100987654321003',
    endpointId: '100987654321003',
    endpointSchemeId: '0235',
    address: {
      street: 'Jebel Ali Free Zone South',
      city: 'Dubai',
      state: 'AE-DU',
      countryCode: 'AE',
    },
  },
  lines: [
    {
      id: 1,
      name: '40ft Container Port Drayage Jebel Ali -> DIP',
      quantity: 2,
      unitCode: 'C62',
      unitPrice: 1000,
      netAmount: 2000,
      vatRatePercent: 5,
      vatAmount: 100,
      taxCategoryCode: 'S',
    },
  ],
};

describe('UAE Peppol PINT-AE UBL 2.1 XML & Mandatory TRN/Address Validation', () => {
  it('generates valid UBL 2.1 <Invoice> for Tax Invoice (380) and UBL 2.1 <CreditNote> for Credit Note (381)', () => {
    const inv = generatePeppolUaeInvoiceXml(validUaeInvoice, { strict: true });
    expect(inv.isValid).toBe(true);
    expect(inv.xml).toContain('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"');
    expect(inv.xml).toContain('<cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1</cbc:CustomizationID>');
    expect(inv.xml).toContain('<cbc:InvoiceTypeCode listID="UNCL1001">380</cbc:InvoiceTypeCode>');
    expect(inv.xml).toContain('<cac:InvoiceLine>');
    expect(inv.xml).toContain('<cbc:InvoicedQuantity');
    expect(inv.digestHash).toMatch(/^[a-f0-9]{64}$/);

    const cn = generatePeppolUaeInvoiceXml(
      {
        ...validUaeInvoice,
        invoiceNumber: 'CN-202612-0007',
        invoiceTypeCode: '381',
        billingReference: { invoiceNumber: 'INV-202612-0042', issueDate: '2026-12-14' },
      },
      { strict: true },
    );
    expect(cn.isValid).toBe(true);
    expect(cn.xml).toContain('<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"');
    expect(cn.xml).toContain('<cbc:CreditNoteTypeCode listID="UNCL1001">381</cbc:CreditNoteTypeCode>');
    expect(cn.xml).toContain('<cac:CreditNoteLine>');
    expect(cn.xml).toContain('<cbc:CreditedQuantity');
    expect(cn.xml).toContain('<cac:BillingReference>');
    expect(cn.xml).toContain('<cbc:ID>INV-202612-0042</cbc:ID>');
    // UBL 2.1 CreditNote XSD forbids cbc:DueDate on root
    expect(cn.xml).not.toContain('<cbc:DueDate>');
  });

  it('strictly rejects missing/invalid UAE TRN, placeholder street, invalid Emirate ISO, and Credit Note without BillingReference', () => {
    const bad = validatePintAeInvoice(
      {
        ...validUaeInvoice,
        invoiceTypeCode: '381',
        billingReference: undefined,
        seller: {
          ...validUaeInvoice.seller,
          trn: '999000111222333',
          address: { street: '—', city: 'UnknownTown', state: 'AE-XX', countryCode: 'AE' },
        },
        buyer: {
          ...validUaeInvoice.buyer,
          trn: '12345',
          address: { street: 'N/A', city: '', countryCode: 'AE' },
        },
      },
      { strict: true },
    );

    expect(bad.isValid).toBe(false);
    expect(bad.errors.some((e) => e.includes('IBR-AE-01'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('IBR-AE-02'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('IBR-AE-03'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('IBR-AE-04'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('IBR-AE-08'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('IBR-AE-10'))).toBe(true);

    const readiness = evaluatePintAeReadiness(validUaeInvoice);
    expect(readiness.ready).toBe(true);
    expect(readiness.checks.every((c) => c.passed)).toBe(true);
  });
});

describe('UAE MoF Accredited Service Provider (ASP) Connector Engine', () => {
  it('encrypts & decrypts ASP secrets with AES-256-GCM and hashes webhook keys cleanly', () => {
    const enc = encryptAspSecret('pagero_live_secret_987654321');
    expect(enc).toBeTruthy();
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain('pagero_live_secret');
    expect(decryptAspSecret(enc)).toBe('pagero_live_secret_987654321');
    // Tampering fails authentication tag
    expect(decryptAspSecret(`${enc}tampered`)).toBeNull();

    const wh = generateAspWebhookSecret();
    expect(wh.plainKey.startsWith('f360_asp_')).toBe(true);
    expect(hashAspWebhookSecret(wh.plainKey)).toBe(wh.keyHash);
    expect(PEPPOL_ASP_CATALOG.map((p) => p.id)).toContain('PAGERO');
    expect(PEPPOL_ASP_CATALOG.map((p) => p.id)).toContain('AVALARA');
  });

  it('clears valid Invoice (380) & Credit Note (381) via UAE_MOF_SANDBOX and rejects malformed XML', async () => {
    const cn = generatePeppolUaeInvoiceXml(
      {
        ...validUaeInvoice,
        invoiceNumber: 'CN-202612-0009',
        invoiceTypeCode: '381',
        billingReference: { invoiceNumber: 'INV-202612-0042', issueDate: '2026-12-14' },
      },
      { strict: true },
    );
    const sandboxCfg: AspConnectorRuntimeConfig = {
      id: null,
      provider: 'UAE_MOF_SANDBOX',
      environment: 'SANDBOX',
      displayName: 'UAE MoF Sandbox',
      apiBaseUrl: 'https://sandbox.peppol.fleet360.local/uae/pint-ae/v1/documents',
      authUrl: null,
      clientId: null,
      clientSecret: null,
      apiKey: null,
      peppolParticipantId: '0235:100456789012345',
    };

    const okOutcome = await transmitViaAspConnector(sandboxCfg, {
      submissionId: 'PEPPOL-AE-TEST-1',
      documentNumber: 'CN-202612-0009',
      documentTypeCode: '381',
      xml: cn.xml!,
      xmlSha256: cn.digestHash!,
      sellerEndpoint: '0235:100456789012345',
      buyerEndpoint: '0235:100987654321003',
      currency: 'AED',
      totalAmount: 2100,
      vatAmount: 100,
    });
    expect(okOutcome.ok).toBe(true);
    expect(okOutcome.ftaStatus).toBe('CLEARED');
    expect(okOutcome.peppolStatus).toBe('FTA_CLEARED');
    expect(okOutcome.ftaClearanceId).toMatch(/^FTA-TDDS-AE-SBX-381-/);

    const rejected = await transmitViaAspConnector(sandboxCfg, {
      submissionId: 'PEPPOL-AE-TEST-BAD',
      documentNumber: 'CN-BAD',
      documentTypeCode: '381',
      xml: '<BrokenXml />',
      xmlSha256: 'deadbeef',
      sellerEndpoint: '0235:100456789012345',
      buyerEndpoint: 'B2C',
      currency: 'AED',
      totalAmount: 100,
      vatAmount: 5,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.ftaStatus).toBe('REJECTED');
  });

  it('authenticates Pagero via OAuth2 client_credentials, submits UBL XML, and polls FTA status', async () => {
    const inv = generatePeppolUaeInvoiceXml(validUaeInvoice, { strict: true });
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers });

      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pagero_tok_abc', token_type: 'Bearer' }), { status: 200 });
      }
      if (method === 'POST' && url.includes('/file/v1/files')) {
        return new Response(
          JSON.stringify({ fileId: 'PAG-FILE-991', status: 'REPORTED', ftaClearanceId: 'FTA-AE-PAG-991' }),
          { status: 201 },
        );
      }
      if (method === 'GET' && url.includes('/file/v1/files/PAG-FILE-991')) {
        return new Response(
          JSON.stringify({ id: 'PAG-FILE-991', ftaStatus: 'CLEARED', ftaClearanceId: 'FTA-AE-PAG-991' }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const pageroCfg: AspConnectorRuntimeConfig = {
      id: 'conn-1',
      provider: 'PAGERO',
      environment: 'SANDBOX',
      displayName: 'Pagero Sandbox',
      apiBaseUrl: 'https://api-test.pageroonline.com/file/v1/files',
      authUrl: 'https://auth-test.pageroonline.com/oauth2/token',
      clientId: 'pagero-client-1',
      clientSecret: 'pagero-secret-xyz',
      apiKey: null,
      peppolParticipantId: '0235:100456789012345',
    };

    const health = await testAspConnection(pageroCfg, mockFetch);
    expect(health.ok).toBe(true);
    expect(health.status).toBe('HEALTHY');

    const txRes = await transmitViaAspConnector(
      pageroCfg,
      {
        submissionId: 'PEPPOL-AE-PAG-1',
        documentNumber: validUaeInvoice.invoiceNumber,
        documentTypeCode: '380',
        xml: inv.xml!,
        xmlSha256: inv.digestHash!,
        sellerEndpoint: '0235:100456789012345',
        buyerEndpoint: '0235:100987654321003',
        currency: 'AED',
        totalAmount: 2100,
        vatAmount: 100,
      },
      mockFetch,
    );
    expect(txRes.ok).toBe(true);
    expect(txRes.aspDocumentId).toBe('PAG-FILE-991');
    expect(txRes.ftaClearanceId).toBe('FTA-AE-PAG-991');

    const postCall = calls.find((c) => c.method === 'POST' && c.url.includes('/file/v1/files'));
    expect(postCall?.headers['Authorization']).toBe('Bearer pagero_tok_abc');
    expect(postCall?.headers['X-Peppol-Profile']).toBe('urn:peppol:pint:billing-1@ae-1');

    const poll = await pollAspTransmissionStatus(
      pageroCfg,
      {
        submissionId: 'PEPPOL-AE-PAG-1',
        aspDocumentId: 'PAG-FILE-991',
        ftaClearanceId: 'FTA-AE-PAG-991',
        peppolStatus: 'FTA_REPORTED',
        ftaStatus: 'REPORTED',
        documentTypeCode: '380',
        xmlSha256: inv.digestHash!,
      },
      mockFetch,
    );
    expect(poll.ok).toBe(true);
    expect(poll.ftaStatus).toBe('CLEARED');
  });

  it('blocks SSRF private/metadata URLs during ASP transmission and parses webhook status payloads', async () => {
    const ssrfCfg: AspConnectorRuntimeConfig = {
      id: 'conn-ssrf',
      provider: 'CUSTOM_AS4',
      environment: 'PRODUCTION',
      displayName: 'Bad ASP',
      apiBaseUrl: 'http://169.254.169.254/latest/meta-data',
      authUrl: null,
      clientId: null,
      clientSecret: null,
      apiKey: 'secret-token',
      peppolParticipantId: null,
    };
    const out = await transmitViaAspConnector(ssrfCfg, {
      submissionId: 'SUB-1',
      documentNumber: 'INV-1',
      documentTypeCode: '380',
      xml: '<Invoice/>',
      xmlSha256: 'abc',
      sellerEndpoint: '0235:100456789012345',
      buyerEndpoint: 'B2C',
      currency: 'AED',
      totalAmount: 100,
      vatAmount: 5,
    });
    expect(out.ok).toBe(false);
    expect(out.errorDetails).toContain('Invalid or disallowed ASP endpoint URL');

    const ev = parseAspWebhookPayload('PAGERO', {
      fileId: 'PAG-FILE-991',
      ftaStatus: 'FTA_CLEARED',
      clearanceId: 'FTA-TDDS-AE-991',
    });
    expect(ev.aspDocumentId).toBe('PAG-FILE-991');
    expect(ev.ftaStatus).toBe('CLEARED');
    expect(ev.peppolStatus).toBe('FTA_CLEARED');
    expect(ev.ftaClearanceId).toBe('FTA-TDDS-AE-991');
  });
});

describe('UAE Peppol API Routes — Auth, RBAC, SSRF & Webhook Tenant Isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('PUT /api/finance/peppol/connector enforces auth (401), RBAC (403), and SSRF check (422)', async () => {
    mockRequireAuthorizedTenant.mockReturnValueOnce({ ok: false, status: 401, error: 'Unauthorized' });
    const r401 = await connectorPut(
      new NextRequest('https://fleet360.test/api/finance/peppol/connector', { method: 'PUT', body: '{}' }),
    );
    expect(r401.status).toBe(401);

    mockRequireAuthorizedTenant.mockReturnValueOnce({
      ok: true,
      tenantId: 'tenant-1',
      userId: 'driver-1',
      role: 'DRIVER',
    });
    const r403 = await connectorPut(
      new NextRequest('https://fleet360.test/api/finance/peppol/connector', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'PAGERO', environment: 'SANDBOX' }),
      }),
    );
    expect(r403.status).toBe(403);

    mockRequireAuthorizedTenant.mockReturnValueOnce({
      ok: true,
      tenantId: 'tenant-1',
      userId: 'admin-1',
      role: 'TENANT_ADMIN',
    });
    const r422 = await connectorPut(
      new NextRequest('https://fleet360.test/api/finance/peppol/connector', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'CUSTOM_AS4',
          environment: 'PRODUCTION',
          apiBaseUrl: 'http://127.0.0.1:8080/internal',
        }),
      }),
    );
    expect(r422.status).toBe(422);
  });

  it('POST /api/finance/peppol/webhook/[provider] enforces provider validation, secret check, and tenant RLS', async () => {
    const r400 = await webhookPost(
      new NextRequest('https://fleet360.test/api/finance/peppol/webhook/unknownvendor', {
        method: 'POST',
        body: '{}',
      }),
      { params: Promise.resolve({ provider: 'unknownvendor' }) },
    );
    expect(r400.status).toBe(400);

    const r401Missing = await webhookPost(
      new NextRequest('https://fleet360.test/api/finance/peppol/webhook/pagero', {
        method: 'POST',
        body: '{}',
      }),
      { params: Promise.resolve({ provider: 'pagero' }) },
    );
    expect(r401Missing.status).toBe(401);

    mockWithWebhookTenant.mockResolvedValueOnce(null);
    const r401Bad = await webhookPost(
      new NextRequest('https://fleet360.test/api/finance/peppol/webhook/pagero', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-peppol-webhook-key': 'wrong-key' },
        body: JSON.stringify({ submissionId: 'SUB-1', status: 'CLEARED' }),
      }),
      { params: Promise.resolve({ provider: 'pagero' }) },
    );
    expect(r401Bad.status).toBe(401);

    // Valid SHA-256 matched webhook updates the transmission inside withWebhookTenant
    mockApplyStatusUpdate.mockResolvedValueOnce({
      id: 'tx-1',
      peppol_status: 'FTA_CLEARED',
      fta_status: 'CLEARED',
      fta_clearance_id: 'FTA-TDDS-AE-777',
    });
    mockWithWebhookTenant.mockImplementationOnce(
      async (
        _prisma: unknown,
        _lookup: unknown,
        run: (ctx: { tx: unknown; tenantId: string }) => Promise<unknown>,
      ) =>
        run({
          tenantId: 'tenant-real',
          tx: {
            $queryRawUnsafe: vi.fn().mockResolvedValueOnce([
              { id: 'tx-1', submission_id: 'SUB-777', source_table: 'FINANCE_INVOICE', source_id: 'inv-1' },
            ]),
          },
        }),
    );

    const r200 = await webhookPost(
      new NextRequest('https://fleet360.test/api/finance/peppol/webhook/pagero', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-peppol-webhook-key': 'f360_asp_validkey' },
        body: JSON.stringify({
          tenantId: 'attacker-tenant',
          submissionId: 'SUB-777',
          ftaStatus: 'CLEARED',
          ftaClearanceId: 'FTA-TDDS-AE-777',
        }),
      }),
      { params: Promise.resolve({ provider: 'pagero' }) },
    );
    const json = await r200.json();
    expect(r200.status).toBe(200);
    expect(json.ftaStatus).toBe('CLEARED');
    expect(json.ftaClearanceId).toBe('FTA-TDDS-AE-777');
    expect(mockApplyStatusUpdate).toHaveBeenCalledWith(
      expect.anything(),
      'tenant-real',
      expect.objectContaining({ id: 'tx-1' }),
      expect.objectContaining({ ftaStatus: 'CLEARED', actor: 'webhook:pagero' }),
    );
  });
});
