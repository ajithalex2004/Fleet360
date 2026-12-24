'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Download, Printer, AlertTriangle, CheckCircle2, FileText, ShieldAlert, Siren,
  Clock, Wrench, BarChart3, Activity,
} from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';
import { usePermissions } from '@/contexts/PermissionContext';
import { canOpenModule } from '@/lib/nav/module-visibility';

interface ReportIncident {
  id: string;
  incident_no: string | null;
  incident_type: string;
  severity: string | null;
  status: string | null;
  description: string | null;
  location: string | null;
  incident_date: string | null;
  vehicle_plate?: string | null;
  driver_name?: string | null;
  injuries_reported?: boolean | null;
  police_report?: boolean | null;
  police_report_no?: string | null;
  module_source?: string | null;
  ai_severity?: string | null;
  vehicle_grounded?: boolean | null;
  work_order_no?: string | null;
  estimated_cost_aed?: number | null;
}

interface AnalyticsPayload {
  generatedAt: string;
  incidents: {
    total: number;
    active: number;
    resolved: number;
    mttrHours: number;
    groundedVehicles: number;
    totalEstimatedCostAed: number;
    slaBreachedCount: number;
    byType: Array<{ key: string; count: number }>;
    bySeverity: Array<{ key: string; count: number }>;
    bySource: Array<{ key: string; count: number }>;
    monthlyTrend: Array<{ month: string; total: number; critical: number }>;
    topVehicles: Array<{ id: string; label: string; count: number }>;
    topDrivers: Array<{ id: string; label: string; count: number }>;
  };
  rcaCapa: {
    assessedCount: number;
    preventableCount: number;
    nonPreventableCount: number;
    preventableRatePct: number;
    capaTotal: number;
    capaOpen: number;
    capaVerified: number;
    capaOverdue: number;
    capaClosureRatePct: number;
  };
  ems: {
    totalCalls: number;
    activeCalls: number;
    avgResponseMin: number;
    p90ResponseMin: number;
    avgSceneMin: number;
    avgTransportMin: number;
    slaCompliancePct: number;
    slaMeasuredCalls: number;
    byDisposition: Array<{ key: string; count: number }>;
    byPriority: Array<{ key: string; count: number }>;
  };
}

const SEVERITY_BADGE: Record<string, string> = {
  CRITICAL: 'bg-red-500/20 text-red-400 border-red-500/30',
  HIGH:     'bg-orange-500/20 text-orange-400 border-orange-500/30',
  MEDIUM:   'bg-amber-500/20 text-amber-400 border-amber-500/30',
  LOW:      'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};
const STATUS_BADGE: Record<string, string> = {
  REPORTED:            'bg-sky-500/20 text-sky-300 border-sky-500/30',
  OPEN:                'bg-red-500/20 text-red-400 border-red-500/30',
  UNDER_INVESTIGATION: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
  INVESTIGATING:       'bg-amber-500/20 text-amber-400 border-amber-500/30',
  IN_PROGRESS:         'bg-amber-500/20 text-amber-400 border-amber-500/30',
  ESCALATED:           'bg-rose-600/25 text-rose-300 border-rose-500/40',
  RESOLVED:            'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
  CLOSED:              'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};

const INCIDENT_TYPES = ['ALL', 'ACCIDENT', 'BREAKDOWN', 'MEDICAL', 'DELAY', 'PASSENGER_COMPLAINT', 'OTHER'];
const SEVERITIES = ['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const STATUSES = ['ALL', 'ACTIVE', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'ESCALATED', 'RESOLVED', 'CLOSED'];

function escapeCsv(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function MonthlyTrendChart({ data }: { data: Array<{ month: string; total: number; critical: number }> }) {
  const maxVal = Math.max(1, ...data.map((d) => d.total));
  if (data.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-[var(--text-faint)]">
        No monthly trend records in range
      </div>
    );
  }
  const barW = 46;
  const gap = 22;
  const chartW = Math.max(360, data.length * (barW + gap) + 40);
  const chartH = 165;

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-44">
        {[0.25, 0.5, 0.75, 1].map((frac) => {
          const y = 132 - frac * 110;
          return (
            <line key={frac} x1="20" y1={y} x2={chartW - 10} y2={y} stroke="#334155" strokeWidth="0.6" strokeDasharray="3 3" />
          );
        })}
        {data.map((d, idx) => {
          const x = 28 + idx * (barW + gap);
          const totalH = Math.max(4, (d.total / maxVal) * 110);
          const critH = d.critical > 0 ? Math.max(4, (d.critical / maxVal) * 110) : 0;
          return (
            <g key={d.month}>
              <rect x={x} y={132 - totalH} width={barW * 0.55} height={totalH} rx="4" fill="#38bdf8" fillOpacity="0.85">
                <title>{`${d.month}: ${d.total} total`}</title>
              </rect>
              {critH > 0 && (
                <rect x={x + barW * 0.58} y={132 - critH} width={barW * 0.42} height={critH} rx="4" fill="#ef4444" fillOpacity="0.9">
                  <title>{`${d.month}: ${d.critical} critical/high`}</title>
                </rect>
              )}
              <text x={x + barW * 0.27} y={128 - totalH} textAnchor="middle" fill="#cbd5e1" fontSize="9" fontWeight="700">
                {d.total}
              </text>
              <text x={x + barW * 0.5} y="150" textAnchor="middle" fill="#94a3b8" fontSize="9" fontFamily="monospace">
                {d.month.slice(2)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="flex items-center gap-4 text-[11px] text-[var(--text-faint)] mt-1">
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded bg-sky-400" /> Total Incidents</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded bg-red-500" /> Critical / High</span>
      </div>
    </div>
  );
}

function HorizontalBars({
  items,
  colorClass = 'bg-cyan-500',
}: {
  items: Array<{ key: string; count: number }>;
  colorClass?: string;
}) {
  const maxVal = Math.max(1, ...items.map((i) => i.count));
  if (items.length === 0) {
    return <p className="text-xs text-[var(--text-faint)] py-4 text-center">No data available</p>;
  }
  return (
    <div className="space-y-2.5">
      {items.slice(0, 6).map((item) => {
        const pct = Math.max(4, Math.round((item.count / maxVal) * 100));
        return (
          <div key={item.key} className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[var(--text-muted)] truncate">{item.key.replace(/_/g, ' ')}</span>
              <span className="font-mono font-bold text-[var(--text-main)]">{item.count}</span>
            </div>
            <div className="h-2 rounded-full bg-white/5 overflow-hidden">
              <div className={`h-2 rounded-full ${colorClass}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function IncidentReportsPage() {
  const { user, tenant, permissions } = usePermissions();
  const hasAmbulance = canOpenModule('ambulance', {
    roleCode: user?.roleCode,
    enabledModules: tenant?.enabledModules,
    permissions,
  });

  const [incidents, setIncidents]   = useState<ReportIncident[]>([]);
  const [analytics, setAnalytics]   = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading]       = useState(true);
  const [search, setSearch]         = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [sevFilter, setSevFilter]   = useState('ALL');
  const [statusFilter, setStatus]   = useState('ALL');
  const [dateFrom, setDateFrom]     = useState('');
  const [dateTo, setDateTo]         = useState('');
  const [page, setPage]             = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, pages: 1 });
  const [summaryStats, setSummary]  = useState({ totalIncidents: 0, openIncidents: 0, resolvedToday: 0 });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '50' });
      if (typeFilter !== 'ALL')   qs.set('type', typeFilter);
      if (sevFilter !== 'ALL')    qs.set('severity', sevFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (search.trim())          qs.set('search', search.trim());
      if (dateFrom)               qs.set('dateFrom', dateFrom);
      if (dateTo)                 qs.set('dateTo', dateTo);

      const aqs = new URLSearchParams();
      if (dateFrom) aqs.set('dateFrom', dateFrom);
      if (dateTo)   aqs.set('dateTo', dateTo);

      const [res, aRes] = await Promise.all([
        fetch(`/api/incidents?${qs.toString()}`, { cache: 'no-store' }),
        fetch(`/api/incidents/analytics?${aqs.toString()}`, { cache: 'no-store' }),
      ]);
      if (res.ok) {
        const d = await res.json();
        setIncidents(d.incidents ?? []);
        setPagination(d.pagination ?? { page, limit: 50, total: (d.incidents ?? []).length, pages: 1 });
        setSummary({
          totalIncidents: d.totalIncidents ?? 0,
          openIncidents: d.openIncidents ?? 0,
          resolvedToday: d.resolvedToday ?? 0,
        });
      }
      if (aRes.ok) {
        setAnalytics(await aRes.json());
      }
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, [page, typeFilter, sevFilter, statusFilter, search, dateFrom, dateTo]);

  useEffect(() => { load(); }, [load]);

  function resetPageAnd(setter: (v: string) => void) {
    return (v: string) => {
      setPage(1);
      setter(v);
    };
  }

  function exportCsv() {
    const headers = [
      'Incident No', 'Date', 'Type', 'Severity', 'AI Severity', 'Status',
      'Source', 'Vehicle', 'Grounded', 'Work Order No', 'Est. Cost AED',
      'Driver', 'Location', 'Injuries', 'Police Report No', 'Description',
    ];
    const rows = incidents.map((i) => [
      i.incident_no ?? i.id,
      i.incident_date ?? '',
      i.incident_type,
      i.severity ?? '',
      i.ai_severity ?? '',
      i.status ?? '',
      i.module_source ?? '',
      i.vehicle_plate ?? '',
      i.vehicle_grounded ? 'Yes' : 'No',
      i.work_order_no ?? '',
      i.estimated_cost_aed ?? '',
      i.driver_name ?? '',
      i.location ?? '',
      i.injuries_reported ? 'Yes' : 'No',
      i.police_report_no ?? '',
      i.description ?? '',
    ]);
    const csv = [headers, ...rows].map((r) => r.map(escapeCsv).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fleet360-incident-reports-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportPdfDossier() {
    if (typeof window !== 'undefined') {
      window.print();
    }
  }

  const criticalOnPage = incidents.filter((i) => i.severity === 'CRITICAL').length;
  const injuriesOnPage = incidents.filter((i) => i.injuries_reported).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident &amp; Safety Analytics</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            Safety IMS KPIs (MTTR, Preventability, CAPA Closure, Grounding) + Paginated Ledger &amp; CSV/PDF Export
          </p>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          <span className="text-xs text-[var(--text-muted)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 rounded-lg">
            {pagination.total} matching · {summaryStats.totalIncidents} all-time
          </span>
          <button
            onClick={exportPdfDossier}
            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-main)] px-3.5 py-2 rounded-lg transition-colors"
          >
            <Printer className="w-3.5 h-3.5" /> Export PDF Dossier
          </button>
          <button
            onClick={exportCsv}
            disabled={incidents.length === 0}
            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white px-3.5 py-2 rounded-lg transition-colors"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
        </div>
      </div>

      {/* Executive Safety & EMS Analytics Strip */}
      {analytics && (
        <div className="space-y-4">
          <StatGrid cols={4}>
            <KpiCard
              label="Incident MTTR"
              value={`${analytics.incidents.mttrHours}h`}
              icon={Clock}
              accent={analytics.incidents.mttrHours <= 24 ? 'emerald' : 'amber'}
            />
            <KpiCard
              label="Preventable Rate"
              value={`${analytics.rcaCapa.preventableRatePct}%`}
              icon={ShieldAlert}
              accent={analytics.rcaCapa.preventableRatePct <= 25 ? 'emerald' : 'rose'}
            />
            <KpiCard
              label="CAPA Closure"
              value={`${analytics.rcaCapa.capaClosureRatePct}%`}
              icon={CheckCircle2}
              accent={analytics.rcaCapa.capaOverdue > 0 ? 'amber' : 'emerald'}
            />
            <KpiCard
              label="SLA Breaches"
              value={analytics.incidents.slaBreachedCount}
              icon={Activity}
              accent={analytics.incidents.slaBreachedCount > 0 ? 'rose' : 'emerald'}
            />
          </StatGrid>

          <StatGrid cols={4}>
            <KpiCard label="Grounded Assets" value={analytics.incidents.groundedVehicles} icon={Wrench} accent="amber" />
            <KpiCard
              label="Est. Damage Cost"
              value={`AED ${Math.round(analytics.incidents.totalEstimatedCostAed).toLocaleString()}`}
              icon={BarChart3}
              accent="rose"
            />
            <KpiCard
              label="Active Incidents"
              value={analytics.incidents.active}
              icon={Siren}
              accent={analytics.incidents.active > 0 ? 'amber' : 'emerald'}
            />
            <KpiCard
              label="Open / Overdue CAPA"
              value={`${analytics.rcaCapa.capaOpen} / ${analytics.rcaCapa.capaOverdue}`}
              icon={AlertTriangle}
              accent={analytics.rcaCapa.capaOverdue > 0 ? 'rose' : 'blue'}
            />
          </StatGrid>

          {/* Charts Grid */}
          <div className={`grid grid-cols-1 ${hasAmbulance ? 'lg:grid-cols-3' : 'lg:grid-cols-2'} gap-4`}>
            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">
                📈 6-Month Incident Trend
              </h2>
              <MonthlyTrendChart data={analytics.incidents.monthlyTrend} />
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">
                🏷️ Incidents by Type
              </h2>
              <HorizontalBars items={analytics.incidents.byType} colorClass="bg-rose-500" />
            </div>

            {hasAmbulance && (
              <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    🚑 EMS Dispositions ({analytics.ems.totalCalls} Calls)
                  </h2>
                  <Link href="/ambulance/reports" className="text-[11px] text-rose-300 hover:text-rose-200 font-semibold">
                    Full EMS →
                  </Link>
                </div>
                <p className="text-[11px] text-[var(--text-faint)]">
                  p90 Response: <strong className="text-emerald-300">{analytics.ems.p90ResponseMin}m</strong> · SLA: <strong className="text-[var(--text-main)]">{analytics.ems.slaCompliancePct}%</strong>
                </p>
                <HorizontalBars items={analytics.ems.byDisposition} colorClass="bg-emerald-500" />
              </div>
            )}
          </div>

          {/* Repeat Risk Assets & Drivers */}
          {(analytics.incidents.topVehicles.length > 0 || analytics.incidents.topDrivers.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                  🚗 Top Repeat Vehicles
                </h3>
                <div className="space-y-1.5">
                  {analytics.incidents.topVehicles.map((v) => (
                    <div key={v.id} className="flex items-center justify-between text-xs px-3 py-1.5 rounded-lg bg-white/5">
                      <span className="font-mono font-semibold text-[var(--text-main)]">{v.label}</span>
                      <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">{v.count} incidents</span>
                    </div>
                  ))}
                  {analytics.incidents.topVehicles.length === 0 && (
                    <p className="text-xs text-[var(--text-faint)]">No vehicle-linked incidents in range</p>
                  )}
                </div>
              </div>
              <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                  👤 Top Repeat Drivers
                </h3>
                <div className="space-y-1.5">
                  {analytics.incidents.topDrivers.map((d) => (
                    <div key={d.id} className="flex items-center justify-between text-xs px-3 py-1.5 rounded-lg bg-white/5">
                      <span className="font-semibold text-[var(--text-main)]">{d.label}</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">{d.count} incidents</span>
                    </div>
                  ))}
                  {analytics.incidents.topDrivers.length === 0 && (
                    <p className="text-xs text-[var(--text-faint)]">No driver-linked incidents in range</p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Ledger KPI Strip */}
      <StatGrid cols={5}>
        <KpiCard label="Matching Records" value={pagination.total} icon={FileText} accent="blue" />
        <KpiCard label="Active / Open" value={summaryStats.openIncidents} icon={AlertTriangle} accent="rose" />
        <KpiCard label="Critical (Page)" value={criticalOnPage} icon={Siren} accent="rose" />
        <KpiCard label="Injuries (Page)" value={injuriesOnPage} icon={ShieldAlert} accent="amber" />
        <KpiCard label="Resolved Today" value={summaryStats.resolvedToday} icon={CheckCircle2} accent="emerald" />
      </StatGrid>

      {/* Filters */}
      <div className="rounded-2xl bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] p-4 space-y-3 print:hidden">
        <div className="flex gap-2 flex-wrap">
          {INCIDENT_TYPES.map((t) => (
            <button key={t} onClick={() => resetPageAnd(setTypeFilter)(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                typeFilter === t
                  ? 'bg-red-500/20 text-red-300 border-red-500/30'
                  : 'text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-main)]'
              }`}>
              {t.replace(/_/g, ' ')}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <input
            type="text"
            placeholder="Search ref, location, police no…"
            value={search}
            onChange={(e) => resetPageAnd(setSearch)(e.target.value)}
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3.5 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40"
          />
          <select value={sevFilter} onChange={(e) => resetPageAnd(setSevFilter)(e.target.value)}
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none">
            {SEVERITIES.map((s) => <option key={s} value={s}>{s === 'ALL' ? 'All Severities' : s}</option>)}
          </select>
          <select value={statusFilter} onChange={(e) => resetPageAnd(setStatus)(e.target.value)}
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none">
            {STATUSES.map((s) => <option key={s} value={s}>{s === 'ALL' ? 'All Statuses' : s.replace(/_/g, ' ')}</option>)}
          </select>
          <input type="date" value={dateFrom} onChange={(e) => resetPageAnd(setDateFrom)(e.target.value)}
            aria-label="Date from"
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none" />
          <input type="date" value={dateTo} onChange={(e) => resetPageAnd(setDateTo)(e.target.value)}
            aria-label="Date to"
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none" />
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <div className="space-y-2">{[...Array(6)].map((_, i) => <div key={i} className="h-12 bg-[var(--bg-surface)]/60 rounded-xl animate-pulse" />)}</div>
      ) : incidents.length === 0 ? (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl p-12 text-center">
          <div className="text-5xl mb-3">📋</div>
          <p className="text-[var(--text-muted)]">No incident reports match the current filters</p>
        </div>
      ) : (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-xs uppercase tracking-wider">
                  <th className="text-left px-4 py-3">Ref</th>
                  <th className="text-left px-3 py-3">Source</th>
                  <th className="text-left px-3 py-3">Type</th>
                  <th className="text-left px-3 py-3">Severity</th>
                  <th className="text-left px-3 py-3">Status</th>
                  <th className="text-left px-3 py-3">Vehicle / Workshop</th>
                  <th className="text-left px-3 py-3">Safety</th>
                  <th className="text-left px-3 py-3">Location</th>
                  <th className="text-left px-3 py-3">Date</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.id} className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-surface)]/40 transition-colors">
                    <td className="px-4 py-3 font-mono text-xs text-[var(--text-main)]">{inc.incident_no ?? inc.id.slice(0, 8)}</td>
                    <td className="px-3 py-3 text-[11px] text-[var(--text-faint)]">{inc.module_source ?? 'FLEET_OPS'}</td>
                    <td className="px-3 py-3 text-[var(--text-muted)] text-xs">{inc.incident_type.replace(/_/g, ' ')}</td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1.5">
                        {inc.severity && (
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${SEVERITY_BADGE[inc.severity] ?? SEVERITY_BADGE.LOW}`}>
                            {inc.severity}
                          </span>
                        )}
                        {inc.ai_severity && inc.ai_severity !== inc.severity && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-500/20 text-violet-300 border border-violet-500/30">
                            AI: {inc.ai_severity}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      {inc.status && (
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${STATUS_BADGE[inc.status] ?? STATUS_BADGE.OPEN}`}>
                          {inc.status.replace(/_/g, ' ')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-xs text-[var(--text-muted)]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{[inc.vehicle_plate, inc.driver_name].filter(Boolean).join(' · ') || '—'}</span>
                        {inc.vehicle_grounded && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold">
                            🔧 {inc.work_order_no ?? 'Grounded'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <div className="flex gap-1">
                        {inc.injuries_reported && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-semibold">Injury</span>
                        )}
                        {inc.police_report && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] font-semibold">
                            Police{inc.police_report_no ? ` #${inc.police_report_no}` : ''}
                          </span>
                        )}
                        {!inc.injuries_reported && !inc.police_report && <span className="text-[var(--text-faint)]">—</span>}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-[var(--text-muted)] text-xs max-w-[180px] truncate">{inc.location ?? '—'}</td>
                    <td className="px-3 py-3 text-[var(--text-muted)] text-xs whitespace-nowrap">
                      {inc.incident_date ? new Date(inc.incident_date).toLocaleDateString('en-AE') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination bar */}
          <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between text-xs text-[var(--text-muted)] print:hidden">
            <span>Page {pagination.page} of {pagination.pages} ({pagination.total} records)</span>
            <div className="flex gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] disabled:opacity-40 hover:text-[var(--text-main)]"
              >
                ← Previous
              </button>
              <button
                disabled={page >= pagination.pages}
                onClick={() => setPage((p) => Math.min(pagination.pages, p + 1))}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] disabled:opacity-40 hover:text-[var(--text-main)]"
              >
                Next →
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
