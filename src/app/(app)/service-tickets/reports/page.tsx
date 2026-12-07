'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BarChart3,
  Briefcase,
  Calendar,
  ClipboardList,
  Clock,
  DollarSign,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  MapPin,
  Printer,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import type {
  ExportTabularSheet,
  FsmDatePreset,
  FsmExecutiveDashboardPayload,
  FsmReportKey,
} from '@/lib/service-tickets/executive-analytics';

interface ReportMeta {
  key: FsmReportKey;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  badge: string;
}

const REPORT_CATALOG: ReportMeta[] = [
  {
    key: 'executive_pack',
    title: 'Executive Operations Pack',
    description: 'Boardroom multi-sheet Excel workbook bundling KPI Summary, Work Orders, Technicians, SLA, AMC & Costs.',
    icon: Layers,
    badge: '8 Sheets',
  },
  {
    key: 'work_orders',
    title: 'Work Order Operations Register',
    description: 'Complete request audit log with timestamps, SLA paused minutes, FTFR flags, CSAT & actual cost.',
    icon: ClipboardList,
    badge: 'Operations',
  },
  {
    key: 'technician_scorecard',
    title: 'Technician Productivity & FTFR',
    description: 'Per-technician throughput, completed visits, First-Time Fix Rate, wrench vs travel hours & utilization.',
    icon: Users,
    badge: 'Workforce',
  },
  {
    key: 'sla_compliance',
    title: 'SLA Compliance, Pauses & Escalations',
    description: 'Response / On-Site / Resolution SLA compliance, pause reasons, escalation tiers & backlog aging.',
    icon: Clock,
    badge: 'SLA Audit',
  },
  {
    key: 'amc_profitability',
    title: 'AMC & Warranty Profitability',
    description: 'Contract portfolio value, PM/reactive/emergency visit quota burn, gross margin & expiry risk.',
    icon: Briefcase,
    badge: 'Commercial',
  },
  {
    key: 'territory_team',
    title: 'Territory, Team & Service Types',
    description: 'Regional zone bottlenecks, squad workload & service category unit cost breakdown.',
    icon: MapPin,
    badge: 'Regional',
  },
  {
    key: 'cost_ledger',
    title: 'Field Cost & Customer Recharge Ledger',
    description: 'Line-item parts, labor, towing & third-party costs segmented by payer and recharge status.',
    icon: DollarSign,
    badge: 'Finance',
  },
];

const PRESETS: Array<{ key: FsmDatePreset; label: string }> = [
  { key: '7d', label: '7D' },
  { key: '30d', label: '30D' },
  { key: '90d', label: '90D' },
  { key: 'ytd', label: 'YTD' },
  { key: '365d', label: '1Y' },
];

export default function FsmReportsSuitePage() {
  const [selectedReport, setSelectedReport] = useState<FsmReportKey>('work_orders');
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  const [preset, setPreset] = useState<FsmDatePreset>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [territoryId, setTerritoryId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [department, setDepartment] = useState('');
  const [ticketType, setTicketType] = useState('');
  const [priority, setPriority] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [contractId, setContractId] = useState('');

  const [dashboard, setDashboard] = useState<FsmExecutiveDashboardPayload | null>(null);
  const [sheetsMap, setSheetsMap] = useState<Record<FsmReportKey, ExportTabularSheet[]> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Pick up ?report= query param on client mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rp = new URLSearchParams(window.location.search).get('report');
    if (rp && REPORT_CATALOG.some((r) => r.key === rp)) {
      setSelectedReport(rp as FsmReportKey);
    }
  }, []);

  const filterParams = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && customFrom) p.set('from', customFrom);
    if (preset === 'custom' && customTo) p.set('to', customTo);
    if (territoryId) p.set('territoryId', territoryId);
    if (teamId) p.set('teamId', teamId);
    if (department) p.set('department', department);
    if (ticketType) p.set('ticketType', ticketType);
    if (priority) p.set('priority', priority);
    if (customerId) p.set('customerId', customerId);
    if (contractId) p.set('contractId', contractId);
    return p.toString();
  }, [preset, customFrom, customTo, territoryId, teamId, department, ticketType, priority, customerId, contractId]);

  const fetchReportData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/service-tickets/analytics/executive?includeSheets=1&${filterParams}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setDashboard(json.dashboard as FsmExecutiveDashboardPayload);
      setSheetsMap(json.sheets as Record<FsmReportKey, ExportTabularSheet[]>);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load FSM report data');
    } finally {
      setLoading(false);
    }
  }, [filterParams]);

  useEffect(() => {
    fetchReportData();
  }, [fetchReportData]);

  useEffect(() => {
    setActiveSheetIdx(0);
    setSearchQuery('');
  }, [selectedReport]);

  const currentSheets = sheetsMap?.[selectedReport] ?? [];
  const activeSheet = currentSheets[activeSheetIdx] ?? currentSheets[0] ?? null;
  const activeMeta = REPORT_CATALOG.find((r) => r.key === selectedReport) ?? REPORT_CATALOG[0];

  const filteredRows = useMemo(() => {
    if (!activeSheet) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeSheet.rows;
    return activeSheet.rows.filter((row) =>
      row.some((cell) => cell !== null && cell !== undefined && String(cell).toLowerCase().includes(q))
    );
  }, [activeSheet, searchQuery]);

  const csvUrl = `/api/service-tickets/reports/export?report=${selectedReport}&format=csv&${filterParams}`;
  const xlsxUrl = `/api/service-tickets/reports/export?report=${selectedReport}&format=xlsx&${filterParams}`;
  const execPackUrl = `/api/service-tickets/reports/export?report=executive_pack&format=xlsx&${filterParams}`;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1">
              <FileSpreadsheet className="w-3.5 h-3.5" /> FSM Reports &amp; Exports
            </span>
            {dashboard && (
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {dashboard.filters.from} → {dashboard.filters.to}
              </span>
            )}
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
            Operational &amp; Executive Report Suite
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Preview, filter, and export formula-safe CSV, multi-sheet Excel (.xlsx), or printable PDF reports across all FSM operations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Link
            href="/service-tickets/dashboard"
            className="px-3 py-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 inline-flex items-center gap-1.5"
          >
            <BarChart3 className="w-3.5 h-3.5" /> Executive Dashboard
          </Link>
          <a
            href={execPackUrl}
            className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"
          >
            <Download className="w-3.5 h-3.5" /> Full Executive Pack (.xlsx)
          </a>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Print / PDF
          </button>
          <button
            type="button"
            onClick={fetchReportData}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Report Catalog Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3 print:hidden">
        {REPORT_CATALOG.map((item) => {
          const Icon = item.icon;
          const active = selectedReport === item.key;
          const rowCount = sheetsMap?.[item.key]?.[0]?.rows.length ?? 0;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setSelectedReport(item.key)}
              className={`text-left rounded-2xl border p-3.5 transition-all flex flex-col justify-between gap-2 ${
                active
                  ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40 shadow-sm'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 hover:border-indigo-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <Icon className={`w-4 h-4 ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`} />
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  {item.badge}
                </span>
              </div>
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white leading-snug">{item.title}</div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  {loading ? 'Loading…' : `${rowCount} rows`}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" /> Date Window:
          </span>
          {PRESETS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setPreset(opt.key)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                preset === opt.key
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setPreset('custom')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
              preset === 'custom'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            Custom
          </button>
          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          <select
            value={territoryId}
            onChange={(e) => setTerritoryId(e.target.value)}
            aria-label="Territory filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All territories</option>
            {(dashboard?.filterOptions.territories ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>

          <select
            value={teamId}
            onChange={(e) => setTeamId(e.target.value)}
            aria-label="Team filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All teams</option>
            {(dashboard?.filterOptions.teams ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>

          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            aria-label="Department filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All departments</option>
            {(dashboard?.filterOptions.departments ?? []).map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            value={ticketType}
            onChange={(e) => setTicketType(e.target.value)}
            aria-label="Service type filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All service types</option>
            {(dashboard?.filterOptions.ticketTypes ?? []).map((tt) => (
              <option key={tt} value={tt}>{tt}</option>
            ))}
          </select>

          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            aria-label="Priority filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All priorities</option>
            {['Critical', 'High', 'Medium', 'Low'].map((pr) => (
              <option key={pr} value={pr}>{pr}</option>
            ))}
          </select>

          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            aria-label="Customer filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All customers</option>
            {(dashboard?.filterOptions.customers ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>

          <select
            value={contractId}
            onChange={(e) => setContractId(e.target.value)}
            aria-label="Contract filter"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">All contracts</option>
            {(dashboard?.filterOptions.contracts ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Active Report Preview Card */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">{activeMeta.title}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{activeMeta.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search rows…"
                className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs w-44"
              />
            </div>
            <a
              href={csvUrl}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <FileText className="w-3.5 h-3.5 text-sky-500" /> CSV
            </a>
            <a
              href={xlsxUrl}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
            </a>
          </div>
        </div>

        {/* Sub-sheet selector when a report has multiple sheets */}
        {currentSheets.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-3 print:hidden">
            {currentSheets.map((sh, idx) => (
              <button
                key={sh.name}
                type="button"
                onClick={() => setActiveSheetIdx(idx)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                  activeSheetIdx === idx
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {sh.name} ({sh.rows.length})
              </button>
            ))}
          </div>
        )}

        {/* Tabular Data Preview */}
        <div className="overflow-x-auto max-h-[540px] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-100 dark:bg-slate-900 z-10">
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-600 dark:text-slate-400">
                {(activeSheet?.headers ?? []).map((h, i) => (
                  <th key={`${h}-${i}`} className="py-2.5 px-3 whitespace-nowrap font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
              {loading ? (
                <tr>
                  <td colSpan={Math.max(1, activeSheet?.headers.length ?? 1)} className="py-10 text-center text-slate-500">
                    Generating live report dataset…
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(1, activeSheet?.headers.length ?? 1)} className="py-10 text-center text-slate-500">
                    No rows match the current filter criteria.
                  </td>
                </tr>
              ) : (
                filteredRows.slice(0, 250).map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className="py-2 px-3 whitespace-nowrap max-w-[260px] truncate text-slate-800 dark:text-slate-200"
                        title={cell !== null && cell !== undefined ? String(cell) : ''}
                      >
                        {cell === null || cell === undefined || cell === '' ? '—' : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          <span>
            Showing {Math.min(filteredRows.length, 250)} of {filteredRows.length} rows
            {filteredRows.length > 250 ? ' (download CSV or Excel for the full dataset)' : ''}
          </span>
          <span>Formula-injection safe · UTF-8 BOM CSV &amp; Multi-sheet XLSX</span>
        </div>
      </div>
    </div>
  );
}
