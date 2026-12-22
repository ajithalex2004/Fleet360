'use client';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Pager } from '../pager';
import { StatusBadge } from '../dispatch-ui';
import { useIncidentPrefs } from '../prefs';
import KpiReport from './kpi-report';
import TableReport, { type TableReportKind } from './table-report';

const SEVERITY_BADGE: Record<string,string> = {
  CRITICAL:'bg-red-500/20 text-red-400 border-red-500/30',
  HIGH:'bg-orange-500/20 text-orange-400 border-orange-500/30',
  MEDIUM:'bg-amber-500/20 text-amber-400 border-amber-500/30',
  LOW:'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};

const PAGE_SIZE = 50;

interface ReportRow {
  id: string; incident_no: string | null; incident_type: string;
  severity: string | null; status: string | null; location: string | null;
  incident_date: string | null;
}

function IncidentListReport() {
  const { fmt } = useIncidentPrefs();
  const [incidents, setIncidents] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [types, setTypes] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq = useRef(0);

  // Full history, filtered and paged server-side (GET /api/incidents?view=list).
  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        view: 'list', status: 'ALL', type: typeFilter,
        page: String(page), pageSize: String(PAGE_SIZE),
      });
      if (query) params.set('q', query);
      const res = await fetch(`/api/incidents?${params}`, { cache: 'no-store' });
      if (!res.ok || seq !== requestSeq.current) return;
      const d = await res.json();
      if (seq !== requestSeq.current) return;
      setIncidents(d.incidents ?? []);
      setTotal(d.total ?? 0);
      setPageCount(d.pageCount ?? 1);
      setTypes(d.types ?? []);
      if (typeof d.page === 'number' && d.page !== page) setPage(d.page);
    } catch { /* silent */ }
    finally { if (seq === requestSeq.current) setLoading(false); }
  }, [typeFilter, query, page]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);

  function handleSearch(v: string) {
    setSearch(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setPage(1); setQuery(v.trim()); }, 400);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-main)]">Incident list</h2>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">Full incident history</p>
        </div>
        <div className="text-xs text-[var(--text-muted)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 rounded-lg">
          {total} {typeFilter === 'ALL' && !query ? 'total' : 'matching'} incident{total !== 1 ? 's' : ''}
        </div>
      </div>

      <div className="flex gap-2 flex-wrap">
        {['ALL', ...types].map(t => (
          <button key={t} onClick={() => { setTypeFilter(t); setPage(1); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
              typeFilter === t ? 'bg-red-500/20 text-red-300 border-red-500/30' : 'text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-main)]'
            }`}>
            {t.replace(/_/g,' ')}
          </button>
        ))}
      </div>

      <input type="text" placeholder="Search incidents…" value={search}
        onChange={e => handleSearch(e.target.value)}
        className="w-full bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-4 py-2.5 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40"
      />

      {loading ? (
        <div className="space-y-2">{[...Array(5)].map((_,i) => <div key={i} className="h-12 bg-[var(--bg-surface)]/60 rounded-xl animate-pulse"/>)}</div>
      ) : incidents.length === 0 ? (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl p-12 text-center">
          <div className="text-5xl mb-3">📋</div>
          <p className="text-[var(--text-muted)]">No incident reports found</p>
        </div>
      ) : (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-xs uppercase tracking-wider">
                <th className="text-left px-5 py-3">Ref</th>
                <th className="text-left px-5 py-3">Type</th>
                <th className="text-left px-5 py-3">Severity</th>
                <th className="text-left px-5 py-3">Status</th>
                <th className="text-left px-5 py-3">Location</th>
                <th className="text-left px-5 py-3">Date</th>
              </tr>
            </thead>
            <tbody>
              {incidents.map(inc => (
                <tr key={inc.id} className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-surface)]/40 transition-colors">
                  <td className="px-5 py-3 font-mono text-xs text-[var(--text-main)]">{inc.incident_no ?? inc.id.slice(0,8)}</td>
                  <td className="px-5 py-3 text-[var(--text-muted)] text-xs">{inc.incident_type.replace(/_/g,' ')}</td>
                  <td className="px-5 py-3">
                    {inc.severity && <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${SEVERITY_BADGE[inc.severity] ?? SEVERITY_BADGE.LOW}`}>{inc.severity}</span>}
                  </td>
                  <td className="px-5 py-3">
                    <StatusBadge status={inc.status} />
                  </td>
                  <td className="px-5 py-3 text-[var(--text-muted)] text-xs max-w-xs truncate">{inc.location ?? '—'}</td>
                  <td className="px-5 py-3 text-[var(--text-muted)] text-xs">
                    {fmt(inc.incident_date, { dateStyle: 'short' })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pageCount={pageCount} total={total} pageSize={PAGE_SIZE} onPage={setPage} disabled={loading} />
        </div>
      )}
    </div>
  );
}

// The IMS Operator User Guide's reports (section 6), plus the incident list.
const TABS = [
  { id: 'list', label: 'Incident list' },
  { id: 'daily', label: 'Daily summary' },
  { id: 'incident', label: 'Incident report' },
  { id: 'delayed', label: 'Delayed incidents' },
  { id: 'response', label: 'Response KPI' },
  { id: 'clearance', label: 'Clearing KPI' },
  { id: 'vehicle', label: 'Vehicle report' },
  { id: 'source', label: 'Incident source' },
  { id: 'shift', label: 'Shift report' },
] as const;

export default function IncidentReportsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('list');
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Reports</h1>
        <p className="text-[var(--text-muted)] text-xs mt-0.5">Incident history, KPIs and operational reports</p>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)]">
        {TABS.map((t) => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 -mb-px transition-colors ${
              tab === t.id ? 'border-red-500 text-[var(--text-main)]' : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'list' ? <IncidentListReport />
        : tab === 'response' || tab === 'clearance' ? <KpiReport key={tab} kind={tab} />
        : <TableReport key={tab} kind={tab as TableReportKind} />}
    </div>
  );
}
