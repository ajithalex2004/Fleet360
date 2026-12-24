'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { Phone, Ambulance, MapPin, Navigation, Building2, CheckCircle2, Clock, Siren, Radio } from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';

// ── Types ─────────────────────────────────────────────────────────────────────
type CallStatus = 'CALL_RECEIVED' | 'DISPATCHED' | 'ON_SCENE' | 'TRANSPORTING' | 'AT_HOSPITAL' | 'CLEARED' | 'CANCELLED';
type Priority   = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
type AmbLevel   = 'BLS' | 'ALS' | 'ICU';

interface AssignedUnit {
  id: string;
  vehicleId: string;
  vehiclePlate: string | null;
  unitRole: string;
  status: string;
  driverId: string | null;
  driverName: string | null;
  paramedicName: string | null;
  ambulanceLevel: string | null;
}

interface AmbCall {
  id: string; callNo: string; status: CallStatus; priority: Priority;
  callerName: string | null; callerPhone: string | null;
  patientName: string | null; patientAge: number | null; patientGender: string | null;
  chiefComplaint: string | null; pickupLocation: string; destination: string | null;
  pickupLat?: number | null; pickupLng?: number | null;
  requiredLevel?: AmbLevel | string | null;
  dispatchJobId?: string | null; dispatchStatus?: string | null; dispatchPriority?: string | null;
  incidentId?: string | null;
  vehicleId: string | null; vehiclePlate: string | null; vehicleModel: string | null;
  driverId: string | null; driverName: string | null; paramedicName: string | null;
  assignedUnits?: AssignedUnit[];
  assignedUnitsCount?: number;
  callReceivedAt: string; dispatchedAt: string | null; onSceneAt: string | null;
  transportStartAt: string | null; atHospitalAt: string | null; clearedAt: string | null;
  cancelledAt?: string | null; cancellationReason?: string | null;
  disposition?: string | null; dispositionNotes?: string | null; refusalSignedBy?: string | null;
  destinationPlaceId?: string | null;
  etaMinutes?: number | null; etaDistanceKm?: number | null; etaProvider?: string | null;
  slaDeadline?: string | null; slaBreachedAt?: string | null;
  responseTimeMin: number | null; sceneTimeMin: number | null; transportTimeMin: number | null;
  notes: string | null;
}
interface HospitalPlace {
  id: string;
  name: string;
  code?: string | null;
  centerLat?: number | null;
  centerLng?: number | null;
  address?: string | null;
}
const DISPOSITION_OPTIONS = [
  { value: 'TRANSPORTED',          label: '🏥 Transported to Hospital' },
  { value: 'TREATED_AND_RELEASED', label: '🩹 Treated & Released on Scene' },
  { value: 'AMA_REFUSAL',          label: '✍️ AMA Refusal (Signature Required)' },
  { value: 'GOA_NO_PATIENT',       label: '👻 GOA — Gone on Arrival / No Patient' },
  { value: 'STOOD_DOWN',           label: '🛑 Stood Down En Route' },
  { value: 'TRANSFERRED_CARE',     label: '🔁 Transferred Care to Another Agency' },
  { value: 'DEAD_ON_SCENE',        label: '⚫ Dead on Scene (DOS)' },
  { value: 'CANCELLED',            label: '⛔ Cancelled by Caller / Dispatch' },
] as const;
interface AmbStats {
  callReceived: number; dispatched: number; onScene: number;
  transporting: number; atHospital: number; cleared: number; cancelled?: number; avgResponseMin: number;
}
interface Vehicle { id: string; plate_number?: string; licensePlate?: string; model?: string; status: string }
interface Driver  { id: string; first_name?: string; last_name?: string; name?: string }

// ── Config ────────────────────────────────────────────────────────────────────
const STAGE_CFG: Record<CallStatus, { label: string; icon: string; color: string; bg: string; border: string; next: string }> = {
  CALL_RECEIVED: { label: 'Call Received', icon: '📞', color: 'text-sky-300',     bg: 'bg-sky-500/10',     border: 'border-sky-500/30',     next: 'Dispatch'     },
  DISPATCHED:    { label: 'Dispatched',    icon: '🚑', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'On Scene'     },
  ON_SCENE:      { label: 'On Scene',      icon: '🏥', color: 'text-orange-300',  bg: 'bg-orange-500/10',  border: 'border-orange-500/30',  next: 'Transporting' },
  TRANSPORTING:  { label: 'Transporting',  icon: '🏎️', color: 'text-purple-300',  bg: 'bg-purple-500/10',  border: 'border-purple-500/30',  next: 'At Hospital'  },
  AT_HOSPITAL:   { label: 'At Hospital',   icon: '🏨', color: 'text-blue-300',    bg: 'bg-blue-500/10',    border: 'border-blue-500/30',    next: 'Clear'        },
  CLEARED:       { label: 'Cleared',       icon: '✅', color: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/30', next: ''             },
  CANCELLED:     { label: 'Cancelled',     icon: '⛔', color: 'text-[var(--text-muted)]', bg: 'bg-slate-500/10', border: 'border-slate-500/30', next: ''       },
};

const PRIORITY_CFG: Record<Priority, { label: string; color: string; bg: string; border: string }> = {
  CRITICAL: { label: 'CRITICAL', color: 'text-red-300',    bg: 'bg-red-500/20',    border: 'border-red-500/40'    },
  HIGH:     { label: 'HIGH',     color: 'text-orange-300', bg: 'bg-orange-500/20', border: 'border-orange-500/40' },
  MEDIUM:   { label: 'MEDIUM',   color: 'text-amber-300',  bg: 'bg-amber-500/20',  border: 'border-amber-500/40'  },
  LOW:      { label: 'LOW',      color: 'text-[var(--text-muted)]',  bg: 'bg-slate-500/20',  border: 'border-slate-500/30'  },
};

function driverLabel(d: Driver): string {
  return d.name || [d.first_name, d.last_name].filter(Boolean).join(' ') || d.id.slice(0, 8);
}

// ── Timer ─────────────────────────────────────────────────────────────────────
function ElapsedTimer({ from }: { from: string }) {
  const [elapsed, setElapsed] = useState('');
  useEffect(() => {
    function update() {
      const ms = Date.now() - new Date(from).getTime();
      const m = Math.floor(ms / 60000);
      const s = Math.floor((ms % 60000) / 1000);
      setElapsed(m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m ${s}s`);
    }
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [from]);
  return <span>{elapsed}</span>;
}

// ── New Call Modal (P1: hospital spatial.places picker, GPS, auto-dispatch) ──
function NewCallModal({ vehicles, drivers, hospitals, onClose, onCreated }: {
  vehicles: Vehicle[]; drivers: Driver[]; hospitals: HospitalPlace[];
  onClose: () => void; onCreated: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [err,    setErr]    = useState('');
  const [form,   setForm]   = useState({
    priority: 'HIGH' as Priority,
    requiredLevel: 'ALS' as AmbLevel,
    callerName: '', callerPhone: '',
    patientName: '', patientAge: '', patientGender: 'MALE',
    chiefComplaint: '', pickupLocation: '', destination: '', destinationPlaceId: '',
    pickupLat: '', pickupLng: '', dropoffLat: '', dropoffLng: '',
    vehicleId: '', driverId: '', paramedicName: '', notes: '',
    autoDispatch: true,
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  function captureGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((f) => ({
          ...f,
          pickupLat: pos.coords.latitude.toFixed(6),
          pickupLng: pos.coords.longitude.toFixed(6),
        }));
      },
      () => setErr('Unable to read GPS coordinates'),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function save() {
    if (!form.pickupLocation.trim()) { setErr('Pickup location is required'); return; }
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/ambulance/calls', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          patientAge: form.patientAge ? Number(form.patientAge) : null,
          pickupLat: form.pickupLat ? Number(form.pickupLat) : null,
          pickupLng: form.pickupLng ? Number(form.pickupLng) : null,
          dropoffLat: form.dropoffLat ? Number(form.dropoffLat) : null,
          dropoffLng: form.dropoffLng ? Number(form.dropoffLng) : null,
          destinationPlaceId: form.destinationPlaceId || null,
          vehicleId: form.vehicleId || null,
          driverId: form.driverId || null,
        }),
      });
      if (!res.ok) { const d = await res.json(); setErr(d.error ?? 'Failed'); return; }
      onCreated();
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  const avail = vehicles.filter((v) => v.status === 'AVAILABLE');

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between sticky top-0 bg-[var(--bg-surface)] z-10">
          <div className="flex items-center gap-3">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <h2 className="text-[var(--text-main)] font-semibold">New Emergency Call</h2>
          </div>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>

        <div className="px-6 py-5 space-y-5">
          {/* Priority & Required Clinical Tier */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="text-xs text-[var(--text-muted)] mb-2 block">Priority</label>
              <div className="flex gap-1.5">
                {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as Priority[]).map((p) => {
                  const c = PRIORITY_CFG[p];
                  return (
                    <button key={p} type="button" onClick={() => setForm((f) => ({ ...f, priority: p }))}
                      className={`flex-1 text-xs font-bold py-2 rounded-lg border transition-all ${
                        form.priority === p ? `${c.bg} ${c.color} ${c.border}` : 'bg-[var(--bg-surface)] text-[var(--text-faint)] border-[var(--border-subtle)]'
                      }`}>
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="text-xs text-[var(--text-muted)] mb-2 block">Clinical Tier</label>
              <select value={form.requiredLevel} onChange={set('requiredLevel')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-main)] focus:outline-none">
                <option value="BLS">BLS (Basic)</option>
                <option value="ALS">ALS (Advanced)</option>
                <option value="ICU">ICU (Critical Care)</option>
              </select>
            </div>
          </div>

          {/* Caller */}
          <div>
            <p className="text-xs text-red-400 font-semibold uppercase tracking-wider mb-2">Caller Details</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Caller Name</label>
                <input value={form.callerName} onChange={set('callerName')} placeholder="Name"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Caller Phone</label>
                <input value={form.callerPhone} onChange={set('callerPhone')} placeholder="+971 50 000 0000"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
              </div>
            </div>
          </div>

          {/* Scene & Receiving Hospital */}
          <div>
            <p className="text-xs text-red-400 font-semibold uppercase tracking-wider mb-2">Scene &amp; Receiving Facility</p>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Pickup Location *</label>
                <input value={form.pickupLocation} onChange={set('pickupLocation')} placeholder="Street / building / landmark"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
              </div>
              <div className="grid grid-cols-3 gap-2 items-end">
                <div className="space-y-1">
                  <label className="text-xs text-[var(--text-muted)]">Pickup Lat</label>
                  <input value={form.pickupLat} onChange={set('pickupLat')} placeholder="25.2048"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)] focus:outline-none" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--text-muted)]">Pickup Lng</label>
                  <input value={form.pickupLng} onChange={set('pickupLng')} placeholder="55.2708"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)] focus:outline-none" />
                </div>
                <button type="button" onClick={captureGps}
                  className="text-xs font-medium bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-main)] px-3 py-2 rounded-lg">
                  📍 Use GPS
                </button>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-[var(--text-muted)]">Receiving Hospital / Destination</label>
                {hospitals.length > 0 && (
                  <select
                    value={form.destinationPlaceId}
                    onChange={(e) => {
                      const place = hospitals.find((h) => h.id === e.target.value);
                      setForm((f) => ({
                        ...f,
                        destinationPlaceId: e.target.value,
                        destination: place ? place.name : f.destination,
                        dropoffLat: place?.centerLat != null ? String(place.centerLat) : f.dropoffLat,
                        dropoffLng: place?.centerLng != null ? String(place.centerLng) : f.dropoffLng,
                      }));
                    }}
                    className="w-full bg-[var(--bg-surface)] border border-emerald-500/30 rounded-lg px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none"
                  >
                    <option value="">🏥 Pick from Registered Hospitals ({hospitals.length})…</option>
                    {hospitals.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}{h.code ? ` (${h.code})` : ''}</option>
                    ))}
                  </select>
                )}
                <input value={form.destination} onChange={set('destination')} placeholder="Or enter custom hospital / receiving ER"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Chief Complaint / Clinical Summary</label>
                <input value={form.chiefComplaint} onChange={set('chiefComplaint')} placeholder="e.g. Chest pain, RTA, breathing distress…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
              </div>
            </div>
          </div>

          {/* Patient */}
          <div>
            <p className="text-xs text-red-400 font-semibold uppercase tracking-wider mb-2">Patient</p>
            <div className="grid grid-cols-4 gap-3">
              <div className="col-span-2 space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Name</label>
                <input value={form.patientName} onChange={set('patientName')} placeholder="Patient name"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Age</label>
                <input type="number" value={form.patientAge} onChange={set('patientAge')} placeholder="—" min="0" max="120"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Gender</label>
                <select value={form.patientGender} onChange={set('patientGender')}
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                  <option value="MALE">Male</option>
                  <option value="FEMALE">Female</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
            </div>
          </div>

          {/* Ambulance Assignment */}
          <div>
            <p className="text-xs text-red-400 font-semibold uppercase tracking-wider mb-2">Assign Ambulance</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Ambulance ({avail.length} available)</label>
                <select value={form.vehicleId} onChange={set('vehicleId')}
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                  <option value="">— Auto-Dispatch / Assign later —</option>
                  {avail.map((v) => <option key={v.id} value={v.id}>{v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8)} · {v.model ?? ''}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Driver</label>
                <select value={form.driverId} onChange={set('driverId')}
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                  <option value="">— Assign later —</option>
                  {drivers.map((d) => <option key={d.id} value={d.id}>{driverLabel(d)}</option>)}
                </select>
              </div>
              <div className="col-span-2 space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Paramedic / Crew</label>
                <input value={form.paramedicName} onChange={set('paramedicName')} placeholder="Lead paramedic name"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
              </div>
              <div className="col-span-2 space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Clinical / Dispatch Notes</label>
                <textarea value={form.notes} onChange={set('notes')} rows={2} placeholder="Access code, gate instructions, initial vitals…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none resize-none" />
              </div>
            </div>
            {!form.vehicleId && (
              <label className="flex items-center gap-2 mt-3 text-xs text-emerald-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.autoDispatch}
                  onChange={(e) => setForm((f) => ({ ...f, autoDispatch: e.target.checked }))}
                  className="accent-emerald-500 w-4 h-4"
                />
                Automatically trigger CAD Auto-Dispatch Engine (nearest certified {form.requiredLevel} unit + preemption)
              </label>
            )}
          </div>

          {err && <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
        </div>

        <div className="px-6 pb-5 flex justify-end gap-3">
          <button onClick={onClose} className="text-sm text-[var(--text-muted)] hover:text-[var(--text-main)] px-4 py-2 rounded-lg border border-[var(--border-subtle)] transition-colors">Cancel</button>
          <button onClick={save} disabled={saving}
            className="text-sm font-bold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-5 py-2 rounded-lg transition-colors">
            {saving ? 'Logging…' : '🚑 Log & Sync Call'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Call Card ─────────────────────────────────────────────────────────────────
function CallCard({ call, onAdvance, onSelect }: { call: AmbCall; onAdvance: (id: string) => void; onSelect: (c: AmbCall) => void }) {
  const stage = STAGE_CFG[call.status] ?? STAGE_CFG.CALL_RECEIVED;
  const prio  = PRIORITY_CFG[call.priority] ?? PRIORITY_CFG.MEDIUM;
  const isCritical = call.priority === 'CRITICAL' || call.priority === 'HIGH';
  const isClosed = call.status === 'CLEARED' || call.status === 'CANCELLED';

  return (
    <div onClick={() => onSelect(call)}
      className={`rounded-2xl border p-4 cursor-pointer transition-all hover:scale-[1.01] ${stage.bg} ${stage.border} ${
        isCritical && !isClosed ? 'ring-1 ring-red-500/20' : ''
      }`}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <p className="text-[var(--text-main)] font-bold text-sm">{call.callNo}</p>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            {stage.icon} {stage.label} {call.requiredLevel ? `· ${call.requiredLevel}` : ''}
          </p>
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border flex-shrink-0 ${prio.bg} ${prio.color} ${prio.border}`}>
          {prio.label}
        </span>
      </div>

      <div className="space-y-1.5 text-xs mb-3">
        <div className="flex items-start gap-2">
          <span className="text-[var(--text-faint)] flex-shrink-0">📍</span>
          <span className="text-[var(--text-main)] line-clamp-2">{call.pickupLocation}</span>
        </div>
        {call.chiefComplaint && (
          <div className="flex items-start gap-2">
            <span className="text-[var(--text-faint)] flex-shrink-0">🩺</span>
            <span className="text-[var(--text-muted)] line-clamp-1">{call.chiefComplaint}</span>
          </div>
        )}
        {(call.patientName || call.patientAge) && (
          <div className="flex items-center gap-2">
            <span className="text-[var(--text-faint)]">👤</span>
            <span className="text-[var(--text-muted)]">{call.patientName ?? 'Unknown'}{call.patientAge ? `, ${call.patientAge}y` : ''}</span>
          </div>
        )}
        {call.vehiclePlate && (
          <div className="flex items-center gap-2">
            <span className="text-[var(--text-faint)]">🚑</span>
            <span className="text-[var(--text-muted)]">
              {call.vehiclePlate} {call.driverName ? `· ${call.driverName}` : ''}
              {(call.assignedUnitsCount ?? 0) > 1 && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 text-[10px] font-bold">
                  +{call.assignedUnitsCount! - 1} unit{call.assignedUnitsCount! - 1 > 1 ? 's' : ''}
                </span>
              )}
            </span>
          </div>
        )}
        {call.etaMinutes != null && !isClosed && (
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-300 font-semibold">
            <span>🛣️ Road ETA ~{call.etaMinutes}m</span>
            {call.etaDistanceKm != null && <span className="text-[var(--text-faint)]">({call.etaDistanceKm} km)</span>}
          </div>
        )}
        {call.disposition && (
          <div className="text-[10px] font-semibold px-2 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/25 w-fit">
            {call.disposition.replace(/_/g, ' ')}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between">
        <span className={`text-xs font-mono ${isCritical && !isClosed ? 'text-red-400' : 'text-[var(--text-faint)]'}`}>
          ⏱ <ElapsedTimer from={call.callReceivedAt} />
        </span>
        {!isClosed && stage.next && (
          <button onClick={(e) => { e.stopPropagation(); onAdvance(call.id); }}
            className="text-xs font-semibold bg-[var(--bg-surface-hover)] text-[var(--text-main)] px-3 py-1.5 rounded-lg transition-colors border border-[var(--border-subtle)]">
            → {stage.next}
          </button>
        )}
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function AmbulancePage() {
  const [calls,    setCalls]    = useState<AmbCall[]>([]);
  const [stats,    setStats]    = useState<AmbStats>({ callReceived: 0, dispatched: 0, onScene: 0, transporting: 0, atHospital: 0, cleared: 0, cancelled: 0, avgResponseMin: 0 });
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [drivers,  setDrivers]  = useState<Driver[]>([]);
  const [hospitals, setHospitals] = useState<HospitalPlace[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [advancing, setAdvancing] = useState<string | null>(null);
  const [showNew,  setShowNew]  = useState(false);
  const [selected, setSelected] = useState<AmbCall | null>(null);
  const [filter,   setFilter]   = useState<CallStatus | 'ALL'>('ALL');
  const [lastLiveAt, setLastLiveAt] = useState<string | null>(null);

  // Drawer action state (Assign / Atomic Swap / Add Backup Unit / Non-Linear Disposition / Edit / Cancel)
  const [drawerMode, setDrawerMode] = useState<'none' | 'assign' | 'swap' | 'add_unit' | 'disposition' | 'edit' | 'cancel'>('none');
  const [assignForm, setAssignForm] = useState({ vehicleId: '', driverId: '', paramedicName: '' });
  const [swapForm, setSwapForm] = useState({ newVehicleId: '', newDriverId: '', paramedicName: '', reason: '' });
  const [addUnitForm, setAddUnitForm] = useState({ vehicleId: '', driverId: '', paramedicName: '', unitRole: 'BACKUP' });
  const [dispForm, setDispForm] = useState({ disposition: 'TREATED_AND_RELEASED', dispositionNotes: '', refusalSignedBy: '' });
  const [drawerUnits, setDrawerUnits] = useState<AssignedUnit[]>([]);
  const [editForm, setEditForm]     = useState({ destination: '', destinationPlaceId: '', patientName: '', patientAge: '', patientGender: 'MALE', chiefComplaint: '', notes: '' });
  const [cancelReason, setCancelReason] = useState('');
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerMsg, setDrawerMsg]   = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ambulance/calls', { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setCalls(d.calls ?? []);
        setStats(d.stats ?? stats);
      }
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Live SSE push subscription (replaces aggressive 20s polling)
  useRealtimeChannel(['ambulance:cad', 'emergency:sla'], () => {
    setLastLiveAt(new Date().toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    void load();
  });

  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    Promise.all([
      fetch('/api/vehicles?usage=AMBULANCE&limit=50').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/drivers?limit=100').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/places?type=HOSPITAL&active=true').then((r) => (r.ok ? r.json() : null)),
    ]).then(([vd, dd, hd]) => {
      if (vd) setVehicles(Array.isArray(vd) ? vd : vd.data ?? vd.vehicles ?? []);
      if (dd) setDrivers(Array.isArray(dd) ? dd : dd.data ?? dd.drivers ?? []);
      if (Array.isArray(hd)) setHospitals(hd);
    }).catch(() => {});
  }, []);

  async function loadDrawerUnits(callId: string) {
    try {
      const res = await fetch(`/api/ambulance/calls/${callId}/units`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setDrawerUnits(d.units ?? []);
      }
    } catch { /* silent */ }
  }

  function openDrawer(c: AmbCall) {
    setSelected(c);
    setDrawerMode('none');
    setDrawerMsg(null);
    setDrawerUnits(c.assignedUnits ?? []);
    void loadDrawerUnits(c.id);
    setAssignForm({
      vehicleId: c.vehicleId ?? '',
      driverId: c.driverId ?? '',
      paramedicName: c.paramedicName ?? '',
    });
    setAddUnitForm({ vehicleId: '', driverId: '', paramedicName: '', unitRole: 'BACKUP' });
    setSwapForm({ newVehicleId: '', newDriverId: '', paramedicName: c.paramedicName ?? '', reason: '' });
    setDispForm({ disposition: 'TREATED_AND_RELEASED', dispositionNotes: '', refusalSignedBy: '' });
    setEditForm({
      destination: c.destination ?? '',
      destinationPlaceId: c.destinationPlaceId ?? '',
      patientName: c.patientName ?? '',
      patientAge: c.patientAge != null ? String(c.patientAge) : '',
      patientGender: c.patientGender ?? 'MALE',
      chiefComplaint: c.chiefComplaint ?? '',
      notes: c.notes ?? '',
    });
    setCancelReason('');
  }

  async function saveDisposition() {
    if (!selected) return;
    if (dispForm.disposition === 'AMA_REFUSAL' && !dispForm.refusalSignedBy.trim()) {
      setDrawerMsg('⚠️ Patient or witness signature name is required for AMA Refusal');
      return;
    }
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disposition', ...dispForm }),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to record disposition'}`); return; }
      setDrawerMode('none');
      setSelected(null);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function saveUnitSwap() {
    if (!selected || !swapForm.newVehicleId) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'swap_unit',
          oldVehicleId: selected.vehicleId,
          newVehicleId: swapForm.newVehicleId,
          newDriverId: swapForm.newDriverId || null,
          paramedicName: swapForm.paramedicName || null,
          reason: swapForm.reason || 'Operational Unit Swap',
        }),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to swap unit'}`); return; }
      setDrawerMode('none');
      setSelected(null);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function addExtraUnit() {
    if (!selected || !addUnitForm.vehicleId) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}/units`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(addUnitForm),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to assign unit'}`); return; }
      setDrawerMode('none');
      setAddUnitForm({ vehicleId: '', driverId: '', paramedicName: '', unitRole: 'BACKUP' });
      await loadDrawerUnits(selected.id);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function standDownUnit(assignmentId: string) {
    if (!selected) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}/units?assignmentId=${encodeURIComponent(assignmentId)}`, {
        method: 'DELETE',
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to stand down unit'}`); return; }
      await loadDrawerUnits(selected.id);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function advance(id: string) {
    setAdvancing(id);
    try {
      const res = await fetch(`/api/ambulance/calls/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'advance' }),
      });
      if (res.ok) {
        const d = await res.json();
        setCalls((cs) => cs.map((c) => (c.id === id ? { ...c, status: d.newStatus } : c)));
      }
    } catch { /* silent */ }
    finally { setAdvancing(null); load(); }
  }

  async function saveAssignment() {
    if (!selected) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', ...assignForm }),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to assign unit'}`); return; }
      setDrawerMode('none');
      setSelected(null);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function saveEdit() {
    if (!selected) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          ...editForm,
          patientAge: editForm.patientAge ? Number(editForm.patientAge) : null,
        }),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to update call'}`); return; }
      setDrawerMode('none');
      setSelected(null);
      load();
    } finally { setDrawerBusy(false); }
  }

  async function saveCancel() {
    if (!selected) return;
    setDrawerBusy(true); setDrawerMsg(null);
    try {
      const res = await fetch(`/api/ambulance/calls/${selected.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason: cancelReason || 'Stood down by dispatch' }),
      });
      const d = await res.json();
      if (!res.ok) { setDrawerMsg(`⚠️ ${d.error ?? 'Failed to cancel call'}`); return; }
      setDrawerMode('none');
      setSelected(null);
      load();
    } finally { setDrawerBusy(false); }
  }

  const active  = calls.filter((c) => c.status !== 'CLEARED' && c.status !== 'CANCELLED');
  const avail   = vehicles.filter((v) => v.status === 'AVAILABLE').length;
  const filtered = filter === 'ALL' ? calls : calls.filter((c) => c.status === filter);
  const byStage = Object.keys(STAGE_CFG) as CallStatus[];
  const kanbanStages: CallStatus[] = ['CALL_RECEIVED', 'DISPATCHED', 'ON_SCENE', 'TRANSPORTING', 'AT_HOSPITAL'];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold text-[var(--text-main)]">Ambulance Clinical Call Log</h1>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
              <Radio className="w-3 h-3 animate-pulse" /> Live SSE{lastLiveAt ? ` · ${lastLiveAt}` : ''}
            </span>
          </div>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            Synced with CAD Auto-Dispatch · Multi-Unit · Non-Linear Dispositions (GOA, AMA, Treat &amp; Release, Swap)
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link href="/ambulance/dispatch"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-colors">
            <Siren className="w-3.5 h-3.5 text-rose-400" /> Auto-Dispatch Board
          </Link>
          <div className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border ${
            avail > 0 ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' : 'text-red-400 bg-red-500/10 border-red-500/20'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full animate-pulse ${avail > 0 ? 'bg-emerald-400' : 'bg-red-400'}`} />
            {avail} ambulance{avail !== 1 ? 's' : ''} available
          </div>
          <button onClick={() => setShowNew(true)}
            className="text-sm font-bold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl transition-colors flex items-center gap-2">
            🚨 New Call
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <StatGrid cols={4}>
        <KpiCard label="Calls" value={stats.callReceived} icon={Phone} accent="cyan" />
        <KpiCard label="Dispatched" value={stats.dispatched} icon={Ambulance} accent="amber" />
        <KpiCard label="On Scene" value={stats.onScene} icon={MapPin} accent="amber" />
        <KpiCard label="Transport" value={stats.transporting} icon={Navigation} accent="violet" />
        <KpiCard label="Hospital" value={stats.atHospital} icon={Building2} accent="blue" />
        <KpiCard label="Cleared" value={stats.cleared} icon={CheckCircle2} accent="emerald" />
        <KpiCard
          label="Avg Resp"
          value={`${stats.avgResponseMin}m`}
          icon={Clock}
          accent={stats.avgResponseMin <= 8 ? 'emerald' : stats.avgResponseMin <= 15 ? 'amber' : 'rose'}
        />
      </StatGrid>

      {/* Kanban board — active calls */}
      {active.length > 0 && (
        <div>
          <p className="text-xs text-[var(--text-faint)] uppercase tracking-wider font-medium mb-3">Active Calls ({active.length})</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {kanbanStages.map((stage) => {
              const stageCalls = calls.filter((c) => c.status === stage);
              const cfg = STAGE_CFG[stage];
              return (
                <div key={stage} className="space-y-3">
                  <div className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border ${cfg.bg} ${cfg.color} ${cfg.border}`}>
                    <span>{cfg.icon}</span>
                    <span>{cfg.label}</span>
                    <span className="ml-auto opacity-60">{stageCalls.length}</span>
                  </div>
                  {stageCalls.length === 0
                    ? <div className="border border-dashed border-[var(--border-subtle)] rounded-xl p-4 text-center text-xs text-[var(--text-faint)]">No calls</div>
                    : stageCalls.map((c) => (
                        <CallCard key={c.id} call={c} onAdvance={(id) => { setAdvancing(id); advance(id); }} onSelect={openDrawer} />
                      ))
                  }
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* All calls table */}
      <div>
        <div className="flex items-center gap-3 mb-3 flex-wrap">
          <p className="text-xs text-[var(--text-faint)] uppercase tracking-wider font-medium">Call Log</p>
          <div className="flex gap-1 flex-wrap">
            {(['ALL', ...byStage] as const).map((s) => (
              <button key={s} onClick={() => setFilter(s)}
                className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${
                  filter === s
                    ? s === 'ALL'
                      ? 'bg-[var(--bg-surface-hover)] text-[var(--text-main)] border-[var(--border-strong)]'
                      : `${STAGE_CFG[s as CallStatus].bg} ${STAGE_CFG[s as CallStatus].color} ${STAGE_CFG[s as CallStatus].border}`
                    : 'bg-[var(--bg-surface)]/60 text-[var(--text-faint)] border-[var(--border-subtle)] hover:text-[var(--text-muted)]'
                }`}>
                {s === 'ALL' ? 'All' : `${STAGE_CFG[s as CallStatus].icon} ${STAGE_CFG[s as CallStatus].label}`}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-hidden">
          {loading ? (
            <div className="animate-pulse p-4 space-y-3">
              {[...Array(5)].map((_, i) => <div key={i} className="h-12 bg-[var(--bg-surface)] rounded-xl" />)}
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <div className="text-5xl mb-3">🚑</div>
              <p className="text-[var(--text-muted)] text-sm">No calls logged yet</p>
              <button onClick={() => setShowNew(true)}
                className="mt-4 text-sm font-bold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl transition-colors">
                🚨 Log First Call
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-xs text-[var(--text-faint)] uppercase tracking-wider">
                    <th className="text-left px-5 py-3">Call No.</th>
                    <th className="text-left px-3 py-3">Priority / Tier</th>
                    <th className="text-left px-3 py-3">Location</th>
                    <th className="text-left px-3 py-3">Hospital</th>
                    <th className="text-left px-3 py-3">Ambulance</th>
                    <th className="text-left px-3 py-3">Status</th>
                    <th className="text-left px-3 py-3">Resp / Scene / Trans</th>
                    <th className="text-left px-3 py-3">Elapsed</th>
                    <th className="px-3 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filtered.map((c) => {
                    const stg = STAGE_CFG[c.status] ?? STAGE_CFG.CALL_RECEIVED;
                    const pri = PRIORITY_CFG[c.priority] ?? PRIORITY_CFG.MEDIUM;
                    const closed = c.status === 'CLEARED' || c.status === 'CANCELLED';
                    return (
                      <tr key={c.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer" onClick={() => openDrawer(c)}>
                        <td className="px-5 py-3 font-mono text-xs text-[var(--text-main)]">{c.callNo}</td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${pri.bg} ${pri.color} ${pri.border}`}>{pri.label}</span>
                            {c.requiredLevel && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-muted)]">{c.requiredLevel}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-[var(--text-muted)] max-w-[180px] truncate">{c.pickupLocation}</td>
                        <td className="px-3 py-3 text-[var(--text-muted)] max-w-[150px] truncate">{c.destination ?? '—'}</td>
                        <td className="px-3 py-3 text-xs">
                          {c.vehiclePlate
                            ? (
                              <span className="text-amber-300">
                                {c.vehiclePlate}
                                {(c.assignedUnitsCount ?? 0) > 1 && (
                                  <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-bold">
                                    +{c.assignedUnitsCount! - 1}
                                  </span>
                                )}
                              </span>
                            )
                            : <span className="text-[var(--text-faint)]">Unassigned</span>}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${stg.bg} ${stg.color} ${stg.border}`}>
                            {stg.icon} {stg.label}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-xs font-mono text-[var(--text-muted)]">
                          {c.responseTimeMin != null ? `${c.responseTimeMin}m` : '—'} / {c.sceneTimeMin != null ? `${c.sceneTimeMin}m` : '—'} / {c.transportTimeMin != null ? `${c.transportTimeMin}m` : '—'}
                        </td>
                        <td className="px-3 py-3 text-xs font-mono text-[var(--text-muted)]">
                          {!closed ? <ElapsedTimer from={c.callReceivedAt} /> : '—'}
                        </td>
                        <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                          {!closed && stg.next && (
                            <button disabled={advancing === c.id} onClick={() => advance(c.id)}
                              className="text-xs font-semibold bg-[var(--bg-surface-hover)] text-[var(--text-main)] px-2.5 py-1 rounded-lg transition-colors border border-[var(--border-subtle)] disabled:opacity-40">
                              {advancing === c.id ? '…' : `→ ${stg.next}`}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Detail drawer (P0: Assign/Reassign + Edit Clinical/Hospital + Cancel/Stand-Down) */}
      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end" onClick={() => setSelected(null)}>
          <div className="w-full max-w-md h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] overflow-y-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between sticky top-0 bg-[var(--bg-surface)] z-10">
              <div>
                <p className="text-[var(--text-main)] font-bold">{selected.callNo}</p>
                <div className="flex items-center gap-1.5 mt-1">
                  <span className={`text-xs px-2 py-0.5 rounded-full border ${(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).bg} ${(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).color} ${(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).border}`}>
                    {(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).icon} {(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).label}
                  </span>
                  {selected.dispatchStatus && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                      CAD: {selected.dispatchStatus}
                    </span>
                  )}
                </div>
              </div>
              <button onClick={() => setSelected(null)} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
            </div>

            <div className="px-5 py-4 space-y-4 text-sm">
              {drawerMsg && (
                <div className="text-xs px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300">
                  {drawerMsg}
                </div>
              )}

              {/* Quick Drawer Actions */}
              {selected.status !== 'CLEARED' && selected.status !== 'CANCELLED' && (
                <div className="flex flex-wrap gap-2">
                  {!selected.vehicleId ? (
                    <button onClick={() => setDrawerMode(drawerMode === 'assign' ? 'none' : 'assign')}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300">
                      🚑 Assign Unit
                    </button>
                  ) : (
                    <button onClick={() => setDrawerMode(drawerMode === 'swap' ? 'none' : 'swap')}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300">
                      🔄 Swap Unit
                    </button>
                  )}
                  <button onClick={() => setDrawerMode(drawerMode === 'add_unit' ? 'none' : 'add_unit')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                    + Backup / ALS Unit
                  </button>
                  <button onClick={() => setDrawerMode(drawerMode === 'disposition' ? 'none' : 'disposition')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-violet-500/15 border border-violet-500/30 text-violet-300">
                    📋 Close / Disposition
                  </button>
                  <button onClick={() => setDrawerMode(drawerMode === 'edit' ? 'none' : 'edit')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300">
                    ✏️ Edit
                  </button>
                  <button onClick={() => setDrawerMode(drawerMode === 'cancel' ? 'none' : 'cancel')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-500/15 border border-slate-500/30 text-[var(--text-muted)]">
                    ⛔ Stand Down
                  </button>
                </div>
              )}

              {/* Non-Linear Clinical / Operational Disposition Form */}
              {drawerMode === 'disposition' && (
                <div className="rounded-xl bg-violet-500/10 border border-violet-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-violet-300">Record Non-Linear Disposition &amp; Release Units</p>
                  <select value={dispForm.disposition} onChange={(e) => setDispForm((f) => ({ ...f, disposition: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    {DISPOSITION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  {dispForm.disposition === 'AMA_REFUSAL' && (
                    <input value={dispForm.refusalSignedBy} onChange={(e) => setDispForm((f) => ({ ...f, refusalSignedBy: e.target.value }))}
                      placeholder="Patient / Witness Signature Name (required for AMA) *"
                      className="w-full bg-[var(--bg-surface)] border border-red-500/40 rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  )}
                  <textarea value={dispForm.dispositionNotes} onChange={(e) => setDispForm((f) => ({ ...f, dispositionNotes: e.target.value }))}
                    rows={2} placeholder="Clinical handover / refusal / GOA notes…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                    <button disabled={drawerBusy} onClick={() => void saveDisposition()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-violet-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Closing…' : 'Confirm Disposition & Free Units'}
                    </button>
                  </div>
                </div>
              )}

              {/* Atomic Unit Swap Form */}
              {drawerMode === 'swap' && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-amber-300">🔄 Atomic Ambulance Unit Swap</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Current Primary: <strong>{selected.vehiclePlate ?? selected.vehicleId?.slice(0, 8)}</strong> (will be stood down &amp; returned to AVAILABLE).
                  </p>
                  <select value={swapForm.newVehicleId} onChange={(e) => setSwapForm((f) => ({ ...f, newVehicleId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Select replacement ambulance —</option>
                    {vehicles.filter((v) => v.status === 'AVAILABLE' && v.id !== selected.vehicleId).map((v) => (
                      <option key={v.id} value={v.id}>{v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8)} · {v.model ?? ''}</option>
                    ))}
                  </select>
                  <select value={swapForm.newDriverId} onChange={(e) => setSwapForm((f) => ({ ...f, newDriverId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Replacement driver (optional) —</option>
                    {drivers.map((d) => <option key={d.id} value={d.id}>{driverLabel(d)}</option>)}
                  </select>
                  <input value={swapForm.reason} onChange={(e) => setSwapForm((f) => ({ ...f, reason: e.target.value }))}
                    placeholder="Reason (e.g. Mechanical fault, closer ALS unit available)"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                    <button disabled={drawerBusy || !swapForm.newVehicleId} onClick={() => void saveUnitSwap()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-amber-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Swapping…' : 'Execute Unit Swap'}
                    </button>
                  </div>
                </div>
              )}

              {/* Add Additional Unit Form (1-to-many multi-unit dispatch) */}
              {drawerMode === 'add_unit' && (
                <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-cyan-300">Dispatch Additional Unit to This Call</p>
                  <select value={addUnitForm.unitRole} onChange={(e) => setAddUnitForm((f) => ({ ...f, unitRole: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="BACKUP">BACKUP Ambulance</option>
                    <option value="ALS_INTERCEPT">ALS_INTERCEPT (Paramedic Intercept)</option>
                    <option value="RAPID_RESPONSE">RAPID_RESPONSE SUV</option>
                    <option value="SUPERVISOR">SUPERVISOR / Command Unit</option>
                    <option value="PRIMARY">PRIMARY</option>
                  </select>
                  <select value={addUnitForm.vehicleId} onChange={(e) => setAddUnitForm((f) => ({ ...f, vehicleId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Select available unit —</option>
                    {vehicles.filter((v) => v.status === 'AVAILABLE').map((v) => (
                      <option key={v.id} value={v.id}>{v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8)} · {v.model ?? ''}</option>
                    ))}
                  </select>
                  <select value={addUnitForm.driverId} onChange={(e) => setAddUnitForm((f) => ({ ...f, driverId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Select driver (optional) —</option>
                    {drivers.map((d) => <option key={d.id} value={d.id}>{driverLabel(d)}</option>)}
                  </select>
                  <input value={addUnitForm.paramedicName} onChange={(e) => setAddUnitForm((f) => ({ ...f, paramedicName: e.target.value }))}
                    placeholder="Crew / Paramedic name"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                    <button disabled={drawerBusy || !addUnitForm.vehicleId} onClick={() => void addExtraUnit()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-cyan-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Dispatching…' : '+ Dispatch Unit'}
                    </button>
                  </div>
                </div>
              )}

              {/* Assigned Units (1-to-Many List) */}
              {drawerUnits.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs text-cyan-400 uppercase tracking-wider font-semibold">
                    Assigned Units ({drawerUnits.filter((u) => u.status !== 'RELEASED' && u.status !== 'STOOD_DOWN').length} active)
                  </p>
                  {drawerUnits.map((u) => {
                    const inactive = u.status === 'RELEASED' || u.status === 'STOOD_DOWN';
                    return (
                      <div key={u.id} className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                        inactive ? 'bg-[var(--bg-surface)]/40 border-[var(--border-subtle)] opacity-50' : 'bg-cyan-500/5 border-cyan-500/25'
                      }`}>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-[var(--text-main)]">{u.vehiclePlate ?? u.vehicleId.slice(0, 8)}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-cyan-300 font-semibold">{u.unitRole}</span>
                            <span className="text-[10px] text-[var(--text-faint)]">{u.ambulanceLevel ?? 'BLS'}</span>
                          </div>
                          <p className="text-[11px] text-[var(--text-faint)]">
                            {u.status} {u.driverName ? `· ${u.driverName}` : ''} {u.paramedicName ? `· ${u.paramedicName}` : ''}
                          </p>
                        </div>
                        {!inactive && (
                          <button disabled={drawerBusy} onClick={() => void standDownUnit(u.id)}
                            className="text-[10px] font-semibold px-2 py-1 rounded border border-red-500/30 text-red-300 hover:bg-red-500/15 disabled:opacity-40">
                            Release
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Assign Unit Form */}
              {drawerMode === 'assign' && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-amber-300">Assign / Reassign Ambulance Unit</p>
                  <select value={assignForm.vehicleId} onChange={(e) => setAssignForm((f) => ({ ...f, vehicleId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Select ambulance —</option>
                    {vehicles.filter((v) => v.status === 'AVAILABLE' || v.id === selected.vehicleId).map((v) => (
                      <option key={v.id} value={v.id}>{v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8)} · {v.model ?? ''} ({v.status})</option>
                    ))}
                  </select>
                  <select value={assignForm.driverId} onChange={(e) => setAssignForm((f) => ({ ...f, driverId: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="">— Select driver —</option>
                    {drivers.map((d) => <option key={d.id} value={d.id}>{driverLabel(d)}</option>)}
                  </select>
                  <input value={assignForm.paramedicName} onChange={(e) => setAssignForm((f) => ({ ...f, paramedicName: e.target.value }))}
                    placeholder="Lead Paramedic name"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                    <button disabled={drawerBusy || !assignForm.vehicleId} onClick={() => void saveAssignment()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-amber-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Saving…' : 'Confirm Assignment'}
                    </button>
                  </div>
                </div>
              )}

              {/* Edit Details Form */}
              {drawerMode === 'edit' && (
                <div className="rounded-xl bg-blue-500/10 border border-blue-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-blue-300">Update Clinical &amp; Destination Details</p>
                  {hospitals.length > 0 && (
                    <select
                      value={editForm.destinationPlaceId}
                      onChange={(e) => {
                        const place = hospitals.find((h) => h.id === e.target.value);
                        setEditForm((f) => ({
                          ...f,
                          destinationPlaceId: e.target.value,
                          destination: place ? place.name : f.destination,
                        }));
                      }}
                      className="w-full bg-[var(--bg-surface)] border border-emerald-500/30 rounded-lg px-3 py-2 text-xs text-[var(--text-main)]"
                    >
                      <option value="">🏥 Pick registered hospital…</option>
                      {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                    </select>
                  )}
                  <input value={editForm.destination} onChange={(e) => setEditForm((f) => ({ ...f, destination: e.target.value }))}
                    placeholder="Receiving hospital / destination"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <div className="grid grid-cols-3 gap-2">
                    <input value={editForm.patientName} onChange={(e) => setEditForm((f) => ({ ...f, patientName: e.target.value }))}
                      placeholder="Patient name"
                      className="col-span-2 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                    <input type="number" value={editForm.patientAge} onChange={(e) => setEditForm((f) => ({ ...f, patientAge: e.target.value }))}
                      placeholder="Age"
                      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2 py-2 text-xs text-[var(--text-main)]" />
                  </div>
                  <input value={editForm.chiefComplaint} onChange={(e) => setEditForm((f) => ({ ...f, chiefComplaint: e.target.value }))}
                    placeholder="Chief complaint"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <textarea value={editForm.notes} onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))} rows={2}
                    placeholder="Clinical / dispatch notes"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                    <button disabled={drawerBusy} onClick={() => void saveEdit()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-blue-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Saving…' : 'Save Updates'}
                    </button>
                  </div>
                </div>
              )}

              {/* Stand Down / Cancel Form */}
              {drawerMode === 'cancel' && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-red-300">Cancel / Stand Down Ambulance Call</p>
                  <input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Reason (e.g. Duplicate call, GOA, Refused transport)…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <div className="flex gap-2">
                    <button onClick={() => setDrawerMode('none')} className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Back</button>
                    <button disabled={drawerBusy} onClick={() => void saveCancel()}
                      className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-red-600 text-white disabled:opacity-40">
                      {drawerBusy ? 'Cancelling…' : 'Confirm Stand Down'}
                    </button>
                  </div>
                </div>
              )}

              {/* Timeline */}
              <div>
                <p className="text-xs text-red-400 uppercase tracking-wider font-semibold mb-2">Timeline</p>
                {[
                  { label: 'Call Received', ts: selected.callReceivedAt },
                  { label: 'Dispatched',    ts: selected.dispatchedAt },
                  { label: 'On Scene',      ts: selected.onSceneAt },
                  { label: 'Transporting',  ts: selected.transportStartAt },
                  { label: 'At Hospital',   ts: selected.atHospitalAt },
                  { label: 'Cleared',       ts: selected.clearedAt },
                  ...(selected.cancelledAt ? [{ label: 'Cancelled', ts: selected.cancelledAt }] : []),
                ].map((t) => (
                  <div key={t.label} className={`flex items-center gap-3 py-1.5 ${!t.ts ? 'opacity-30' : ''}`}>
                    <span className={`w-2 h-2 rounded-full ${t.ts ? 'bg-red-400' : 'bg-[var(--bg-surface-hover)]'}`} />
                    <span className="text-[var(--text-muted)] text-xs flex-1">{t.label}</span>
                    <span className="text-[var(--text-faint)] text-xs font-mono">
                      {t.ts ? new Date(t.ts).toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'}
                    </span>
                  </div>
                ))}
              </div>

              {/* Details */}
              {[
                ['Priority / Tier', `${(PRIORITY_CFG[selected.priority] ?? PRIORITY_CFG.MEDIUM).label} · ${selected.requiredLevel ?? 'BLS'}`],
                ['Location',        selected.pickupLocation],
                ['GPS',             selected.pickupLat != null && selected.pickupLng != null ? `${Number(selected.pickupLat).toFixed(5)}, ${Number(selected.pickupLng).toFixed(5)}` : null],
                ['Complaint',       selected.chiefComplaint],
                ['Patient',         `${selected.patientName ?? 'Unknown'}${selected.patientAge ? `, ${selected.patientAge}y` : ''}${selected.patientGender ? ` · ${selected.patientGender}` : ''}`],
                ['Destination',     selected.destination],
                ['Ambulance',       selected.vehiclePlate],
                ['Driver',          selected.driverName],
                ['Paramedic',       selected.paramedicName],
                ['Caller',          selected.callerName ? `${selected.callerName} · ${selected.callerPhone}` : selected.callerPhone],
                ['Road ETA',        selected.etaMinutes != null ? `~${selected.etaMinutes} min${selected.etaDistanceKm != null ? ` · ${selected.etaDistanceKm} km` : ''}${selected.etaProvider ? ` (${selected.etaProvider})` : ''}` : null],
                ['Disposition',     selected.disposition ? selected.disposition.replace(/_/g, ' ') : null],
                ['AMA Signed By',   selected.refusalSignedBy],
                ['Disp. Notes',     selected.dispositionNotes],
                ['Response Time',   selected.responseTimeMin != null ? `${selected.responseTimeMin} min` : null],
                ['Scene Time',      selected.sceneTimeMin != null ? `${selected.sceneTimeMin} min` : null],
                ['Transport Time',  selected.transportTimeMin != null ? `${selected.transportTimeMin} min` : null],
                ['Cancel Reason',   selected.cancellationReason],
                ['Notes',           selected.notes],
              ].map(([label, val]) => val ? (
                <div key={label as string} className="flex justify-between py-1 border-b border-[var(--border-subtle)]">
                  <span className="text-[var(--text-faint)] text-xs">{label}</span>
                  <span className="text-[var(--text-main)] text-xs text-right max-w-[60%]">{val}</span>
                </div>
              ) : null)}
            </div>

            {selected.status !== 'CLEARED' && selected.status !== 'CANCELLED' && (
              <div className="px-5 pb-6">
                <button onClick={() => { advance(selected.id); setSelected(null); }}
                  className="w-full font-bold bg-red-600 hover:bg-red-500 text-white py-3 rounded-xl transition-colors">
                  → Advance to {(STAGE_CFG[selected.status] ?? STAGE_CFG.CALL_RECEIVED).next}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showNew && (
        <NewCallModal
          vehicles={vehicles} drivers={drivers} hospitals={hospitals}
          onClose={() => setShowNew(false)}
          onCreated={() => { setShowNew(false); load(); }}
        />
      )}
    </div>
  );
}
