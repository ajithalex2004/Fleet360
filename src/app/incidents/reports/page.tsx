'use client';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Pager } from '../pager';

const SEVERITY_BADGE: Record<string,string> = {
  CRITICAL:'bg-red-500/20 text-red-400 border-red-500/30',
  HIGH:'bg-orange-500/20 text-orange-400 border-orange-500/30',
  MEDIUM:'bg-amber-500/20 text-amber-400 border-amber-500/30',
  LOW:'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};
const STATUS_BADGE: Record<string,string> = {
  OPEN:'bg-red-500/20 text-red-400 border-red-500/30',
  IN_PROGRESS:'bg-amber-500/20 text-amber-400 border-amber-500/30',
  RESOLVED:'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
  CLOSED:'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};

const PAGE_SIZE = 50;

interface ReportRow {
  id: string; incident_no: string | null; incident_type: string;
  severity: string | null; status: string | null; location: string | null;
  incident_date: string | null;
}

export default function IncidentReportsPage() {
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
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Reports</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">Full incident history and analytics</p>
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
                    {inc.status && <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${STATUS_BADGE[inc.status] ?? STATUS_BADGE.OPEN}`}>{inc.status}</span>}
                  </td>
                  <td className="px-5 py-3 text-[var(--text-muted)] text-xs max-w-xs truncate">{inc.location ?? '—'}</td>
                  <td className="px-5 py-3 text-[var(--text-muted)] text-xs">
                    {inc.incident_date ? new Date(inc.incident_date).toLocaleDateString('en-AE') : '—'}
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
