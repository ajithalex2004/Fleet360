'use client';
/**
 * Incidents › Incident Types: the tenant's incident types and their KPI
 * targets (the IMS guide's Incident type master). Response targets inside
 * and outside the zone and the clearance target drive the Response KPI and
 * Clearing KPI reports. Built-in types can be edited or switched off; new
 * types (e.g. Debris removal, Supply fuel) can be added.
 */
import React, { useCallback, useEffect, useState } from 'react';

interface IncidentType {
  code: string; name: string; nameAr: string | null;
  responseKpiInsideMin: number | null; responseKpiOutsideMin: number | null; clearanceKpiMin: number | null;
  active: boolean; sortOrder: number; builtIn: boolean; stored: boolean;
}

type Draft = {
  code: string; name: string; nameAr: string; inside: string; outside: string; clearance: string; active: boolean; sortOrder: number;
};

const toDraft = (t: IncidentType): Draft => ({
  code: t.code, name: t.name, nameAr: t.nameAr ?? '',
  inside: t.responseKpiInsideMin?.toString() ?? '', outside: t.responseKpiOutsideMin?.toString() ?? '',
  clearance: t.clearanceKpiMin?.toString() ?? '', active: t.active, sortOrder: t.sortOrder,
});

const EMPTY: Draft = { code: '', name: '', nameAr: '', inside: '', outside: '', clearance: '', active: true, sortOrder: 100 };
const cell = 'w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2 py-1.5 text-xs text-[var(--text-main)] focus:outline-none focus:border-red-500/40';

export default function IncidentTypesPage() {
  const [types, setTypes] = useState<IncidentType[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [editable, setEditable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState<Draft>(EMPTY);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/incidents/types', { cache: 'no-store' });
      const d = await res.json();
      if (res.ok) {
        setTypes(d.types ?? []);
        setEditable(d.editable !== false);
        setDrafts(Object.fromEntries((d.types ?? []).map((t: IncidentType) => [t.code, toDraft(t)])));
      }
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(d: Draft, isNew = false) {
    setSavingCode(d.code || '__new'); setMessage(null);
    try {
      const res = await fetch('/api/incidents/types', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: d.code || undefined, name: d.name, nameAr: d.nameAr || null,
          responseKpiInsideMin: d.inside || null, responseKpiOutsideMin: d.outside || null,
          clearanceKpiMin: d.clearance || null, active: d.active, sortOrder: d.sortOrder,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setMessage({ ok: false, text: body.error ?? 'Save failed' }); return; }
      setMessage({ ok: true, text: `Saved ${d.name}` });
      if (isNew) setAdding(EMPTY);
      await load();
    } finally { setSavingCode(null); }
  }

  const set = (code: string, patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [code]: { ...all[code], ...patch } }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Types</h1>
        <p className="text-[var(--text-muted)] text-xs mt-0.5 max-w-3xl">
          Types offered when reporting an incident, with their KPI targets in minutes. Response time is measured from the vehicle
          moving to reaching the location; inside the zone means the incident&apos;s point lies in one of your Operational Zones.
          Clearance time runs from reaching the location to completing the job.
        </p>
      </div>

      {!editable && (
        <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">
          These are the built-in types and targets. Editing needs database migration 20261224090000_incident_types_kpi.
        </p>
      )}
      {message && (
        <p className={`text-xs rounded-lg px-3 py-2 border ${message.ok ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-red-300 bg-red-500/10 border-red-500/20'}`}>{message.text}</p>
      )}

      <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-[11px] uppercase tracking-wider">
              <th className="text-left px-3 py-3">Type</th>
              <th className="text-left px-3 py-3">Arabic name</th>
              <th className="text-left px-3 py-3 w-28">Response, inside zone</th>
              <th className="text-left px-3 py-3 w-28">Response, outside zone</th>
              <th className="text-left px-3 py-3 w-28">Clearance</th>
              <th className="text-left px-3 py-3 w-20">Active</th>
              <th className="px-3 py-3 w-20" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-xs text-[var(--text-faint)]">Loading…</td></tr>
            ) : types.map((t) => {
              const d = drafts[t.code] ?? toDraft(t);
              return (
                <tr key={t.code} className="border-b border-[var(--border-subtle)] last:border-0 align-top">
                  <td className="px-3 py-2">
                    <input value={d.name} disabled={!editable} onChange={(e) => set(t.code, { name: e.target.value })} className={cell} />
                    <p className="mt-1 text-[10px] text-[var(--text-faint)] font-mono">{t.code}{t.builtIn ? ' · built-in' : ''}</p>
                  </td>
                  <td className="px-3 py-2"><input dir="rtl" value={d.nameAr} disabled={!editable} onChange={(e) => set(t.code, { nameAr: e.target.value })} className={cell} /></td>
                  <td className="px-3 py-2"><input type="number" min={1} value={d.inside} disabled={!editable} onChange={(e) => set(t.code, { inside: e.target.value })} className={cell} placeholder="min" /></td>
                  <td className="px-3 py-2"><input type="number" min={1} value={d.outside} disabled={!editable} onChange={(e) => set(t.code, { outside: e.target.value })} className={cell} placeholder="min" /></td>
                  <td className="px-3 py-2"><input type="number" min={1} value={d.clearance} disabled={!editable} onChange={(e) => set(t.code, { clearance: e.target.value })} className={cell} placeholder="min" /></td>
                  <td className="px-3 py-2 pt-3"><input type="checkbox" checked={d.active} disabled={!editable} onChange={(e) => set(t.code, { active: e.target.checked })} /></td>
                  <td className="px-3 py-2">
                    <button type="button" disabled={!editable || savingCode === t.code} onClick={() => void save(d)}
                      className="text-xs font-semibold bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-40">
                      {savingCode === t.code ? '…' : 'Save'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editable && (
        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl p-4 space-y-3">
          <p className="text-sm font-semibold text-[var(--text-main)]">Add an incident type</p>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
            <input value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="Name, e.g. Debris removal" className={`${cell} md:col-span-2`} />
            <input dir="rtl" value={adding.nameAr} onChange={(e) => setAdding({ ...adding, nameAr: e.target.value })} placeholder="الاسم بالعربية" className={cell} />
            <input type="number" min={1} value={adding.inside} onChange={(e) => setAdding({ ...adding, inside: e.target.value })} placeholder="Inside (min)" className={cell} />
            <input type="number" min={1} value={adding.outside} onChange={(e) => setAdding({ ...adding, outside: e.target.value })} placeholder="Outside (min)" className={cell} />
            <input type="number" min={1} value={adding.clearance} onChange={(e) => setAdding({ ...adding, clearance: e.target.value })} placeholder="Clearance (min)" className={cell} />
          </div>
          <button type="button" disabled={!adding.name.trim() || savingCode === '__new'} onClick={() => void save(adding, true)}
            className="text-xs font-semibold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-lg disabled:opacity-40">
            {savingCode === '__new' ? 'Adding…' : '+ Add type'}
          </button>
        </div>
      )}
    </div>
  );
}
