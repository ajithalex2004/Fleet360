'use client';

/**
 * /service-tickets/contracts — AMC, Warranty & Entitlement Engine Console
 *
 * Three integrated tabs (Light & Dark theme-native):
 *   1. AMC & Service Contracts — CRUD, coverage inclusions/exclusions, visit quota
 *      utilization bars, real-time cost-ledger profitability, and 1-click renewal.
 *   2. Equipment Warranties    — Customer installed equipment OEM warranty tracking & editor.
 *   3. Entitlement Simulator   — Live resolver testing Customer + Site + Asset + Type + Category.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ShieldCheck,
  FileText,
  Wrench,
  Sparkles,
  Plus,
  Search,
  RefreshCw,
  Pencil,
  Trash2,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  X,
  TrendingUp,
  TrendingDown,
  DollarSign,
  Clock,
  Layers,
} from 'lucide-react';
import { PageHeader, KpiCard, StatGrid } from '@/components/ui/page-theme';
import {
  BILLING_FREQUENCIES,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  CONTRACT_TYPE_META,
  COVERAGE_SCOPE_LEVELS,
  USAGE_CATEGORIES,
  evaluateAssetWarrantyStatus,
  evaluateContractRenewalStatus,
  type AssetWarrantyRecord,
  type BillingFrequency,
  type ContractStatus,
  type ContractType,
  type CoverageScopeLevel,
  type EntitlementDecision,
  type FsmServiceContract,
  type UsageCategory,
} from '@/lib/service-tickets/entitlements';

type TabKey = 'contracts' | 'warranties' | 'simulator';

interface CustomerOption {
  id: string;
  code: string;
  name: string;
}
interface SiteOption {
  id: string;
  customerId: string;
  name: string;
}
interface AssetOption {
  id: string;
  assetNo: string;
  name: string;
  customerSiteId: string | null;
}

const STATUS_BADGE: Record<ContractStatus, string> = {
  ACTIVE: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  DRAFT: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  SUSPENDED: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  EXPIRED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  CANCELLED: 'bg-slate-500/15 text-slate-500 border-slate-500/30',
  RENEWED: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
};

const WARRANTY_BADGE: Record<string, string> = {
  ACTIVE: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  EXPIRING_SOON: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  EXPIRED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  NO_WARRANTY: 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30',
};

export default function FsmContractsPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('contracts');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [contracts, setContracts] = useState<FsmServiceContract[]>([]);
  const [warranties, setWarranties] = useState<AssetWarrantyRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [serviceTypes, setServiceTypes] = useState<Array<{ key: string; name: string }>>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [editingContract, setEditingContract] = useState<FsmServiceContract | 'NEW' | null>(null);
  const [editingWarranty, setEditingWarranty] = useState<AssetWarrantyRecord | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, wRes, ctxRes, ffRes] = await Promise.all([
        fetch('/api/service-tickets/contracts', { cache: 'no-store' }),
        fetch('/api/service-tickets/warranties', { cache: 'no-store' }),
        fetch('/api/service-tickets/contracts/context', { cache: 'no-store' }),
        fetch('/api/service-tickets/form-fields', { cache: 'no-store' }),
      ]);
      const [cData, wData, ctxData, ffData] = await Promise.all([
        cRes.ok ? cRes.json() : { contracts: [] },
        wRes.ok ? wRes.json() : { warranties: [] },
        ctxRes.ok ? ctxRes.json() : { customers: [] },
        ffRes.ok
          ? (ffRes.json() as Promise<{ typeConfig?: Record<string, { name?: string }> }>)
          : Promise.resolve({ typeConfig: {} as Record<string, { name?: string }> }),
      ]);
      setContracts(Array.isArray(cData.contracts) ? cData.contracts : []);
      setWarranties(Array.isArray(wData.warranties) ? wData.warranties : []);
      setCustomers(Array.isArray(ctxData.customers) ? ctxData.customers : []);
      if (ffData.typeConfig && typeof ffData.typeConfig === 'object') {
        setServiceTypes(
          Object.entries(ffData.typeConfig).map(([key, cfg]) => ({ key, name: cfg?.name ?? key })),
        );
      }
    } catch {
      setBanner({ kind: 'error', text: 'Failed to load AMC contracts & warranties.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const kpis = useMemo(() => {
    const active = contracts.filter((c) => c.status === 'ACTIVE');
    const totalValue = active.reduce((acc, c) => acc + c.contractValue, 0);
    const expiringSoon = active.filter((c) => evaluateContractRenewalStatus(c).renewalState === 'EXPIRING_SOON').length;
    const activeWarranties = warranties.filter((w) => {
      const st = evaluateAssetWarrantyStatus(w).status;
      return st === 'ACTIVE' || st === 'EXPIRING_SOON';
    }).length;
    return { activeCount: active.length, totalValue, expiringSoon, activeWarranties };
  }, [contracts, warranties]);

  const filteredContracts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contracts.filter((c) => {
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.contractNumber.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        (c.customerName ?? '').toLowerCase().includes(q) ||
        c.contractType.toLowerCase().includes(q)
      );
    });
  }, [contracts, search, statusFilter]);

  const filteredWarranties = useMemo(() => {
    const q = search.trim().toLowerCase();
    return warranties.filter((w) => {
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.assetNo.toLowerCase().includes(q) ||
        (w.customerName ?? '').toLowerCase().includes(q) ||
        (w.warrantyProvider ?? '').toLowerCase().includes(q) ||
        (w.serialNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [warranties, search]);

  const handleRenew = async (contract: FsmServiceContract) => {
    if (
      !window.confirm(
        `Renew ${contract.contractNumber} ("${contract.title}") for the next contract term? The current contract will be marked RENEWED.`,
      )
    ) {
      return;
    }
    const res = await fetch(`/api/service-tickets/contracts/${contract.id}/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner({ kind: 'error', text: data.error ?? 'Renewal failed.' });
      return;
    }
    setBanner({ kind: 'success', text: `Created renewed contract ${data.contract?.contractNumber ?? ''}!` });
    await loadAll();
  };

  const handleDeleteContract = async (contract: FsmServiceContract) => {
    if (!window.confirm(`Delete contract ${contract.contractNumber} ("${contract.title}")?`)) return;
    const res = await fetch(`/api/service-tickets/contracts/${contract.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setBanner({ kind: 'error', text: data.error ?? 'Delete failed.' });
      return;
    }
    setBanner({ kind: 'success', text: `Deleted ${contract.contractNumber}.` });
    await loadAll();
  };

  return (
    <div className="space-y-6 max-w-7xl">
      <PageHeader
        title="AMC & Warranty Entitlement Engine"
        subtitle="Service contracts, site/asset coverage scopes, visit quotas, OEM warranties, profitability & live entitlement resolution"
        icon={ShieldCheck}
        accent="violet"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/service-tickets"
              className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-main)]"
            >
              Back to Requests
            </Link>
            <button
              type="button"
              onClick={() => setEditingContract('NEW')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" /> New Contract
            </button>
          </div>
        }
      />

      {banner && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium flex items-center justify-between border ${
            banner.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span className="flex items-center gap-2">
            {banner.kind === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            {banner.text}
          </span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <StatGrid cols={4}>
        <KpiCard label="Active Contracts" value={kpis.activeCount} sub={`${contracts.length} total`} accent="violet" icon={FileText} />
        <KpiCard
          label="Active Contract Value"
          value={`AED ${kpis.totalValue.toLocaleString()}`}
          sub="annualized book"
          accent="emerald"
          icon={DollarSign}
        />
        <KpiCard label="Renewals Due Soon" value={kpis.expiringSoon} sub="within notice window" accent="amber" icon={Clock} />
        <KpiCard label="Active Equipment Warranties" value={kpis.activeWarranties} sub={`${warranties.length} tracked assets`} accent="cyan" icon={Wrench} />
      </StatGrid>

      {/* Tabs + Search */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1 gap-1">
          {(
            [
              { key: 'contracts', label: `AMC & Contracts (${contracts.length})`, icon: FileText },
              { key: 'warranties', label: `Equipment Warranties (${warranties.length})`, icon: Wrench },
              { key: 'simulator', label: 'Entitlement Simulator', icon: Sparkles },
            ] as const
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === key ? 'bg-violet-600 text-white' : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>

        {activeTab !== 'simulator' && (
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={activeTab === 'contracts' ? 'Search contracts or customers…' : 'Search equipment or OEM…'}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-main)] w-56"
              />
            </div>
            {activeTab === 'contracts' && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-xs text-[var(--text-main)]"
              >
                <option value="ALL">All Statuses</option>
                {CONTRACT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => void loadAll()}
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-main)]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: AMC & Service Contracts */}
      {activeTab === 'contracts' && (
        filteredContracts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-12 text-center space-y-3 text-xs text-[var(--text-muted)]">
            <p className="text-sm font-semibold text-[var(--text-main)]">No AMC or service contracts created yet.</p>
            <p>Create customer AMCs, warranty extensions, or SLA retainers to automate entitlement checks on every incoming request.</p>
            <button
              type="button"
              onClick={() => setEditingContract('NEW')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 text-white font-semibold"
            >
              <Plus className="w-4 h-4" /> Create First Contract
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredContracts.map((c) => {
              const renewal = evaluateContractRenewalStatus(c);
              return (
                <div
                  key={c.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3.5 text-xs"
                >
                  {/* Top row */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-violet-700 dark:text-violet-300">
                          {c.contractNumber}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_BADGE[c.status]}`}>
                          {c.status}
                        </span>
                        {renewal.renewalState === 'EXPIRING_SOON' && renewal.daysRemaining !== null && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                            Expires in {renewal.daysRemaining}d
                          </span>
                        )}
                        {renewal.renewalState === 'EXPIRED' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                            Expired
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-bold text-[var(--text-main)]">{c.title}</h3>
                      <div className="text-[var(--text-muted)]">
                        {c.customerName || c.customerId} · {CONTRACT_TYPE_META[c.contractType].label}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-bold text-[var(--text-main)] tabular-nums">
                        {c.currency} {c.contractValue.toLocaleString()}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {c.startDate} → {c.endDate}
                      </div>
                    </div>
                  </div>

                  {/* Coverage terms badges */}
                  <div className="flex flex-wrap gap-1.5">
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${c.laborCovered ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' : 'bg-[var(--bg-main)] text-[var(--text-faint)] border-[var(--border-subtle)]'}`}>
                      {c.laborCovered ? '✓ Labor Covered' : '✕ Labor Excluded'}
                    </span>
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${c.partsCovered ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' : 'bg-[var(--bg-main)] text-[var(--text-faint)] border-[var(--border-subtle)]'}`}>
                      {c.partsCovered ? '✓ Parts Covered' : `Parts ${c.partsDiscountPct > 0 ? `(${c.partsDiscountPct}% off)` : 'Excluded'}`}
                    </span>
                    {c.consumablesCovered && (
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30">
                        ✓ Consumables
                      </span>
                    )}
                    {c.afterHoursCovered && (
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-500/30">
                        24/7 After-Hours
                      </span>
                    )}
                  </div>

                  {/* Scopes */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <Layers className="w-3 h-3 text-[var(--text-faint)]" />
                    {c.coverages.map((cov) => (
                      <span
                        key={cov.id}
                        className={`px-2 py-0.5 rounded border font-medium ${
                          cov.isExcluded
                            ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
                            : 'bg-[var(--bg-main)] text-[var(--text-main)] border-[var(--border-subtle)]'
                        }`}
                      >
                        {cov.isExcluded ? 'EXCL: ' : ''}
                        {cov.scopeLevel === 'CUSTOMER_ALL'
                          ? 'All Sites & Equipment'
                          : cov.scopeLevel === 'SITE'
                            ? `Site: ${cov.siteName ?? cov.customerSiteId?.slice(0, 8)}`
                            : cov.scopeLevel === 'ASSET'
                              ? `Asset: ${cov.assetName ?? cov.assetId?.slice(0, 8)}`
                              : `Type: ${cov.serviceTypeKey}`}
                      </span>
                    ))}
                  </div>

                  {/* Visit Quotas */}
                  {(c.includedPmVisits !== null || c.includedReactiveVisits !== null || c.includedEmergencyVisits !== null) && (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <QuotaPill label="PM Visits" used={c.usage.pmUsed} included={c.includedPmVisits} />
                      <QuotaPill label="Reactive" used={c.usage.reactiveUsed} included={c.includedReactiveVisits} />
                      <QuotaPill label="Emergency" used={c.usage.emergencyUsed} included={c.includedEmergencyVisits} />
                    </div>
                  )}

                  {/* Profitability strip */}
                  <div className="rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] px-3 py-2 flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-muted)]">
                      {c.profitability.linkedTicketCount} linked request(s) · Actual spend:{' '}
                      <strong className="text-[var(--text-main)]">
                        {c.currency} {c.profitability.actualTicketCost.toLocaleString()}
                      </strong>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-bold ${
                        c.profitability.isLossMaking
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {c.profitability.isLossMaking ? (
                        <TrendingDown className="w-3.5 h-3.5" />
                      ) : (
                        <TrendingUp className="w-3.5 h-3.5" />
                      )}
                      {c.profitability.grossMarginPct !== null ? `${c.profitability.grossMarginPct}% margin` : 'N/A'}
                    </span>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={() => void handleRenew(c)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600 text-emerald-700 dark:text-emerald-300 hover:text-white font-semibold transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" /> Renew
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingContract(c)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] font-semibold"
                    >
                      <Pencil className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteContract(c)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white font-semibold transition-colors"
                    >
                      <Trash2 className="w-3 h-3" /> Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* TAB 2: Equipment Warranties */}
      {activeTab === 'warranties' && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          {filteredWarranties.length === 0 ? (
            <div className="p-10 text-center text-xs text-[var(--text-muted)]">
              No customer equipment registered in <code>asset_registry</code> yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-main)] border-b border-[var(--border-subtle)] text-[11px] uppercase text-[var(--text-muted)]">
                  <tr>
                    <th className="px-4 py-2.5">Asset / Equipment</th>
                    <th className="px-4 py-2.5">Customer &amp; Site</th>
                    <th className="px-4 py-2.5">OEM Provider</th>
                    <th className="px-4 py-2.5">Warranty Window</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredWarranties.map((w) => {
                    const st = evaluateAssetWarrantyStatus(w);
                    return (
                      <tr key={w.assetId} className="hover:bg-[var(--bg-surface-hover)]">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[var(--text-main)]">{w.name}</div>
                          <div className="text-[11px] text-[var(--text-muted)] font-mono">
                            {w.assetNo}
                            {w.serialNumber ? ` · SN: ${w.serialNumber}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[var(--text-main)]">
                          <div>{w.customerName || '—'}</div>
                          {w.siteName && <div className="text-[11px] text-[var(--text-muted)]">{w.siteName}</div>}
                        </td>
                        <td className="px-4 py-3 text-[var(--text-main)]">
                          {w.warrantyProvider || w.manufacturer || '—'}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-[var(--text-muted)]">
                          {w.warrantyStartDate || '—'} → {w.warrantyEndDate || '—'}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${WARRANTY_BADGE[st.status]}`}>
                            {st.status.replace('_', ' ')}
                            {st.daysRemaining !== null && st.daysRemaining >= 0 ? ` (${st.daysRemaining}d)` : ''}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => setEditingWarranty(w)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-main)] font-semibold"
                          >
                            <Pencil className="w-3 h-3" /> Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Entitlement Simulator */}
      {activeTab === 'simulator' && (
        <EntitlementSimulator customers={customers} serviceTypes={serviceTypes} />
      )}

      {/* Contract Create/Edit Modal */}
      {editingContract && (
        <ContractEditorModal
          initial={editingContract === 'NEW' ? null : editingContract}
          customers={customers}
          serviceTypes={serviceTypes}
          onClose={() => setEditingContract(null)}
          onSaved={async (msg) => {
            setEditingContract(null);
            setBanner({ kind: 'success', text: msg });
            await loadAll();
          }}
        />
      )}

      {/* Warranty Edit Modal */}
      {editingWarranty && (
        <WarrantyEditorModal
          record={editingWarranty}
          onClose={() => setEditingWarranty(null)}
          onSaved={async () => {
            setEditingWarranty(null);
            setBanner({ kind: 'success', text: 'Equipment warranty updated.' });
            await loadAll();
          }}
        />
      )}
    </div>
  );
}

// ── Quota Progress Pill ──────────────────────────────────────────────────────

function QuotaPill({ label, used, included }: { label: string; used: number; included: number | null }) {
  const pct = included && included > 0 ? Math.min(100, Math.round((used / included) * 100)) : 0;
  const exhausted = included !== null && used >= included;
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2 space-y-1">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-[var(--text-muted)]">{label}</span>
        <span className={`font-bold tabular-nums ${exhausted ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--text-main)]'}`}>
          {used}/{included ?? '∞'}
        </span>
      </div>
      {included !== null && (
        <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full ${exhausted ? 'bg-rose-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

// ── Contract Create/Edit Modal ───────────────────────────────────────────────

function ContractEditorModal({
  initial,
  customers,
  serviceTypes,
  onClose,
  onSaved,
}: {
  initial: FsmServiceContract | null;
  customers: CustomerOption[];
  serviceTypes: Array<{ key: string; name: string }>;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const nextYear = new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10);

  const [customerId, setCustomerId] = useState(initial?.customerId ?? customers[0]?.id ?? '');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [contractNumber, setContractNumber] = useState(initial?.contractNumber ?? '');
  const [contractType, setContractType] = useState<ContractType>(initial?.contractType ?? 'AMC_COMPREHENSIVE');
  const [status, setStatus] = useState<ContractStatus>(initial?.status ?? 'ACTIVE');
  const [startDate, setStartDate] = useState(initial?.startDate ?? today);
  const [endDate, setEndDate] = useState(initial?.endDate ?? nextYear);
  const [contractValue, setContractValue] = useState(String(initial?.contractValue ?? 25000));
  const [currency, setCurrency] = useState(initial?.currency ?? 'AED');
  const [billingFrequency, setBillingFrequency] = useState<BillingFrequency>(initial?.billingFrequency ?? 'ANNUAL');
  const [laborCovered, setLaborCovered] = useState(initial?.laborCovered ?? true);
  const [partsCovered, setPartsCovered] = useState(initial?.partsCovered ?? true);
  const [consumablesCovered, setConsumablesCovered] = useState(initial?.consumablesCovered ?? false);
  const [afterHoursCovered, setAfterHoursCovered] = useState(initial?.afterHoursCovered ?? false);
  const [laborDiscountPct, setLaborDiscountPct] = useState(String(initial?.laborDiscountPct ?? 0));
  const [partsDiscountPct, setPartsDiscountPct] = useState(String(initial?.partsDiscountPct ?? 0));
  const [includedPmVisits, setIncludedPmVisits] = useState(initial?.includedPmVisits?.toString() ?? '4');
  const [includedReactiveVisits, setIncludedReactiveVisits] = useState(initial?.includedReactiveVisits?.toString() ?? '12');
  const [includedEmergencyVisits, setIncludedEmergencyVisits] = useState(initial?.includedEmergencyVisits?.toString() ?? '2');
  const [annualCapAmount, setAnnualCapAmount] = useState(initial?.annualCapAmount?.toString() ?? '');
  const [slaResponseH, setSlaResponseH] = useState(initial?.slaOverrides?.responseHours?.toString() ?? '');
  const [slaOnSiteH, setSlaOnSiteH] = useState(initial?.slaOverrides?.onSiteHours?.toString() ?? '');
  const [slaResolutionH, setSlaResolutionH] = useState(initial?.slaOverrides?.resolutionHours?.toString() ?? '');
  const [exclusionsNotes, setExclusionsNotes] = useState(initial?.exclusionsNotes ?? '');

  const [sites, setSites] = useState<SiteOption[]>([]);
  const [assets, setAssets] = useState<AssetOption[]>([]);
  const [coverages, setCoverages] = useState<
    Array<{
      scopeLevel: CoverageScopeLevel;
      customerSiteId: string;
      assetId: string;
      serviceTypeKey: string;
      isExcluded: boolean;
    }>
  >(
    initial?.coverages?.length
      ? initial.coverages.map((c) => ({
          scopeLevel: c.scopeLevel,
          customerSiteId: c.customerSiteId ?? '',
          assetId: c.assetId ?? '',
          serviceTypeKey: c.serviceTypeKey ?? '',
          isExcluded: c.isExcluded,
        }))
      : [{ scopeLevel: 'CUSTOMER_ALL', customerSiteId: '', assetId: '', serviceTypeKey: '', isExcluded: false }],
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!customerId) return;
    void fetch(`/api/service-tickets/contracts/context?customerId=${encodeURIComponent(customerId)}`)
      .then((r) => (r.ok ? r.json() : { sites: [], assets: [] }))
      .then((d) => {
        setSites(Array.isArray(d.sites) ? d.sites : []);
        setAssets(Array.isArray(d.assets) ? d.assets : []);
      });
  }, [customerId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        customerId,
        title,
        contractNumber: contractNumber.trim() || undefined,
        contractType,
        status,
        startDate,
        endDate,
        contractValue: Number(contractValue || 0),
        currency,
        billingFrequency,
        laborCovered,
        partsCovered,
        consumablesCovered,
        afterHoursCovered,
        laborDiscountPct: Number(laborDiscountPct || 0),
        partsDiscountPct: Number(partsDiscountPct || 0),
        includedPmVisits: includedPmVisits === '' ? null : Number(includedPmVisits),
        includedReactiveVisits: includedReactiveVisits === '' ? null : Number(includedReactiveVisits),
        includedEmergencyVisits: includedEmergencyVisits === '' ? null : Number(includedEmergencyVisits),
        annualCapAmount: annualCapAmount === '' ? null : Number(annualCapAmount),
        slaOverrides: {
          responseHours: slaResponseH ? Number(slaResponseH) : null,
          onSiteHours: slaOnSiteH ? Number(slaOnSiteH) : null,
          resolutionHours: slaResolutionH ? Number(slaResolutionH) : null,
        },
        exclusionsNotes,
        coverages: coverages.map((c) => ({
          scopeLevel: c.scopeLevel,
          customerSiteId: c.customerSiteId || null,
          assetId: c.assetId || null,
          serviceTypeKey: c.serviceTypeKey || null,
          isExcluded: c.isExcluded,
        })),
      };

      const url = initial ? `/api/service-tickets/contracts/${initial.id}` : '/api/service-tickets/contracts';
      const res = await fetch(url, {
        method: initial ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Failed to save contract.');
        return;
      }
      await onSaved(initial ? `Updated ${data.contract?.contractNumber ?? 'contract'}.` : `Created ${data.contract?.contractNumber ?? 'contract'}.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--text-main)]">
            {initial ? `Edit ${initial.contractNumber}` : 'New AMC / Warranty / SLA Contract'}
          </h3>
          <button type="button" onClick={onClose} className="p-1 text-[var(--text-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-2.5 text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Customer *</span>
              <select
                value={customerId}
                disabled={Boolean(initial)}
                onChange={(e) => setCustomerId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
              >
                <option value="">Select customer…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Contract Number (auto if blank)</span>
              <input
                value={contractNumber}
                disabled={Boolean(initial)}
                onChange={(e) => setContractNumber(e.target.value)}
                placeholder="AMC-2026-0001"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">Contract Title *</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Annual HVAC & MEP Comprehensive Maintenance Agreement"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
            />
          </label>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="block space-y-1 col-span-2">
              <span className="font-semibold text-[var(--text-muted)]">Contract Type</span>
              <select
                value={contractType}
                onChange={(e) => setContractType(e.target.value as ContractType)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-[var(--text-main)]"
              >
                {CONTRACT_TYPES.map((ct) => (
                  <option key={ct} value={ct}>
                    {CONTRACT_TYPE_META[ct].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Status</span>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as ContractStatus)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-[var(--text-main)]"
              >
                {CONTRACT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Billing</span>
              <select
                value={billingFrequency}
                onChange={(e) => setBillingFrequency(e.target.value as BillingFrequency)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-[var(--text-main)]"
              >
                {BILLING_FREQUENCIES.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Start Date *</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">End Date *</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Contract Value</span>
              <input
                type="number"
                min="0"
                value={contractValue}
                onChange={(e) => setContractValue(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Currency</span>
              <input
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
          </div>

          {/* Coverage switches */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2.5">
            <div className="font-bold text-[var(--text-main)]">Coverage &amp; Commercial Terms</div>
            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['Labor Covered', laborCovered, setLaborCovered],
                  ['Parts Covered', partsCovered, setPartsCovered],
                  ['Consumables Covered', consumablesCovered, setConsumablesCovered],
                  ['24/7 After-Hours', afterHoursCovered, setAfterHoursCovered],
                ] as const
              ).map(([lbl, checked, setter]) => (
                <label key={lbl} className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--text-main)]">
                  <input type="checkbox" checked={checked} onChange={(e) => setter(e.target.checked)} />
                  {lbl}
                </label>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-3 pt-1">
              <label className="block space-y-1">
                <span className="text-[var(--text-muted)]">Labor Discount %</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={laborDiscountPct}
                  onChange={(e) => setLaborDiscountPct(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[var(--text-main)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--text-muted)]">Parts Discount %</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={partsDiscountPct}
                  onChange={(e) => setPartsDiscountPct(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[var(--text-main)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--text-muted)]">Annual Spend Cap</span>
                <input
                  type="number"
                  min="0"
                  value={annualCapAmount}
                  onChange={(e) => setAnnualCapAmount(e.target.value)}
                  placeholder="Unlimited"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[var(--text-main)]"
                />
              </label>
            </div>
          </div>

          {/* Visit Quotas & SLA Overrides */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2">
              <div className="font-bold text-[var(--text-main)]">Included Visit Quotas (blank = unlimited)</div>
              <div className="grid grid-cols-3 gap-2">
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">PM</span>
                  <input
                    type="number"
                    min="0"
                    value={includedPmVisits}
                    onChange={(e) => setIncludedPmVisits(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">Reactive</span>
                  <input
                    type="number"
                    min="0"
                    value={includedReactiveVisits}
                    onChange={(e) => setIncludedReactiveVisits(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">Emergency</span>
                  <input
                    type="number"
                    min="0"
                    value={includedEmergencyVisits}
                    onChange={(e) => setIncludedEmergencyVisits(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2">
              <div className="font-bold text-[var(--text-main)]">Contract SLA Overrides (Hours)</div>
              <div className="grid grid-cols-3 gap-2">
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">Response</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={slaResponseH}
                    onChange={(e) => setSlaResponseH(e.target.value)}
                    placeholder="Default"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">On-Site</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={slaOnSiteH}
                    onChange={(e) => setSlaOnSiteH(e.target.value)}
                    placeholder="Default"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-muted)]">Resolution</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={slaResolutionH}
                    onChange={(e) => setSlaResolutionH(e.target.value)}
                    placeholder="Default"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-main)]"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Coverage Scope Builder */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[var(--text-main)]">Coverage Scopes (Inclusions &amp; Exclusions)</span>
              <button
                type="button"
                onClick={() =>
                  setCoverages((prev) => [
                    ...prev,
                    { scopeLevel: 'SITE', customerSiteId: '', assetId: '', serviceTypeKey: '', isExcluded: false },
                  ])
                }
                className="text-violet-600 dark:text-violet-300 font-semibold hover:underline"
              >
                + Add Scope Rule
              </button>
            </div>
            {coverages.map((cov, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <select
                  value={cov.isExcluded ? 'EXCL' : 'INCL'}
                  onChange={(e) =>
                    setCoverages((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, isExcluded: e.target.value === 'EXCL' } : x)),
                    )
                  }
                  className="col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[var(--text-main)]"
                >
                  <option value="INCL">Include</option>
                  <option value="EXCL">Exclude</option>
                </select>
                <select
                  value={cov.scopeLevel}
                  onChange={(e) =>
                    setCoverages((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, scopeLevel: e.target.value as CoverageScopeLevel } : x)),
                    )
                  }
                  className="col-span-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[var(--text-main)]"
                >
                  {COVERAGE_SCOPE_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl.replace('_', ' ')}
                    </option>
                  ))}
                </select>
                <div className="col-span-6">
                  {cov.scopeLevel === 'CUSTOMER_ALL' ? (
                    <span className="text-[var(--text-muted)] px-2">Covers all customer sites &amp; assets</span>
                  ) : cov.scopeLevel === 'SITE' ? (
                    <select
                      value={cov.customerSiteId}
                      onChange={(e) =>
                        setCoverages((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, customerSiteId: e.target.value } : x)),
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[var(--text-main)]"
                    >
                      <option value="">Select site…</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  ) : cov.scopeLevel === 'ASSET' ? (
                    <select
                      value={cov.assetId}
                      onChange={(e) =>
                        setCoverages((prev) => prev.map((x, i) => (i === idx ? { ...x, assetId: e.target.value } : x)))
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[var(--text-main)]"
                    >
                      <option value="">Select equipment…</option>
                      {assets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.assetNo} — {a.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <select
                      value={cov.serviceTypeKey}
                      onChange={(e) =>
                        setCoverages((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, serviceTypeKey: e.target.value } : x)),
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[var(--text-main)]"
                    >
                      <option value="">Select service type…</option>
                      {serviceTypes.map((st) => (
                        <option key={st.key} value={st.key}>
                          {st.name} ({st.key})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setCoverages((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 text-rose-500 hover:text-rose-400 flex justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">Exclusions / Special Commercial Notes</span>
            <textarea
              rows={2}
              value={exclusionsNotes}
              onChange={(e) => setExclusionsNotes(e.target.value)}
              placeholder="e.g. Excludes civil alterations, flood damage, and compressor replacements > AED 15,000."
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
            />
          </label>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
          >
            {saving ? 'Saving…' : initial ? 'Save Changes' : 'Create Contract'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Warranty Editor Modal ────────────────────────────────────────────────────

function WarrantyEditorModal({
  record,
  onClose,
  onSaved,
}: {
  record: AssetWarrantyRecord;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [provider, setProvider] = useState(record.warrantyProvider ?? record.manufacturer ?? '');
  const [startDate, setStartDate] = useState(record.warrantyStartDate ?? '');
  const [endDate, setEndDate] = useState(record.warrantyEndDate ?? '');
  const [installedAt, setInstalledAt] = useState(record.installedAt ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/service-tickets/warranties', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: record.assetId,
          warrantyProvider: provider,
          warrantyStartDate: startDate || null,
          warrantyEndDate: endDate || null,
          installedAt: installedAt || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Failed to update warranty.');
        return;
      }
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)]">Edit Equipment Warranty</h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {record.assetNo} — {record.name}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-[var(--text-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-3 text-xs">
          {error && <div className="text-rose-600 dark:text-rose-400">{error}</div>}
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">OEM / Warranty Provider</span>
            <input
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              placeholder="e.g. Daikin Middle East, Carrier, Otis"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Warranty Start</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-[var(--text-muted)]">Warranty End</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">Commissioned / Installed Date</span>
            <input
              type="date"
              value={installedAt}
              onChange={(e) => setInstalledAt(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
            />
          </label>
        </div>
        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold"
          >
            {saving ? 'Saving…' : 'Save Warranty'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Live Entitlement Simulator ───────────────────────────────────────────────

function EntitlementSimulator({
  customers,
  serviceTypes,
}: {
  customers: CustomerOption[];
  serviceTypes: Array<{ key: string; name: string }>;
}) {
  const [customerId, setCustomerId] = useState(customers[0]?.id ?? '');
  const [sites, setSites] = useState<SiteOption[]>([]);
  const [assets, setAssets] = useState<AssetOption[]>([]);
  const [siteId, setSiteId] = useState('');
  const [assetId, setAssetId] = useState('');
  const [serviceTypeKey, setServiceTypeKey] = useState('');
  const [usageCategory, setUsageCategory] = useState<UsageCategory>('REACTIVE');
  const [decision, setDecision] = useState<EntitlementDecision | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!customerId) return;
    setSiteId('');
    setAssetId('');
    void fetch(`/api/service-tickets/contracts/context?customerId=${encodeURIComponent(customerId)}`)
      .then((r) => (r.ok ? r.json() : { sites: [], assets: [] }))
      .then((d) => {
        setSites(Array.isArray(d.sites) ? d.sites : []);
        setAssets(Array.isArray(d.assets) ? d.assets : []);
      });
  }, [customerId]);

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerId) {
      setError('Select a customer first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/service-tickets/entitlements/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId,
          customerSiteId: siteId || null,
          assetId: assetId || null,
          serviceTypeKey: serviceTypeKey || null,
          usageCategory,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Resolution failed.');
        return;
      }
      setDecision(data.decision as EntitlementDecision);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      <form
        onSubmit={handleResolve}
        className="lg:col-span-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 text-xs"
      >
        <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-violet-500" /> Simulate Entitlement Resolution
        </h3>
        {error && <div className="text-rose-600 dark:text-rose-400">{error}</div>}
        <label className="block space-y-1">
          <span className="font-semibold text-[var(--text-muted)]">Customer *</span>
          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
          >
            <option value="">Select customer…</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.code})
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-semibold text-[var(--text-muted)]">Customer Site (Optional)</span>
          <select
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
          >
            <option value="">Any site</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-semibold text-[var(--text-muted)]">Equipment Asset (Optional)</span>
          <select
            value={assetId}
            onChange={(e) => setAssetId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
          >
            <option value="">Any equipment</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.assetNo} — {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">Service Type</span>
            <select
              value={serviceTypeKey}
              onChange={(e) => setServiceTypeKey(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-[var(--text-main)]"
            >
              <option value="">Any service type</option>
              {serviceTypes.map((st) => (
                <option key={st.key} value={st.key}>
                  {st.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-muted)]">Visit Category</span>
            <select
              value={usageCategory}
              onChange={(e) => setUsageCategory(e.target.value as UsageCategory)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-[var(--text-main)]"
            >
              {USAGE_CATEGORIES.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-bold"
        >
          {loading ? 'Resolving…' : 'Resolve Entitlement'}
        </button>
      </form>

      <div className="lg:col-span-7 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-xs">
        {!decision ? (
          <div className="py-16 text-center text-[var(--text-muted)]">
            Pick a customer / site / asset and click <strong>Resolve Entitlement</strong> to test coverage, exclusions, OEM warranty precedence, and visit quotas.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`px-3 py-1 rounded-full text-xs font-bold border ${
                    decision.covered
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                  }`}
                >
                  {decision.entitlementType}
                </span>
                <span className="text-[11px] font-mono text-[var(--text-muted)]">{decision.source}</span>
              </div>
              {decision.contractNumber && (
                <span className="font-mono font-bold text-violet-700 dark:text-violet-300">
                  {decision.contractNumber}
                </span>
              )}
            </div>

            <div className="p-3 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-medium">
              {decision.reason}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Labor</div>
                <div className="font-bold text-[var(--text-main)]">
                  {decision.laborCovered ? 'Covered' : `${decision.laborDiscountPct}% off`}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Parts</div>
                <div className="font-bold text-[var(--text-main)]">
                  {decision.partsCovered ? 'Covered' : `${decision.partsDiscountPct}% off`}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{decision.quotaCategory} Quota</div>
                <div className="font-bold text-[var(--text-main)]">
                  {decision.quotaIncluded !== null
                    ? `${decision.quotaUsed}/${decision.quotaIncluded} used`
                    : 'Unlimited'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">SLA Override</div>
                <div className="font-bold text-[var(--text-main)]">
                  {decision.slaOverrides?.onSiteHours
                    ? `${decision.slaOverrides.onSiteHours}h on-site`
                    : 'Catalog default'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
