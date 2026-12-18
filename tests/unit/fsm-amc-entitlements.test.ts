import { describe, expect, it } from 'vitest';
import {
  computeContractProfitability,
  evaluateAssetWarrantyStatus,
  evaluateContractRenewalStatus,
  resolveEntitlementDecision,
  validateContractInput,
  type FsmServiceContract,
} from '@/lib/service-tickets/entitlements';

function makeContract(overrides: Partial<FsmServiceContract> = {}): FsmServiceContract {
  return {
    id: 'ctr-1',
    tenantId: 'tenant-1',
    contractNumber: 'AMC-2026-0001',
    customerId: 'cust-1',
    customerName: 'Emaar Properties',
    title: 'Annual MEP Comprehensive AMC',
    contractType: 'AMC_COMPREHENSIVE',
    status: 'ACTIVE',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    autoRenew: true,
    renewalNoticeDays: 60,
    contractValue: 120000,
    currency: 'AED',
    billingFrequency: 'ANNUAL',
    laborCovered: true,
    partsCovered: true,
    consumablesCovered: false,
    afterHoursCovered: true,
    partsDiscountPct: 15,
    laborDiscountPct: 20,
    perIncidentCapAmount: 10000,
    annualCapAmount: 80000,
    includedPmVisits: 4,
    includedReactiveVisits: 12,
    includedEmergencyVisits: 2,
    slaOverrides: { responseHours: 1, onSiteHours: 2, resolutionHours: 8 },
    exclusionsNotes: null,
    documentUrl: null,
    renewedFromContractId: null,
    coverages: [
      {
        id: 'cov-1',
        contractId: 'ctr-1',
        scopeLevel: 'CUSTOMER_ALL',
        customerSiteId: null,
        assetId: null,
        serviceTypeKey: null,
        isExcluded: false,
      },
    ],
    usage: {
      pmUsed: 1,
      reactiveUsed: 3,
      emergencyUsed: 0,
      totalVisitsUsed: 4,
      totalCoveredAmount: 12500,
    },
    profitability: computeContractProfitability(120000, 12500, 4),
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('FSM AMC & Warranty — Deterministic Entitlement Resolution', () => {
  const asOf = new Date('2026-06-15T10:00:00Z');

  it('gives priority to active OEM equipment warranty over AMC contracts', () => {
    const amc = makeContract();
    const res = resolveEntitlementDecision({
      contracts: [amc],
      assetWarranty: {
        warrantyProvider: 'Daikin Middle East',
        warrantyStartDate: '2025-07-01',
        warrantyEndDate: '2027-07-01',
      },
      assetId: 'asset-chiller-1',
      asOf,
    });
    expect(res.entitlementType).toBe('WARRANTY');
    expect(res.source).toBe('ASSET_OEM_WARRANTY');
    expect(res.covered).toBe(true);
    expect(res.laborCovered).toBe(true);
    expect(res.partsCovered).toBe(true);
    expect(res.warrantyProvider).toBe('Daikin Middle East');
  });

  it('falls through to AMC when asset OEM warranty has expired', () => {
    const amc = makeContract();
    const res = resolveEntitlementDecision({
      contracts: [amc],
      assetWarranty: {
        warrantyProvider: 'Daikin',
        warrantyStartDate: '2023-01-01',
        warrantyEndDate: '2025-12-31',
      },
      assetId: 'asset-chiller-1',
      asOf,
    });
    expect(res.entitlementType).toBe('AMC');
    expect(res.contractId).toBe('ctr-1');
    expect(res.covered).toBe(true);
    expect(res.quotaRemaining).toBe(9);
    expect(res.slaOverrides?.onSiteHours).toBe(2);
  });

  it('ranks coverage specificity: ASSET > SITE > SERVICE_TYPE > CUSTOMER_ALL', () => {
    const customerWide = makeContract({
      id: 'ctr-all',
      contractNumber: 'AMC-ALL',
      laborCovered: true,
      partsCovered: false,
      coverages: [{ id: 'c1', contractId: 'ctr-all', scopeLevel: 'CUSTOMER_ALL', customerSiteId: null, assetId: null, serviceTypeKey: null, isExcluded: false }],
    });
    const siteSpecific = makeContract({
      id: 'ctr-site',
      contractNumber: 'AMC-SITE',
      laborCovered: true,
      partsCovered: true,
      coverages: [{ id: 'c2', contractId: 'ctr-site', scopeLevel: 'SITE', customerSiteId: 'site-marina', assetId: null, serviceTypeKey: null, isExcluded: false }],
    });
    const assetSpecific = makeContract({
      id: 'ctr-asset',
      contractNumber: 'WRN-ASSET',
      contractType: 'EXTENDED_WARRANTY',
      coverages: [{ id: 'c3', contractId: 'ctr-asset', scopeLevel: 'ASSET', customerSiteId: null, assetId: 'asset-9', serviceTypeKey: null, isExcluded: false }],
    });

    const siteRes = resolveEntitlementDecision({
      contracts: [customerWide, siteSpecific],
      siteId: 'site-marina',
      asOf,
    });
    expect(siteRes.contractId).toBe('ctr-site');
    expect(siteRes.source).toBe('CONTRACT_SITE_SCOPE');

    const assetRes = resolveEntitlementDecision({
      contracts: [customerWide, siteSpecific, assetSpecific],
      siteId: 'site-marina',
      assetId: 'asset-9',
      asOf,
    });
    expect(assetRes.contractId).toBe('ctr-asset');
    expect(assetRes.entitlementType).toBe('WARRANTY');
    expect(assetRes.source).toBe('CONTRACT_ASSET_SCOPE');
  });

  it('respects explicit service-type exclusions and falls back to CHARGEABLE', () => {
    const amc = makeContract({
      coverages: [
        { id: 'c1', contractId: 'ctr-1', scopeLevel: 'CUSTOMER_ALL', customerSiteId: null, assetId: null, serviceTypeKey: null, isExcluded: false },
        { id: 'c2', contractId: 'ctr-1', scopeLevel: 'SERVICE_TYPE', customerSiteId: null, assetId: null, serviceTypeKey: 'FM_LANDSCAPING', isExcluded: true },
      ],
    });
    const res = resolveEntitlementDecision({
      contracts: [amc],
      serviceTypeKey: 'FM_LANDSCAPING',
      asOf,
    });
    expect(res.entitlementType).toBe('CHARGEABLE');
    expect(res.covered).toBe(false);
    expect(res.source).toBe('OUT_OF_SCOPE_CHARGEABLE');
  });

  it('marks request CHARGEABLE when visit quota is exhausted while preserving member discounts', () => {
    const amc = makeContract({
      includedReactiveVisits: 10,
      partsDiscountPct: 15,
      laborDiscountPct: 20,
      usage: { pmUsed: 0, reactiveUsed: 10, emergencyUsed: 0, totalVisitsUsed: 10, totalCoveredAmount: 5000 },
    });
    const res = resolveEntitlementDecision({
      contracts: [amc],
      usageCategory: 'REACTIVE',
      asOf,
    });
    expect(res.entitlementType).toBe('CHARGEABLE');
    expect(res.source).toBe('QUOTA_EXHAUSTED_CHARGEABLE');
    expect(res.quotaExhausted).toBe(true);
    expect(res.quotaRemaining).toBe(0);
    expect(res.partsDiscountPct).toBe(15);
    expect(res.laborDiscountPct).toBe(20);
  });

  it('marks request CHARGEABLE when annual spend cap is exhausted', () => {
    const amc = makeContract({
      annualCapAmount: 50000,
      usage: { pmUsed: 1, reactiveUsed: 2, emergencyUsed: 0, totalVisitsUsed: 3, totalCoveredAmount: 50000 },
    });
    const res = resolveEntitlementDecision({ contracts: [amc], asOf });
    expect(res.entitlementType).toBe('CHARGEABLE');
    expect(res.source).toBe('QUOTA_EXHAUSTED_CHARGEABLE');
    expect(res.reason).toMatch(/annual spend cap reached/i);
  });

  it('ignores DRAFT, SUSPENDED, or out-of-date contracts', () => {
    const draft = makeContract({ status: 'DRAFT' });
    const expired = makeContract({ id: 'ctr-exp', endDate: '2026-05-01' });
    const res = resolveEntitlementDecision({ contracts: [draft, expired], asOf });
    expect(res.entitlementType).toBe('CHARGEABLE');
    expect(res.covered).toBe(false);
  });
});

describe('FSM AMC & Warranty — Renewal, Warranty Status, Profitability & Validation', () => {
  const now = new Date('2026-06-15T12:00:00Z');

  it('evaluates asset warranty lifecycle statuses', () => {
    expect(evaluateAssetWarrantyStatus({ warrantyStartDate: null, warrantyEndDate: null }, now).status).toBe('NO_WARRANTY');
    expect(evaluateAssetWarrantyStatus({ warrantyStartDate: '2024-01-01', warrantyEndDate: '2026-05-01' }, now).status).toBe('EXPIRED');
    expect(evaluateAssetWarrantyStatus({ warrantyStartDate: '2025-01-01', warrantyEndDate: '2026-07-15' }, now).status).toBe('EXPIRING_SOON');
    expect(evaluateAssetWarrantyStatus({ warrantyStartDate: '2025-01-01', warrantyEndDate: '2027-06-15' }, now).status).toBe('ACTIVE');
  });

  it('evaluates contract renewal alerts and profitability metrics', () => {
    expect(
      evaluateContractRenewalStatus({ status: 'ACTIVE', startDate: '2026-01-01', endDate: '2026-07-20', renewalNoticeDays: 60 }, now)
        .renewalState,
    ).toBe('EXPIRING_SOON');
    expect(
      evaluateContractRenewalStatus({ status: 'ACTIVE', startDate: '2026-01-01', endDate: '2026-12-31', renewalNoticeDays: 60 }, now)
        .renewalState,
    ).toBe('HEALTHY');

    const healthy = computeContractProfitability(100000, 35000, 12);
    expect(healthy.grossMargin).toBe(65000);
    expect(healthy.grossMarginPct).toBe(65);
    expect(healthy.isLossMaking).toBe(false);

    const loss = computeContractProfitability(50000, 62000, 20);
    expect(loss.grossMargin).toBe(-12000);
    expect(loss.isLossMaking).toBe(true);
  });

  it('validates contract creation payloads strictly', () => {
    expect(validateContractInput({ customerId: '', title: 'AMC', contractType: 'AMC_COMPREHENSIVE', startDate: '2026-01-01', endDate: '2026-12-31' })).toMatch(/customer/i);
    expect(validateContractInput({ customerId: 'c1', title: 'AMC', contractType: 'INVALID', startDate: '2026-01-01', endDate: '2026-12-31' })).toMatch(/invalid contract type/i);
    expect(validateContractInput({ customerId: 'c1', title: 'AMC', contractType: 'AMC_COMPREHENSIVE', startDate: '2026-12-31', endDate: '2026-01-01' })).toMatch(/on or after/i);
    expect(validateContractInput({ customerId: 'c1', title: 'AMC', contractType: 'AMC_COMPREHENSIVE', startDate: '2026-01-01', endDate: '2026-12-31', partsDiscountPct: 120 })).toMatch(/0 and 100/i);
    expect(validateContractInput({ customerId: 'c1', title: 'AMC', contractType: 'AMC_COMPREHENSIVE', startDate: '2026-01-01', endDate: '2026-12-31', partsDiscountPct: 15 })).toBeNull();
  });
});
