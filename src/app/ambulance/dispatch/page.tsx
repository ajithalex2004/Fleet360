'use client';
/**
 * Ambulance Management › Auto-Dispatch CAD Board
 *
 * Unified Emergency Ambulance Auto-Dispatch Board:
 *  • Synced bidirectionally with Clinical Call Log (`/ambulance/calls`)
 *  • 15-second auto-refresh + live SLA countdown (EMERGENCY ≤ 5m, P1 ≤ 8m, P2 ≤ 15m, P3 ≤ 45m)
 *  • New Emergency Dispatch modal directly on the board (creates linked call + dispatch job)
 *  • Fixed Fleet Availability cards (consumes flat `/api/dispatch/availability` + capabilities)
 *  • Dedicated "Capabilities & Readiness" tab wired to `/api/ambulance/capabilities` (BLS/ALS/ICU,
 *    on-board medical equipment, paramedic certification & expiry, READY gating)
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { Phone, Siren, CheckCircle2, Ambulance, ShieldCheck, Plus, Volume2, VolumeX, MapPin, AlertTriangle, Radio } from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';
import PlatformHomeBar from '@/components/PlatformHomeBar';
import { shortId } from '@/lib/ui/display-id';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';
import {
  unlockEmergencyAudio,
  playP1EmergencyAlarm,
  playSlaBreachChime,
  showEmergencyDesktopNotification,
} from '@/lib/ui/emergency-alarm';
import LiveCadMap, {
  type CadMapUnit,
  type CadMapCall,
  type CadMapIncident,
  type CadMapPlace,
  type CadRoutePreview,
} from '@/components/incidents/LiveCadMap';

interface AmbCall {
  id: string;
  service_type: string;
  priority: string;
  status: string;
  origin_address?: string;
  destination_address?: string;
  origin_lat?: number;
  origin_lng?: number;
  passenger_count?: number;
  scheduled_pickup?: string;
  attempt_count: number;
  assigned_units_count?: number;
  created_at: string;
  meta?: Record<string, unknown>;
}

interface AmbUnit {
  id?: string;
  driver_id?: string;
  vehicle_id?: string;
  status: string;
  zone_id?: string;
  // Flat fields returned by /api/dispatch/availability
  driver_name?: string;
  vehicle_reg?: string;
  vehicle_make?: string;
  vehicle_model?: string;
  vehicle_type?: string;
  ambulance_level?: string;
  ambulance_equipment?: string[] | string;
  paramedic_certified?: boolean;
  capability_status?: string;
  // Legacy nested shape fallback
  driver?: { name?: string; license_number?: string };
  vehicle?: { plate_number?: string; make?: string; model?: string; vehicle_type?: string };
}

interface CapabilityUnit {
  vehicleId: string;
  plateNumber: string | null;
  make: string | null;
  model: string | null;
  vehicleStatus: string | null;
  configured: boolean;
  level: 'BLS' | 'ALS' | 'ICU';
  equipment: string[];
  paramedicId: string | null;
  paramedicName: string | null;
  paramedicCertified: boolean;
  expiresAt: string | null;
  operationalStatus: 'READY' | 'BUSY' | 'MAINTENANCE' | 'OFFLINE';
  notes: string | null;
  availabilityStatus: string;
  zoneId: string | null;
}

interface DriverOption {
  id: string;
  first_name?: string;
  last_name?: string;
  name?: string;
}

interface SlaEscalationItem {
  id: string;
  entityType: string;
  entityId: string;
  entityRef: string | null;
  priority: string;
  slaTargetMin: number;
  elapsedMin: number;
  escalationTier: number;
  channelsNotified: string[];
  status: string;
  acknowledgedBy: string | null;
  createdAt: string;
}

interface CadSnapshotState {
  units: CadMapUnit[];
  calls: CadMapCall[];
  incidents: CadMapIncident[];
  places: CadMapPlace[];
  routePreview: CadRoutePreview | null;
}

const STANDARD_EQUIPMENT = [
  'defibrillator',
  'oxygen',
  'cardiac_monitor',
  'ventilator',
  'suction',
  'trauma_kit',
  'spinal_board',
  'infusion_pump',
  'incubator',
] as const;

const PRIORITY_CONFIG: Record<string, {
  label: string; color: string; bgColor: string;
  border: string; icon: string; desc: string; slaMin: number;
}> = {
  P1:        { label:'P1 — CRITICAL',  color:'text-red-300',    bgColor:'bg-red-600/20',    border:'border-red-500/40',    icon:'🚨', desc:'Life-threatening · immediate response', slaMin: 8  },
  P2:        { label:'P2 — URGENT',    color:'text-orange-300', bgColor:'bg-orange-500/15', border:'border-orange-500/30', icon:'⚡', desc:'Serious condition · rapid response',    slaMin: 15 },
  P3:        { label:'P3 — ROUTINE',   color:'text-yellow-300', bgColor:'bg-yellow-500/10', border:'border-yellow-500/20', icon:'📋', desc:'Non-emergency medical transport',       slaMin: 45 },
  EMERGENCY: { label:'EMERGENCY',      color:'text-red-200',    bgColor:'bg-red-700/25',    border:'border-red-600/50',    icon:'🆘', desc:'Multi-agency emergency response',       slaMin: 5  },
};

function SlaTimer({ createdAt, priority }: { createdAt: string; priority: string }) {
  const [elapsed, setElapsed] = useState(0);
  const slaMin = PRIORITY_CONFIG[priority]?.slaMin ?? 20;

  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [createdAt]);

  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  const pct  = Math.min(100, (mins / slaMin) * 100);
  const isCritical = mins >= slaMin;
  const isWarn     = mins >= Math.floor(slaMin * 0.7);

  return (
    <div className="flex flex-col items-end gap-0.5">
      <p className="text-[10px] text-[var(--text-faint)]">Response time · SLA {slaMin}m</p>
      <span className={`font-mono text-sm font-bold ${isCritical ? 'text-red-400 animate-pulse' : isWarn ? 'text-orange-400' : 'text-[var(--text-muted)]'}`}>
        {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
      </span>
      <div className="w-20 h-1 rounded-full bg-[var(--bg-surface)] overflow-hidden">
        <div className={`h-1 rounded-full transition-all ${isCritical ? 'bg-red-500' : isWarn ? 'bg-orange-400' : 'bg-green-500'}`}
          style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function CallCard({ call, onDispatch }: { call: AmbCall; onDispatch: (id: string) => void }) {
  const cfg = PRIORITY_CONFIG[call.priority] ?? PRIORITY_CONFIG.P3;
  const isActive = ['PENDING', 'SEARCHING', 'OFFERED', 'RETRYING', 'ESCALATED'].includes(call.status);
  const reqLevel = typeof call.meta?.requiredAmbulanceLevel === 'string' ? call.meta.requiredAmbulanceLevel : null;

  return (
    <div className={`rounded-2xl border p-5 space-y-3 ${cfg.bgColor} ${cfg.border} transition-all hover:brightness-110`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="text-2xl">{cfg.icon}</span>
          <div>
            <p className={`text-xs font-bold ${cfg.color}`}>{cfg.label}</p>
            <p className="text-[var(--text-faint)] text-[10px]">{cfg.desc}</p>
          </div>
        </div>
        {isActive && <SlaTimer createdAt={call.created_at} priority={call.priority} />}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
          call.status === 'IN_PROGRESS' ? 'bg-cyan-500/20 text-cyan-300' :
          call.status === 'ACCEPTED'    ? 'bg-emerald-500/20 text-emerald-300' :
          call.status === 'COMPLETED'   ? 'bg-emerald-500/20 text-emerald-300' :
          call.status === 'ESCALATED'   ? 'bg-rose-600/30 text-rose-200 animate-pulse' :
          call.status === 'FAILED'      ? 'bg-red-700/20 text-red-400' :
          isActive                      ? 'bg-blue-500/20 text-blue-300 animate-pulse' :
          'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
        }`}>{call.status}</span>
        {reqLevel && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white/10 text-[var(--text-main)]">
            {reqLevel}
          </span>
        )}
        {(call.assigned_units_count ?? 0) > 0 && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
            🚑 {call.assigned_units_count} unit{call.assigned_units_count! > 1 ? 's' : ''}
          </span>
        )}
        <span className="text-[var(--text-faint)] text-xs font-mono">{shortId(call.id)}</span>
        {call.attempt_count > 0 && (
          <span className="text-orange-400 text-xs">
            ↩ {call.attempt_count} attempt{call.attempt_count > 1 ? 's' : ''}
          </span>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-start gap-2 text-xs">
          <span className="text-red-400 mt-0.5 flex-shrink-0">📍</span>
          <span className="text-[var(--text-muted)]">{call.origin_address ?? 'Location not specified'}</span>
        </div>
        {call.destination_address && (
          <div className="flex items-start gap-2 text-xs">
            <span className="text-emerald-400 mt-0.5 flex-shrink-0">🏥</span>
            <span className="text-[var(--text-muted)]">{call.destination_address}</span>
          </div>
        )}
      </div>

      {isActive && (
        <button onClick={() => onDispatch(call.id)}
          className={`w-full py-2.5 rounded-xl border text-xs font-bold transition-all
            hover:brightness-125 ${cfg.bgColor} ${cfg.border} ${cfg.color}`}>
          🚑 Dispatch / Retry Nearest Unit
        </button>
      )}
    </div>
  );
}

function parseEquipList(raw: string[] | string | undefined): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try { const p = JSON.parse(raw); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
}

function UnitCard({ unit }: { unit: AmbUnit }) {
  const isAvailable = unit.status === 'AVAILABLE';
  const isBusy      = unit.status === 'BUSY';
  const plate       = unit.vehicle_reg ?? unit.vehicle?.plate_number ?? 'Unassigned';
  const makeModel   = [unit.vehicle_make ?? unit.vehicle?.make, unit.vehicle_model ?? unit.vehicle?.model].filter(Boolean).join(' ') || 'Ambulance Unit';
  const paramedic   = unit.driver_name ?? unit.driver?.name ?? '—';
  const equip       = parseEquipList(unit.ambulance_equipment);

  return (
    <div className={`rounded-2xl border p-5 space-y-3 ${
      isAvailable ? 'bg-green-500/5 border-green-500/20' :
      isBusy      ? 'bg-cyan-500/5  border-cyan-500/20' :
      'bg-[var(--bg-surface)] border-[var(--border-subtle)]'
    }`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="text-2xl">🚑</span>
          <div>
            <p className="text-[var(--text-main)] font-semibold text-sm">{plate}</p>
            <p className="text-[var(--text-faint)] text-xs">{makeModel}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {unit.ambulance_level && (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">
              {unit.ambulance_level}
            </span>
          )}
          <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
            isAvailable ? 'bg-green-500/20 text-green-400' :
            isBusy      ? 'bg-cyan-500/20 text-cyan-400' :
            'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
          }`}>{unit.status.replace('_', ' ')}</span>
        </div>
      </div>
      <div className="space-y-1 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-[var(--text-faint)] w-20 flex-shrink-0">Paramedic</span>
          <span className="text-[var(--text-muted)]">{paramedic}</span>
          {unit.paramedic_certified && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">Certified</span>
          )}
        </div>
        {unit.zone_id && (
          <div className="flex items-center gap-2">
            <span className="text-[var(--text-faint)] w-20 flex-shrink-0">Zone</span>
            <span className="text-[var(--text-muted)] font-mono">{unit.zone_id}</span>
          </div>
        )}
        {equip.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {equip.slice(0, 5).map((eq) => (
              <span key={eq} className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-faint)]">
                {eq.replace('_', ' ')}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Capability Editor Modal ───────────────────────────────────────────────────
function CapabilityModal({
  unit,
  drivers,
  onClose,
  onSaved,
}: {
  unit: CapabilityUnit;
  drivers: DriverOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [level, setLevel] = useState<'BLS' | 'ALS' | 'ICU'>(unit.level);
  const [operationalStatus, setOperationalStatus] = useState<'READY' | 'BUSY' | 'MAINTENANCE' | 'OFFLINE'>(
    unit.configured ? unit.operationalStatus : 'READY',
  );
  const [paramedicId, setParamedicId] = useState(unit.paramedicId ?? '');
  const [paramedicCertified, setParamedicCertified] = useState(unit.configured ? unit.paramedicCertified : true);
  const [expiresAt, setExpiresAt] = useState(unit.expiresAt ? unit.expiresAt.slice(0, 10) : '');
  const [equipment, setEquipment] = useState<string[]>(unit.equipment);
  const [zoneId, setZoneId] = useState(unit.zoneId ?? '');
  const [notes, setNotes] = useState(unit.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  function toggleEquip(item: string) {
    setEquipment((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/ambulance/capabilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: unit.vehicleId,
          level,
          operationalStatus,
          paramedicId: paramedicId || null,
          paramedicCertified,
          expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59Z`).toISOString() : null,
          equipment,
          zoneId: zoneId || null,
          notes: notes || null,
          checkInAvailability: true,
        }),
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error ?? 'Failed to save capability'); return; }
      onSaved();
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  async function removeCapability() {
    setSaving(true); setErr('');
    try {
      const res = await fetch(`/api/ambulance/capabilities?vehicleId=${encodeURIComponent(unit.vehicleId)}`, {
        method: 'DELETE',
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error ?? 'Failed to remove capability'); return; }
      onSaved();
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <h2 className="text-[var(--text-main)] font-bold">Configure Ambulance Capability</h2>
            <p className="text-xs text-[var(--text-faint)]">{unit.plateNumber ?? unit.vehicleId.slice(0, 8)} · {[unit.make, unit.model].filter(Boolean).join(' ')}</p>
          </div>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>

        <form onSubmit={save} className="px-6 py-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Clinical Tier</label>
              <select value={level} onChange={(e) => setLevel(e.target.value as 'BLS' | 'ALS' | 'ICU')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="BLS">BLS — Basic Life Support</option>
                <option value="ALS">ALS — Advanced Life Support</option>
                <option value="ICU">ICU — Critical Care / MICU</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Operational Readiness</label>
              <select value={operationalStatus} onChange={(e) => setOperationalStatus(e.target.value as CapabilityUnit['operationalStatus'])}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="READY">READY (Active for Auto-Dispatch)</option>
                <option value="BUSY">BUSY</option>
                <option value="MAINTENANCE">MAINTENANCE</option>
                <option value="OFFLINE">OFFLINE</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Assigned Driver / Paramedic</label>
              <select value={paramedicId} onChange={(e) => setParamedicId(e.target.value)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                <option value="">— Select crew member —</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name || [d.first_name, d.last_name].filter(Boolean).join(' ') || d.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Standby Zone (optional)</label>
              <input value={zoneId} onChange={(e) => setZoneId(e.target.value)} placeholder="e.g. DXB-CENTRAL"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 items-center">
            <label className="flex items-center gap-2 text-xs text-emerald-300 cursor-pointer pt-3">
              <input type="checkbox" checked={paramedicCertified} onChange={(e) => setParamedicCertified(e.target.checked)} className="accent-emerald-500 w-4 h-4" />
              Paramedic Certified (Required for Auto-Dispatch)
            </label>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Certification Expiry</label>
              <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
            </div>
          </div>

          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-2">On-Board Medical Equipment</label>
            <div className="flex flex-wrap gap-1.5">
              {STANDARD_EQUIPMENT.map((item) => {
                const active = equipment.includes(item);
                return (
                  <button key={item} type="button" onClick={() => toggleEquip(item)}
                    className={`text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
                      active
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 font-semibold'
                        : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}>
                    {active ? '✓ ' : '+ '}{item.replace('_', ' ')}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Readiness Notes</label>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Shift inspection or equipment notes…"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
          </div>

          {err && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}

          <div className="flex justify-between items-center gap-2 pt-2">
            <div>
              {unit.configured && (
                <button type="button" disabled={saving} onClick={() => void removeCapability()}
                  className="text-xs px-3 py-2 rounded-lg border border-red-500/30 text-red-300 hover:bg-red-500/10 disabled:opacity-40">
                  Remove Capability
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="text-xs px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
              <button type="submit" disabled={saving} className="text-xs font-bold px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40">
                {saving ? 'Saving…' : 'Save & Check In Unit'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── New Emergency Dispatch Modal (writes unified call + dispatch job) ─────────
function QuickDispatchModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [priority, setPriority] = useState<'EMERGENCY' | 'CRITICAL' | 'HIGH' | 'MEDIUM'>('CRITICAL');
  const [requiredLevel, setLevel] = useState<'BLS' | 'ALS' | 'ICU'>('ALS');
  const [pickupLocation, setPickup] = useState('');
  const [destination, setDest] = useState('');
  const [chiefComplaint, setComplaint] = useState('');
  const [pickupLat, setLat] = useState('');
  const [pickupLng, setLng] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!pickupLocation.trim()) { setErr('Scene pickup location is required'); return; }
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/ambulance/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          priority,
          requiredLevel,
          pickupLocation: pickupLocation.trim(),
          destination: destination || null,
          chiefComplaint: chiefComplaint || null,
          pickupLat: pickupLat ? Number(pickupLat) : null,
          pickupLng: pickupLng ? Number(pickupLng) : null,
          autoDispatch: true,
        }),
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error ?? 'Failed to dispatch'); return; }
      onCreated();
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-red-500/30 rounded-2xl w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-[var(--text-main)] font-bold">🆘 New Emergency Ambulance Dispatch</h2>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>
        <form onSubmit={submit} className="px-6 py-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Priority / SLA</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-main)]">
                <option value="EMERGENCY">EMERGENCY (5m SLA · Max Override)</option>
                <option value="CRITICAL">P1 CRITICAL (8m SLA · Full Preemption)</option>
                <option value="HIGH">P2 URGENT (15m SLA · Limited Preemption)</option>
                <option value="MEDIUM">P3 ROUTINE (45m SLA · Standard)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Required Clinical Tier</label>
              <select value={requiredLevel} onChange={(e) => setLevel(e.target.value as typeof requiredLevel)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-main)]">
                <option value="BLS">BLS</option>
                <option value="ALS">ALS</option>
                <option value="ICU">ICU</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Emergency Scene Location *</label>
            <input required value={pickupLocation} onChange={(e) => setPickup(e.target.value)} placeholder="Street / building / highway exit"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <input value={pickupLat} onChange={(e) => setLat(e.target.value)} placeholder="Lat (e.g. 25.2048)"
              className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)]" />
            <input value={pickupLng} onChange={(e) => setLng(e.target.value)} placeholder="Lng (e.g. 55.2708)"
              className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)]" />
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Receiving Hospital (optional)</label>
            <input value={destination} onChange={(e) => setDest(e.target.value)} placeholder="e.g. Rashid Hospital ER"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Chief Complaint</label>
            <input value={chiefComplaint} onChange={(e) => setComplaint(e.target.value)} placeholder="e.g. Cardiac arrest, severe trauma…"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
          </div>

          {err && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="text-xs px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
            <button type="submit" disabled={saving} className="text-xs font-bold px-5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white disabled:opacity-40">
              {saving ? 'Dispatching…' : '🚨 Dispatch Nearest Ambulance'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Add Hospital / Ambulance Station Modal (writes to spatial.places) ────────
function AddMedicalPlaceModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState<'HOSPITAL' | 'AMBULANCE_STATION'>('HOSPITAL');
  const [address, setAddress] = useState('');
  const [centerLat, setLat] = useState('25.2048');
  const [centerLng, setLng] = useState('55.2708');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const latNum = Number(centerLat);
    const lngNum = Number(centerLng);
    if (!name.trim()) { setErr('Facility name is required'); return; }
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) { setErr('Valid numeric latitude and longitude are required'); return; }
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/places', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          code: code.trim() || null,
          type,
          shape: 'POINT',
          centerLat: latNum,
          centerLng: lngNum,
          address: address.trim() || null,
          sourceModule: 'incidents',
          active: true,
        }),
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error ?? 'Failed to save place'); return; }
      onSaved();
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-emerald-500/30 rounded-2xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-[var(--text-main)] font-bold">🏥 Register Hospital / Ambulance Station</h2>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>
        <form onSubmit={submit} className="px-6 py-5 space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Facility Type</label>
              <select value={type} onChange={(e) => setType(e.target.value as 'HOSPITAL' | 'AMBULANCE_STATION')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-semibold text-[var(--text-main)]">
                <option value="HOSPITAL">🏥 Receiving Hospital / ER</option>
                <option value="AMBULANCE_STATION">🚒 Ambulance Standby Station</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Short Code</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. RASHID-ER"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)]" />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Facility Name *</label>
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rashid Hospital Trauma Center"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Address</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Oud Metha, Dubai"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Latitude *</label>
              <input required value={centerLat} onChange={(e) => setLat(e.target.value)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)]" />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Longitude *</label>
              <input required value={centerLng} onChange={(e) => setLng(e.target.value)}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-main)]" />
            </div>
          </div>
          {err && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="text-xs px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
            <button type="submit" disabled={saving} className="text-xs font-bold px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40">
              {saving ? 'Saving…' : 'Save to Places'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function AmbulanceDispatchPage() {
  const [calls,        setCalls]        = useState<AmbCall[]>([]);
  const [units,        setUnits]        = useState<AmbUnit[]>([]);
  const [capabilities, setCapabilities] = useState<CapabilityUnit[]>([]);
  const [drivers,      setDrivers]      = useState<DriverOption[]>([]);
  const [escalations,  setEscalations]  = useState<SlaEscalationItem[]>([]);
  const [cadSnapshot,  setCadSnapshot]  = useState<CadSnapshotState>({
    units: [], calls: [], incidents: [], places: [], routePreview: null,
  });
  const [loading,      setLoading]      = useState(true);
  const [tab,          setTab]          = useState<'active' | 'map' | 'all' | 'fleet' | 'capabilities'>('active');
  const [toast,        setToast]        = useState<{ msg: string; ok: boolean } | null>(null);
  const [showNew,      setShowNew]      = useState(false);
  const [showAddPlace, setShowAddPlace] = useState(false);
  const [editingUnit,  setEditingUnit]  = useState<CapabilityUnit | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [sweepingSla,  setSweepingSla]  = useState(false);
  const [lastLiveAt,   setLastLiveAt]   = useState<string | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const [callsRes, unitsRes, capRes, slaRes, cadRes] = await Promise.all([
        fetch('/api/dispatch/jobs?serviceType=AMBULANCE&limit=100', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
        fetch('/api/dispatch/availability?serviceType=AMBULANCE&limit=50', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
        fetch('/api/ambulance/capabilities', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { units: [] })),
        fetch('/api/incidents/sla-sweep', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { escalations: [] })),
        fetch('/api/ambulance/cad-snapshot', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      ]);
      setCalls(callsRes.data ?? []);
      setUnits(unitsRes.data ?? []);
      setCapabilities(capRes.units ?? []);
      setEscalations(slaRes.escalations ?? []);
      if (cadRes) {
        setCadSnapshot((prev) => ({
          units: cadRes.units ?? [],
          calls: cadRes.calls ?? [],
          incidents: cadRes.incidents ?? [],
          places: cadRes.places ?? [],
          routePreview: prev.routePreview,
        }));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Real-Time Push via Fleet360 SSE/WebSocket Hub (replaces 15s polling)
  useRealtimeChannel(['ambulance:cad', 'emergency:sla', 'incidents:live'], (msg) => {
    setLastLiveAt(new Date().toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    const payload = msg.payload ?? {};
    const prio = String(payload.priority ?? payload.severity ?? '').toUpperCase();

    if (msg.channel === 'emergency:sla' && msg.type === 'emergency.sla.escalated' && !payload.acknowledgedBy) {
      if (soundEnabledRef.current) playSlaBreachChime();
      showEmergencyDesktopNotification(
        `SLA Escalation Tier ${String(payload.tier ?? 2)}`,
        `${String(payload.entityRef ?? 'Emergency')} elapsed ${String(payload.elapsedMin ?? '?')}m vs ${String(payload.slaTargetMin ?? '?')}m SLA.`,
      );
    } else if (
      (msg.type === 'ambulance.call.created' || msg.type === 'incident.sos') &&
      ['CRITICAL', 'EMERGENCY', 'P1'].includes(prio)
    ) {
      if (soundEnabledRef.current) playP1EmergencyAlarm();
      showEmergencyDesktopNotification(
        '🚨 P1 / EMERGENCY DISPATCH ALERT',
        `Incoming ${prio} emergency ${String(payload.callNo ?? payload.incidentNo ?? '')} requires immediate ambulance dispatch.`,
      );
      setToast({ msg: `🚨 Live ${prio} emergency received (${String(payload.callNo ?? payload.incidentNo ?? 'NEW')})`, ok: false });
      setTimeout(() => setToast(null), 5000);
    }

    void load();
  });

  useEffect(() => {
    void load();
    // Low-frequency 60s safety net sync (live updates arrive via SSE push)
    pollRef.current = setInterval(() => { void load(); }, 60_000);
    fetch('/api/drivers?limit=100')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setDrivers(Array.isArray(d) ? d : d.data ?? d.drivers ?? []); })
      .catch(() => {});
    return () => {
      if (pollRef.current !== null) clearInterval(pollRef.current);
    };
  }, [load]);

  function toggleAudioAlarm() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    if (next) {
      unlockEmergencyAudio();
      playP1EmergencyAlarm();
      if (typeof window !== 'undefined' && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => {});
      }
      setToast({ msg: '🔊 Audible P1 & SLA alarms armed', ok: true });
      setTimeout(() => setToast(null), 3000);
    }
  }

  async function runSlaSweepNow() {
    setSweepingSla(true);
    try {
      const res = await fetch('/api/incidents/sla-sweep', { method: 'POST' });
      const d = await res.json();
      setToast({
        msg: res.ok
          ? `⚡ SLA Sweep: ${d.breachesDetected ?? 0} breached, ${d.atRiskDetected ?? 0} at-risk (${d.newEscalations ?? 0} new)`
          : (d.error ?? 'SLA sweep failed'),
        ok: res.ok,
      });
      setTimeout(() => setToast(null), 4000);
      await load();
    } finally {
      setSweepingSla(false);
    }
  }

  async function ackEscalation(escalationId: string, status: 'ACKNOWLEDGED' | 'RESOLVED') {
    await fetch('/api/incidents/sla-sweep', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ escalationId, status }),
    });
    await load();
  }

  async function requestCadRoute(
    from: { lat: number; lng: number; label: string },
    to: { lat: number; lng: number; label: string },
  ) {
    try {
      const qs = new URLSearchParams({
        routeFromLat: String(from.lat),
        routeFromLng: String(from.lng),
        routeToLat: String(to.lat),
        routeToLng: String(to.lng),
        emergency: 'true',
      });
      const res = await fetch(`/api/ambulance/cad-snapshot?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setCadSnapshot({
          units: d.units ?? [],
          calls: d.calls ?? [],
          incidents: d.incidents ?? [],
          places: d.places ?? [],
          routePreview: d.routePreview ?? null,
        });
        if (d.routePreview) {
          setToast({
            msg: `🛣️ Route ${from.label} → ${to.label}: ${d.routePreview.etaMinutes} min · ${d.routePreview.distanceKm} km (${d.routePreview.provider})`,
            ok: true,
          });
          setTimeout(() => setToast(null), 5000);
        }
      }
    } catch { /* silent */ }
  }

  async function handleDispatch(jobId: string) {
    const r = await fetch('/api/dispatch/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId, mode: 'AMBULANCE_PRIORITY' }),
    });
    const d = await r.json();
    setToast({ msg: d.ok ? '🚑 Ambulance auto-dispatch triggered' : (d.error ?? 'Dispatch failed'), ok: !!d.ok });
    setTimeout(() => setToast(null), 4000);
    load();
  }

  const activeCalls    = calls.filter((c) => ['PENDING', 'SEARCHING', 'OFFERED', 'ACCEPTED', 'RETRYING', 'IN_PROGRESS', 'ESCALATED'].includes(c.status));
  const p1Calls        = activeCalls.filter((c) => c.priority === 'P1' || c.priority === 'EMERGENCY');
  const availableUnits = units.filter((u) => u.status === 'AVAILABLE');
  const readyCaps      = capabilities.filter((u) => u.configured && u.operationalStatus === 'READY' && u.paramedicCertified);

  const sortedActive = [...activeCalls].sort((a, b) => {
    const rank: Record<string, number> = { EMERGENCY: 5, P1: 4, P2: 3, URGENT: 2, P3: 1, NORMAL: 0 };
    return (rank[b.priority] ?? 0) - (rank[a.priority] ?? 0);
  });

  return (
    <div className="flex flex-col h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">
      <PlatformHomeBar
        moduleName="Ambulance Dispatch"
        moduleIcon="🚑"
        accentColor="from-red-600 to-rose-600"
      />

      <div className="flex-1 overflow-y-auto p-8 space-y-6">
        {toast && (
          <div className={`fixed top-6 right-6 z-50 px-5 py-3 rounded-xl border text-sm font-semibold shadow-xl ${
            toast.ok
              ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/20 border-red-500/30 text-red-300'
          }`}>{toast.msg}</div>
        )}

        {p1Calls.length > 0 && (
          <div className="flex items-center gap-3 px-5 py-3 rounded-2xl bg-red-600/20 border border-red-500/40 animate-pulse">
            <span className="text-2xl">🆘</span>
            <div className="flex-1">
              <p className="text-red-300 font-bold text-sm">
                {p1Calls.length} CRITICAL CALL{p1Calls.length > 1 ? 'S' : ''} REQUIRE IMMEDIATE RESPONSE
              </p>
              <p className="text-red-400/70 text-xs mt-0.5">
                EMERGENCY SLA: 5 minutes · P1 SLA: 8 minutes · Preemption Active
              </p>
            </div>
            <span className="w-3 h-3 rounded-full bg-red-500 animate-ping" />
          </div>
        )}

        {/* Server-Side SLA Escalation Banner */}
        {escalations.filter((e) => e.status === 'OPEN').length > 0 && (
          <div className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-300 font-bold text-xs">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                SERVER-SIDE SLA ESCALATIONS ({escalations.filter((e) => e.status === 'OPEN').length} OPEN)
              </div>
              <button disabled={sweepingSla} onClick={() => void runSlaSweepNow()}
                className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-500/35 text-amber-200 hover:bg-amber-500/30 disabled:opacity-40">
                {sweepingSla ? 'Scanning…' : '⚡ Re-Scan SLA Timers'}
              </button>
            </div>
            <div className="space-y-1.5">
              {escalations.filter((e) => e.status === 'OPEN').slice(0, 5).map((esc) => (
                <div key={esc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-black/25 border border-white/10 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      esc.escalationTier >= 3 ? 'bg-red-600/30 text-red-200' :
                      esc.escalationTier === 2 ? 'bg-orange-500/30 text-orange-200' :
                      'bg-amber-500/25 text-amber-200'
                    }`}>
                      TIER {esc.escalationTier}
                    </span>
                    <span className="font-mono font-bold text-[var(--text-main)]">{esc.entityRef ?? esc.entityId.slice(0, 8)}</span>
                    <span className="text-[var(--text-muted)]">
                      {esc.entityType.replace('_', ' ')} · {esc.priority} · <strong className="text-red-300">{esc.elapsedMin}m</strong> / {esc.slaTargetMin}m SLA
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => void ackEscalation(esc.id, 'ACKNOWLEDGED')}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/30">
                      ✓ Acknowledge
                    </button>
                    <button onClick={() => void ackEscalation(esc.id, 'RESOLVED')}
                      className="text-[11px] px-2 py-1 rounded-lg border border-white/10 text-[var(--text-muted)] hover:text-[var(--text-main)]">
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-bold text-[var(--text-main)]">🚑 Ambulance Auto-Dispatch Board</h1>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                <Radio className="w-3 h-3 animate-pulse" /> Live SSE{lastLiveAt ? ` · ${lastLiveAt}` : ''}
              </span>
            </div>
            <p className="text-[var(--text-muted)] text-xs mt-0.5">
              Real-time CAD push stream · Traffic-aware road ETA routing · Server-side SLA escalation ladder
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={toggleAudioAlarm}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-all ${
                soundEnabled
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}>
              {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              {soundEnabled ? 'P1 Alarm ON' : 'Arm P1 Alarm'}
            </button>
            <button disabled={sweepingSla} onClick={() => void runSlaSweepNow()}
              className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold hover:bg-amber-500/25 transition-all disabled:opacity-40">
              {sweepingSla ? 'Scanning…' : '⚡ SLA Sweep'}
            </button>
            <button onClick={() => setShowNew(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-bold transition-all">
              <Plus className="w-4 h-4" /> New Emergency Dispatch
            </button>
            <Link href="/ambulance/calls"
              className="px-4 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] text-sm hover:bg-[var(--bg-surface-hover)] transition-all">
              📋 Clinical Call Log
            </Link>
            <button onClick={() => void load()}
              className="px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)] text-sm hover:bg-[var(--bg-surface-hover)] transition-all">
              ↻
            </button>
          </div>
        </div>

        {/* KPI strip */}
        <StatGrid cols={4}>
          <KpiCard label="Active Calls" value={loading ? '…' : activeCalls.length} icon={Phone} accent="blue" />
          <KpiCard label="P1 / Emergency" value={loading ? '…' : p1Calls.length} icon={Siren} accent="rose" />
          <KpiCard label="Units Available" value={loading ? '…' : availableUnits.length} icon={CheckCircle2} accent="emerald" />
          <KpiCard label="Certified Ready" value={loading ? '…' : readyCaps.length} icon={ShieldCheck} accent="cyan" />
        </StatGrid>

        {/* Tabs */}
        <div className="flex gap-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-1 w-fit flex-wrap">
          {([
            { id: 'active',       label: `Active Calls (${activeCalls.length})` },
            { id: 'map',          label: `🗺️ Live CAD Map (${cadSnapshot.places.length} Places)` },
            { id: 'all',          label: `All Calls (${calls.length})` },
            { id: 'fleet',        label: `Live Fleet (${units.length})` },
            { id: 'capabilities', label: `Capabilities & Readiness (${capabilities.length})` },
          ] as const).map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all ${
                tab === t.id
                  ? 'bg-red-600/30 text-red-300 border border-red-500/30'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}>{t.label}</button>
          ))}
        </div>

        {/* Content */}
        {loading ? (
          <div className="flex items-center justify-center h-48 text-[var(--text-faint)] text-sm">Loading…</div>
        ) : tab === 'map' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--text-muted)]">
                Live GPS positions for ambulances, active emergency scenes, open incidents, and <code className="text-emerald-300">spatial.places</code> Hospitals &amp; Stations with traffic-aware road ETA routing.
              </p>
              <button onClick={() => setShowAddPlace(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/20 border border-emerald-500/35 text-emerald-300 text-xs font-bold hover:bg-emerald-600/30">
                <MapPin className="w-3.5 h-3.5" /> + Add Hospital / Station
              </button>
            </div>
            <LiveCadMap
              units={cadSnapshot.units}
              calls={cadSnapshot.calls}
              incidents={cadSnapshot.incidents}
              places={cadSnapshot.places}
              routePreview={cadSnapshot.routePreview}
              onRequestRoute={(from, to) => void requestCadRoute(from, to)}
            />
          </div>
        ) : tab === 'active' ? (
          sortedActive.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 gap-3">
              <span className="text-5xl">✅</span>
              <p className="text-[var(--text-muted)] font-medium">No active calls — all clear</p>
              <p className="text-[var(--text-faint)] text-xs">Log a call here or from the Clinical Call Log to trigger auto-dispatch</p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
              {sortedActive.map((c) => (
                <CallCard key={c.id} call={c} onDispatch={handleDispatch} />
              ))}
            </div>
          )
        ) : tab === 'all' ? (
          <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-faint)] text-xs">
                  <th className="px-5 py-3 text-left">Priority</th>
                  <th className="px-4 py-3 text-left">Status</th>
                  <th className="px-4 py-3 text-left">Origin</th>
                  <th className="px-4 py-3 text-left">Destination</th>
                  <th className="px-4 py-3 text-left">Attempts</th>
                  <th className="px-4 py-3 text-left">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {calls.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-[var(--text-faint)] text-sm">No calls found</td>
                  </tr>
                ) : calls.map((c) => {
                  const cfg = PRIORITY_CONFIG[c.priority];
                  return (
                    <tr key={c.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors">
                      <td className="px-5 py-3">
                        <span className={`px-2 py-0.5 rounded text-xs font-bold border
                          ${cfg?.bgColor ?? 'bg-[var(--bg-surface-hover)]'} ${cfg?.border ?? ''} ${cfg?.color ?? 'text-[var(--text-muted)]'}`}>
                          {cfg?.icon} {c.priority}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[var(--text-muted)] text-xs">{c.status}</td>
                      <td className="px-4 py-3 text-[var(--text-muted)] text-xs max-w-xs truncate">{c.origin_address ?? '—'}</td>
                      <td className="px-4 py-3 text-[var(--text-muted)] text-xs max-w-xs truncate">{c.destination_address ?? '—'}</td>
                      <td className="px-4 py-3 text-[var(--text-muted)] text-xs">{c.attempt_count}</td>
                      <td className="px-4 py-3 text-[var(--text-faint)] text-xs whitespace-nowrap">
                        {new Date(c.created_at).toLocaleString('en-AE', {
                          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : tab === 'fleet' ? (
          units.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 gap-3">
              <Ambulance className="w-10 h-10 text-[var(--text-faint)]" />
              <p className="text-[var(--text-faint)] text-sm">No ambulance units checked in</p>
              <button onClick={() => setTab('capabilities')}
                className="text-xs font-semibold px-4 py-2 rounded-xl bg-emerald-600/20 border border-emerald-500/30 text-emerald-300">
                Configure &amp; Check In Units →
              </button>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
              {units.map((u, idx) => <UnitCard key={u.id ?? u.driver_id ?? idx} unit={u} />)}
            </div>
          )
        ) : (
          /* Capabilities & Readiness tab */
          <div className="space-y-4">
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-4 py-3 text-xs text-emerald-200">
              Auto-Dispatch matches emergencies only against units marked <strong>READY</strong> with{' '}
              <strong>Paramedic Certified = Yes</strong> and matching BLS/ALS/ICU tier &amp; equipment. Configure units below to activate them in the dispatch pool.
            </div>
            {capabilities.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-40 gap-2 text-[var(--text-faint)] text-sm">
                No vehicles with usage = AMBULANCE found in this tenant.
              </div>
            ) : (
              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                {capabilities.map((u) => {
                  const isReady = u.configured && u.operationalStatus === 'READY' && u.paramedicCertified;
                  return (
                    <div key={u.vehicleId} className={`rounded-2xl border p-5 space-y-3 ${
                      isReady ? 'bg-emerald-500/5 border-emerald-500/30' : 'bg-[var(--bg-surface)] border-[var(--border-subtle)]'
                    }`}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-[var(--text-main)] font-bold text-sm">{u.plateNumber ?? u.vehicleId.slice(0, 8)}</p>
                          <p className="text-[var(--text-faint)] text-xs">{[u.make, u.model].filter(Boolean).join(' ') || 'Ambulance'}</p>
                        </div>
                        <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                          u.configured
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                            : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}>
                          {u.configured ? u.level : 'UNCONFIGURED'}
                        </span>
                      </div>
                      <div className="text-xs space-y-1 text-[var(--text-muted)]">
                        <div>Readiness: <strong className={isReady ? 'text-emerald-400' : 'text-amber-300'}>{u.operationalStatus}</strong> · Crew: {u.paramedicName ?? 'Unassigned'}</div>
                        <div>Certified: <strong>{u.paramedicCertified ? 'Yes' : 'No'}</strong>{u.expiresAt ? ` (exp ${u.expiresAt.slice(0, 10)})` : ''}</div>
                        <div className="flex flex-wrap gap-1 pt-1">
                          {u.equipment.length > 0
                            ? u.equipment.map((eq) => (
                                <span key={eq} className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-faint)]">{eq.replace('_', ' ')}</span>
                              ))
                            : <span className="text-[10px] text-[var(--text-faint)] italic">No equipment tagged</span>}
                        </div>
                      </div>
                      <button onClick={() => setEditingUnit(u)}
                        className="w-full py-2 rounded-xl bg-[var(--bg-surface-hover)] hover:brightness-110 border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)]">
                        ⚙️ Configure Capability &amp; Check In
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Cross-link */}
        <div className="rounded-2xl bg-rose-500/5 border border-rose-500/20 p-5 flex items-center justify-between">
          <div>
            <p className="text-rose-300 font-semibold text-sm">Clinical Call Log &amp; Patient Handover</p>
            <p className="text-[var(--text-faint)] text-xs mt-0.5">
              Synced CALL_RECEIVED → DISPATCHED → ON_SCENE → TRANSPORTING → AT_HOSPITAL → CLEARED lifecycle &amp; unit assignment
            </p>
          </div>
          <Link href="/ambulance/calls"
            className="flex-shrink-0 px-4 py-2 rounded-xl bg-rose-500/20 border border-rose-500/30 text-rose-400 text-sm font-semibold hover:bg-rose-500/30 transition-all">
            Open Clinical Log →
          </Link>
        </div>
      </div>

      {showNew && (
        <QuickDispatchModal
          onClose={() => setShowNew(false)}
          onCreated={() => {
            setShowNew(false);
            setToast({ msg: '🚨 Emergency call logged & Auto-Dispatch triggered', ok: true });
            setTimeout(() => setToast(null), 4000);
            load();
          }}
        />
      )}

      {showAddPlace && (
        <AddMedicalPlaceModal
          onClose={() => setShowAddPlace(false)}
          onSaved={() => {
            setShowAddPlace(false);
            setToast({ msg: '🏥 Facility saved to spatial.places and pinned on Live CAD Map', ok: true });
            setTimeout(() => setToast(null), 4000);
            void load();
          }}
        />
      )}

      {editingUnit && (
        <CapabilityModal
          unit={editingUnit}
          drivers={drivers}
          onClose={() => setEditingUnit(null)}
          onSaved={() => {
            setEditingUnit(null);
            setToast({ msg: '✅ Ambulance capability saved & synced to dispatch pool', ok: true });
            setTimeout(() => setToast(null), 4000);
            load();
          }}
        />
      )}
    </div>
  );
}
