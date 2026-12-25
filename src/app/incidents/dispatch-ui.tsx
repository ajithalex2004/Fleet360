'use client';
/**
 * Operator UI for the incident dispatch lifecycle (IMS guide 1.1-1.2):
 * status badges, the response-vehicle picker (Free / All, by vehicle type),
 * and the incident side panel's dispatch section (Dispatch, Additional
 * vehicle, Modify, Cancel, and per vehicle: stage, times, Update status,
 * Reassign). Rules come from src/lib/incidents/dispatch-lifecycle.ts.
 */
import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { formatPoint, mapsUrl } from '@/components/incidents/IncidentLocationField';
import { formatKm, listVehicles, vehicleListCsv } from '@/lib/incidents/vehicle-list';
import { IncidentFields, toRequest, valuesOf, type StoredIncident } from './incident-form';
import { useResponseVehicles, type ResponseVehicles } from './use-response-vehicles';
import { useIncidentPrefs } from './prefs';
import {
  CANCEL_REASONS, DELAY_REASONS, EXTERNAL_RESOURCES, STATUS_UPDATE_REASONS,
  canReassign, defaultNextStage, nextDispatchStages, normalizeIncidentStatus,
} from '@/lib/incidents/dispatch-lifecycle';

const VehicleTrackingHistoryModal = dynamic(() => import('@/components/telematics/VehicleTrackingHistoryModal'), { ssr: false });

// ── Status display ──────────────────────────────────────────────────────────

export interface StatusStyle { label: string; icon: string; color: string; bg: string; border: string }

/** Incident and dispatch statuses (Tailwind classes spelled out so the JIT keeps them). */
export const STATUS_STYLE: Record<string, StatusStyle> = {
  NEW:                        { label: 'New',                         icon: '🆕', color: 'text-sky-300',     bg: 'bg-sky-500/10',     border: 'border-sky-500/30' },
  DISPATCHED:                 { label: 'Dispatched',                  icon: '📡', color: 'text-indigo-300',  bg: 'bg-indigo-500/10',  border: 'border-indigo-500/30' },
  JOB_RECEIVED:               { label: 'Job received',                icon: '📲', color: 'text-violet-300',  bg: 'bg-violet-500/10',  border: 'border-violet-500/30' },
  ACCEPTED:                   { label: 'Accepted',                    icon: '👍', color: 'text-blue-300',    bg: 'bg-blue-500/10',    border: 'border-blue-500/30' },
  MOVING:                     { label: 'Moving',                      icon: '🚓', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30' },
  REACHED_LOCATION:           { label: 'Reached location',            icon: '📍', color: 'text-orange-300',  bg: 'bg-orange-500/10',  border: 'border-orange-500/30' },
  EXTERNAL_SERVICE_REQUESTED: { label: 'External service requested',  icon: '🆘', color: 'text-rose-300',    bg: 'bg-rose-500/10',    border: 'border-rose-500/30' },
  EXTERNAL_SERVICE_REACHED:   { label: 'External service reached',    icon: '🛻', color: 'text-pink-300',    bg: 'bg-pink-500/10',    border: 'border-pink-500/30' },
  COMPLETED:                  { label: 'Completed',                   icon: '✅', color: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/30' },
  CANCELLED:                  { label: 'Cancelled',                   icon: '🚫', color: 'text-[var(--text-muted)]', bg: 'bg-slate-500/10', border: 'border-slate-500/30' },
  REJECTED:                   { label: 'Rejected',                    icon: '✋', color: 'text-red-300',     bg: 'bg-red-500/10',     border: 'border-red-500/30' },
  REASSIGNED:                 { label: 'Reassigned',                  icon: '🔁', color: 'text-[var(--text-muted)]', bg: 'bg-slate-500/10', border: 'border-slate-500/30' },
};

export function statusStyle(status: string | null | undefined, kind: 'incident' | 'dispatch' = 'incident'): StatusStyle {
  const key = kind === 'incident' ? normalizeIncidentStatus(status) : String(status ?? '');
  return STATUS_STYLE[key] ?? STATUS_STYLE.NEW;
}

export function StatusBadge({ status, kind = 'incident' }: { status: string | null | undefined; kind?: 'incident' | 'dispatch' }) {
  const s = statusStyle(status, kind);
  return <span className={`text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${s.bg} ${s.color} ${s.border}`}>{s.icon} {s.label}</span>;
}

// ── Types ───────────────────────────────────────────────────────────────────

export interface DispatchView {
  id: string; vehicle_id: string; driver_id: string | null; status: string; is_additional: boolean;
  vehicle_plate: string | null; vehicle_code: string | null; vehicle_type: string | null; driver_name: string | null;
  dispatched_at: string | null; job_received_at: string | null; accepted_at: string | null; moving_at: string | null;
  reached_at: string | null; external_requested_at: string | null; external_reached_at: string | null;
  completed_at: string | null; rejected_at: string | null; reassigned_at: string | null; cancelled_at: string | null;
  reject_reason: string | null; external_resource: string | null; delay_reason: string | null;
  last_update_reason: string | null; last_updated_by: string | null;
  response_time_min: number | null; clearance_time_min: number | null;
}

export interface IncidentActions { modify: boolean; dispatch: boolean; additionalDispatch: boolean; cancel: boolean }

const input = 'w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:outline-none';
const btnGhost = 'text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] transition-colors';
const vLabel = (v: { vehicle_code?: string | null; plate_number?: string | null; vehicle_plate?: string | null }) =>
  v.vehicle_code || v.plate_number || v.vehicle_plate || 'Vehicle';

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; error?: string; data?: unknown }> {
  try {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data } : { ok: false, error: (data as { error?: string }).error ?? `Request failed (${res.status})` };
  } catch {
    return { ok: false, error: 'Network error' };
  }
}

// ── Vehicle picker ──────────────────────────────────────────────────────────

/**
 * Free / All response vehicles, by type and search, nearest to the incident
 * first. Only free vehicles can be chosen: one at a time (`onPick`), or
 * several with checkboxes (`selected` and `onToggle`).
 */
export function VehiclePicker({ title, onPick, onClose, busy, excludeVehicleIds, point, data, initialTypeId = '', selected, onToggle }: {
  title: string; onPick?: (vehicleId: string) => void; onClose?: () => void; busy?: boolean;
  excludeVehicleIds?: readonly string[];
  /** Where the incident is, for the distance. */
  point?: { latitude: number; longitude: number } | null;
  /** The list, when the caller already loads it. */
  data?: ResponseVehicles;
  /** The type of vehicle the incident needs; the operator can still look at the others. */
  initialTypeId?: string;
  selected?: readonly string[]; onToggle?: (vehicleId: string) => void;
}) {
  const { fmt } = useIncidentPrefs();
  const own = useResponseVehicles(!data);
  const { vehicles, types, loading, error, reload } = data ?? own;
  const [tab, setTab] = useState<'free' | 'all'>('free');
  const [typeId, setTypeId] = useState(initialTypeId);
  useEffect(() => { setTypeId(initialTypeId); }, [initialTypeId]);
  const [q, setQ] = useState('');

  const rows = listVehicles(vehicles, { tab, typeId, q, point, excludeIds: excludeVehicleIds });

  function exportCsv() {
    const url = URL.createObjectURL(new Blob([vehicleListCsv(rows, (iso) => fmt(iso))], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tab === 'free' ? 'free' : 'all'}-response-vehicles.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mt-3 rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-indigo-300">{title}</p>
        {onClose && <button type="button" onClick={onClose} aria-label="Close vehicle list" className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-sm">✕</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-lg border border-[var(--border-subtle)] p-0.5">
          {(['free', 'all'] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`text-[11px] px-2.5 py-1 rounded-md font-medium ${tab === t ? 'bg-indigo-500/20 text-indigo-200' : 'text-[var(--text-muted)]'}`}>
              {t === 'free' ? 'Free vehicles' : 'All vehicles'}
            </button>
          ))}
        </div>
        <select value={typeId} onChange={(e) => setTypeId(e.target.value)} aria-label="Vehicle type" className={`${input} !w-auto`}>
          <option value="">All vehicle types</option>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {/* Enter must not submit the report form around the list. */}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
          placeholder="Search vehicle, plate, driver…" aria-label="Search vehicles" className={`${input} !w-auto flex-1 min-w-[9rem]`} />
        <button type="button" onClick={() => void reload()} disabled={loading} title="Refresh" aria-label="Refresh vehicles" className={btnGhost}>↺</button>
        <button type="button" onClick={exportCsv} disabled={rows.length === 0} className={`${btnGhost} disabled:opacity-50`}>Export to Excel</button>
      </div>
      {loading && vehicles.length === 0 ? (
        <p className="text-xs text-[var(--text-faint)]">Loading response vehicles…</p>
      ) : error ? (
        <p className="text-xs text-amber-300">{error}</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-[var(--text-faint)]">
          {vehicles.length === 0
            ? 'No response vehicles. Set a vehicle\u2019s usage to Response in Fleet › Vehicles to dispatch it.'
            : `No ${tab === 'free' ? 'free ' : ''}vehicle ${typeId ? 'of this type ' : ''}matches right now.${typeId ? ' Choose \u201cAll vehicle types\u201d to see the others.' : ''}`}
        </p>
      ) : (
        <>
          <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">
            {rows.map((v) => {
              const checked = !!selected?.includes(v.id);
              return (
                <div key={v.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                  {onToggle && (
                    <input type="checkbox" checked={checked} disabled={busy || (!v.free && !checked)} onChange={() => onToggle(v.id)}
                      aria-label={`Dispatch ${vLabel(v)}`} className="shrink-0 accent-indigo-500" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-[var(--text-main)]">
                      {vLabel(v)} <span className="font-normal text-[var(--text-faint)]">
                        {[v.vehicle_code && v.plate_number ? v.plate_number : null, v.vehicle_type].filter(Boolean).join(' · ')}
                      </span>
                    </p>
                    <p className="text-[var(--text-faint)] truncate">
                      {v.driver_name ? `Driver: ${v.driver_name}` : 'No driver assigned'}
                      {!v.free && (v.busy_incident_no ? ` · on ${v.busy_incident_no} (${statusStyle(v.busy_status, 'dispatch').label})` : ` · ${v.status ?? 'unavailable'}`)}
                    </p>
                    <p className="text-[var(--text-faint)]">
                      {v.position ? (
                        <>
                          <a href={mapsUrl({ latitude: v.position.lat, longitude: v.position.lng })} target="_blank" rel="noreferrer" className="text-sky-300 hover:text-sky-200">
                            {formatPoint({ latitude: v.position.lat, longitude: v.position.lng })}
                          </a>
                          {v.last_seen_at && <span className={v.online ? '' : 'text-amber-300'}> · {v.online ? 'seen' : 'last seen'} {fmt(v.last_seen_at)}</span>}
                        </>
                      ) : 'Location not known'}
                    </p>
                  </div>
                  {v.distanceKm != null && (
                    <span className="shrink-0 font-semibold text-[var(--text-main)]" title="Straight-line distance from the last known location">{formatKm(v.distanceKm)}</span>
                  )}
                  {!v.free ? (
                    <span className="shrink-0 text-[10px] text-[var(--text-faint)]">Busy</span>
                  ) : onPick && (
                    <button type="button" disabled={busy} onClick={() => onPick(v.id)}
                      className="shrink-0 text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 rounded-md disabled:opacity-50">
                      Dispatch
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-[10px] text-[var(--text-faint)]">
            {point ? 'Nearest first. Distances are straight lines from the last known location, not driving distances.' : 'Set a map point on the incident to see distances.'}
          </p>
        </>
      )}
    </div>
  );
}

// ── Dispatch panel (incident side panel) ────────────────────────────────────

const TIMELINE: Array<[keyof DispatchView, string]> = [
  ['dispatched_at', 'Dispatched'], ['job_received_at', 'Received'], ['accepted_at', 'Accepted'],
  ['moving_at', 'Moving'], ['reached_at', 'Reached'], ['external_requested_at', 'Ext. requested'],
  ['external_reached_at', 'Ext. reached'], ['completed_at', 'Completed'],
];


function UpdateStatusForm({ incidentId, d, onDone, onCancel }: { incidentId: string; d: DispatchView; onDone: () => void; onCancel: () => void }) {
  const options = nextDispatchStages(d.status);
  const [status, setStatus] = useState<string>(defaultNextStage(d.status) ?? '');
  const [reason, setReason] = useState<string>(STATUS_UPDATE_REASONS[0]);
  const [delay, setDelay] = useState('');
  const [external, setExternal] = useState<string>(EXTERNAL_RESOURCES[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fromSite = d.status === 'REACHED_LOCATION';

  async function save() {
    setSaving(true); setError('');
    const r = await send(`/api/incidents/${incidentId}/dispatches/${d.id}`, 'PATCH', {
      action: 'update_status', status, reason,
      delayReason: fromSite || status === 'COMPLETED' ? delay || undefined : undefined,
      externalResource: status === 'EXTERNAL_SERVICE_REQUESTED' ? external : undefined,
    });
    setSaving(false);
    if (r.ok) onDone(); else setError(r.error ?? 'Failed');
  }

  return (
    <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 space-y-2">
      <p className="text-[11px] font-semibold text-amber-300">Update status for {vLabel(d)}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[10px] text-[var(--text-muted)]">New status
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={input}>
            {options.map((s) => <option key={s} value={s}>{statusStyle(s, 'dispatch').label}</option>)}
          </select>
        </label>
        <label className="text-[10px] text-[var(--text-muted)]">Reason *
          <select value={reason} onChange={(e) => setReason(e.target.value)} className={input}>
            {STATUS_UPDATE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        {status === 'EXTERNAL_SERVICE_REQUESTED' && (
          <label className="text-[10px] text-[var(--text-muted)]">External resource *
            <select value={external} onChange={(e) => setExternal(e.target.value)} className={input}>
              {EXTERNAL_RESOURCES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        )}
        {(fromSite || status === 'COMPLETED') && (
          <label className="text-[10px] text-[var(--text-muted)]">Delay reason
            <select value={delay} onChange={(e) => setDelay(e.target.value)} className={input}>
              <option value="">No delay</option>
              {DELAY_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        )}
      </div>
      {error && <p className="text-[11px] text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className={btnGhost}>Cancel</button>
        <button type="button" disabled={saving || !status} onClick={() => void save()}
          className="text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
          {saving ? 'Saving…' : 'Save status'}
        </button>
      </div>
    </div>
  );
}

function CancelIncidentForm({ incidentId, onDone, onCancel }: { incidentId: string; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState<string>(CANCEL_REASONS[0]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (reason === 'Other' && !note.trim()) { setError('Describe the reason'); return; }
    setSaving(true); setError('');
    const r = await send(`/api/incidents/${incidentId}`, 'PATCH', { action: 'cancel', reason, note: note.trim() || undefined });
    setSaving(false);
    if (r.ok) onDone(); else setError(r.error ?? 'Failed');
  }
  return (
    <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/5 p-3 space-y-2">
      <p className="text-xs font-semibold text-red-300">Cancel incident</p>
      <select value={reason} onChange={(e) => setReason(e.target.value)} className={input}>
        {CANCEL_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder={reason === 'Other' ? 'Reason (required)' : 'Details (optional)'}
        className={`${input} resize-none`} />
      {error && <p className="text-[11px] text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className={btnGhost}>Back</button>
        <button type="button" disabled={saving} onClick={() => void save()}
          className="text-xs font-semibold bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
          {saving ? 'Cancelling…' : 'Cancel incident'}
        </button>
      </div>
    </div>
  );
}

function ModifyIncidentForm({ incidentId, initial, onDone, onCancel }: {
  incidentId: string; initial: StoredIncident; onDone: () => void; onCancel: () => void;
}) {
  const { effectiveTimeZone } = useIncidentPrefs();
  const { types } = useResponseVehicles();
  const [values, setValues] = useState(() => valuesOf(initial));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const request = toRequest(values, effectiveTimeZone);
    if (!request.ok) { setError(request.error); return; }
    // An untouched date is left alone, seconds and all.
    if (values.dateInput === null) delete request.body.incidentDate;
    setSaving(true); setError('');
    const r = await send(`/api/incidents/${incidentId}`, 'PATCH', { action: 'update_details', ...request.body });
    setSaving(false);
    if (r.ok) onDone(); else setError(r.error ?? 'Failed');
  }
  return (
    <form onSubmit={(e) => void save(e)} className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-3">
      <p className="text-xs font-semibold text-sky-300">Modify incident</p>
      <IncidentFields values={values} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} vehicleTypes={types} />
      {error && <p className="text-[11px] text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className={btnGhost}>Back</button>
        <button type="submit" disabled={saving}
          className="text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

/**
 * Dispatch section of the incident side panel. `available` is false until
 * the dispatch migration has run; the panel then says so instead.
 */
export function DispatchPanel({ incidentId, status, available, dispatches, actions, details, onChanged }: {
  incidentId: string; status: string; available: boolean; dispatches: DispatchView[]; actions: IncidentActions | null;
  details: StoredIncident;
  onChanged: () => void;
}) {
  const { fmt } = useIncidentPrefs();
  const time = (iso: string | null) => (iso ? fmt(iso, { hour: '2-digit', minute: '2-digit' }) : null);
  const [mode, setMode] = useState<'none' | 'dispatch' | 'cancel' | 'modify'>('none');
  const [rowMode, setRowMode] = useState<{ id: string; kind: 'status' | 'reassign' } | null>(null);
  const [tracking, setTracking] = useState<DispatchView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const done = () => { setMode('none'); setRowMode(null); setError(''); onChanged(); };

  async function dispatchVehicle(vehicleId: string) {
    setBusy(true); setError('');
    const r = await send(`/api/incidents/${incidentId}/dispatches`, 'POST', { vehicleId });
    setBusy(false);
    if (r.ok) done(); else setError(r.error ?? 'Dispatch failed');
  }
  async function reassign(d: DispatchView, vehicleId: string) {
    setBusy(true); setError('');
    const r = await send(`/api/incidents/${incidentId}/dispatches/${d.id}`, 'PATCH', { action: 'reassign', vehicleId, reason: 'Reassigned by operator' });
    setBusy(false);
    if (r.ok) done(); else setError(r.error ?? 'Reassign failed');
  }

  if (!available) {
    return (
      <div>
        <p className="text-xs text-indigo-300 uppercase tracking-wider font-semibold mb-2">Dispatch</p>
        <p className="text-xs text-[var(--text-faint)] rounded-xl border border-[var(--border-subtle)] p-3">
          Vehicle dispatch is not set up yet (database migration 20261223090000_incident_dispatches).
        </p>
      </div>
    );
  }

  const normalized = normalizeIncidentStatus(status);
  const point = details.latitude != null && details.longitude != null ? { latitude: details.latitude, longitude: details.longitude } : null;
  const near = { point, initialTypeId: details.requested_vehicle_type_id ?? '' };
  const activeVehicleIds = dispatches.filter((d) => !['REJECTED', 'REASSIGNED', 'CANCELLED', 'COMPLETED'].includes(d.status)).map((d) => d.vehicle_id);

  return (
    <div>
      <p className="text-xs text-indigo-300 uppercase tracking-wider font-semibold mb-2">Dispatch</p>

      {actions && (actions.dispatch || actions.additionalDispatch || actions.modify || actions.cancel) && (
        <div className="flex flex-wrap gap-2">
          {(actions.dispatch || actions.additionalDispatch) && (
            <button type="button" onClick={() => setMode(mode === 'dispatch' ? 'none' : 'dispatch')}
              className="text-xs font-semibold bg-indigo-500/20 text-indigo-200 border border-indigo-500/30 px-3 py-2 rounded-lg hover:bg-indigo-500/30">
              {actions.additionalDispatch ? '➕ Additional vehicle dispatch' : '📡 Dispatch vehicle'}
            </button>
          )}
          {actions.modify && (
            <button type="button" onClick={() => setMode(mode === 'modify' ? 'none' : 'modify')}
              className="text-xs font-semibold bg-sky-500/20 text-sky-200 border border-sky-500/30 px-3 py-2 rounded-lg hover:bg-sky-500/30">
              ✏️ Modify incident
            </button>
          )}
          {actions.cancel && (
            <button type="button" onClick={() => setMode(mode === 'cancel' ? 'none' : 'cancel')}
              className="text-xs font-semibold bg-red-500/15 text-red-300 border border-red-500/30 px-3 py-2 rounded-lg hover:bg-red-500/25">
              🚫 Cancel incident
            </button>
          )}
        </div>
      )}

      {mode === 'dispatch' && (
        <VehiclePicker title={actions?.additionalDispatch ? 'Dispatch an additional vehicle' : 'Dispatch a free response vehicle'}
          {...near} busy={busy} excludeVehicleIds={activeVehicleIds} onPick={(id) => void dispatchVehicle(id)} onClose={() => setMode('none')} />
      )}
      {mode === 'cancel' && <CancelIncidentForm incidentId={incidentId} onDone={done} onCancel={() => setMode('none')} />}
      {mode === 'modify' && <ModifyIncidentForm incidentId={incidentId} initial={details} onDone={done} onCancel={() => setMode('none')} />}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}

      <div className="mt-3 space-y-2">
        {dispatches.length === 0 ? (
          <p className="text-xs text-[var(--text-faint)] rounded-xl border border-[var(--border-subtle)] p-3">
            {normalized === 'CANCELLED' ? 'Cancelled before any vehicle was dispatched.' : 'No vehicle dispatched yet.'}
          </p>
        ) : dispatches.map((d) => {
          const open = !['REJECTED', 'REASSIGNED', 'CANCELLED', 'COMPLETED'].includes(d.status);
          return (
            <div key={d.id} className={`rounded-xl border p-3 text-xs ${open ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/60' : 'border-[var(--border-subtle)] opacity-70'}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-[var(--text-main)]">
                    🚓 {vLabel(d)} {d.is_additional && <span className="text-[10px] text-indigo-300">· additional</span>}
                  </p>
                  <p className="text-[var(--text-faint)]">{d.vehicle_type ?? ''}{d.driver_name ? ` · ${d.driver_name}` : ' · no driver assigned'}</p>
                </div>
                <StatusBadge status={d.status} kind="dispatch" />
              </div>

              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[var(--text-muted)]">
                {TIMELINE.map(([k, label]) => {
                  const t = time(d[k] as string | null);
                  return t ? <span key={k}>{label} <span className="text-[var(--text-main)]">{t}</span></span> : null;
                })}
              </div>
              {(d.response_time_min != null || d.clearance_time_min != null) && (
                <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                  {d.response_time_min != null && <>Response <span className="text-[var(--text-main)]">{d.response_time_min} min</span></>}
                  {d.clearance_time_min != null && <> · Clearance <span className="text-[var(--text-main)]">{d.clearance_time_min} min</span></>}
                </p>
              )}
              <button type="button" onClick={() => setTracking(d)}
                className="mt-1 text-[10px] text-sky-300 hover:text-sky-200">
                🛰️ Track this dispatch&apos;s route ›
              </button>
              {(d.reject_reason || d.external_resource || d.delay_reason) && (
                <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                  {d.reject_reason && <>Rejected: {d.reject_reason} </>}
                  {d.external_resource && <>External: {d.external_resource} </>}
                  {d.delay_reason && <>Delay: {d.delay_reason}</>}
                </p>
              )}

              {open && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {nextDispatchStages(d.status).length > 0 && (
                    <button type="button" onClick={() => setRowMode(rowMode?.id === d.id && rowMode.kind === 'status' ? null : { id: d.id, kind: 'status' })}
                      className="text-[11px] font-semibold text-amber-300 border border-amber-500/30 px-2.5 py-1 rounded-md hover:bg-amber-500/10">
                      Update status
                    </button>
                  )}
                  {canReassign(d.status) && (
                    <button type="button" onClick={() => setRowMode(rowMode?.id === d.id && rowMode.kind === 'reassign' ? null : { id: d.id, kind: 'reassign' })}
                      className="text-[11px] font-semibold text-indigo-300 border border-indigo-500/30 px-2.5 py-1 rounded-md hover:bg-indigo-500/10">
                      Reassign vehicle
                    </button>
                  )}
                </div>
              )}
              {rowMode?.id === d.id && rowMode.kind === 'status' && (
                <UpdateStatusForm incidentId={incidentId} d={d} onDone={done} onCancel={() => setRowMode(null)} />
              )}
              {rowMode?.id === d.id && rowMode.kind === 'reassign' && (
                <VehiclePicker title={`Reassign ${vLabel(d)} to another vehicle`} {...near} busy={busy}
                  excludeVehicleIds={activeVehicleIds} onPick={(id) => void reassign(d, id)} onClose={() => setRowMode(null)} />
              )}
            </div>
          );
        })}
        {tracking && (
          <VehicleTrackingHistoryModal
            vehicleId={tracking.vehicle_id}
            vehicleCodeOrPlate={vLabel(tracking)}
            historyUrl="/api/incidents/map/track"
            baseParams={{ dispatchId: tracking.id }}
            allLabel="This Dispatch"
            onClose={() => setTracking(null)}
          />
        )}
      </div>
    </div>
  );
}
