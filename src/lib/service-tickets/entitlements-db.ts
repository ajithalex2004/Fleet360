/**
 * Server-side PostgreSQL repository for Field Service Management
 * AMC & Warranty Entitlement Engine:
 *   - fsm_service_contracts (CRUD, 1-click renewal, profitability rollups)
 *   - fsm_contract_coverages (inclusion & exclusion scope rules)
 *   - fsm_contract_usage_ledger (PM / Reactive / Emergency visit quota ledger)
 *   - asset_registry OEM warranty tracking
 *   - Live entitlement resolution & ticket binding
 */

import type { TxClient } from '@/lib/rls';
import { normalizeCode } from './workforce';
import { WorkforceError } from './workforce-db';
import {
  BILLING_FREQUENCIES,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  COVERAGE_SCOPE_LEVELS,
  USAGE_CATEGORIES,
  computeContractProfitability,
  resolveEntitlementDecision,
  validateContractInput,
  type AssetWarrantyRecord,
  type BillingFrequency,
  type ContractSlaOverrides,
  type ContractStatus,
  type ContractType,
  type CoverageScopeLevel,
  type EntitlementDecision,
  type FsmContractCoverage,
  type FsmContractUsageSummary,
  type FsmServiceContract,
  type UsageCategory,
} from './entitlements';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertUuid(v: unknown, label: string): string {
  const s = String(v ?? '').trim();
  if (!UUID_RE.test(s)) throw new WorkforceError(`Invalid ${label} ID.`, 400);
  return s;
}

function optUuid(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  return UUID_RE.test(s) ? s : null;
}

function optText(v: unknown, max = 500): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

function optDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim().slice(0, 10);
  if (!DATE_RE.test(s)) throw new WorkforceError('Date must be formatted YYYY-MM-DD.', 400);
  return s;
}

function optNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new WorkforceError('Numeric amounts must be zero or greater.', 400);
  return n;
}

function optInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new WorkforceError('Visit quotas must be whole numbers (0 or greater).', 400);
  return n;
}

function parseSlaOverrides(raw: unknown): ContractSlaOverrides {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: ContractSlaOverrides = {};
  if (obj.responseHours !== undefined && obj.responseHours !== null && obj.responseHours !== '') {
    const n = Number(obj.responseHours);
    if (Number.isFinite(n) && n > 0) out.responseHours = n;
  }
  if (obj.onSiteHours !== undefined && obj.onSiteHours !== null && obj.onSiteHours !== '') {
    const n = Number(obj.onSiteHours);
    if (Number.isFinite(n) && n > 0) out.onSiteHours = n;
  }
  if (obj.resolutionHours !== undefined && obj.resolutionHours !== null && obj.resolutionHours !== '') {
    const n = Number(obj.resolutionHours);
    if (Number.isFinite(n) && n > 0) out.resolutionHours = n;
  }
  return out;
}

// ── Contract Hydration ───────────────────────────────────────────────────────

interface ContractRow {
  id: string;
  tenant_id: string;
  contract_number: string;
  customer_id: string;
  customer_name: string | null;
  title: string;
  contract_type: string;
  status: string;
  start_date: string;
  end_date: string;
  auto_renew: boolean;
  renewal_notice_days: number;
  contract_value: string | number;
  currency: string;
  billing_frequency: string;
  labor_covered: boolean;
  parts_covered: boolean;
  consumables_covered: boolean;
  after_hours_covered: boolean;
  parts_discount_pct: string | number;
  labor_discount_pct: string | number;
  per_incident_cap_amount: string | number | null;
  annual_cap_amount: string | number | null;
  included_pm_visits: number | null;
  included_reactive_visits: number | null;
  included_emergency_visits: number | null;
  sla_overrides: unknown;
  exclusions_notes: string | null;
  document_url: string | null;
  renewed_from_contract_id: string | null;
  created_at: string;
  updated_at: string;
}

async function hydrateContracts(
  tx: TxClient,
  tenantId: string,
  rows: ContractRow[],
): Promise<FsmServiceContract[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  // 1. Coverages
  const covRows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      contract_id: string;
      scope_level: string;
      customer_site_id: string | null;
      site_name: string | null;
      asset_id: string | null;
      asset_name: string | null;
      service_type_key: string | null;
      is_excluded: boolean;
    }>
  >(
    `SELECT c.id::text, c.contract_id::text, c.scope_level,
            c.customer_site_id::text, cs.name AS site_name,
            c.asset_id::text, ar.name AS asset_name,
            c.service_type_key, c.is_excluded
       FROM fsm_contract_coverages c
       LEFT JOIN customer_sites cs ON cs.id = c.customer_site_id AND cs.deleted_at IS NULL
       LEFT JOIN asset_registry ar ON ar.id = c.asset_id
      WHERE c.tenant_id = $1 AND c.contract_id = ANY($2::uuid[])
      ORDER BY c.is_excluded ASC, c.created_at ASC`,
    tenantId,
    ids,
  );
  const covMap = new Map<string, FsmContractCoverage[]>();
  for (const cr of covRows) {
    const list = covMap.get(cr.contract_id) ?? [];
    list.push({
      id: cr.id,
      contractId: cr.contract_id,
      scopeLevel: (COVERAGE_SCOPE_LEVELS as readonly string[]).includes(cr.scope_level)
        ? (cr.scope_level as CoverageScopeLevel)
        : 'CUSTOMER_ALL',
      customerSiteId: cr.customer_site_id,
      siteName: cr.site_name,
      assetId: cr.asset_id,
      assetName: cr.asset_name,
      serviceTypeKey: cr.service_type_key,
      isExcluded: cr.is_excluded,
    });
    covMap.set(cr.contract_id, list);
  }

  // 2. Usage ledger aggregates
  const usageRows = await tx.$queryRawUnsafe<
    Array<{
      contract_id: string;
      usage_category: string;
      visits: string | number;
      covered_amount: string | number;
    }>
  >(
    `SELECT contract_id::text, usage_category,
            COALESCE(SUM(visits_consumed), 0) AS visits,
            COALESCE(SUM(covered_amount), 0) AS covered_amount
       FROM fsm_contract_usage_ledger
      WHERE tenant_id = $1 AND contract_id = ANY($2::uuid[])
      GROUP BY contract_id, usage_category`,
    tenantId,
    ids,
  );
  const usageMap = new Map<string, FsmContractUsageSummary>();
  for (const id of ids) {
    usageMap.set(id, { pmUsed: 0, reactiveUsed: 0, emergencyUsed: 0, totalVisitsUsed: 0, totalCoveredAmount: 0 });
  }
  for (const ur of usageRows) {
    const agg = usageMap.get(ur.contract_id);
    if (!agg) continue;
    const v = Number(ur.visits ?? 0);
    const amt = Number(ur.covered_amount ?? 0);
    if (ur.usage_category === 'PM') agg.pmUsed += v;
    else if (ur.usage_category === 'EMERGENCY') agg.emergencyUsed += v;
    else agg.reactiveUsed += v;
    agg.totalVisitsUsed += v;
    agg.totalCoveredAmount = Math.round((agg.totalCoveredAmount + amt) * 100) / 100;
  }

  // 3. Profitability rollup from linked service_tickets + service_case_costs
  const profRows = await tx.$queryRawUnsafe<
    Array<{
      contract_id: string;
      ticket_count: string | number;
      actual_cost: string | number;
    }>
  >(
    `SELECT st.contract_id::text,
            COUNT(DISTINCT st.id) AS ticket_count,
            COALESCE(SUM(COALESCE(scc.actual_amount, scc.approved_amount, scc.estimated_amount, 0)), 0) AS actual_cost
       FROM service_tickets st
       LEFT JOIN service_case_costs scc ON scc.ticket_id = st.id AND scc.tenant_id = st.tenant_id
      WHERE st.tenant_id = $1 AND st.deleted_at IS NULL AND st.contract_id = ANY($2::uuid[])
      GROUP BY st.contract_id`,
    tenantId,
    ids,
  ).catch(() => [] as Array<{ contract_id: string; ticket_count: string | number; actual_cost: string | number }>);

  const profMap = new Map<string, { ticketCount: number; actualCost: number }>();
  for (const pr of profRows) {
    profMap.set(pr.contract_id, {
      ticketCount: Number(pr.ticket_count ?? 0),
      actualCost: Number(pr.actual_cost ?? 0),
    });
  }

  return rows.map((r) => {
    const val = Number(r.contract_value ?? 0);
    const prof = profMap.get(r.id) ?? { ticketCount: 0, actualCost: 0 };
    return {
      id: r.id,
      tenantId: r.tenant_id,
      contractNumber: r.contract_number,
      customerId: r.customer_id,
      customerName: r.customer_name,
      title: r.title,
      contractType: (CONTRACT_TYPES as readonly string[]).includes(r.contract_type)
        ? (r.contract_type as ContractType)
        : 'AMC_COMPREHENSIVE',
      status: (CONTRACT_STATUSES as readonly string[]).includes(r.status) ? (r.status as ContractStatus) : 'DRAFT',
      startDate: r.start_date.slice(0, 10),
      endDate: r.end_date.slice(0, 10),
      autoRenew: r.auto_renew,
      renewalNoticeDays: Number(r.renewal_notice_days ?? 60),
      contractValue: val,
      currency: r.currency || 'AED',
      billingFrequency: (BILLING_FREQUENCIES as readonly string[]).includes(r.billing_frequency)
        ? (r.billing_frequency as BillingFrequency)
        : 'ANNUAL',
      laborCovered: r.labor_covered,
      partsCovered: r.parts_covered,
      consumablesCovered: r.consumables_covered,
      afterHoursCovered: r.after_hours_covered,
      partsDiscountPct: Number(r.parts_discount_pct ?? 0),
      laborDiscountPct: Number(r.labor_discount_pct ?? 0),
      perIncidentCapAmount: r.per_incident_cap_amount !== null ? Number(r.per_incident_cap_amount) : null,
      annualCapAmount: r.annual_cap_amount !== null ? Number(r.annual_cap_amount) : null,
      includedPmVisits: r.included_pm_visits !== null ? Number(r.included_pm_visits) : null,
      includedReactiveVisits: r.included_reactive_visits !== null ? Number(r.included_reactive_visits) : null,
      includedEmergencyVisits: r.included_emergency_visits !== null ? Number(r.included_emergency_visits) : null,
      slaOverrides: parseSlaOverrides(r.sla_overrides),
      exclusionsNotes: r.exclusions_notes,
      documentUrl: r.document_url,
      renewedFromContractId: r.renewed_from_contract_id,
      coverages: covMap.get(r.id) ?? [],
      usage: usageMap.get(r.id) ?? {
        pmUsed: 0,
        reactiveUsed: 0,
        emergencyUsed: 0,
        totalVisitsUsed: 0,
        totalCoveredAmount: 0,
      },
      profitability: computeContractProfitability(val, prof.actualCost, prof.ticketCount),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

// ── Contracts CRUD ───────────────────────────────────────────────────────────

export async function listContracts(
  tx: TxClient,
  tenantId: string,
  opts?: { customerId?: string; status?: string },
): Promise<FsmServiceContract[]> {
  const where: string[] = ['sc.tenant_id = $1', 'sc.deleted_at IS NULL'];
  const params: unknown[] = [tenantId];
  let idx = 2;

  if (opts?.customerId) {
    where.push(`sc.customer_id = $${idx++}`);
    params.push(opts.customerId);
  }
  if (opts?.status && (CONTRACT_STATUSES as readonly string[]).includes(opts.status)) {
    where.push(`sc.status = $${idx++}`);
    params.push(opts.status);
  }

  const rows = await tx.$queryRawUnsafe<ContractRow[]>(
    `SELECT sc.id::text, sc.tenant_id, sc.contract_number, sc.customer_id,
            cu.name_en AS customer_name, sc.title, sc.contract_type, sc.status,
            sc.start_date::text, sc.end_date::text, sc.auto_renew, sc.renewal_notice_days,
            sc.contract_value, sc.currency, sc.billing_frequency,
            sc.labor_covered, sc.parts_covered, sc.consumables_covered, sc.after_hours_covered,
            sc.parts_discount_pct, sc.labor_discount_pct,
            sc.per_incident_cap_amount, sc.annual_cap_amount,
            sc.included_pm_visits, sc.included_reactive_visits, sc.included_emergency_visits,
            sc.sla_overrides, sc.exclusions_notes, sc.document_url,
            sc.renewed_from_contract_id::text,
            sc.created_at::text, sc.updated_at::text
       FROM fsm_service_contracts sc
       LEFT JOIN customers cu ON cu.id = sc.customer_id AND cu.tenant_id = sc.tenant_id
      WHERE ${where.join(' AND ')}
      ORDER BY CASE sc.status WHEN 'ACTIVE' THEN 0 WHEN 'DRAFT' THEN 1 ELSE 2 END,
               sc.end_date ASC`,
    ...params,
  );
  return hydrateContracts(tx, tenantId, rows);
}

export async function getContract(tx: TxClient, tenantId: string, id: string): Promise<FsmServiceContract> {
  const contractId = assertUuid(id, 'contract');
  const rows = await tx.$queryRawUnsafe<ContractRow[]>(
    `SELECT sc.id::text, sc.tenant_id, sc.contract_number, sc.customer_id,
            cu.name_en AS customer_name, sc.title, sc.contract_type, sc.status,
            sc.start_date::text, sc.end_date::text, sc.auto_renew, sc.renewal_notice_days,
            sc.contract_value, sc.currency, sc.billing_frequency,
            sc.labor_covered, sc.parts_covered, sc.consumables_covered, sc.after_hours_covered,
            sc.parts_discount_pct, sc.labor_discount_pct,
            sc.per_incident_cap_amount, sc.annual_cap_amount,
            sc.included_pm_visits, sc.included_reactive_visits, sc.included_emergency_visits,
            sc.sla_overrides, sc.exclusions_notes, sc.document_url,
            sc.renewed_from_contract_id::text,
            sc.created_at::text, sc.updated_at::text
       FROM fsm_service_contracts sc
       LEFT JOIN customers cu ON cu.id = sc.customer_id AND cu.tenant_id = sc.tenant_id
      WHERE sc.id = $1::uuid AND sc.tenant_id = $2 AND sc.deleted_at IS NULL`,
    contractId,
    tenantId,
  );
  if (!rows[0]) throw new WorkforceError('Service contract not found.', 404);
  const [hydrated] = await hydrateContracts(tx, tenantId, rows);
  return hydrated;
}

export async function replaceContractCoverages(
  tx: TxClient,
  tenantId: string,
  contractId: string,
  coverages: Array<Record<string, unknown>>,
): Promise<void> {
  await tx.$executeRawUnsafe(
    `DELETE FROM fsm_contract_coverages WHERE tenant_id = $1 AND contract_id = $2::uuid`,
    tenantId,
    contractId,
  );
  for (const cov of coverages) {
    const lvlRaw = String(cov.scopeLevel ?? 'CUSTOMER_ALL').toUpperCase();
    const scopeLevel: CoverageScopeLevel = (COVERAGE_SCOPE_LEVELS as readonly string[]).includes(lvlRaw)
      ? (lvlRaw as CoverageScopeLevel)
      : 'CUSTOMER_ALL';
    const customerSiteId = scopeLevel === 'SITE' ? optUuid(cov.customerSiteId) : null;
    const assetId = scopeLevel === 'ASSET' ? optUuid(cov.assetId) : null;
    const serviceTypeKey = scopeLevel === 'SERVICE_TYPE' ? optText(cov.serviceTypeKey, 64) : null;
    if (scopeLevel === 'SITE' && !customerSiteId) continue;
    if (scopeLevel === 'ASSET' && !assetId) continue;
    if (scopeLevel === 'SERVICE_TYPE' && !serviceTypeKey) continue;

    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_contract_coverages (
         tenant_id, contract_id, scope_level, customer_site_id, asset_id, service_type_key, is_excluded
       ) VALUES ($1, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7)`,
      tenantId,
      contractId,
      scopeLevel,
      customerSiteId,
      assetId,
      serviceTypeKey,
      cov.isExcluded === true,
    );
  }
}

async function generateContractNumber(tx: TxClient, tenantId: string, contractType: string): Promise<string> {
  const prefix = contractType.includes('WARRANTY') ? 'WRN' : contractType === 'SLA_RETAINER' ? 'SLA' : 'AMC';
  const year = new Date().getFullYear();
  const [cnt] = await tx.$queryRawUnsafe<Array<{ n: string | number }>>(
    `SELECT COUNT(*) AS n FROM fsm_service_contracts WHERE tenant_id = $1 AND contract_number LIKE $2`,
    tenantId,
    `${prefix}-${year}-%`,
  );
  const seq = Number(cnt?.n ?? 0) + 1;
  return `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
}

export async function createContract(
  tx: TxClient,
  tenantId: string,
  actor: string,
  input: Record<string, unknown>,
): Promise<FsmServiceContract> {
  const err = validateContractInput(input);
  if (err) throw new WorkforceError(err, 400);

  const customerId = String(input.customerId).trim();
  const title = String(input.title).trim();
  const contractType = String(input.contractType).trim().toUpperCase() as ContractType;
  const statusRaw = String(input.status ?? 'ACTIVE').trim().toUpperCase();
  const status: ContractStatus = (CONTRACT_STATUSES as readonly string[]).includes(statusRaw)
    ? (statusRaw as ContractStatus)
    : 'ACTIVE';
  const startDate = optDate(input.startDate)!;
  const endDate = optDate(input.endDate)!;
  const contractNumber =
    optText(input.contractNumber, 48)
      ? normalizeCode(String(input.contractNumber), 48)
      : await generateContractNumber(tx, tenantId, contractType);

  const billingRaw = String(input.billingFrequency ?? 'ANNUAL').toUpperCase();
  const billingFrequency: BillingFrequency = (BILLING_FREQUENCIES as readonly string[]).includes(billingRaw)
    ? (billingRaw as BillingFrequency)
    : 'ANNUAL';

  const contractValue = optNum(input.contractValue) ?? 0;
  const partsDiscountPct = optNum(input.partsDiscountPct) ?? 0;
  const laborDiscountPct = optNum(input.laborDiscountPct) ?? 0;
  const renewalNoticeDays = optInt(input.renewalNoticeDays) ?? 60;

  try {
    const [created] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fsm_service_contracts (
         tenant_id, contract_number, customer_id, title, contract_type, status,
         start_date, end_date, auto_renew, renewal_notice_days,
         contract_value, currency, billing_frequency,
         labor_covered, parts_covered, consumables_covered, after_hours_covered,
         parts_discount_pct, labor_discount_pct,
         per_incident_cap_amount, annual_cap_amount,
         included_pm_visits, included_reactive_visits, included_emergency_visits,
         sla_overrides, exclusions_notes, document_url, renewed_from_contract_id, created_by
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7::date, $8::date, $9, $10,
         $11, $12, $13,
         $14, $15, $16, $17,
         $18, $19,
         $20, $21,
         $22, $23, $24,
         $25::jsonb, $26, $27, $28::uuid, $29
       ) RETURNING id::text`,
      tenantId,
      contractNumber,
      customerId,
      title,
      contractType,
      status,
      startDate,
      endDate,
      input.autoRenew === true,
      Math.min(365, renewalNoticeDays),
      contractValue,
      optText(input.currency, 8) ?? 'AED',
      billingFrequency,
      input.laborCovered !== false,
      input.partsCovered === true,
      input.consumablesCovered === true,
      input.afterHoursCovered === true,
      partsDiscountPct,
      laborDiscountPct,
      optNum(input.perIncidentCapAmount),
      optNum(input.annualCapAmount),
      optInt(input.includedPmVisits),
      optInt(input.includedReactiveVisits),
      optInt(input.includedEmergencyVisits),
      JSON.stringify(parseSlaOverrides(input.slaOverrides)),
      optText(input.exclusionsNotes, 2000),
      optText(input.documentUrl, 500),
      optUuid(input.renewedFromContractId),
      actor,
    );

    const coverages = Array.isArray(input.coverages)
      ? (input.coverages as Array<Record<string, unknown>>)
      : [{ scopeLevel: 'CUSTOMER_ALL', isExcluded: false }];
    await replaceContractCoverages(tx, tenantId, created.id, coverages);

    return getContract(tx, tenantId, created.id);
  } catch (e) {
    if (e instanceof Error && /unique/i.test(e.message)) {
      throw new WorkforceError(`Contract number "${contractNumber}" already exists.`, 409);
    }
    throw e;
  }
}

export async function updateContract(
  tx: TxClient,
  tenantId: string,
  id: string,
  input: Record<string, unknown>,
): Promise<FsmServiceContract> {
  const existing = await getContract(tx, tenantId, id);
  const merged = {
    customerId: input.customerId ?? existing.customerId,
    title: input.title ?? existing.title,
    contractType: input.contractType ?? existing.contractType,
    startDate: input.startDate ?? existing.startDate,
    endDate: input.endDate ?? existing.endDate,
    partsDiscountPct: input.partsDiscountPct ?? existing.partsDiscountPct,
    laborDiscountPct: input.laborDiscountPct ?? existing.laborDiscountPct,
  };
  const err = validateContractInput(merged);
  if (err) throw new WorkforceError(err, 400);

  const statusRaw = String(input.status ?? existing.status).toUpperCase();
  const status: ContractStatus = (CONTRACT_STATUSES as readonly string[]).includes(statusRaw)
    ? (statusRaw as ContractStatus)
    : existing.status;
  const billingRaw = String(input.billingFrequency ?? existing.billingFrequency).toUpperCase();
  const billingFrequency: BillingFrequency = (BILLING_FREQUENCIES as readonly string[]).includes(billingRaw)
    ? (billingRaw as BillingFrequency)
    : existing.billingFrequency;

  await tx.$executeRawUnsafe(
    `UPDATE fsm_service_contracts
        SET title = $3,
            contract_type = $4,
            status = $5,
            start_date = $6::date,
            end_date = $7::date,
            auto_renew = $8,
            renewal_notice_days = $9,
            contract_value = $10,
            currency = $11,
            billing_frequency = $12,
            labor_covered = $13,
            parts_covered = $14,
            consumables_covered = $15,
            after_hours_covered = $16,
            parts_discount_pct = $17,
            labor_discount_pct = $18,
            per_incident_cap_amount = $19,
            annual_cap_amount = $20,
            included_pm_visits = $21,
            included_reactive_visits = $22,
            included_emergency_visits = $23,
            sla_overrides = $24::jsonb,
            exclusions_notes = $25,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    existing.id,
    tenantId,
    String(merged.title).trim(),
    String(merged.contractType).toUpperCase(),
    status,
    optDate(merged.startDate),
    optDate(merged.endDate),
    input.autoRenew !== undefined ? input.autoRenew === true : existing.autoRenew,
    Math.min(365, optInt(input.renewalNoticeDays ?? existing.renewalNoticeDays) ?? 60),
    optNum(input.contractValue ?? existing.contractValue) ?? 0,
    optText(input.currency ?? existing.currency, 8) ?? 'AED',
    billingFrequency,
    input.laborCovered !== undefined ? input.laborCovered === true : existing.laborCovered,
    input.partsCovered !== undefined ? input.partsCovered === true : existing.partsCovered,
    input.consumablesCovered !== undefined ? input.consumablesCovered === true : existing.consumablesCovered,
    input.afterHoursCovered !== undefined ? input.afterHoursCovered === true : existing.afterHoursCovered,
    optNum(merged.partsDiscountPct) ?? 0,
    optNum(merged.laborDiscountPct) ?? 0,
    input.perIncidentCapAmount !== undefined ? optNum(input.perIncidentCapAmount) : existing.perIncidentCapAmount,
    input.annualCapAmount !== undefined ? optNum(input.annualCapAmount) : existing.annualCapAmount,
    input.includedPmVisits !== undefined ? optInt(input.includedPmVisits) : existing.includedPmVisits,
    input.includedReactiveVisits !== undefined ? optInt(input.includedReactiveVisits) : existing.includedReactiveVisits,
    input.includedEmergencyVisits !== undefined ? optInt(input.includedEmergencyVisits) : existing.includedEmergencyVisits,
    JSON.stringify(input.slaOverrides !== undefined ? parseSlaOverrides(input.slaOverrides) : existing.slaOverrides),
    input.exclusionsNotes !== undefined ? optText(input.exclusionsNotes, 2000) : existing.exclusionsNotes,
  );

  if (Array.isArray(input.coverages)) {
    await replaceContractCoverages(tx, tenantId, existing.id, input.coverages as Array<Record<string, unknown>>);
  }

  return getContract(tx, tenantId, existing.id);
}

export async function softDeleteContract(tx: TxClient, tenantId: string, id: string): Promise<void> {
  const contractId = assertUuid(id, 'contract');
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_service_contracts SET deleted_at = NOW(), updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
    contractId,
    tenantId,
  );
  if (!count) throw new WorkforceError('Service contract not found.', 404);
}

export async function renewContract(
  tx: TxClient,
  tenantId: string,
  id: string,
  actor: string,
  overrides?: Record<string, unknown>,
): Promise<FsmServiceContract> {
  const prior = await getContract(tx, tenantId, id);
  const priorStart = new Date(`${prior.startDate}T00:00:00Z`);
  const priorEnd = new Date(`${prior.endDate}T00:00:00Z`);
  const durationDays = Math.max(30, Math.round((priorEnd.getTime() - priorStart.getTime()) / 86_400_000));

  const nextStart = new Date(priorEnd.getTime() + 86_400_000);
  const nextEnd = new Date(nextStart.getTime() + durationDays * 86_400_000);

  const renewed = await createContract(tx, tenantId, actor, {
    customerId: prior.customerId,
    title: overrides?.title ?? prior.title,
    contractType: prior.contractType,
    status: 'ACTIVE',
    startDate: overrides?.startDate ?? nextStart.toISOString().slice(0, 10),
    endDate: overrides?.endDate ?? nextEnd.toISOString().slice(0, 10),
    autoRenew: prior.autoRenew,
    renewalNoticeDays: prior.renewalNoticeDays,
    contractValue: overrides?.contractValue ?? prior.contractValue,
    currency: prior.currency,
    billingFrequency: prior.billingFrequency,
    laborCovered: prior.laborCovered,
    partsCovered: prior.partsCovered,
    consumablesCovered: prior.consumablesCovered,
    afterHoursCovered: prior.afterHoursCovered,
    partsDiscountPct: prior.partsDiscountPct,
    laborDiscountPct: prior.laborDiscountPct,
    perIncidentCapAmount: prior.perIncidentCapAmount,
    annualCapAmount: prior.annualCapAmount,
    includedPmVisits: prior.includedPmVisits,
    includedReactiveVisits: prior.includedReactiveVisits,
    includedEmergencyVisits: prior.includedEmergencyVisits,
    slaOverrides: prior.slaOverrides,
    exclusionsNotes: prior.exclusionsNotes,
    renewedFromContractId: prior.id,
    coverages: prior.coverages.map((c) => ({
      scopeLevel: c.scopeLevel,
      customerSiteId: c.customerSiteId,
      assetId: c.assetId,
      serviceTypeKey: c.serviceTypeKey,
      isExcluded: c.isExcluded,
    })),
  });

  await tx.$executeRawUnsafe(
    `UPDATE fsm_service_contracts SET status = 'RENEWED', updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    prior.id,
    tenantId,
  );

  return renewed;
}

// ── Usage Recording & Live Entitlement Resolution ────────────────────────────

export async function recordContractUsage(
  tx: TxClient,
  tenantId: string,
  input: {
    contractId: string;
    ticketId: string;
    usageCategory?: UsageCategory;
    visitsConsumed?: number;
    coveredAmount?: number;
    notes?: string | null;
  },
): Promise<void> {
  const cat = input.usageCategory && (USAGE_CATEGORIES as readonly string[]).includes(input.usageCategory)
    ? input.usageCategory
    : 'REACTIVE';
  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_contract_usage_ledger (
       tenant_id, contract_id, ticket_id, usage_category, visits_consumed, covered_amount, notes
     ) VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, contract_id, ticket_id) DO UPDATE
       SET usage_category = EXCLUDED.usage_category,
           visits_consumed = EXCLUDED.visits_consumed,
           covered_amount = EXCLUDED.covered_amount,
           notes = COALESCE(EXCLUDED.notes, fsm_contract_usage_ledger.notes)`,
    tenantId,
    input.contractId,
    input.ticketId,
    cat,
    Math.max(0, Math.round(input.visitsConsumed ?? 1)),
    Math.max(0, input.coveredAmount ?? 0),
    optText(input.notes, 300),
  );
}

export async function resolveTicketEntitlement(
  tx: TxClient,
  tenantId: string,
  input: {
    customerId: string;
    customerSiteId?: string | null;
    assetId?: string | null;
    serviceTypeKey?: string | null;
    usageCategory?: UsageCategory;
    asOf?: Date;
  },
): Promise<EntitlementDecision> {
  const contracts = await listContracts(tx, tenantId, { customerId: input.customerId });

  let assetWarranty: Pick<AssetWarrantyRecord, 'warrantyProvider' | 'warrantyStartDate' | 'warrantyEndDate'> | null =
    null;
  if (input.assetId && UUID_RE.test(input.assetId)) {
    const [row] = await tx.$queryRawUnsafe<
      Array<{
        warranty_provider: string | null;
        warranty_start_date: string | null;
        warranty_end_date: string | null;
      }>
    >(
      `SELECT to_jsonb(asset_registry) ->> 'warranty_provider' AS warranty_provider,
              to_jsonb(asset_registry) ->> 'warranty_start_date' AS warranty_start_date,
              to_jsonb(asset_registry) ->> 'warranty_end_date' AS warranty_end_date
         FROM asset_registry
        WHERE id = $1::uuid AND tenant_id = $2`,
      input.assetId,
      tenantId,
    ).catch(() => []);
    if (row && row.warranty_end_date) {
      assetWarranty = {
        warrantyProvider: row.warranty_provider,
        warrantyStartDate: row.warranty_start_date,
        warrantyEndDate: row.warranty_end_date,
      };
    }
  }

  return resolveEntitlementDecision({
    contracts,
    assetWarranty,
    siteId: input.customerSiteId ?? null,
    assetId: input.assetId ?? null,
    serviceTypeKey: input.serviceTypeKey ?? null,
    usageCategory: input.usageCategory ?? 'REACTIVE',
    asOf: input.asOf ?? new Date(),
  });
}

// ── Equipment Warranties (asset_registry) ────────────────────────────────────

export async function listAssetWarranties(
  tx: TxClient,
  tenantId: string,
  customerId?: string,
): Promise<AssetWarrantyRecord[]> {
  const where = [
    'ar.tenant_id = $1',
    `COALESCE(ar.is_active, TRUE)`,
    `ar.customer_id IS NOT NULL`,
    `COALESCE(ar.asset_type, 'EQUIPMENT') <> 'CONSUMABLE'`,
  ];
  const params: unknown[] = [tenantId];
  if (customerId) {
    where.push('ar.customer_id = $2');
    params.push(customerId);
  }
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      asset_no: string;
      name: string;
      serial_number: string | null;
      tag_id: string | null;
      customer_id: string | null;
      customer_name: string | null;
      customer_site_id: string | null;
      site_name: string | null;
      manufacturer: string | null;
      model: string | null;
      warranty_provider: string | null;
      warranty_start_date: string | null;
      warranty_end_date: string | null;
      installed_at: string | null;
    }>
  >(
    `SELECT ar.id::text, ar.asset_no, ar.name, ar.serial_number, ar.tag_id,
            ar.customer_id, cu.name_en AS customer_name,
            ar.customer_site_id::text, cs.name AS site_name,
            ar.manufacturer, ar.model,
            to_jsonb(ar) ->> 'warranty_provider' AS warranty_provider,
            to_jsonb(ar) ->> 'warranty_start_date' AS warranty_start_date,
            to_jsonb(ar) ->> 'warranty_end_date' AS warranty_end_date,
            to_jsonb(ar) ->> 'installed_at' AS installed_at
       FROM asset_registry ar
       LEFT JOIN customers cu ON cu.id = ar.customer_id AND cu.tenant_id = ar.tenant_id
       LEFT JOIN customer_sites cs ON cs.id = ar.customer_site_id AND cs.deleted_at IS NULL
      WHERE ${where.join(' AND ')}
      ORDER BY ar.name ASC
      LIMIT 300`,
    ...params,
  );
  return rows.map((r) => ({
    assetId: r.id,
    assetNo: r.asset_no,
    name: r.name,
    serialNumber: r.serial_number,
    tagId: r.tag_id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerSiteId: r.customer_site_id,
    siteName: r.site_name,
    manufacturer: r.manufacturer,
    model: r.model,
    warrantyProvider: r.warranty_provider,
    warrantyStartDate: r.warranty_start_date ? r.warranty_start_date.slice(0, 10) : null,
    warrantyEndDate: r.warranty_end_date ? r.warranty_end_date.slice(0, 10) : null,
    installedAt: r.installed_at ? r.installed_at.slice(0, 10) : null,
  }));
}

export async function updateAssetWarranty(
  tx: TxClient,
  tenantId: string,
  assetId: string,
  input: Record<string, unknown>,
): Promise<AssetWarrantyRecord> {
  const id = assertUuid(assetId, 'asset');
  const warrantyProvider = optText(input.warrantyProvider, 160);
  const warrantyStartDate = optDate(input.warrantyStartDate);
  const warrantyEndDate = optDate(input.warrantyEndDate);
  const installedAt = optDate(input.installedAt);
  if (warrantyStartDate && warrantyEndDate && warrantyEndDate < warrantyStartDate) {
    throw new WorkforceError('Warranty end date must be on or after start date.', 400);
  }

  const count = await tx.$executeRawUnsafe(
    `UPDATE asset_registry
        SET warranty_provider = $3,
            warranty_start_date = $4::date,
            warranty_end_date = $5::date,
            installed_at = $6::date
      WHERE id = $1::uuid AND tenant_id = $2`,
    id,
    tenantId,
    warrantyProvider,
    warrantyStartDate,
    warrantyEndDate,
    installedAt,
  );
  if (!count) throw new WorkforceError('Equipment asset not found.', 404);

  const list = await listAssetWarranties(tx, tenantId);
  const found = list.find((a) => a.assetId === id);
  if (!found) throw new WorkforceError('Equipment asset not found.', 404);
  return found;
}
