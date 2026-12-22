'use client';
/**
 * Incidents › Vehicle Monitor (IMS Operator User Guide 3).
 *
 * Live grid of the tenant's response vehicles with the guide's states
 * (Move, Idle, Stop, Not communicating, Inactive) as a click-to-filter
 * colour legend, the Alert(s) panel (excess idle, overspeed, harsh braking /
 * acceleration / cornering) that also filters, the Action Centre as an
 * upward-scrolling feed, an audible siren and yellow highlight on overspeed,
 * auto-refresh from 30 s to 5 min, search, Excel export, a pie-chart view,
 * "Plot in map" and track history per vehicle, and the tenant's thresholds.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  ALERT_LABEL, ALERT_TYPES, STATE_LABEL, VEHICLE_STATES,
  type ActionEvent, type AlertType, type MonitorSettings, type VehicleState,
} from '@/lib/incidents/vehicle-monitor';
import type { MonitorVehicle } from '@/lib/incidents/vehicle-monitor-db';
import { useSiren } from './siren';
import { useIncidentPrefs } from '../prefs';

const VehicleTrackingHistoryModal = dynamic(() => import('@/components/telematics/VehicleTrackingHistoryModal'), { ssr: false });

const REFRESH_OPTIONS = [30, 60, 120, 180, 240, 300];
const REFRESH_KEY = 'incidents.monitor.refreshSeconds';

const STATE_COLOR: Record<VehicleState, string> = {
  MOVE: '#10B981', IDLE: '#EAB308', STOP: '#EF4444', NC: '#A855F7', INACTIVE: '#64748B',
};
const ALERT_COLOR: Record<AlertType, string> = {
  EXCESS_IDLE: '#EAB308', OVERSPEED: '#F97316', HARSH_BRAKING: '#EF4444', HARSH_ACCELERATION: '#3B82F6', HARSH_CORNERING: '#A855F7',
};
const ALERT_ICON: Record<AlertType | 'SOS' | 'NC' | 'INACTIVE', string> = {
  EXCESS_IDLE: '⏳', OVERSPEED: '🚨', HARSH_BRAKING: '🛑', HARSH_ACCELERATION: '⚡', HARSH_CORNERING: '↪️', SOS: '🆘', NC: '📵', INACTIVE: '💤',
};

interface MonitorData {
  available: boolean; error?: string;
  settings: MonitorSettings; settingsEditable: boolean;
  vehicles: MonitorVehicle[]; events: ActionEvent[];
  stateCounts: Record<VehicleState | 'ALL', number>; alertCounts: Record<AlertType, number>;
  generatedAt: string;
}

function duration(iso: string | null, now: number): string {
  if (!iso) return '—';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${Math.floor(m / 1440)} d`;
}
const vLabel = (v: MonitorVehicle) => v.code || v.plate || 'Vehicle';

function Donut({ parts, title }: { parts: Array<{ label: string; value: number; color: string }>; title: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const r = 34, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="flex items-center gap-3">
      <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label={title}>
        <circle cx="46" cy="46" r={r} fill="none" stroke="var(--border-subtle)" strokeWidth="14" />
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => {
          const len = (p.value / total) * c;
          const el = (
            <circle key={p.label} cx="46" cy="46" r={r} fill="none" stroke={p.color} strokeWidth="14"
              strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 46 46)" />
          );
          offset += len;
          return el;
        })}
        <text x="46" y="50" textAnchor="middle" fontSize="15" fontWeight="700" fill="currentColor">{total}</text>
      </svg>
      <ul className="text-[11px] space-y-0.5">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-1.5 text-[var(--text-muted)]">
            <span className="w-2 h-2 rounded-sm" style={{ background: p.color }} />{p.label} <span className="text-[var(--text-main)]">{p.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActionCentre({ events }: { events: ActionEvent[] }) {
  const { fmt } = useIncidentPrefs();
  const clock = (iso: string | null) => fmt(iso, { hour: '2-digit', minute: '2-digit' });
  // Upward-scrolling marquee: the list is drawn twice and slid up by half,
  // so it loops seamlessly. Short lists don't scroll; hovering pauses it.
  const scroll = events.length > 5;
  const rows = (keyPrefix: string) => events.map((e) => (
    <li key={`${keyPrefix}${e.id}`} className={`px-3 py-1.5 text-[11px] border-b border-[var(--border-subtle)] ${e.severity === 'CRITICAL' ? 'bg-red-500/10' : ''}`}>
      <span className="text-[var(--text-faint)] mr-1.5">{clock(e.at)}</span>
      <span className="mr-1">{ALERT_ICON[e.kind]}</span>
      <span className="font-semibold text-[var(--text-main)]">{e.vehicleLabel}</span>
      <span className="text-[var(--text-muted)]"> · {e.text}</span>
    </li>
  ));
  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <style>{`@keyframes ac-up { from { transform: translateY(0) } to { transform: translateY(-50%) } }
        .ac-track { animation: ac-up ${Math.max(20, events.length * 3)}s linear infinite }
        .ac-wrap:hover .ac-track { animation-play-state: paused }
        @media (prefers-reduced-motion: reduce) { .ac-track { animation: none } }`}</style>
      <p className="px-3 py-2 text-xs font-semibold text-[var(--text-main)] border-b border-[var(--border-subtle)]">Action Centre</p>
      {events.length === 0 ? (
        <p className="px-3 py-3 text-[11px] text-[var(--text-faint)]">Nothing needs attention right now.</p>
      ) : (
        <div className={`ac-wrap h-56 ${scroll ? 'overflow-hidden' : 'overflow-y-auto'}`}>
          <ul className={scroll ? 'ac-track' : ''}>{rows('a')}{scroll && rows('b')}</ul>
        </div>
      )}
    </div>
  );
}

function SettingsForm({ settings, editable, onSaved }: { settings: MonitorSettings; editable: boolean; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<keyof MonitorSettings, string>>(() =>
    Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, String(v)])) as Record<keyof MonitorSettings, string>);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const fields: Array<[keyof MonitorSettings, string, string]> = [
    ['overspeedKmh', 'Overspeed limit', 'km/h'],
    ['excessIdleMin', 'Excess idle after', 'min'],
    ['ncMovingMin', 'Not communicating after moving', 'min'],
    ['ncStoppedMin', 'Not communicating after idle / stop', 'min'],
    ['inactiveHours', 'Inactive after', 'hours'],
  ];
  async function save() {
    setSaving(true); setMsg(null);
    try {
      const res = await fetch('/api/incidents/monitor', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ ok: false, text: d.error ?? 'Save failed' }); return; }
      setMsg({ ok: true, text: 'Saved' });
      onSaved();
    } finally { setSaving(false); }
  }
  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
      <p className="text-xs font-semibold text-[var(--text-main)]">Monitor thresholds</p>
      {!editable && (
        <p className="text-[11px] text-amber-300">Showing the defaults. Changing them needs database migration 20261226090000_vehicle_monitor.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {fields.map(([key, label, unit]) => (
          <label key={key} className="text-[11px] text-[var(--text-muted)] space-y-1">
            <span>{label} ({unit})</span>
            <input type="number" min={1} value={draft[key]} disabled={!editable}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1.5 text-xs text-[var(--text-main)] disabled:opacity-60" />
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <button onClick={() => void save()} disabled={!editable || saving}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-red-600 text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save thresholds'}</button>
        {msg && <span className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

export default function VehicleMonitorPage() {
  const { fmt } = useIncidentPrefs();
  const [data, setData] = useState<MonitorData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshSec, setRefreshSec] = useState(60);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<VehicleState | null>(null);
  const [alertFilter, setAlertFilter] = useState<AlertType | null>(null);
  const [chartView, setChartView] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [tracking, setTracking] = useState<MonitorVehicle | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const siren = useSiren();
  const playSiren = siren.play;
  const seenOverspeed = useRef<Set<string> | null>(null);

  useEffect(() => {
    const saved = Number(window.localStorage.getItem(REFRESH_KEY));
    if (REFRESH_OPTIONS.includes(saved)) setRefreshSec(saved);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/incidents/monitor', { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error ?? `Could not load the monitor (HTTP ${res.status})`); return; }
      setData(d);
      setNow(Date.now());
      setError(d.available === false ? d.error ?? '' : '');

      // Siren on each new overspeed episode. On the first load, only for
      // vehicles speeding right now, not for episodes earlier in the hour.
      const first = seenOverspeed.current === null;
      const seen = seenOverspeed.current ?? new Set<string>();
      let fresh = false;
      for (const v of (d.vehicles ?? []) as MonitorVehicle[]) {
        if (!v.status.overspeedKey) continue;
        const key = `${v.id}:${v.status.overspeedKey}`;
        if (!seen.has(key) && (!first || v.status.overspeedingNow)) fresh = true;
        seen.add(key);
      }
      seenOverspeed.current = seen;
      if (fresh) playSiren();
    } catch {
      setError('Could not reach the server');
    } finally {
      setLoading(false);
    }
  }, [playSiren]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, refreshSec * 1000);
    return () => clearInterval(t);
  }, [load, refreshSec]);

  // Keep the "in state for" durations moving between refreshes.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const vehicles = useMemo(() => data?.vehicles ?? [], [data]);
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => vehicles.filter((v) =>
    (!stateFilter || v.status.state === stateFilter)
    && (!alertFilter || v.status.alerts.some((a) => a.type === alertFilter))
    && (!q || [v.code, v.plate, v.driverName, v.vehicleType, v.busyIncidentNo].some((x) => x?.toLowerCase().includes(q)))),
  [vehicles, stateFilter, alertFilter, q]);

  const counts = data?.stateCounts;
  const aCounts = data?.alertCounts;
  const filtered = stateFilter || alertFilter || q;

  const btn = 'text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:border-[var(--border-strong)]';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Vehicle Monitor</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            Response vehicles, live. Overspeed limit {data?.settings.overspeedKmh ?? 100} km/h
            {data?.generatedAt && <> · updated {fmt(data.generatedAt, { timeStyle: 'medium' })}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search vehicle, driver, incident…"
              className="w-56 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-main)] focus:outline-none focus:border-red-500/40" />
            {search && <button className={btn} onClick={() => setSearch('')}>Clear</button>}
          </div>
          <label className="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
            Auto-refresh
            <select value={refreshSec} onChange={(e) => { const s = Number(e.target.value); setRefreshSec(s); window.localStorage.setItem(REFRESH_KEY, String(s)); }}
              className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2 py-1.5 text-xs text-[var(--text-main)]">
              {REFRESH_OPTIONS.map((s) => <option key={s} value={s}>{s < 60 ? `${s} seconds` : `${s / 60} minute${s > 60 ? 's' : ''}`}</option>)}
            </select>
          </label>
          <button className={btn} onClick={() => void load()}>↻ Refresh</button>
          {/* A plain download, not a page navigation, so not a <Link>. */}
          <button className={btn} onClick={() => { window.location.href = '/api/incidents/monitor?format=csv'; }}>⬇ Export to Excel</button>
          <button className={btn} onClick={() => setChartView((c) => !c)}>{chartView ? '▦ Table view' : '◔ Chart view'}</button>
          <button className={btn} onClick={siren.toggleMute} title={siren.blocked ? 'Click anywhere on the page to allow sound' : undefined}>
            {siren.muted ? '🔇 Siren off' : siren.blocked ? '🔈 Siren (click to enable)' : '🔊 Siren on'}
          </button>
          <button className={btn} onClick={() => setShowSettings((s) => !s)}>⚙ Thresholds</button>
        </div>
      </div>

      {error && <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">{error}</p>}
      {showSettings && data && (
        <SettingsForm key={JSON.stringify(data.settings)} settings={data.settings} editable={data.settingsEditable} onSaved={() => void load()} />
      )}

      {/* Colour panel: legend, counts, click to filter */}
      <div className="flex flex-wrap gap-2">
        <button onClick={() => setStateFilter(null)}
          className={`text-xs px-3 py-1.5 rounded-full border ${!stateFilter ? 'border-red-500/40 bg-red-500/10 text-[var(--text-main)]' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'}`}>
          All <span className="font-semibold">{counts?.ALL ?? 0}</span>
        </button>
        {VEHICLE_STATES.map((s) => (
          <button key={s} onClick={() => setStateFilter(stateFilter === s ? null : s)}
            className={`text-xs px-3 py-1.5 rounded-full border flex items-center gap-1.5 ${stateFilter === s ? 'border-red-500/40 bg-red-500/10 text-[var(--text-main)]' : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]'}`}>
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: STATE_COLOR[s] }} />
            {STATE_LABEL[s]} <span className="font-semibold">{counts?.[s] ?? 0}</span>
          </button>
        ))}
      </div>

      {filtered && (
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          Showing {rows.length} of {vehicles.length}
          {stateFilter && <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">{STATE_LABEL[stateFilter]}</span>}
          {alertFilter && <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">{ALERT_LABEL[alertFilter]}</span>}
          {q && <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">“{search.trim()}”</span>}
          <button onClick={() => { setStateFilter(null); setAlertFilter(null); setSearch(''); }} className="text-sky-300 hover:text-sky-200">✕ Clear all filters</button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-x-auto">
          {chartView ? (
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <p className="text-xs font-semibold text-[var(--text-main)] mb-2">Vehicle states</p>
                <Donut title="Vehicle states" parts={VEHICLE_STATES.map((s) => ({ label: STATE_LABEL[s], value: counts?.[s] ?? 0, color: STATE_COLOR[s] }))} />
              </div>
              <div>
                <p className="text-xs font-semibold text-[var(--text-main)] mb-2">Alerts</p>
                <Donut title="Alerts" parts={ALERT_TYPES.map((t) => ({ label: ALERT_LABEL[t], value: aCounts?.[t] ?? 0, color: ALERT_COLOR[t] }))} />
              </div>
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-[var(--text-faint)] text-left">
                <tr className="border-b border-[var(--border-subtle)]">
                  {['Vehicle', 'Driver', 'State', 'For', 'Speed', 'Ignition', 'Last report', 'Incident', 'Alerts', ''].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && <tr><td colSpan={10} className="px-3 py-6 text-[var(--text-muted)]">Loading…</td></tr>}
                {!loading && rows.length === 0 && (
                  <tr><td colSpan={10} className="px-3 py-6 text-[var(--text-muted)]">
                    {vehicles.length === 0
                      ? 'No response vehicles yet. Set a vehicle’s usage to Response in Fleet › Vehicles to monitor it here.'
                      : 'No vehicles match the filters.'}
                  </td></tr>
                )}
                {rows.map((v) => {
                  const s = v.status;
                  const speeding = s.alerts.some((a) => a.type === 'OVERSPEED');
                  return (
                    <tr key={v.id} className={`border-b border-[var(--border-subtle)] ${speeding ? 'bg-yellow-400/15' : 'hover:bg-[var(--bg-canvas)]'}`}>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <p className="font-semibold text-[var(--text-main)]">{vLabel(v)}</p>
                        <p className="text-[var(--text-faint)]">{[v.code ? v.plate : null, v.vehicleType].filter(Boolean).join(' · ')}</p>
                      </td>
                      <td className="px-3 py-2 text-[var(--text-muted)]">{v.driverName ?? '—'}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-full" style={{ background: STATE_COLOR[s.state] }} />
                          <span className="text-[var(--text-main)]">{STATE_LABEL[s.state]}</span>
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[var(--text-muted)] whitespace-nowrap">{s.lastReportAt ? duration(s.stateSince, now) : '—'}</td>
                      <td className={`px-3 py-2 whitespace-nowrap ${speeding ? 'text-yellow-300 font-semibold' : 'text-[var(--text-muted)]'}`}>
                        {s.speedKmh != null ? `${Math.round(s.speedKmh)} km/h` : '—'}
                      </td>
                      <td className="px-3 py-2 text-[var(--text-muted)]">{s.ignition == null ? '—' : s.ignition ? 'On' : 'Off'}</td>
                      <td className="px-3 py-2 text-[var(--text-muted)] whitespace-nowrap" title={s.lastReportAt ?? undefined}>
                        {s.lastReportAt ? `${duration(s.lastReportAt, now)} ago` : 'Never'}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {v.busyIncidentId
                          ? <Link href={`/incidents/active?incident=${encodeURIComponent(v.busyIncidentId)}`} className="text-sky-300 hover:text-sky-200">{v.busyIncidentNo ?? 'Open'}</Link>
                          : <span className="text-[var(--text-faint)]">Free</span>}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {s.alerts.map((a) => (
                            <span key={a.type} title={a.detail} className="px-1.5 py-0.5 rounded border text-[10px] whitespace-nowrap"
                              style={{ borderColor: `${ALERT_COLOR[a.type]}66`, color: ALERT_COLOR[a.type] }}>
                              {ALERT_ICON[a.type]} {ALERT_LABEL[a.type]}{a.count > 1 ? ` ×${a.count}` : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-right space-x-2">
                        {s.position && <Link href={`/incidents/map?vehicle=${encodeURIComponent(v.id)}`} className="text-sky-300 hover:text-sky-200">Map</Link>}
                        <button onClick={() => setTracking(v)} className="text-sky-300 hover:text-sky-200">Track</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="space-y-4">
          {/* Alert(s) panel: counts, click to filter */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <p className="px-3 py-2 text-xs font-semibold text-[var(--text-main)] border-b border-[var(--border-subtle)]">Alerts · last hour</p>
            {ALERT_TYPES.map((t) => (
              <button key={t} onClick={() => setAlertFilter(alertFilter === t ? null : t)}
                className={`w-full flex items-center gap-2 px-3 py-2 text-xs border-b last:border-b-0 border-[var(--border-subtle)] text-left ${alertFilter === t ? 'bg-red-500/10' : 'hover:bg-[var(--bg-canvas)]'}`}>
                <span>{ALERT_ICON[t]}</span>
                <span className="text-[var(--text-muted)]">{ALERT_LABEL[t]}{t === 'EXCESS_IDLE' && data ? ` (over ${data.settings.excessIdleMin} min)` : ''}</span>
                <span className="ml-auto font-semibold" style={{ color: (aCounts?.[t] ?? 0) > 0 ? ALERT_COLOR[t] : undefined }}>{aCounts?.[t] ?? 0}</span>
              </button>
            ))}
          </div>
          <ActionCentre events={data?.events ?? []} />
        </div>
      </div>

      {tracking && (
        <VehicleTrackingHistoryModal
          vehicleId={tracking.id}
          vehicleCodeOrPlate={vLabel(tracking)}
          historyUrl="/api/incidents/map/track"
          allLabel="Last 24 Hours"
          onClose={() => setTracking(null)}
        />
      )}
    </div>
  );
}
