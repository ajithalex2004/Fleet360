'use client';
/**
 * One of the guide's incident reports (daily, delayed, incident, source,
 * vehicle, shift) from GET /api/incidents/reports: date range, shift times
 * for the shift report, the table with totals, and Export to Excel.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useIncidentPrefs } from '../prefs';
import { DEFAULT_TIMEZONE } from '@/lib/incidents/reports';

type Cell = string | number | null;
interface ReportColumn { key: string; label: string; numeric?: boolean }
interface ReportResponse {
  title?: string; description?: string; columns?: ReportColumn[];
  rows?: Array<Record<string, Cell>>; totals?: Record<string, Cell>;
  notes?: string[]; truncated?: boolean; error?: string;
}

export type TableReportKind = 'daily' | 'delayed' | 'incident' | 'source' | 'vehicle' | 'shift';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const input = 'block bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-[var(--text-main)]';

const DEFAULT_SHIFTS = [
  { name: 'Morning', start: '06:00' },
  { name: 'Evening', start: '14:00' },
  { name: 'Night', start: '22:00' },
];

export default function TableReport({ kind }: { kind: TableReportKind }) {
  // Days, hours and shifts are counted in the user's chosen zone (My settings), else the tenant default.
  const { timeZone, loaded } = useIncidentPrefs();
  const reportZone = timeZone ?? DEFAULT_TIMEZONE;
  const today = new Date();
  const [from, setFrom] = useState(iso(new Date(today.getTime() - 29 * 86_400_000)));
  const [to, setTo] = useState(iso(today));
  const [shifts, setShifts] = useState(DEFAULT_SHIFTS);
  const [data, setData] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const shiftParam = shifts.map((s) => `${s.name}@${s.start}`).join(',');
  const query = `report=${kind}&from=${from}&to=${to}&tz=${encodeURIComponent(reportZone)}${kind === 'shift' ? `&shifts=${encodeURIComponent(shiftParam)}` : ''}`;

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`/api/incidents/reports?${query}`, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok) setError(d.error ?? 'Failed to load the report');
      setData(d);
    } catch { setError('Network error'); }
    finally { setLoading(false); }
  }, [query]);
  // Wait for the user's settings so the report isn't fetched twice (default zone, then theirs).
  useEffect(() => { if (loaded) void load(); }, [load, loaded]);

  const columns = data?.columns ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-main)]">{data?.title ?? ''}</h2>
          <p className="text-xs text-[var(--text-muted)] max-w-2xl">{data?.description ?? ''}</p>
          <p className="text-[11px] text-[var(--text-faint)] mt-0.5">Times in {reportZone}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="text-[var(--text-muted)]">From
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={input} />
          </label>
          <label className="text-[var(--text-muted)]">To
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={input} />
          </label>
          <a href={`/api/incidents/reports?${query}&format=csv`}
            className="px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 font-semibold hover:bg-emerald-500/20">
            ⬇ Export to Excel
          </a>
        </div>
      </div>

      {kind === 'shift' && (
        <div className="flex flex-wrap items-end gap-3 text-xs bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl p-3">
          <span className="text-[var(--text-muted)] font-semibold">Shift start times (UAE time):</span>
          {shifts.map((s, i) => (
            <label key={s.name} className="text-[var(--text-muted)]">{s.name}
              <input type="time" value={s.start}
                onChange={(e) => setShifts((all) => all.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))}
                className={input} />
            </label>
          ))}
        </div>
      )}

      {data?.notes?.map((n) => (
        <p key={n} className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">{n}</p>
      ))}

      {loading ? (
        <div className="space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="h-10 bg-[var(--bg-surface)]/60 rounded-xl animate-pulse" />)}</div>
      ) : error ? (
        <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">{error}</p>
      ) : !data?.rows?.length ? (
        <p className="text-sm text-[var(--text-muted)] bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl p-8 text-center">
          Nothing to report in this period.
        </p>
      ) : (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-[11px] uppercase tracking-wider">
                {columns.map((c) => (
                  <th key={c.key} className={`px-3 py-3 whitespace-nowrap ${c.numeric ? 'text-right' : 'text-left'}`}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i} className="border-b border-[var(--border-subtle)] last:border-0">
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3 py-2 text-xs whitespace-nowrap ${c.numeric ? 'text-right text-[var(--text-main)]' : 'text-[var(--text-muted)]'}`}>
                      {r[c.key] ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
              {data.totals && (
                <tr className="bg-[var(--bg-surface-hover)] font-semibold">
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3 py-2 text-xs whitespace-nowrap ${c.numeric ? 'text-right' : ''} text-[var(--text-main)]`}>
                      {data.totals?.[c.key] ?? ''}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
          {data.truncated && <p className="px-4 py-2 text-[11px] text-amber-300">Only the first 50,000 rows in the range are included; narrow the dates.</p>}
        </div>
      )}
    </div>
  );
}
