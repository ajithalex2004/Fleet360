'use client';
/**
 * Response KPI and Clearing KPI reports (IMS Operator User Guide 6.6 / 6.1),
 * from GET /api/incidents/kpi. Date range, a row per incident type (and
 * zone, for response), totals, and Export to Excel (CSV).
 */
import React, { useCallback, useEffect, useState } from 'react';

interface KpiRow {
  typeCode: string; typeName: string; zone?: 'INSIDE' | 'OUTSIDE';
  jobs: number; avgMin: number | null; minMin: number | null; maxMin: number | null;
  targetMin: number | null; withinTarget: number; withinPct: number | null; avgMeetsTarget: boolean | null;
}
interface KpiResponse {
  available: boolean; error?: string; rows?: KpiRow[]; total?: KpiRow; zoneTracked?: boolean; truncated?: boolean;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const fmt = (v: number | null | undefined) => (v == null ? '—' : String(v));

export default function KpiReport({ kind }: { kind: 'response' | 'clearance' }) {
  const today = new Date();
  const [from, setFrom] = useState(iso(new Date(today.getTime() - 29 * 86_400_000)));
  const [to, setTo] = useState(iso(today));
  const [data, setData] = useState<KpiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const query = `report=${kind}&from=${from}&to=${to}`;
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`/api/incidents/kpi?${query}`, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok) setError(d.error ?? 'Failed to load the report');
      setData(d);
    } catch { setError('Network error'); }
    finally { setLoading(false); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);

  const title = kind === 'response' ? 'Response KPI' : 'Clearing KPI';
  const blurb = kind === 'response'
    ? 'Average response time (vehicle moving → reached location) per incident type, against the type’s target inside or outside the zone.'
    : 'Average clearance time (reached location → job completed) per incident type, against the type’s clearance target.';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-main)]">{title}</h2>
          <p className="text-xs text-[var(--text-muted)] max-w-2xl">{blurb} Targets are set in Incidents › Incident Types.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="text-[var(--text-muted)]">From
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)}
              className="block bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-[var(--text-main)]" />
          </label>
          <label className="text-[var(--text-muted)]">To
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)}
              className="block bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-[var(--text-main)]" />
          </label>
          <a href={`/api/incidents/kpi?${query}&format=csv`}
            className="px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 font-semibold hover:bg-emerald-500/20">
            ⬇ Export to Excel
          </a>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="h-10 bg-[var(--bg-surface)]/60 rounded-xl animate-pulse" />)}</div>
      ) : error || data?.available === false ? (
        <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">{error || data?.error}</p>
      ) : !data?.rows?.length ? (
        <p className="text-sm text-[var(--text-muted)] bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl p-8 text-center">
          No {kind === 'response' ? 'vehicle arrivals' : 'completed jobs'} in this period.
        </p>
      ) : (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-xs uppercase tracking-wider">
                <th className="text-left px-4 py-3">Incident type</th>
                {kind === 'response' && <th className="text-left px-4 py-3">Zone</th>}
                <th className="text-right px-4 py-3">Jobs</th>
                <th className="text-right px-4 py-3">Average</th>
                <th className="text-right px-4 py-3">Min</th>
                <th className="text-right px-4 py-3">Max</th>
                <th className="text-right px-4 py-3">Target</th>
                <th className="text-right px-4 py-3">Within target</th>
                <th className="text-left px-4 py-3">Average vs target</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={`${r.typeCode}-${r.zone ?? ''}`} className="border-b border-[var(--border-subtle)] last:border-0">
                  <td className="px-4 py-2.5 text-[var(--text-main)]">{r.typeName}</td>
                  {kind === 'response' && <td className="px-4 py-2.5 text-[var(--text-muted)] text-xs">{r.zone === 'INSIDE' ? 'Inside zone' : 'Outside zone'}</td>}
                  <td className="px-4 py-2.5 text-right text-[var(--text-main)]">{r.jobs}</td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[var(--text-main)]">{fmt(r.avgMin)} min</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{fmt(r.minMin)}</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{fmt(r.maxMin)}</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{r.targetMin == null ? 'Not set' : `${r.targetMin} min`}</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{r.withinPct == null ? '—' : `${r.withinTarget} (${r.withinPct}%)`}</td>
                  <td className="px-4 py-2.5">
                    {r.avgMeetsTarget == null ? <span className="text-xs text-[var(--text-faint)]">No target</span>
                      : r.avgMeetsTarget
                        ? <span className="text-xs px-2 py-0.5 rounded-full border bg-emerald-500/10 text-emerald-300 border-emerald-500/30">✓ Within KPI</span>
                        : <span className="text-xs px-2 py-0.5 rounded-full border bg-red-500/10 text-red-300 border-red-500/30">✗ Over KPI</span>}
                  </td>
                </tr>
              ))}
              {data.total && (
                <tr className="bg-[var(--bg-surface-hover)] font-semibold">
                  <td className="px-4 py-2.5 text-[var(--text-main)]">All types</td>
                  {kind === 'response' && <td />}
                  <td className="px-4 py-2.5 text-right text-[var(--text-main)]">{data.total.jobs}</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-main)]">{fmt(data.total.avgMin)} min</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{fmt(data.total.minMin)}</td>
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{fmt(data.total.maxMin)}</td>
                  <td />
                  <td className="px-4 py-2.5 text-right text-[var(--text-muted)]">{data.total.withinPct == null ? '—' : `${data.total.withinTarget} (${data.total.withinPct}%)`}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
          {kind === 'response' && data.zoneTracked === false && (
            <p className="px-4 py-2 text-[11px] text-[var(--text-faint)]">Zone tracking needs migration 20261224090000_incident_types_kpi; until then every job counts as outside the zone.</p>
          )}
          {data.truncated && <p className="px-4 py-2 text-[11px] text-amber-300">Only the first 50,000 jobs in the range are included; narrow the dates.</p>}
        </div>
      )}
    </div>
  );
}
