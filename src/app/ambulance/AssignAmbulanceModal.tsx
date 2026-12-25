'use client';
import React, { useState } from 'react';
import type { AmbulanceOption, DriverOption } from '@/lib/ambulance/assign-options';

const FIELD = 'w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40';

export interface AssignableCall {
  id: string; callNo: string; status: string; pickupLocation: string; driverId: string | null; paramedicName: string | null;
}

/** Sends an ambulance to a call that has none (PATCH /api/ambulance/calls/[id], action 'assign'). */
export default function AssignAmbulanceModal({ call, ambulances, drivers, onClose, onAssigned }: {
  call: AssignableCall; ambulances: AmbulanceOption[]; drivers: DriverOption[];
  onClose: () => void; onAssigned: () => void;
}) {
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState(call.driverId ?? '');
  const [paramedicName, setParamedicName] = useState(call.paramedicName ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const waiting = call.status === 'CALL_RECEIVED';
  // An ambulance taken by someone else drops out of the list while this is open.
  const chosen = ambulances.find((v) => v.id === vehicleId);

  function pickVehicle(id: string) {
    setVehicleId(id);
    const usual = ambulances.find((v) => v.id === id)?.assignedDriverId;
    if (!call.driverId) setDriverId(usual && drivers.some((d) => d.id === usual) ? usual : '');
  }

  async function save() {
    if (!chosen) { setErr('Choose an ambulance'); return; }
    setSaving(true); setErr('');
    try {
      const res = await fetch(`/api/ambulance/calls/${call.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', vehicleId: chosen.id, driverId: driverId || null, paramedicName: paramedicName.trim() || null }),
      });
      if (!res.ok) { setErr((await res.json().catch(() => null))?.error ?? 'The ambulance could not be assigned.'); return; }
      onAssigned();
    } catch { setErr('The ambulance could not be assigned. Check your connection and try again.'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="assign-ambulance-title" onClick={(e) => e.stopPropagation()}
        className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="assign-ambulance-title" className="text-[var(--text-main)] font-semibold">Assign ambulance</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5 line-clamp-2">{call.callNo} · {call.pickupLocation}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <label className="block space-y-1">
            <span className="text-xs text-[var(--text-muted)]">Ambulance * ({ambulances.length} available)</span>
            <select autoFocus value={chosen ? vehicleId : ''} onChange={(e) => pickVehicle(e.target.value)} className={FIELD}>
              <option value="">{ambulances.length ? '— Choose an ambulance —' : 'No ambulance is available'}</option>
              {ambulances.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-[var(--text-muted)]">Driver</span>
            <select value={driverId} onChange={(e) => setDriverId(e.target.value)} className={FIELD}>
              <option value="">— No driver —</option>
              {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-[var(--text-muted)]">Paramedic / Crew</span>
            <input value={paramedicName} onChange={(e) => setParamedicName(e.target.value)} placeholder="Paramedic name" className={FIELD} />
          </label>
          <p className="text-xs text-[var(--text-faint)]">
            {waiting ? 'This also marks the call as dispatched.' : "The call keeps its current status."}
          </p>
          {err && <p role="alert" className="text-red-400 text-xs bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
        </div>

        <div className="px-6 pb-5 flex justify-end gap-3">
          <button onClick={onClose} className="text-sm text-[var(--text-muted)] hover:text-[var(--text-main)] px-4 py-2 rounded-lg border border-[var(--border-subtle)] transition-colors">Cancel</button>
          <button onClick={() => { void save(); }} disabled={saving || !chosen}
            className="text-sm font-bold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-5 py-2 rounded-lg transition-colors">
            {saving ? 'Assigning…' : waiting ? 'Assign & dispatch' : 'Assign'}
          </button>
        </div>
      </div>
    </div>
  );
}
