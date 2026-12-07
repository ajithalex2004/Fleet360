'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  Calendar,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  FileSpreadsheet,
  Filter,
  Flame,
  Gauge,
  MapPin,
  PauseCircle,
  Printer,
  RefreshCw,
  ShieldCheck,
  Star,
  TrendingUp,
  Users,
  Wrench,
} from 'lucide-react';
import type {
  FsmDatePreset,
  FsmExecutiveDashboardPayload,
} from '@/lib/service-tickets/executive-analytics';
import {
  BacklogAgingChart,
  HorizontalBarList,
  SlaMilestoneRings,
  VolumeTrendChart,
} from '../components/fsm-executive-charts';

const PRESET_OPTIONS: Array<{ key: FsmDatePreset; label: string }> = [
  { key: '7d', label: '7D' },
  { key: '30d', label: '30D' },
  { key: '90d', label: '90D' },
  { key: 'ytd', label: 'YTD' },
  { key: '365d', label: '1Y' },
];

const PRIORITY_COLORS: Record<string, string> = {
  Critical: 'bg-rose-500',
  High: 'bg-orange-500',
  Medium: 'bg-amber-500',
  Low: 'bg-emerald-500',
};

const CONTRACT_HEALTH_BADGE: Record<string, string> = {
  HEALTHY: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  WATCH: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  AT_RISK: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  EXPIRED: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
};

function DeltaBadge({
  value,
  suffix = '%',
  invertGood = false,
}: {
  value: number | null;
  suffix?: string;
  invertGood?: boolean;
}) {
  if (value === null || !Number.isFinite(value)) {
    return <span className="text-[10px] text-slate-400">vs prior: —</span>;
  }
  const positive = value > 0;
  const zero = value === 0;
  const isGood = zero ? true : invertGood ? !positive : positive;
  const cls = zero
    ? 'text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800'
    : isGood
      ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/15'
      : 'text-rose-700 dark:text-rose-300 bg-rose-500/15';

  return (
    <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums ${cls}`}>
      {!zero && (positive ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />)}
      {positive ? '+' : ''}
      {value}
      {suffix}
    </span>
  );
}

export default function FsmExecutiveDashboardPage() {
  const [preset, setPreset] = useState<FsmDatePreset>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [territoryId, setTerritoryId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [department, setDepartment] = useState('');
  const [ticketType, setTicketType] = useState('');
  const [priority, setPriority] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [groupTab, setGroupTab] = useState<'territories' | 'teams' | 'types'>('territories');

  const [data, setData] = useState<FsmExecutiveDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryString = useMemo(() => {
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
    return p.toString();
  }, [preset, customFrom, customTo, territoryId, teamId, department, ticketType, priority, customerId]);

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/service-tickets/analytics/executive?${queryString}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setData(json.dashboard as FsmExecutiveDashboardPayload);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load executive dashboard');
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  const hasActiveFilters = Boolean(territoryId || teamId || department || ticketType || priority || customerId);
  const resetFilters = () => {
    setTerritoryId('');
    setTeamId('');
    setDepartment('');
    setTicketType('');
    setPriority('');
    setCustomerId('');
  };

  const kpis = data?.kpis;
  const deltas = data?.deltas;
  const currency = kpis?.currency || 'AED';

  const exportPackHref = `/api/service-tickets/reports/export?report=executive_pack&format=xlsx&${queryString}`;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 inline-flex items-center gap-1">
              <BarChart3 className="w-3.5 h-3.5" /> FSM Executive Command
            </span>
            {data && (
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Window: {data.filters.from} → {data.filters.to} (vs {data.previousRange.from} → {data.previousRange.to})
              </span>
            )}
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
            Field Service Executive Operations Dashboard
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Real-time FTFR, 3-milestone SLA compliance, technician utilization, backlog aging, CSAT/NPS, and AMC contract profitability.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Link
            href="/service-tickets"
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            ← Requests Desk
          </Link>
          <Link
            href="/service-tickets/reports"
            className="px-3 py-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 inline-flex items-center gap-1.5 transition-colors"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Full Report Suite
          </Link>
          <a
            href={exportPackHref}
            className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors"
          >
            <Download className="w-3.5 h-3.5" /> Executive Pack (.xlsx)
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
            onClick={fetchDashboard}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Global Filter Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 mr-1">
              <Calendar className="w-3.5 h-3.5" /> Period:
            </span>
            {PRESET_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setPreset(opt.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                  preset === opt.key
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPreset('custom')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                preset === 'custom'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              Custom
            </button>
            {preset === 'custom' && (
              <div className="flex items-center gap-1.5 ml-1">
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

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Reset dimension filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Filter className="w-3 h-3" /> Territory
            </label>
            <select
              value={territoryId}
              onChange={(e) => setTerritoryId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All territories</option>
              {(data?.filterOptions.territories ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Team / Squad
            </label>
            <select
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All teams</option>
              {(data?.filterOptions.teams ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Department
            </label>
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All departments</option>
              {(data?.filterOptions.departments ?? []).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Service Type
            </label>
            <select
              value={ticketType}
              onChange={(e) => setTicketType(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All service types</option>
              {(data?.filterOptions.ticketTypes ?? []).map((tt) => (
                <option key={tt} value={tt}>
                  {tt}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Priority
            </label>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All priorities</option>
              {['Critical', 'High', 'Medium', 'Low'].map((pr) => (
                <option key={pr} value={pr}>
                  {pr}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Customer
            </label>
            <select
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">All customers</option>
              {(data?.filterOptions.customers ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Live Operations Pulse Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          {
            label: 'Open Backlog',
            value: data ? data.backlogAging.reduce((s, b) => s + b.count, 0) : '—',
            icon: Activity,
            tone: 'text-indigo-600 dark:text-indigo-400',
            href: '/service-tickets',
          },
          {
            label: 'Active Field Visits',
            value: kpis?.activeFieldVisits ?? '—',
            icon: MapPin,
            tone: 'text-cyan-600 dark:text-cyan-400',
            href: '/service-tickets/dispatch',
          },
          {
            label: 'Active SLA Pauses',
            value: data?.slaBreakdown.activePauseCount ?? '—',
            icon: PauseCircle,
            tone: 'text-amber-600 dark:text-amber-400',
            href: '/service-tickets/sla/config',
          },
          {
            label: 'Escalations (24h)',
            value: kpis?.escalationsLast24h ?? '—',
            icon: Flame,
            tone: 'text-rose-600 dark:text-rose-400',
            href: '/service-tickets/sla/config',
          },
          {
            label: 'Certs Expiring ≤30d',
            value: kpis?.expiringCertifications30d ?? '—',
            icon: Users,
            tone: 'text-orange-600 dark:text-orange-400',
            href: '/service-tickets/technicians',
          },
          {
            label: 'AMCs Expiring ≤60d',
            value: kpis?.expiringContracts60d ?? '—',
            icon: ShieldCheck,
            tone: 'text-violet-600 dark:text-violet-400',
            href: '/service-tickets/contracts',
          },
        ].map((pill) => {
          const Icon = pill.icon;
          return (
            <Link
              key={pill.label}
              href={pill.href}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between hover:border-indigo-400 dark:hover:border-indigo-600 transition-colors"
            >
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {pill.label}
                </div>
                <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
                  {pill.value}
                </div>
              </div>
              <Icon className={`w-5 h-5 ${pill.tone} shrink-0`} />
            </Link>
          );
        })}
      </div>

      {/* 8 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Work Order Volume</span>
            <Wrench className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">{kpis?.totalTickets ?? 0}</span>
            <DeltaBadge value={deltas?.totalTicketsPct ?? null} />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {kpis?.resolvedTickets ?? 0} resolved · {kpis?.openTickets ?? 0} open · {kpis?.escalatedTickets ?? 0} escalated
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">First-Time Fix Rate (FTFR)</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              {kpis && kpis.ftfrEligibleCount > 0 ? `${kpis.ftfrPct}%` : '—'}
            </span>
            <DeltaBadge value={deltas?.ftfrPts ?? null} suffix=" pts" />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Across {kpis?.ftfrEligibleCount ?? 0} resolved work orders (single-visit, non-reopened)
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">SLA On-Time Compliance</span>
            <ShieldCheck className="w-4 h-4 text-cyan-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">{kpis ? `${kpis.slaCompliancePct}%` : '—'}</span>
            <DeltaBadge value={deltas?.slaCompliancePts ?? null} suffix=" pts" />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Resp {kpis?.responseSlaPct ?? 100}% · On-Site {kpis?.onsiteSlaPct ?? 100}% · Res {kpis?.resolutionSlaPct ?? 100}%
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Mean Time to Resolve (MTTR)</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">{kpis ? `${kpis.avgMttrHours}h` : '—'}</span>
            <DeltaBadge value={deltas?.avgMttrHoursDelta ?? null} suffix="h" invertGood />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            MTTA {kpis?.avgMttaHours ?? 0}h · On-Site {kpis?.avgMttaSiteHours ?? 0}h (excl. pauses)
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Technician Utilization</span>
            <Gauge className="w-4 h-4 text-violet-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {kpis && kpis.wrenchHours + kpis.travelHours > 0 ? `${kpis.technicianUtilizationPct}%` : '—'}
            </span>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
              Wrench / Field
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {kpis?.wrenchHours ?? 0}h wrench · {kpis?.travelHours ?? 0}h travel logged
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Customer Experience (CSAT)</span>
            <Star className="w-4 h-4 text-amber-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {kpis?.avgCsat !== null && kpis?.avgCsat !== undefined ? `${kpis.avgCsat} / 5` : '—'}
            </span>
            <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
              NPS {kpis?.npsScore !== null && kpis?.npsScore !== undefined ? `${kpis.npsScore > 0 ? '+' : ''}${kpis.npsScore}` : '—'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Based on {kpis?.csatResponses ?? 0} customer survey ratings
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">AMC Contract Portfolio</span>
            <Briefcase className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {currency} {(kpis?.activeContractValue ?? 0).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {kpis?.contractGrossMarginPct !== null && kpis?.contractGrossMarginPct !== undefined
                ? `${kpis.contractGrossMarginPct}% GM`
                : '—'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {kpis?.activeContractCount ?? 0} active contracts · {kpis?.expiringContracts60d ?? 0} expiring ≤60d
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Field Cost & Recharge</span>
            <DollarSign className="w-4 h-4 text-rose-500" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {currency} {(kpis?.totalActualCost ?? 0).toLocaleString()}
            </span>
            <DeltaBadge value={deltas?.totalActualCostPct ?? null} invertGood />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Recharge pending: {currency} {(kpis?.customerRechargePending ?? 0).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Primary Visual Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-indigo-500" /> Work Order Volume, Resolution & SLA Breach Trend
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Intake vs completions and SLA breaches over the selected date window
              </p>
            </div>
          </div>
          <VolumeTrendChart data={data?.dailyTrend ?? []} />
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-1">Backlog Aging Profile</h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-4">
            Current open work orders grouped by elapsed age
          </p>
          <BacklogAgingChart buckets={data?.backlogAging ?? []} />
        </div>
      </div>

      {/* 3-Milestone SLA + Quality Compliance + Mixes */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                3-Milestone SLA Compliance & Clock Pause Breakdown
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Response, On-Site Arrival & Resolution compliance honoring pause intervals
              </p>
            </div>
            <Link
              href="/service-tickets/sla/config"
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline print:hidden"
            >
              Configure SLAs →
            </Link>
          </div>

          {data && <SlaMilestoneRings sla={data.slaBreakdown} />}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Pause Time by Reason ({data?.slaBreakdown.totalPausedMinutes ?? 0} mins total)
              </h3>
              {(data?.slaBreakdown.pauseByReason ?? []).length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No SLA pauses recorded in this period.</p>
              ) : (
                <div className="space-y-1.5">
                  {data!.slaBreakdown.pauseByReason.map((p) => (
                    <div key={p.reasonCode} className="flex items-center justify-between text-xs">
                      <span className="text-slate-700 dark:text-slate-300 font-medium">
                        {p.reasonCode.replace(/_/g, ' ')}
                      </span>
                      <span className="tabular-nums text-slate-600 dark:text-slate-400">
                        {p.count} pauses · <strong className="text-slate-900 dark:text-white">{p.totalMinutes}m</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Escalations by Severity Tier
              </h3>
              <div className="grid grid-cols-3 gap-2">
                {(data?.slaBreakdown.escalationsByTier ?? []).map((e) => (
                  <div
                    key={e.tier}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-2.5 text-center"
                  >
                    <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">{e.count}</div>
                    <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      {e.tier.replace(/_/g, ' ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Field Quality, Entitlement & Channel Mix */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-5">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-2">Field Execution Compliance</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-3">
                <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                  Checklist Pass Rate
                </div>
                <div className="text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {kpis?.checklistPassRatePct !== null && kpis?.checklistPassRatePct !== undefined
                    ? `${kpis.checklistPassRatePct}%`
                    : '—'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-3">
                <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                  Signed FSR Rate
                </div>
                <div className="text-xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-0.5">
                  {kpis?.signedFsrRatePct !== null && kpis?.signedFsrRatePct !== undefined
                    ? `${kpis.signedFsrRatePct}%`
                    : '—'}
                </div>
              </div>
            </div>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Entitlement & Billing Mix
            </h3>
            <HorizontalBarList slices={data?.entitlementMix ?? []} showCost currency={currency} />
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Priority Mix
            </h3>
            <HorizontalBarList slices={data?.priorityDistribution ?? []} colorMap={PRIORITY_COLORS} />
          </div>
        </div>
      </div>

      {/* Status Pipeline & Intake Channels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3">Work Order Status Pipeline</h2>
          <HorizontalBarList slices={data?.statusFunnel ?? []} />
        </div>
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3">Omnichannel Intake Mix</h2>
          <HorizontalBarList slices={data?.channelMix ?? []} />
        </div>
      </div>

      {/* Operational Breakdown Tabs: Territories / Teams / Service Types */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Operational Breakdown by Territory, Team & Service Type
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Drill into regional bottlenecks, squad throughput, and category unit economics
            </p>
          </div>
          <div className="flex items-center gap-1.5 print:hidden">
            {([
              { id: 'territories', label: `Territories (${data?.territoryBreakdown.length ?? 0})` },
              { id: 'teams', label: `Teams (${data?.teamBreakdown.length ?? 0})` },
              { id: 'types', label: `Service Types (${data?.serviceTypeBreakdown.length ?? 0})` },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setGroupTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  groupTab === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          {groupTab === 'types' ? (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3">Service Type</th>
                  <th className="py-2 px-3 text-right">Volume</th>
                  <th className="py-2 px-3 text-right">Open</th>
                  <th className="py-2 px-3 text-right">Resolved</th>
                  <th className="py-2 px-3 text-right">SLA %</th>
                  <th className="py-2 px-3 text-right">FTFR %</th>
                  <th className="py-2 px-3 text-right">Avg MTTR</th>
                  <th className="py-2 pl-3 text-right">Total Cost ({currency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
                {(data?.serviceTypeBreakdown ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">No service requests in selected range.</td>
                  </tr>
                ) : (
                  data!.serviceTypeBreakdown.map((row) => (
                    <tr key={row.ticketType} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-3 font-semibold text-slate-900 dark:text-white">{row.ticketType}</td>
                      <td className="py-2.5 px-3 text-right font-bold">{row.totalTickets}</td>
                      <td className="py-2.5 px-3 text-right">{row.openTickets}</td>
                      <td className="py-2.5 px-3 text-right text-emerald-600 dark:text-emerald-400">{row.resolvedTickets}</td>
                      <td className="py-2.5 px-3 text-right font-semibold">{row.slaCompliancePct}%</td>
                      <td className="py-2.5 px-3 text-right">{row.ftfrPct}%</td>
                      <td className="py-2.5 px-3 text-right">{row.avgMttrHours}h</td>
                      <td className="py-2.5 pl-3 text-right font-medium">{row.totalCost.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3">{groupTab === 'territories' ? 'Territory' : 'Team / Squad'}</th>
                  <th className="py-2 px-3 text-right">Requests</th>
                  <th className="py-2 px-3 text-right">Open</th>
                  <th className="py-2 px-3 text-right">Backlog &gt;72h</th>
                  <th className="py-2 px-3 text-right">SLA %</th>
                  <th className="py-2 px-3 text-right">FTFR %</th>
                  <th className="py-2 px-3 text-right">Avg MTTR</th>
                  <th className="py-2 pl-3 text-right">Total Cost ({currency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
                {((groupTab === 'territories' ? data?.territoryBreakdown : data?.teamBreakdown) ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      No {groupTab === 'territories' ? 'territories' : 'teams'} configured yet.
                    </td>
                  </tr>
                ) : (
                  (groupTab === 'territories' ? data!.territoryBreakdown : data!.teamBreakdown).map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{row.name}</div>
                        <div className="text-[10px] text-slate-500">{row.code} · {row.subLabel}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold">{row.totalTickets}</td>
                      <td className="py-2.5 px-3 text-right">{row.openTickets}</td>
                      <td className={`py-2.5 px-3 text-right font-semibold ${row.backlogOver72h > 0 ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                        {row.backlogOver72h}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold">{row.slaCompliancePct}%</td>
                      <td className="py-2.5 px-3 text-right">{row.ftfrPct}%</td>
                      <td className="py-2.5 px-3 text-right">{row.avgMttrHours}h</td>
                      <td className="py-2.5 pl-3 text-right">{row.totalCost.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Technician Scorecard Leaderboard */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Users className="w-4 h-4 text-cyan-500" /> Technician Performance Scorecard
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Throughput, First-Time Fix Rate, wrench-time utilization, and CSAT per technician
            </p>
          </div>
          <Link
            href="/service-tickets/reports?report=technician_scorecard"
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline print:hidden"
          >
            Export Scorecard →
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2 pr-3">Technician</th>
                <th className="py-2 px-2">Status</th>
                <th className="py-2 px-2 text-right">Assigned</th>
                <th className="py-2 px-2 text-right">Resolved</th>
                <th className="py-2 px-2 text-right">Visits</th>
                <th className="py-2 px-2 text-right">FTFR %</th>
                <th className="py-2 px-2 text-right">SLA %</th>
                <th className="py-2 px-2 text-right">MTTR</th>
                <th className="py-2 px-2 text-right">Wrench / Travel</th>
                <th className="py-2 px-2 text-right">Util %</th>
                <th className="py-2 pl-2 text-right">CSAT</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
              {(data?.technicianScorecards ?? []).length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-6 text-center text-slate-500">
                    No technicians found in roster. Add technicians under Technicians &amp; Teams.
                  </td>
                </tr>
              ) : (
                data!.technicianScorecards.slice(0, 12).map((tech) => (
                  <tr key={tech.technicianId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{tech.fullName}</div>
                      <div className="text-[10px] text-slate-500">{tech.employeeCode} · {tech.department}</div>
                    </td>
                    <td className="py-2.5 px-2">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {tech.availabilityStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-right">{tech.assignedTickets}</td>
                    <td className="py-2.5 px-2 text-right font-bold text-emerald-600 dark:text-emerald-400">
                      {tech.resolvedTickets}
                    </td>
                    <td className="py-2.5 px-2 text-right">{tech.completedVisits}</td>
                    <td className="py-2.5 px-2 text-right font-semibold">{tech.ftfrPct}%</td>
                    <td className="py-2.5 px-2 text-right">{tech.slaCompliancePct}%</td>
                    <td className="py-2.5 px-2 text-right">{tech.avgMttrHours}h</td>
                    <td className="py-2.5 px-2 text-right text-slate-500">
                      {tech.wrenchHours}h / {tech.travelHours}h
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold">{tech.utilizationPct}%</td>
                    <td className="py-2.5 pl-2 text-right">
                      {tech.avgCsat !== null ? `${tech.avgCsat} ★` : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom Watchlists: AMC Profitability + Repeat-Failure Assets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">AMC Contract Margin & Risk Watchlist</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Ranked by renewal risk, quota burn, and gross margin erosion
              </p>
            </div>
            <Link
              href="/service-tickets/contracts"
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline print:hidden"
            >
              Manage Contracts →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-2">Contract</th>
                  <th className="py-2 px-2 text-right">Value</th>
                  <th className="py-2 px-2 text-right">Cost</th>
                  <th className="py-2 px-2 text-right">Margin</th>
                  <th className="py-2 pl-2 text-right">Health</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
                {(data?.contractProfitability ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">No AMC or warranty contracts yet.</td>
                  </tr>
                ) : (
                  data!.contractProfitability.slice(0, 8).map((c) => (
                    <tr key={c.contractId}>
                      <td className="py-2 pr-2">
                        <div className="font-semibold text-slate-900 dark:text-white">{c.contractNumber}</div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[180px]">{c.customerName} · {c.daysToExpiry}d left</div>
                      </td>
                      <td className="py-2 px-2 text-right">{c.contractValue.toLocaleString()}</td>
                      <td className="py-2 px-2 text-right">{c.actualCost.toLocaleString()}</td>
                      <td className="py-2 px-2 text-right font-semibold">
                        {c.grossMarginPct !== null ? `${c.grossMarginPct}%` : '—'}
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${CONTRACT_HEALTH_BADGE[c.health]}`}>
                          {c.health.replace('_', ' ')}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Repeat-Failure Asset & Vehicle Watchlist</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Highest-frequency vehicles and equipment consuming repeat field service visits
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-2">Asset / Vehicle</th>
                  <th className="py-2 px-2">Primary Issue</th>
                  <th className="py-2 px-2 text-right">Requests</th>
                  <th className="py-2 px-2 text-right">Visits</th>
                  <th className="py-2 pl-2 text-right">Cost ({currency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
                {(data?.repeatAssets ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      No repeat vehicle or equipment failures in this window.
                    </td>
                  </tr>
                ) : (
                  data!.repeatAssets.slice(0, 8).map((a) => (
                    <tr key={`${a.assetKind}-${a.assetKey}`}>
                      <td className="py-2 pr-2">
                        <div className="font-mono font-semibold text-slate-900 dark:text-white">{a.assetKey}</div>
                        <div className="text-[10px] text-slate-500">{a.assetKind} · {a.openCount} open</div>
                      </td>
                      <td className="py-2 px-2 text-slate-600 dark:text-slate-300">{a.topTicketType}</td>
                      <td className="py-2 px-2 text-right font-bold">{a.ticketCount}</td>
                      <td className="py-2 px-2 text-right">{a.visitCount}</td>
                      <td className="py-2 pl-2 text-right font-semibold">{a.totalCost.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
