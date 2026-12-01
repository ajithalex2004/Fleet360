/**
 * Browser-safe shared types, deterministic AMC & Warranty Entitlement Resolver,
 * contract renewal/profitability analytics, and validation helpers.
 */

export const CONTRACT_TYPES = [
  'AMC_COMPREHENSIVE',
  'AMC_NON_COMPREHENSIVE',
  'AMC_LABOR_ONLY',
  'OEM_WARRANTY',
  'EXTENDED_WARRANTY',
  'SLA_RETAINER',
] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_TYPE_META: Record<ContractType, { label: string; entitlementTag: 'AMC' | 'WARRANTY' | 'SLA_CONTRACT' }> = {
  AMC_COMPREHENSIVE: { label: 'Comprehensive AMC (Labor + Parts)', entitlementTag: 'AMC' },
  AMC_NON_COMPREHENSIVE: { label: 'Non-Comprehensive AMC', entitlementTag: 'AMC' },
  AMC_LABOR_ONLY: { label: 'Labor-Only AMC', entitlementTag: 'AMC' },
  OEM_WARRANTY: { label: 'OEM Warranty', entitlementTag: 'WARRANTY' },
  EXTENDED_WARRANTY: { label: 'Extended Warranty', entitlementTag: 'WARRANTY' },
  SLA_RETAINER: { label: 'SLA Retainer Agreement', entitlementTag: 'SLA_CONTRACT' },
};

export const CONTRACT_STATUSES = [
  'DRAFT',
  'ACTIVE',
  'SUSPENDED',
  'EXPIRED',
  'CANCELLED',
  'RENEWED',
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const BILLING_FREQUENCIES = [
  'ONE_TIME',
  'MONTHLY',
  'QUARTERLY',
  'SEMI_ANNUAL',
  'ANNUAL',
] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const COVERAGE_SCOPE_LEVELS = ['CUSTOMER_ALL', 'SITE', 'ASSET', 'SERVICE_TYPE'] as const;
export type CoverageScopeLevel = (typeof COVERAGE_SCOPE_LEVELS)[number];

export const USAGE_CATEGORIES = ['PM', 'REACTIVE', 'EMERGENCY'] as const;
export type UsageCategory = (typeof USAGE_CATEGORIES)[number];

export interface ContractSlaOverrides {
  responseHours?: number | null;
  onSiteHours?: number | null;
  resolutionHours?: number | null;
}

export interface FsmContractCoverage {
  id: string;
  contractId: string;
  scopeLevel: CoverageScopeLevel;
  customerSiteId: string | null;
  siteName?: string | null;
  assetId: string | null;
  assetName?: string | null;
  serviceTypeKey: string | null;
  isExcluded: boolean;
}

export interface FsmContractUsageSummary {
  pmUsed: number;
  reactiveUsed: number;
  emergencyUsed: number;
  totalVisitsUsed: number;
  totalCoveredAmount: number;
}

export interface FsmContractProfitability {
  contractValue: number;
  actualTicketCost: number;
  grossMargin: number;
  grossMarginPct: number | null;
  linkedTicketCount: number;
  isLossMaking: boolean;
}

export interface FsmServiceContract {
  id: string;
  tenantId: string;
  contractNumber: string;
  customerId: string;
  customerName: string | null;
  title: string;
  contractType: ContractType;
  status: ContractStatus;
  startDate: string;
  endDate: string;
  autoRenew: boolean;
  renewalNoticeDays: number;
  contractValue: number;
  currency: string;
  billingFrequency: BillingFrequency;
  laborCovered: boolean;
  partsCovered: boolean;
  consumablesCovered: boolean;
  afterHoursCovered: boolean;
  partsDiscountPct: number;
  laborDiscountPct: number;
  perIncidentCapAmount: number | null;
  annualCapAmount: number | null;
  includedPmVisits: number | null;
  includedReactiveVisits: number | null;
  includedEmergencyVisits: number | null;
  slaOverrides: ContractSlaOverrides;
  exclusionsNotes: string | null;
  documentUrl: string | null;
  renewedFromContractId: string | null;
  coverages: FsmContractCoverage[];
  usage: FsmContractUsageSummary;
  profitability: FsmContractProfitability;
  createdAt: string;
  updatedAt: string;
}

export interface AssetWarrantyRecord {
  assetId: string;
  assetNo: string;
  name: string;
  serialNumber: string | null;
  tagId: string | null;
  customerId: string | null;
  customerName: string | null;
  customerSiteId: string | null;
  siteName: string | null;
  manufacturer: string | null;
  model: string | null;
  warrantyProvider: string | null;
  warrantyStartDate: string | null;
  warrantyEndDate: string | null;
  installedAt: string | null;
}

export type EntitlementSource =
  | 'ASSET_OEM_WARRANTY'
  | 'CONTRACT_ASSET_SCOPE'
  | 'CONTRACT_SITE_SCOPE'
  | 'CONTRACT_SERVICE_TYPE_SCOPE'
  | 'CONTRACT_CUSTOMER_ALL'
  | 'OUT_OF_SCOPE_CHARGEABLE'
  | 'QUOTA_EXHAUSTED_CHARGEABLE';

export interface EntitlementDecision {
  entitlementType: 'AMC' | 'WARRANTY' | 'SLA_CONTRACT' | 'CHARGEABLE';
  source: EntitlementSource;
  covered: boolean;
  contractId: string | null;
  contractNumber: string | null;
  contractTitle: string | null;
  contractType: ContractType | null;
  laborCovered: boolean;
  partsCovered: boolean;
  consumablesCovered: boolean;
  afterHoursCovered: boolean;
  laborDiscountPct: number;
  partsDiscountPct: number;
  perIncidentCapAmount: number | null;
  quotaCategory: UsageCategory;
  quotaIncluded: number | null;
  quotaUsed: number;
  quotaRemaining: number | null;
  quotaExhausted: boolean;
  annualCapRemaining: number | null;
  slaOverrides: ContractSlaOverrides | null;
  warrantyProvider: string | null;
  warrantyEndDate: string | null;
  reason: string;
  evaluatedAt: string;
}

// ── Date & Renewal Analytics ─────────────────────────────────────────────────

const MS_PER_DAY = 86_400_000;

function parseIsoDay(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const s = iso.slice(0, 10);
  const ms = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export type WarrantyStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'NO_WARRANTY';

export function evaluateAssetWarrantyStatus(
  asset: Pick<AssetWarrantyRecord, 'warrantyStartDate' | 'warrantyEndDate'>,
  now: Date = new Date(),
  soonDays = 45,
): { status: WarrantyStatus; daysRemaining: number | null } {
  const endMs = parseIsoDay(asset.warrantyEndDate);
  if (endMs === null) return { status: 'NO_WARRANTY', daysRemaining: null };
  const startMs = parseIsoDay(asset.warrantyStartDate);
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (startMs !== null && todayMs < startMs) {
    return { status: 'ACTIVE', daysRemaining: Math.floor((endMs - todayMs) / MS_PER_DAY) };
  }
  const daysRemaining = Math.floor((endMs - todayMs) / MS_PER_DAY);
  if (daysRemaining < 0) return { status: 'EXPIRED', daysRemaining };
  if (daysRemaining <= soonDays) return { status: 'EXPIRING_SOON', daysRemaining };
  return { status: 'ACTIVE', daysRemaining };
}

export function evaluateContractRenewalStatus(
  contract: Pick<FsmServiceContract, 'status' | 'startDate' | 'endDate' | 'renewalNoticeDays'>,
  now: Date = new Date(),
): {
  renewalState: 'EXPIRED' | 'EXPIRING_SOON' | 'HEALTHY' | 'UPCOMING' | 'INACTIVE';
  daysRemaining: number | null;
} {
  if (contract.status === 'CANCELLED' || contract.status === 'RENEWED' || contract.status === 'DRAFT') {
    return { renewalState: 'INACTIVE', daysRemaining: null };
  }
  const startMs = parseIsoDay(contract.startDate);
  const endMs = parseIsoDay(contract.endDate);
  if (endMs === null) return { renewalState: 'INACTIVE', daysRemaining: null };
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysRemaining = Math.floor((endMs - todayMs) / MS_PER_DAY);

  if (contract.status === 'EXPIRED' || daysRemaining < 0) {
    return { renewalState: 'EXPIRED', daysRemaining };
  }
  if (startMs !== null && todayMs < startMs) {
    return { renewalState: 'UPCOMING', daysRemaining };
  }
  if (daysRemaining <= (contract.renewalNoticeDays ?? 60)) {
    return { renewalState: 'EXPIRING_SOON', daysRemaining };
  }
  return { renewalState: 'HEALTHY', daysRemaining };
}

export function computeContractProfitability(
  contractValue: number,
  actualTicketCost: number,
  linkedTicketCount: number,
): FsmContractProfitability {
  const val = Number.isFinite(contractValue) ? contractValue : 0;
  const cost = Number.isFinite(actualTicketCost) ? actualTicketCost : 0;
  const grossMargin = Math.round((val - cost) * 100) / 100;
  const grossMarginPct = val > 0 ? Math.round(((val - cost) / val) * 1000) / 10 : null;
  return {
    contractValue: val,
    actualTicketCost: cost,
    grossMargin,
    grossMarginPct,
    linkedTicketCount,
    isLossMaking: val > 0 && cost > val,
  };
}

// ── Deterministic Entitlement Resolver ───────────────────────────────────────

function isDateWithinRange(dayMs: number, startIso: string, endIso: string): boolean {
  const s = parseIsoDay(startIso);
  const e = parseIsoDay(endIso);
  if (s === null || e === null) return false;
  return dayMs >= s && dayMs <= e;
}

function getQuotaForCategory(
  c: Pick<FsmServiceContract, 'includedPmVisits' | 'includedReactiveVisits' | 'includedEmergencyVisits' | 'usage'>,
  category: UsageCategory,
): { included: number | null; used: number } {
  if (category === 'PM') return { included: c.includedPmVisits, used: c.usage.pmUsed };
  if (category === 'EMERGENCY') return { included: c.includedEmergencyVisits, used: c.usage.emergencyUsed };
  return { included: c.includedReactiveVisits, used: c.usage.reactiveUsed };
}

function contractMatchesRequest(
  contract: FsmServiceContract,
  req: { siteId?: string | null; assetId?: string | null; serviceTypeKey?: string | null },
): { matched: boolean; rank: number; source: EntitlementSource } {
  const covs = contract.coverages;

  // 1. Check explicit exclusions first
  for (const cov of covs) {
    if (!cov.isExcluded) continue;
    if (cov.scopeLevel === 'ASSET' && req.assetId && cov.assetId === req.assetId) {
      return { matched: false, rank: 0, source: 'OUT_OF_SCOPE_CHARGEABLE' };
    }
    if (cov.scopeLevel === 'SITE' && req.siteId && cov.customerSiteId === req.siteId) {
      return { matched: false, rank: 0, source: 'OUT_OF_SCOPE_CHARGEABLE' };
    }
    if (
      cov.scopeLevel === 'SERVICE_TYPE' &&
      req.serviceTypeKey &&
      cov.serviceTypeKey?.toUpperCase() === req.serviceTypeKey.toUpperCase()
    ) {
      return { matched: false, rank: 0, source: 'OUT_OF_SCOPE_CHARGEABLE' };
    }
  }

  // 2. If no inclusion rules exist at all, treat contract as CUSTOMER_ALL
  const inclusions = covs.filter((c) => !c.isExcluded);
  if (inclusions.length === 0) {
    return { matched: true, rank: 10, source: 'CONTRACT_CUSTOMER_ALL' };
  }

  // 3. Evaluate inclusions by specificity (ASSET > SITE > SERVICE_TYPE > CUSTOMER_ALL)
  const isWarrantyContract =
    contract.contractType === 'OEM_WARRANTY' || contract.contractType === 'EXTENDED_WARRANTY';
  const typeBonus = isWarrantyContract ? 5 : 0;

  let best: { rank: number; source: EntitlementSource } | null = null;
  for (const cov of inclusions) {
    if (cov.scopeLevel === 'ASSET' && req.assetId && cov.assetId === req.assetId) {
      const rank = 40 + typeBonus;
      if (!best || rank > best.rank) best = { rank, source: 'CONTRACT_ASSET_SCOPE' };
    } else if (cov.scopeLevel === 'SITE' && req.siteId && cov.customerSiteId === req.siteId) {
      const rank = 30 + typeBonus;
      if (!best || rank > best.rank) best = { rank, source: 'CONTRACT_SITE_SCOPE' };
    } else if (
      cov.scopeLevel === 'SERVICE_TYPE' &&
      req.serviceTypeKey &&
      cov.serviceTypeKey?.toUpperCase() === req.serviceTypeKey.toUpperCase()
    ) {
      const rank = 20 + typeBonus;
      if (!best || rank > best.rank) best = { rank, source: 'CONTRACT_SERVICE_TYPE_SCOPE' };
    } else if (cov.scopeLevel === 'CUSTOMER_ALL') {
      const rank = 10 + typeBonus;
      if (!best || rank > best.rank) best = { rank, source: 'CONTRACT_CUSTOMER_ALL' };
    }
  }

  return best ? { matched: true, ...best } : { matched: false, rank: 0, source: 'OUT_OF_SCOPE_CHARGEABLE' };
}

/**
 * Deterministic AMC & Warranty Entitlement Resolver.
 *
 * Hierarchy:
 *   1. Active Asset-level OEM Warranty (`asset_registry.warranty_end_date >= asOf`)
 *   2. Active Tenant Contracts ranked by scope specificity:
 *      ASSET > SITE > SERVICE_TYPE > CUSTOMER_ALL (with Warranty contracts breaking ties ahead of AMCs)
 *      — respecting explicit `isExcluded` rules, visit quotas, and annual spend caps
 *   3. Fallback: `CHARGEABLE` (Time & Material)
 */
export function resolveEntitlementDecision(input: {
  contracts: readonly FsmServiceContract[];
  assetWarranty?: Pick<AssetWarrantyRecord, 'warrantyProvider' | 'warrantyStartDate' | 'warrantyEndDate'> | null;
  siteId?: string | null;
  assetId?: string | null;
  serviceTypeKey?: string | null;
  usageCategory?: UsageCategory;
  asOf?: Date;
}): EntitlementDecision {
  const now = input.asOf ?? new Date();
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const category: UsageCategory = input.usageCategory ?? 'REACTIVE';
  const evaluatedAt = now.toISOString();

  // 1. Check active OEM Warranty on the specific installed asset
  if (input.assetWarranty?.warrantyEndDate) {
    const startMs = parseIsoDay(input.assetWarranty.warrantyStartDate);
    const endMs = parseIsoDay(input.assetWarranty.warrantyEndDate);
    if (endMs !== null && todayMs <= endMs && (startMs === null || todayMs >= startMs)) {
      return {
        entitlementType: 'WARRANTY',
        source: 'ASSET_OEM_WARRANTY',
        covered: true,
        contractId: null,
        contractNumber: null,
        contractTitle: input.assetWarranty.warrantyProvider
          ? `${input.assetWarranty.warrantyProvider} OEM Warranty`
          : 'Equipment OEM Warranty',
        contractType: 'OEM_WARRANTY',
        laborCovered: true,
        partsCovered: true,
        consumablesCovered: false,
        afterHoursCovered: false,
        laborDiscountPct: 100,
        partsDiscountPct: 100,
        perIncidentCapAmount: null,
        quotaCategory: category,
        quotaIncluded: null,
        quotaUsed: 0,
        quotaRemaining: null,
        quotaExhausted: false,
        annualCapRemaining: null,
        slaOverrides: null,
        warrantyProvider: input.assetWarranty.warrantyProvider ?? null,
        warrantyEndDate: input.assetWarranty.warrantyEndDate,
        reason: `Equipment covered under active OEM warranty${input.assetWarranty.warrantyProvider ? ` (${input.assetWarranty.warrantyProvider})` : ''} through ${input.assetWarranty.warrantyEndDate.slice(0, 10)}.`,
        evaluatedAt,
      };
    }
  }

  // 2. Filter to ACTIVE contracts valid on `asOf` and score by coverage specificity
  const candidates = input.contracts
    .filter((c) => c.status === 'ACTIVE' && isDateWithinRange(todayMs, c.startDate, c.endDate))
    .map((contract) => ({
      contract,
      match: contractMatchesRequest(contract, {
        siteId: input.siteId,
        assetId: input.assetId,
        serviceTypeKey: input.serviceTypeKey,
      }),
    }))
    .filter((x) => x.match.matched)
    .sort((a, b) => b.match.rank - a.match.rank || b.contract.endDate.localeCompare(a.contract.endDate));

  if (candidates.length === 0) {
    return {
      entitlementType: 'CHARGEABLE',
      source: 'OUT_OF_SCOPE_CHARGEABLE',
      covered: false,
      contractId: null,
      contractNumber: null,
      contractTitle: null,
      contractType: null,
      laborCovered: false,
      partsCovered: false,
      consumablesCovered: false,
      afterHoursCovered: false,
      laborDiscountPct: 0,
      partsDiscountPct: 0,
      perIncidentCapAmount: null,
      quotaCategory: category,
      quotaIncluded: null,
      quotaUsed: 0,
      quotaRemaining: null,
      quotaExhausted: false,
      annualCapRemaining: null,
      slaOverrides: null,
      warrantyProvider: input.assetWarranty?.warrantyProvider ?? null,
      warrantyEndDate: input.assetWarranty?.warrantyEndDate ?? null,
      reason: 'No active AMC, SLA retainer, or equipment warranty covers this request — billable as Time & Material.',
      evaluatedAt,
    };
  }

  // Prefer the highest-ranked candidate whose visit quota & annual cap are NOT exhausted
  let exhaustedFallback: { contract: FsmServiceContract; source: EntitlementSource; reason: string } | null = null;

  for (const { contract, match } of candidates) {
    const quota = getQuotaForCategory(contract, category);
    const quotaRemaining = quota.included !== null ? Math.max(0, quota.included - quota.used) : null;
    const quotaExhausted = quota.included !== null && quota.used >= quota.included;

    const annualCapRemaining =
      contract.annualCapAmount !== null
        ? Math.max(0, Math.round((contract.annualCapAmount - contract.usage.totalCoveredAmount) * 100) / 100)
        : null;
    const capExhausted = contract.annualCapAmount !== null && contract.usage.totalCoveredAmount >= contract.annualCapAmount;

    if (quotaExhausted || capExhausted) {
      if (!exhaustedFallback) {
        const exhaustReason = quotaExhausted
          ? `${contract.contractNumber} ${category} visit quota exhausted (${quota.used}/${quota.included} used) — billable as Chargeable${contract.partsDiscountPct || contract.laborDiscountPct ? ' with contract member discounts' : ''}.`
          : `${contract.contractNumber} annual spend cap reached (${contract.currency} ${contract.usage.totalCoveredAmount}/${contract.annualCapAmount}) — billable as Chargeable.`;
        exhaustedFallback = { contract, source: match.source, reason: exhaustReason };
      }
      continue;
    }

    const meta = CONTRACT_TYPE_META[contract.contractType];
    const hasSlaOverrides = Boolean(
      contract.slaOverrides &&
        (contract.slaOverrides.responseHours ||
          contract.slaOverrides.onSiteHours ||
          contract.slaOverrides.resolutionHours),
    );

    return {
      entitlementType: meta.entitlementTag,
      source: match.source,
      covered: true,
      contractId: contract.id,
      contractNumber: contract.contractNumber,
      contractTitle: contract.title,
      contractType: contract.contractType,
      laborCovered: contract.laborCovered,
      partsCovered: contract.partsCovered,
      consumablesCovered: contract.consumablesCovered,
      afterHoursCovered: contract.afterHoursCovered,
      laborDiscountPct: contract.laborDiscountPct,
      partsDiscountPct: contract.partsDiscountPct,
      perIncidentCapAmount: contract.perIncidentCapAmount,
      quotaCategory: category,
      quotaIncluded: quota.included,
      quotaUsed: quota.used,
      quotaRemaining,
      quotaExhausted: false,
      annualCapRemaining,
      slaOverrides: hasSlaOverrides ? contract.slaOverrides : null,
      warrantyProvider: null,
      warrantyEndDate: null,
      reason: `Covered by ${contract.contractNumber} (${meta.label})${
        quotaRemaining !== null ? ` · ${quotaRemaining} ${category} visit(s) remaining` : ''
      }.`,
      evaluatedAt,
    };
  }

  // All matching contracts were quota- or cap-exhausted — return Chargeable with contract discounts preserved
  const fb = exhaustedFallback!;
  const fbQuota = getQuotaForCategory(fb.contract, category);
  return {
    entitlementType: 'CHARGEABLE',
    source: 'QUOTA_EXHAUSTED_CHARGEABLE',
    covered: false,
    contractId: fb.contract.id,
    contractNumber: fb.contract.contractNumber,
    contractTitle: fb.contract.title,
    contractType: fb.contract.contractType,
    laborCovered: false,
    partsCovered: false,
    consumablesCovered: false,
    afterHoursCovered: false,
    laborDiscountPct: fb.contract.laborDiscountPct,
    partsDiscountPct: fb.contract.partsDiscountPct,
    perIncidentCapAmount: fb.contract.perIncidentCapAmount,
    quotaCategory: category,
    quotaIncluded: fbQuota.included,
    quotaUsed: fbQuota.used,
    quotaRemaining: fbQuota.included !== null ? 0 : null,
    quotaExhausted: true,
    annualCapRemaining:
      fb.contract.annualCapAmount !== null
        ? Math.max(0, fb.contract.annualCapAmount - fb.contract.usage.totalCoveredAmount)
        : null,
    slaOverrides: null,
    warrantyProvider: null,
    warrantyEndDate: null,
    reason: fb.reason,
    evaluatedAt,
  };
}

// ── Validation Helpers ───────────────────────────────────────────────────────

export function validateContractInput(input: {
  customerId?: unknown;
  title?: unknown;
  contractType?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  partsDiscountPct?: unknown;
  laborDiscountPct?: unknown;
}): string | null {
  if (!String(input.customerId ?? '').trim()) return 'Customer is required.';
  const title = String(input.title ?? '').trim();
  if (!title) return 'Contract title is required.';
  if (title.length > 160) return 'Contract title must be 160 characters or fewer.';
  const ct = String(input.contractType ?? '').trim().toUpperCase();
  if (!(CONTRACT_TYPES as readonly string[]).includes(ct)) {
    return `Invalid contract type. Choose one of: ${CONTRACT_TYPES.join(', ')}`;
  }
  const s = parseIsoDay(String(input.startDate ?? ''));
  const e = parseIsoDay(String(input.endDate ?? ''));
  if (s === null || e === null) return 'Valid start and end dates (YYYY-MM-DD) are required.';
  if (e < s) return 'Contract end date must be on or after start date.';

  for (const [label, val] of [
    ['Parts discount', input.partsDiscountPct],
    ['Labor discount', input.laborDiscountPct],
  ] as const) {
    if (val !== undefined && val !== null && val !== '') {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 100) return `${label} must be between 0 and 100.`;
    }
  }
  return null;
}
