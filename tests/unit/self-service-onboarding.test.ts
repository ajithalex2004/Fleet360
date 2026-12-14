import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  ONBOARDING_BILLING_PLANS,
  ONBOARDING_EDITION_TEMPLATES,
  defaultCurrencyForCountry,
  formatPlanPrice,
  isFreeEmailDomain,
  isValidCompanyDomain,
  normalizeCompanyDomain,
  parseCsvRows,
  parseDepartmentsCsv,
  parseSitesCsv,
  parseStaffInvitesCsv,
  sampleDepartmentsCsvForEdition,
  sampleSitesCsvForEdition,
} from '@/lib/onboarding/templates';
import { MODULE_BY_KEY, normalizeTenantModules } from '@/lib/modules';

const {
  mockRequireAuthorizedTenant,
  mockWithTenantRls,
  mockBootstrapWorkspace,
} = vi.hoisted(() => ({
  mockRequireAuthorizedTenant: vi.fn(),
  mockWithTenantRls: vi.fn(),
  mockBootstrapWorkspace: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: mockWithTenantRls,
}));
vi.mock('@/lib/tenant-context', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant-context')>('@/lib/tenant-context');
  return {
    ...actual,
    requireAuthorizedTenant: mockRequireAuthorizedTenant,
  };
});
vi.mock('@/lib/onboarding/bootstrap-workspace', () => ({
  bootstrapOnboardingWorkspace: mockBootstrapWorkspace,
}));

import { POST as setupPost } from '@/app/api/onboarding/setup/route';
import { POST as preVerifyDomainPost } from '@/app/api/tenants/pre-verify-domain/route';

describe('Self-Service Onboarding — Edition Templates & Dual-Currency Pricing', () => {
  it('defines all 4 edition templates with valid live modules and normalizable module lists', () => {
    expect(ONBOARDING_EDITION_TEMPLATES.map((t) => t.id)).toEqual([
      'edition-a-drayage',
      'edition-b-fsm',
      'edition-c-mobility',
      'enterprise-all',
    ]);

    for (const tpl of ONBOARDING_EDITION_TEMPLATES) {
      expect(tpl.defaultModules.length).toBeGreaterThanOrEqual(4);
      expect(tpl.starterDepartments.length).toBeGreaterThanOrEqual(4);
      expect(tpl.starterSites.length).toBeGreaterThanOrEqual(2);
      for (const modKey of tpl.defaultModules) {
        expect(MODULE_BY_KEY[modKey], `${tpl.id} module ${modKey} must exist`).toBeDefined();
      }
      const norm = normalizeTenantModules(tpl.defaultModules);
      expect(norm.ok).toBe(true);
    }
  });

  it('defaults GCC countries to AED and non-GCC countries to USD', () => {
    expect(defaultCurrencyForCountry('UAE')).toBe('aed');
    expect(defaultCurrencyForCountry('SAU')).toBe('aed');
    expect(defaultCurrencyForCountry('QAT')).toBe('aed');
    expect(defaultCurrencyForCountry('US')).toBe('usd');
    expect(defaultCurrencyForCountry('OTHER')).toBe('usd');

    const pro = ONBOARDING_BILLING_PLANS.find((p) => p.code === 'PROFESSIONAL')!;
    expect(formatPlanPrice(pro, 'aed')).toBe('AED 2,930/mo');
    expect(formatPlanPrice(pro, 'usd')).toBe('$799/mo');

    const trial = ONBOARDING_BILLING_PLANS.find((p) => p.code === 'TRIAL')!;
    expect(formatPlanPrice(trial, 'aed')).toContain('Free');
  });
});

describe('Self-Service Onboarding — RFC-4180 CSV Parsers', () => {
  it('handles quoted commas, escaped quotes, UTF-8 BOM and CRLF in parseCsvRows', () => {
    const csv = '\uFEFFname,code\r\n"Operations, Dispatch & ""Triage""",OPS-1\r\n"Fleet & Yard",FLEET\r\n';
    const rows = parseCsvRows(csv);
    expect(rows).toEqual([
      ['name', 'code'],
      ['Operations, Dispatch & "Triage"', 'OPS-1'],
      ['Fleet & Yard', 'FLEET'],
    ]);
  });

  it('round-trips sampleDepartmentsCsvForEdition & sampleSitesCsvForEdition for all 4 editions', () => {
    for (const tpl of ONBOARDING_EDITION_TEMPLATES) {
      const deptCsv = sampleDepartmentsCsvForEdition(tpl.id);
      const parsedDepts = parseDepartmentsCsv(deptCsv);
      expect(parsedDepts.errors).toEqual([]);
      expect(parsedDepts.rows).toHaveLength(tpl.starterDepartments.length);

      const siteCsv = sampleSitesCsvForEdition(tpl.id);
      const parsedSites = parseSitesCsv(siteCsv);
      expect(parsedSites.errors).toEqual([]);
      expect(parsedSites.rows).toHaveLength(tpl.starterSites.length);
    }
  });

  it('deduplicates departments, generates missing codes, and validates staff emails', () => {
    const deptRes = parseDepartmentsCsv('name,code\nWorkshop,\nworkshop,DUP\nFinance,FIN\n');
    expect(deptRes.rows).toEqual([
      { name: 'Workshop', code: 'WORKSHOP' },
      { name: 'Finance', code: 'FIN' },
    ]);

    const staffRes = parseStaffInvitesCsv(
      'email,first_name,last_name,role,department\n' +
        'ops@acme.ae,Sara,Ali,DISPATCHER,Workshop\n' +
        'OPS@ACME.AE,Dup,User,VIEWER,\n' +
        'not-an-email,Bad,Row,VIEWER,\n',
    );
    expect(staffRes.rows).toHaveLength(1);
    expect(staffRes.rows[0]).toEqual({
      email: 'ops@acme.ae',
      firstName: 'Sara',
      lastName: 'Ali',
      roleCode: 'DISPATCHER',
      departmentName: 'Workshop',
    });
    expect(staffRes.errors).toHaveLength(1);
  });
});

describe('POST /api/onboarding/setup — Auth, RBAC & Tenant Isolation', () => {
  beforeEach(() => {
    mockRequireAuthorizedTenant.mockReset();
    mockWithTenantRls.mockReset();
    mockBootstrapWorkspace.mockReset();
  });

  it('returns 401 when unauthenticated', async () => {
    mockRequireAuthorizedTenant.mockReturnValueOnce({ ok: false, status: 401, error: 'Unauthorized' });
    const req = new NextRequest('https://fleet360.test/api/onboarding/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ departments: [{ name: 'Ops', code: 'OPS' }] }),
    });
    const res = await setupPost(req);
    expect(res.status).toBe(401);
    expect(mockBootstrapWorkspace).not.toHaveBeenCalled();
  });

  it('returns 403 for non-admin staff roles', async () => {
    mockRequireAuthorizedTenant.mockReturnValueOnce({
      ok: true,
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'VIEWER',
    });
    const req = new NextRequest('https://fleet360.test/api/onboarding/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ departments: [{ name: 'Ops', code: 'OPS' }] }),
    });
    const res = await setupPost(req);
    expect(res.status).toBe(403);
    expect(mockBootstrapWorkspace).not.toHaveBeenCalled();
  });

  it('strips spoofed tenantId and runs workspace bootstrap strictly for session tenant', async () => {
    mockRequireAuthorizedTenant.mockReturnValueOnce({
      ok: true,
      tenantId: 'tenant-real-123',
      userId: 'admin-user-1',
      role: 'TENANT_ADMIN',
    });
    mockWithTenantRls.mockImplementationOnce(async (_p: unknown, _t: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRawUnsafe: vi.fn().mockResolvedValueOnce([
          { email: 'admin@acme.ae', first_name: 'Nadia', last_name: 'Khan' },
        ]),
      }),
    );
    mockBootstrapWorkspace.mockResolvedValueOnce({
      departmentsCreated: 2,
      customersCreated: 1,
      sitesCreated: 1,
      staffInvited: 1,
      staffInviteLinks: [],
      customersInvited: 0,
      customerInviteLinks: [],
      warnings: [],
    });

    const req = new NextRequest('https://fleet360.test/api/onboarding/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'attacker-tenant',
        departments: [{ name: 'Dispatch', code: 'DISP' }, { name: 'Fleet', code: 'FLT' }],
        sites: [{ customerName: 'Acme Corp', siteName: 'JAFZA Hub', city: 'Dubai' }],
        staffInvites: [{ email: 'ops@acme.ae', firstName: 'Omar', roleCode: 'DISPATCHER' }],
      }),
    });

    const res = await setupPost(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.setupSummary.departmentsCreated).toBe(2);
    expect(mockBootstrapWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-real-123',
        actorUserId: 'admin-user-1',
        actorEmail: 'admin@acme.ae',
      }),
    );
  });
});

describe('Self-Service Onboarding — Company Domain & Free Email Provider Guard', () => {
  it('validates corporate domains including multi-part ccTLDs and rejects free providers', () => {
    expect(normalizeCompanyDomain('https://www.EXLSolutions.co.ae/login')).toBe('exlsolutions.co.ae');
    expect(isValidCompanyDomain('exlsolutions.ae')).toBe(true);
    expect(isValidCompanyDomain('logistics.co.ae')).toBe(true);
    expect(isValidCompanyDomain('not-a-domain')).toBe(false);

    expect(isFreeEmailDomain('gmail.com')).toBe(true);
    expect(isFreeEmailDomain('yahoo.ae')).toBe(true);
    expect(isFreeEmailDomain('mail.outlook.com')).toBe(true);
    expect(isFreeEmailDomain('icloud.com')).toBe(true);
    expect(isFreeEmailDomain('exlsolutions.ae')).toBe(false);
    expect(isFreeEmailDomain('mygmailcompany.com')).toBe(false);
  });

  it('POST /api/tenants/pre-verify-domain rejects free consumer domains with HTTP 400', async () => {
    for (const domain of ['gmail.com', 'yahoo.ae', 'outlook.com']) {
      const req = new NextRequest('https://fleet360.test/api/tenants/pre-verify-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain }),
      });
      const res = await preVerifyDomainPost(req);
      const json = await res.json();
      expect(res.status, `${domain} should be rejected`).toBe(400);
      expect(String(json.error).toLowerCase()).toContain('company domain');
    }
  });
});
