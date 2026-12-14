/**
 * src/lib/onboarding/templates.ts
 *
 * Canonical Self-Service Onboarding templates, Edition A/B/C bundles,
 * AED/USD Stripe plan pricing, and RFC-4180 CSV parsers for Departments,
 * Customer Entities / Sites, and Staff / Customer Invitations.
 *
 * React-agnostic and Prisma-agnostic — shared across `/onboarding` UI,
 * `POST /api/tenants/provision`, `POST /api/onboarding/setup`, and tests.
 */

import {
  EDITION_BY_ID,
  EDITION_C_EXPANSION_PACKS,
  EDITION_C_MODULE_KEYS,
  type EditionCExpansionPackId,
  type EditionId,
} from '@/lib/editions';
import type { ModuleKey } from '@/lib/modules';

export type OnboardingEditionId = EditionId | 'enterprise-all';
export type BillingCurrency = 'aed' | 'usd';
export type OnboardingPlanCode = 'TRIAL' | 'STANDARD' | 'PROFESSIONAL' | 'ENTERPRISE';

export interface OnboardingDepartmentRow {
  name: string;
  code: string;
}

export interface OnboardingSiteRow {
  customerName: string;
  siteName: string;
  siteCode: string;
  address: string;
  city: string;
  contactPerson: string;
  contactMobile: string;
  contactEmail: string;
}

export interface OnboardingStaffInviteRow {
  email: string;
  firstName: string;
  lastName: string;
  roleCode: string;
  departmentName: string;
}

export interface OnboardingCustomerInviteRow {
  customerName: string;
  email: string;
  fullName: string;
  phone: string;
  portalScope: 'FSM' | 'TRANSPORT' | 'BOTH';
}

export interface OnboardingEditionTemplate {
  id: OnboardingEditionId;
  badge: string;
  name: string;
  shortName: string;
  tagline: string;
  idealFor: string;
  accent: 'blue' | 'violet' | 'emerald' | 'amber';
  defaultModules: readonly ModuleKey[];
  supportsExpansionPacks?: boolean;
  defaultExpansionPacks?: readonly EditionCExpansionPackId[];
  defaultPortalScope: 'FSM' | 'TRANSPORT' | 'BOTH';
  starterDepartments: readonly OnboardingDepartmentRow[];
  starterSites: readonly OnboardingSiteRow[];
  suggestedStaffRoles: ReadonlyArray<{ code: string; label: string }>;
}

const ALL_ENTERPRISE_MODULES: readonly ModuleKey[] = Array.from(
  new Set<ModuleKey>([
    ...EDITION_BY_ID['edition-a-drayage'].modules,
    ...EDITION_BY_ID['edition-b-fsm'].modules,
    ...EDITION_C_MODULE_KEYS,
    'finance',
    'reports',
  ]),
);

export const ONBOARDING_EDITION_TEMPLATES: readonly OnboardingEditionTemplate[] = [
  {
    id: 'edition-a-drayage',
    badge: 'Edition A',
    name: 'Port & Container Drayage OS',
    shortName: 'Edition A · Drayage',
    tagline:
      'Dubai Trade / ATLP e-Tokens, 2x20FT bogie & street-turn dispatch, demurrage radar, driver mobile app & UAE 5% VAT billing.',
    idealFor: 'Port haulers, container transport, JAFZA / KIZAD 3PLs',
    accent: 'blue',
    defaultModules: EDITION_BY_ID['edition-a-drayage'].modules,
    defaultPortalScope: 'TRANSPORT',
    starterDepartments: [
      { name: 'Port Operations & Dispatch', code: 'OPS-PORT' },
      { name: 'Fleet & Drivers', code: 'FLEET' },
      { name: 'Customs & Demurrage Control', code: 'CUSTOMS' },
      { name: 'Finance & VAT Billing', code: 'FIN' },
    ],
    starterSites: [
      {
        customerName: 'Anchor Importer LLC',
        siteName: 'Jebel Ali Free Zone Warehouse 14',
        siteCode: 'JAFZA-W14',
        address: 'Jebel Ali Free Zone South, Plot S-104',
        city: 'Dubai',
        contactPerson: 'Warehouse Receiver',
        contactMobile: '+971500001001',
        contactEmail: '',
      },
      {
        customerName: 'Anchor Importer LLC',
        siteName: 'KIZAD Container Yard B',
        siteCode: 'KIZAD-YB',
        address: 'Khalifa Industrial Zone, Sector B',
        city: 'Abu Dhabi',
        contactPerson: 'Yard Supervisor',
        contactMobile: '+971500001002',
        contactEmail: '',
      },
    ],
    suggestedStaffRoles: [
      { code: 'OPERATIONS_MANAGER', label: 'Operations Manager' },
      { code: 'DISPATCHER', label: 'Drayage Dispatcher' },
      { code: 'FLEET_MANAGER', label: 'Fleet Manager' },
      { code: 'FINANCE_MANAGER', label: 'Finance Manager' },
    ],
  },
  {
    id: 'edition-b-fsm',
    badge: 'Edition B',
    name: 'Field Service & Facilities OS (FSM)',
    shortName: 'Edition B · FSM',
    tagline:
      'Service requests, SLA control tower, AMC & PM contracts, technician mobile PWA, Google Maps site master & branded customer portal.',
    idealFor: 'FM contractors, HVAC/MEP teams, healthcare & cold-chain maintenance',
    accent: 'violet',
    defaultModules: EDITION_BY_ID['edition-b-fsm'].modules,
    defaultPortalScope: 'FSM',
    starterDepartments: [
      { name: 'Operations Triage & Helpdesk', code: 'FSM-TRIAGE' },
      { name: 'FM — Hard Services (HVAC / MEP)', code: 'FM-HARD' },
      { name: 'FM — Soft & Workplace Services', code: 'FM-SOFT' },
      { name: 'Safety, Risk & HSE', code: 'FM-HSE' },
      { name: 'Customer Relations & SLA', code: 'CRM' },
    ],
    starterSites: [
      {
        customerName: 'Premier Facilities Client',
        siteName: 'Headquarters Tower — Main Plant',
        siteCode: 'HQ-MAIN',
        address: 'Business Bay, Al Asayel Street',
        city: 'Dubai',
        contactPerson: 'Facility Manager',
        contactMobile: '+971500002001',
        contactEmail: '',
      },
      {
        customerName: 'Premier Facilities Client',
        siteName: 'Al Ain Regional Clinic',
        siteCode: 'AA-CLINIC',
        address: 'Al Jimi District, Building 8',
        city: 'Al Ain',
        contactPerson: 'Site Engineer',
        contactMobile: '+971500002002',
        contactEmail: '',
      },
    ],
    suggestedStaffRoles: [
      { code: 'OPERATIONS_MANAGER', label: 'FSM Operations Manager' },
      { code: 'DISPATCHER', label: 'Service Dispatcher' },
      { code: 'MAINTENANCE_SUPERVISOR', label: 'Field Supervisor' },
      { code: 'FINANCE_MANAGER', label: 'Finance & AMC Billing' },
    ],
  },
  {
    id: 'edition-c-mobility',
    badge: 'Edition C',
    name: 'Fleet, RAC, Leasing & Bus Ops',
    shortName: 'Edition C · Mobility',
    tagline:
      'Self-contained mobility expansion modules: Vehicle Master & Telematics, Workshop, RAC Counter, Corporate Leasing, Salik/RTA & Staff/School Bus.',
    idealFor: 'Rent-a-car agencies, corporate leasing, staff & school bus operators',
    accent: 'emerald',
    defaultModules: EDITION_BY_ID['edition-c-mobility'].modules,
    supportsExpansionPacks: true,
    defaultExpansionPacks: EDITION_C_EXPANSION_PACKS.map((p) => p.id),
    defaultPortalScope: 'TRANSPORT',
    starterDepartments: [
      { name: 'Fleet & Telematics', code: 'FLEET' },
      { name: 'Workshop & Maintenance', code: 'WORKSHOP' },
      { name: 'RAC Counter & Reservations', code: 'RAC' },
      { name: 'Corporate Leasing', code: 'LEASING' },
      { name: 'RTA, Salik & Compliance', code: 'COMPLIANCE' },
      { name: 'Staff & School Bus Transit', code: 'TRANSIT' },
    ],
    starterSites: [
      {
        customerName: 'Corporate Mobility Client',
        siteName: 'Dubai Airport Counter & Depot',
        siteCode: 'DXB-DEPOT',
        address: 'Al Garhoud, Airport Road',
        city: 'Dubai',
        contactPerson: 'Branch Manager',
        contactMobile: '+971500003001',
        contactEmail: '',
      },
      {
        customerName: 'Corporate Mobility Client',
        siteName: 'Mussafah Fleet Workshop & Yard',
        siteCode: 'AUH-MUS',
        address: 'Mussafah Industrial Area M-14',
        city: 'Abu Dhabi',
        contactPerson: 'Workshop Lead',
        contactMobile: '+971500003002',
        contactEmail: '',
      },
    ],
    suggestedStaffRoles: [
      { code: 'FLEET_MANAGER', label: 'Fleet Manager' },
      { code: 'MAINTENANCE_SUPERVISOR', label: 'Workshop Supervisor' },
      { code: 'OPERATIONS_MANAGER', label: 'Branch / Transit Manager' },
      { code: 'FINANCE_MANAGER', label: 'Finance Manager' },
    ],
  },
  {
    id: 'enterprise-all',
    badge: 'All-in-One',
    name: 'Enterprise Multi-Ops Suite (A + B + C)',
    shortName: 'Enterprise · All Editions',
    tagline:
      'Unified multi-vertical operating system combining Port Drayage, Field Service (FSM), Fleet, Workshop, RAC, Leasing, Bus Ops & AI Copilots.',
    idealFor: 'Diversified GCC transport, logistics & facilities conglomerates',
    accent: 'amber',
    defaultModules: ALL_ENTERPRISE_MODULES,
    defaultPortalScope: 'BOTH',
    starterDepartments: [
      { name: 'Port Drayage & Logistics', code: 'DRAYAGE' },
      { name: 'Field Service & Facilities', code: 'FSM' },
      { name: 'Fleet, Workshop & Telematics', code: 'FLEET' },
      { name: 'RAC, Leasing & Transit', code: 'MOBILITY' },
      { name: 'Finance, VAT & Compliance', code: 'FIN' },
    ],
    starterSites: [
      {
        customerName: 'Enterprise Anchor Group',
        siteName: 'Jebel Ali Logistics Hub',
        siteCode: 'JAFZA-HUB',
        address: 'Jebel Ali Free Zone, Gate 4',
        city: 'Dubai',
        contactPerson: 'Operations Lead',
        contactMobile: '+971500004001',
        contactEmail: '',
      },
      {
        customerName: 'Enterprise Anchor Group',
        siteName: 'Abu Dhabi Central Facility',
        siteCode: 'AUH-HQ',
        address: 'Al Maryah Island, Tower 2',
        city: 'Abu Dhabi',
        contactPerson: 'Site Director',
        contactMobile: '+971500004002',
        contactEmail: '',
      },
    ],
    suggestedStaffRoles: [
      { code: 'OPERATIONS_MANAGER', label: 'Operations Director' },
      { code: 'FLEET_MANAGER', label: 'Fleet Manager' },
      { code: 'DISPATCHER', label: 'Dispatch Lead' },
      { code: 'FINANCE_MANAGER', label: 'Finance Controller' },
    ],
  },
];

export const ONBOARDING_EDITION_BY_ID: Readonly<Record<OnboardingEditionId, OnboardingEditionTemplate>> =
  ONBOARDING_EDITION_TEMPLATES.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<OnboardingEditionId, OnboardingEditionTemplate>,
  );

export interface OnboardingBillingPlan {
  code: OnboardingPlanCode;
  label: string;
  priceAed: number;
  priceUsd: number;
  blurb: string;
  highlight: boolean;
  bullets: readonly string[];
}

/**
 * Dual-currency AED / USD subscription pricing — aligned 1:1 with
 * `src/app/(app)/admin/subscription/upgrade/page.tsx` and Stripe price IDs
 * (`STRIPE_PRICE_<PLAN>_AED` / `STRIPE_PRICE_<PLAN>_USD`).
 */
export const ONBOARDING_BILLING_PLANS: readonly OnboardingBillingPlan[] = [
  {
    code: 'TRIAL',
    label: '14-Day Free Trial',
    priceAed: 0,
    priceUsd: 0,
    blurb: 'Explore immediately with zero card required.',
    highlight: false,
    bullets: ['Up to 5 users · 10 vehicles', 'All selected edition modules', 'Upgrade to AED/USD Stripe billing anytime'],
  },
  {
    code: 'STANDARD',
    label: 'Standard',
    priceAed: 915,
    priceUsd: 249,
    blurb: 'Core operations for growing single-edition fleets.',
    highlight: false,
    bullets: ['Up to 25 users · 100 vehicles', 'API keys & turnkey telematics', 'UAE 5% VAT invoice via Stripe Tax'],
  },
  {
    code: 'PROFESSIONAL',
    label: 'Professional',
    priceAed: 2_930,
    priceUsd: 799,
    blurb: 'Full edition power, portals, SSO & white-label.',
    highlight: true,
    bullets: ['Up to 200 users · 1,000 vehicles', 'OIDC SSO & branded customer portals', 'Priority support + multi-branch VAT'],
  },
  {
    code: 'ENTERPRISE',
    label: 'Enterprise',
    priceAed: 9_170,
    priceUsd: 2_499,
    blurb: 'Unlimited multi-ops scale, residency & custom SLA.',
    highlight: false,
    bullets: ['Unlimited users, vehicles & bookings', 'All 3 Editions + AI Agent Suite', 'Dedicated success manager & SLA'],
  },
];

const GCC_COUNTRIES = new Set(['UAE', 'AE', 'SAU', 'QAT', 'KWT', 'BHR', 'OMN']);

export function defaultCurrencyForCountry(country?: string | null): BillingCurrency {
  const norm = String(country ?? 'UAE').trim().toUpperCase();
  return GCC_COUNTRIES.has(norm) ? 'aed' : 'usd';
}

export function formatPlanPrice(plan: OnboardingBillingPlan, currency: BillingCurrency): string {
  if (plan.code === 'TRIAL') return 'Free · 14 days';
  const amount = currency === 'aed' ? plan.priceAed : plan.priceUsd;
  return currency === 'aed'
    ? `AED ${amount.toLocaleString('en-US')}/mo`
    : `$${amount.toLocaleString('en-US')}/mo`;
}

// ── RFC-4180 CSV Parsing & Sample Generators ─────────────────────────────────

/**
 * Parses RFC-4180 CSV text (handles quoted fields, escaped `""`, CRLF/LF,
 * and UTF-8 BOM) into string rows.
 */
export function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function makeCode(name: string, maxLen = 16): string {
  const cleaned = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || 'DEPT';
}

export function parseDepartmentsCsv(csvText: string): {
  rows: OnboardingDepartmentRow[];
  errors: string[];
} {
  const raw = parseCsvRows(csvText);
  if (raw.length === 0) return { rows: [], errors: [] };

  const firstRowHeaders = raw[0].map(normHeader);
  const hasHeader = firstRowHeaders.some((h) => h === 'name' || h === 'department' || h === 'department_name');
  const nameIdx = hasHeader
    ? Math.max(0, firstRowHeaders.findIndex((h) => h === 'name' || h === 'department' || h === 'department_name'))
    : 0;
  const codeIdx = hasHeader
    ? firstRowHeaders.findIndex((h) => h === 'code' || h === 'department_code')
    : 1;

  const dataRows = hasHeader ? raw.slice(1) : raw;
  const seen = new Set<string>();
  const rows: OnboardingDepartmentRow[] = [];
  const errors: string[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    const name = (r[nameIdx] ?? '').trim().slice(0, 80);
    if (!name) {
      errors.push(`Row ${i + (hasHeader ? 2 : 1)}: missing department name.`);
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawCode = codeIdx >= 0 ? (r[codeIdx] ?? '').trim() : '';
    const code = (rawCode || makeCode(name)).toUpperCase().slice(0, 24);
    rows.push({ name, code });
    if (rows.length >= 100) break;
  }

  return { rows, errors };
}

export function parseSitesCsv(csvText: string): {
  rows: OnboardingSiteRow[];
  errors: string[];
} {
  const raw = parseCsvRows(csvText);
  if (raw.length === 0) return { rows: [], errors: [] };

  const headers = raw[0].map(normHeader);
  const hasHeader = headers.some(
    (h) => h === 'site_name' || h === 'customer_name' || h === 'entity_name' || h === 'site',
  );

  const idxOf = (candidates: string[], fallback: number): number => {
    if (!hasHeader) return fallback;
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const customerIdx = idxOf(['customer_name', 'customer', 'client', 'company'], 0);
  const siteIdx = idxOf(['site_name', 'site', 'entity_name', 'entity', 'branch_name', 'name'], 1);
  const codeIdx = idxOf(['site_code', 'code', 'entity_code'], 2);
  const addrIdx = idxOf(['address', 'site_address', 'location'], 3);
  const cityIdx = idxOf(['city', 'emirate'], 4);
  const personIdx = idxOf(['contact_person', 'contact', 'contact_name'], 5);
  const mobileIdx = idxOf(['contact_mobile', 'mobile', 'phone', 'contact_phone'], 6);
  const emailIdx = idxOf(['contact_email', 'email'], 7);

  const dataRows = hasHeader ? raw.slice(1) : raw;
  const seen = new Set<string>();
  const rows: OnboardingSiteRow[] = [];
  const errors: string[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    const get = (idx: number) => (idx >= 0 ? (r[idx] ?? '').trim() : '');
    const customerName = get(customerIdx).slice(0, 120) || 'Primary Account';
    const siteName = get(siteIdx).slice(0, 120);
    if (!siteName) {
      errors.push(`Row ${i + (hasHeader ? 2 : 1)}: missing site_name.`);
      continue;
    }
    const dedupeKey = `${customerName.toLowerCase()}::${siteName.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    rows.push({
      customerName,
      siteName,
      siteCode: (get(codeIdx) || makeCode(siteName, 14)).toUpperCase().slice(0, 24),
      address: get(addrIdx).slice(0, 200),
      city: get(cityIdx).slice(0, 80) || 'Dubai',
      contactPerson: get(personIdx).slice(0, 100),
      contactMobile: get(mobileIdx).slice(0, 40),
      contactEmail: get(emailIdx).toLowerCase().slice(0, 160),
    });
    if (rows.length >= 100) break;
  }

  return { rows, errors };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseStaffInvitesCsv(csvText: string): {
  rows: OnboardingStaffInviteRow[];
  errors: string[];
} {
  const raw = parseCsvRows(csvText);
  if (raw.length === 0) return { rows: [], errors: [] };

  const headers = raw[0].map(normHeader);
  const hasHeader = headers.some((h) => h === 'email' || h === 'work_email');
  const idxOf = (candidates: string[], fallback: number): number => {
    if (!hasHeader) return fallback;
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const emailIdx = idxOf(['email', 'work_email'], 0);
  const firstIdx = idxOf(['first_name', 'firstname', 'first'], 1);
  const lastIdx = idxOf(['last_name', 'lastname', 'last'], 2);
  const roleIdx = idxOf(['role', 'role_code'], 3);
  const deptIdx = idxOf(['department', 'department_name'], 4);

  const dataRows = hasHeader ? raw.slice(1) : raw;
  const seen = new Set<string>();
  const rows: OnboardingStaffInviteRow[] = [];
  const errors: string[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    const get = (idx: number) => (idx >= 0 ? (r[idx] ?? '').trim() : '');
    const email = get(emailIdx).toLowerCase().slice(0, 254);
    if (!EMAIL_RE.test(email)) {
      errors.push(`Row ${i + (hasHeader ? 2 : 1)}: invalid email "${email || '(empty)'}".`);
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);

    rows.push({
      email,
      firstName: get(firstIdx).slice(0, 80),
      lastName: get(lastIdx).slice(0, 80),
      roleCode: (get(roleIdx) || 'OPERATIONS_MANAGER').toUpperCase().replace(/\s+/g, '_').slice(0, 48),
      departmentName: get(deptIdx).slice(0, 80),
    });
    if (rows.length >= 50) break;
  }

  return { rows, errors };
}

function escapeCsvCell(val: string): string {
  if (/[",\n\r]/.test(val)) return `"${val.replace(/"/g, '""')}"`;
  return val;
}

export function sampleDepartmentsCsvForEdition(editionId: OnboardingEditionId): string {
  const tpl = ONBOARDING_EDITION_BY_ID[editionId] ?? ONBOARDING_EDITION_TEMPLATES[0];
  const lines = ['name,code'];
  for (const d of tpl.starterDepartments) {
    lines.push(`${escapeCsvCell(d.name)},${escapeCsvCell(d.code)}`);
  }
  return lines.join('\n');
}

export function sampleSitesCsvForEdition(editionId: OnboardingEditionId): string {
  const tpl = ONBOARDING_EDITION_BY_ID[editionId] ?? ONBOARDING_EDITION_TEMPLATES[0];
  const lines = ['customer_name,site_name,site_code,address,city,contact_person,contact_mobile,contact_email'];
  for (const s of tpl.starterSites) {
    lines.push(
      [
        s.customerName,
        s.siteName,
        s.siteCode,
        s.address,
        s.city,
        s.contactPerson,
        s.contactMobile,
        s.contactEmail,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}

// ── Company Domain & Free Email Provider Validation ──────────────────────────

export const FREE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.ae',
  'yahoo.in',
  'ymail.com',
  'rocketmail.com',
  'hotmail.com',
  'hotmail.co.uk',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'zoho.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'tutanota.com',
  'tuta.io',
  'fastmail.com',
  'hey.com',
]);

const COMPANY_DOMAIN_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function normalizeCompanyDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
}

export function isValidCompanyDomain(raw: string): boolean {
  const domain = normalizeCompanyDomain(raw);
  return domain.length > 0 && domain.length <= 253 && COMPANY_DOMAIN_RE.test(domain);
}

export function isFreeEmailDomain(raw: string): boolean {
  const domain = normalizeCompanyDomain(raw);
  if (!domain) return false;
  if (FREE_EMAIL_DOMAINS.has(domain)) return true;
  for (const free of FREE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${free}`)) return true;
  }
  return false;
}
