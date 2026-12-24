'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  AlertCircle, Siren, Search, CheckCircle2, AlertTriangle, Sparkles, Ambulance,
  Radio, Wrench, Paperclip, ClipboardList, CheckSquare, Trash2, Upload,
} from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';
import { usePermissions } from '@/contexts/PermissionContext';
import { canOpenModule } from '@/lib/nav/module-visibility';

// ── Types ─────────────────────────────────────────────────────────────────────
type IncStatus =
  | 'REPORTED'
  | 'OPEN'
  | 'UNDER_INVESTIGATION'
  | 'INVESTIGATING'
  | 'IN_PROGRESS'
  | 'ESCALATED'
  | 'RESOLVED'
  | 'CLOSED';
type IncSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
type IncType     = 'ACCIDENT' | 'BREAKDOWN' | 'DELAY' | 'MEDICAL' | 'PASSENGER_COMPLAINT' | 'OTHER';

interface Note { id: string; note_type: string; content: string; author: string | null; created_at: string }
interface TriageAssessment {
  id: string;
  reportedSeverity: string | null;
  aiSeverity: string;
  severityChanged: boolean;
  triageScore: number;
  nearestUnitId: string | null;
  nearestUnitCode: string | null;
  nearestUnitEtaMin: number | null;
  dispatchPriority: string;
  aiRecommendation: string | null;
  riskFactors: string[];
  actionsSuggested: string[];
  status: string;
  assessedAt: string | null;
}
interface LinkedAmbulanceCall {
  id: string;
  callNo: string;
  status: string;
  priority: string;
  dispatchJobId: string | null;
  vehiclePlate: string | null;
}
interface Incident {
  id: string; incident_no: string | null; incident_type: IncType; severity: IncSeverity;
  status: IncStatus; description: string | null; location: string | null;
  incident_date: string; created_at: string; updated_at: string;
  resolved_at?: string | null; escalated_at?: string | null;
  investigation_started_at?: string | null;
  vehicle_id?: string | null; driver_id?: string | null;
  vehicle_plate?: string | null; driver_name?: string | null;
  assigned_to?: string | null; escalation_level?: string | null;
  resolution_notes?: string | null;
  injuries_reported?: boolean | null; police_report?: boolean | null;
  police_report_no?: string | null; action_taken?: string | null;
  module_source?: string | null;
  lat?: number | null; lng?: number | null;
  vehicle_grounded?: boolean | null;
  work_order_id?: string | null;
  work_order_no?: string | null;
  estimated_cost_aed?: number | null;
  sla_deadline?: string | null;
  sla_breached_at?: string | null;
  ai_severity?: string | null; triage_score?: number | null;
  evidenceCount?: number;
  openCapaCount?: number;
  totalCapaCount?: number;
  rcaSummary?: { preventability: string; primaryCause: string | null } | null;
  notes?: Note[];
  triageAssessment?: TriageAssessment | null;
  linkedAmbulanceCall?: LinkedAmbulanceCall | null;
}

interface EvidenceItem {
  id: string;
  evidenceType: string;
  fileName: string;
  fileUrl: string | null;
  fileData: string | null;
  mimeType: string | null;
  fileSize: number | null;
  caption: string | null;
  uploadedBy: string | null;
  createdAt: string;
}

interface RcaData {
  preventability: string;
  faultParty: string;
  primaryCause: string;
  contributingFactors: string[];
  fiveWhys: Array<{ step: number; question: string; answer: string }>;
  rootCauseSummary: string;
  lessonsLearned: string;
  assessedBy?: string | null;
  assessedAt?: string | null;
}

interface CapaTask {
  id: string;
  actionType: string;
  title: string;
  description: string | null;
  ownerName: string;
  ownerEmail: string | null;
  dueDate: string | null;
  priority: string;
  status: string;
  completionNotes: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
}

const DEFAULT_FIVE_WHYS = [
  { step: 1, question: 'Why #1 — What directly triggered the incident?', answer: '' },
  { step: 2, question: 'Why #2 — Why did that condition occur?', answer: '' },
  { step: 3, question: 'Why #3 — What process or barrier failed?', answer: '' },
  { step: 4, question: 'Why #4 — Why was the barrier missing or ineffective?', answer: '' },
  { step: 5, question: 'Why #5 — What systemic root cause must be fixed?', answer: '' },
];

const CONTRIBUTING_FACTOR_OPTIONS = [
  'Driver Fatigue',
  'Excessive Speed',
  'Following Too Closely',
  'Brake / Tire Wear',
  'Poor Visibility / Weather',
  'Blind Spot / Mirror Check',
  'Distracted Driving',
  'Third-Party Violation',
  'Inadequate Route Briefing',
] as const;
interface VehicleOpt { id: string; plate_number?: string; licensePlate?: string; make?: string; model?: string }
interface DriverOpt  { id: string; first_name?: string; last_name?: string; name?: string }

// ── Config ────────────────────────────────────────────────────────────────────
const SEVERITY_CFG: Record<IncSeverity, { label: string; color: string; bg: string; border: string; icon: string }> = {
  CRITICAL: { label: 'Critical', icon: '🔴', color: 'text-red-300',    bg: 'bg-red-500/20',    border: 'border-red-500/40'    },
  HIGH:     { label: 'High',     icon: '🟠', color: 'text-orange-300', bg: 'bg-orange-500/20', border: 'border-orange-500/30' },
  MEDIUM:   { label: 'Medium',   icon: '🟡', color: 'text-amber-300',  bg: 'bg-amber-500/20',  border: 'border-amber-500/30'  },
  LOW:      { label: 'Low',      icon: '🟢', color: 'text-[var(--text-muted)]',  bg: 'bg-slate-500/20',  border: 'border-slate-500/30'  },
};

const STATUS_CFG: Record<IncStatus, { label: string; icon: string; color: string; bg: string; border: string; next: string | null }> = {
  REPORTED:             { label: 'Reported',      icon: '📢', color: 'text-sky-300',     bg: 'bg-sky-500/10',     border: 'border-sky-500/30',     next: 'UNDER_INVESTIGATION' },
  OPEN:                 { label: 'Open',          icon: '🔓', color: 'text-red-300',     bg: 'bg-red-500/10',     border: 'border-red-500/30',     next: 'UNDER_INVESTIGATION' },
  UNDER_INVESTIGATION:  { label: 'Investigating', icon: '🔍', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'RESOLVED'            },
  INVESTIGATING:        { label: 'Investigating', icon: '🔍', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'RESOLVED'            },
  IN_PROGRESS:          { label: 'In Progress',   icon: '⚙️', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'RESOLVED'            },
  ESCALATED:            { label: 'Escalated',     icon: '🚨', color: 'text-red-300',     bg: 'bg-red-500/10',     border: 'border-red-500/30',     next: 'RESOLVED'            },
  RESOLVED:             { label: 'Resolved',      icon: '✅', color: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/30', next: 'CLOSED'              },
  CLOSED:               { label: 'Closed',        icon: '🔒', color: 'text-[var(--text-muted)]', bg: 'bg-slate-500/10', border: 'border-slate-500/30', next: null },
};

const TYPE_ICON: Record<string, string> = {
  ACCIDENT: '💥', BREAKDOWN: '🔧', DELAY: '⏱️', MEDICAL: '🚑', PASSENGER_COMPLAINT: '📢', OTHER: '⚠️',
};
const INCIDENT_TYPES: IncType[] = ['ACCIDENT', 'BREAKDOWN', 'DELAY', 'MEDICAL', 'PASSENGER_COMPLAINT', 'OTHER'];
const SEVERITIES: IncSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const ACTIVE_STATUSES: IncStatus[] = ['REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED'];

// ── Report Modal (P0: full Vehicle, Driver, Safety, Police, GPS capture) ──────
function ReportModal({
  vehicles,
  drivers,
  onClose,
  onCreated,
}: {
  vehicles: VehicleOpt[];
  drivers: DriverOpt[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [form, setForm] = useState({
    incidentType: 'ACCIDENT' as IncType,
    severity: 'MEDIUM' as IncSeverity,
    description: '',
    location: '',
    vehicleId: '',
    driverId: '',
    incidentDate: new Date().toISOString().slice(0, 10),
    injuriesReported: false,
    policeReport: false,
    policeReportNo: '',
    actionTaken: '',
    lat: '',
    lng: '',
  });

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  function captureGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((f) => ({
          ...f,
          lat: pos.coords.latitude.toFixed(6),
          lng: pos.coords.longitude.toFixed(6),
        }));
      },
      () => setErr('Unable to read GPS location from browser'),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          vehicleId: form.vehicleId || null,
          driverId: form.driverId || null,
          policeReportNo: form.policeReport ? (form.policeReportNo || null) : null,
          actionTaken: form.actionTaken || null,
          lat: form.lat ? Number(form.lat) : null,
          lng: form.lng ? Number(form.lng) : null,
          moduleSource: 'FLEET_OPS',
        }),
      });
      if (res.ok) onCreated();
      else { const d = await res.json(); setErr(d.error ?? 'Failed'); }
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between sticky top-0 bg-[var(--bg-surface)]">
          <h2 className="text-[var(--text-main)] font-semibold">🚨 Report Incident</h2>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>
        <form onSubmit={save} className="px-6 py-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Type</label>
              <select value={form.incidentType} onChange={set('incidentType')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none focus:border-red-500/40">
                {INCIDENT_TYPES.map((t) => <option key={t} value={t}>{TYPE_ICON[t]} {t.replace('_', ' ')}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Severity</label>
              <select value={form.severity} onChange={set('severity')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_CFG[s].icon} {s}</option>)}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Vehicle</label>
              <select value={form.vehicleId} onChange={set('vehicleId')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                <option value="">— Select vehicle —</option>
                {vehicles.map((v) => {
                  const plate = v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8);
                  const mm = [v.make, v.model].filter(Boolean).join(' ');
                  return <option key={v.id} value={v.id}>{plate}{mm ? ` · ${mm}` : ''}</option>;
                })}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Driver</label>
              <select value={form.driverId} onChange={set('driverId')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                <option value="">— Select driver —</option>
                {drivers.map((d) => {
                  const label = d.name || [d.first_name, d.last_name].filter(Boolean).join(' ') || d.id.slice(0, 8);
                  return <option key={d.id} value={d.id}>{label}</option>;
                })}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Location</label>
            <input value={form.location} onChange={set('location')} placeholder="e.g. Sheikh Zayed Rd near Exit 43"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
          </div>

          <div className="grid grid-cols-3 gap-2 items-end">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Latitude</label>
              <input value={form.lat} onChange={set('lat')} placeholder="25.2048"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] font-mono focus:outline-none" />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Longitude</label>
              <input value={form.lng} onChange={set('lng')} placeholder="55.2708"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] font-mono focus:outline-none" />
            </div>
            <button type="button" onClick={captureGps}
              className="text-xs font-medium bg-[var(--bg-surface-hover)] hover:brightness-110 border border-[var(--border-subtle)] text-[var(--text-main)] px-3 py-2 rounded-lg">
              📍 Use GPS
            </button>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Description *</label>
            <textarea value={form.description} onChange={set('description')} required rows={3}
              placeholder="Describe the incident in detail…"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40 resize-none" />
          </div>

          <div className="flex flex-wrap gap-5 pt-1">
            <label className="flex items-center gap-2 text-xs text-[var(--text-main)] cursor-pointer">
              <input
                type="checkbox"
                checked={form.injuriesReported}
                onChange={(e) => setForm((f) => ({ ...f, injuriesReported: e.target.checked }))}
                className="accent-rose-500 w-4 h-4"
              />
              Injuries Reported
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--text-main)] cursor-pointer">
              <input
                type="checkbox"
                checked={form.policeReport}
                onChange={(e) => setForm((f) => ({ ...f, policeReport: e.target.checked }))}
                className="accent-sky-500 w-4 h-4"
              />
              Police / Saaed / Rafid Report Filed
            </label>
          </div>

          {form.policeReport && (
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Police / Saaed Report Number</label>
              <input value={form.policeReportNo} onChange={set('policeReportNo')} placeholder="e.g. DXB-2026-98412"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none" />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Incident Date</label>
              <input type="date" value={form.incidentDate} onChange={set('incidentDate')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none" />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Immediate Action Taken</label>
              <input value={form.actionTaken} onChange={set('actionTaken')} placeholder="e.g. Secured scene, notified safety"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none" />
            </div>
          </div>

          {err && <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{err}</p>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className="text-sm text-[var(--text-muted)] px-4 py-2 rounded-lg border border-[var(--border-subtle)] hover:text-[var(--text-main)] transition-colors">Cancel</button>
            <button type="submit" disabled={saving}
              className="text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-5 py-2 rounded-lg transition-colors">
              {saving ? 'Reporting…' : '🚨 Submit Report'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Incident Detail Drawer (P1: Overview + Auto-Grounding + Evidence Vault + 5-Whys RCA + CAPA) ──
function IncidentDrawer({
  incident,
  vehicles,
  hasAmbulance,
  onClose,
  onUpdated,
}: {
  incident: Incident;
  vehicles: VehicleOpt[];
  hasAmbulance: boolean;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [drawerTab, setDrawerTab] = useState<'overview' | 'evidence' | 'rca' | 'capa'>('overview');
  const [detail,    setDetail]    = useState<Incident | null>(null);
  const [loadingD,  setLoadingD]  = useState(true);
  const [note,      setNote]      = useState('');
  const [noteType,  setNoteType]  = useState<'INVESTIGATION' | 'ESCALATION' | 'UPDATE' | 'RESOLUTION'>('INVESTIGATION');
  const [author,    setAuthor]    = useState('');
  const [saving,    setSaving]    = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [showEscalate, setShowEscalate] = useState(false);
  const [escalateTo, setEscalateTo]     = useState('');
  const [resolveNote, setResolveNote]   = useState('');
  const [resolveBy,   setResolveBy]     = useState('');
  const [showResolve, setShowResolve]   = useState(false);
  const [showOutsource, setShowOutsource] = useState(false);
  const [recoveryType, setRecoveryType] = useState('FLATBED');
  const [destinationWorkshop, setDestinationWorkshop] = useState('Al Quoz Central Fleet Workshop');
  const [showGround, setShowGround]     = useState(false);
  const [groundForm, setGroundForm]     = useState({
    vehicleId: incident.vehicle_id ?? '',
    damageDescription: '',
    estimatedCostAed: '',
    priority: incident.severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
  });
  const [notice, setNotice] = useState<string | null>(null);

  // Evidence Vault state
  const [evidenceList, setEvidenceList] = useState<EvidenceItem[]>([]);
  const [evForm, setEvForm] = useState({
    evidenceType: 'PHOTO',
    fileName: '',
    fileUrl: '',
    fileData: '',
    mimeType: '',
    fileSize: 0,
    caption: '',
  });
  const [evBusy, setEvBusy] = useState(false);

  // RCA & CAPA state
  const [rcaForm, setRcaForm] = useState<RcaData>({
    preventability: 'PENDING',
    faultParty: 'UNKNOWN',
    primaryCause: '',
    contributingFactors: [],
    fiveWhys: DEFAULT_FIVE_WHYS.map((w) => ({ ...w })),
    rootCauseSummary: '',
    lessonsLearned: '',
  });
  const [capaList, setCapaList] = useState<CapaTask[]>([]);
  const [capaForm, setCapaForm] = useState({
    actionType: 'CORRECTIVE',
    title: '',
    description: '',
    ownerName: '',
    dueDate: '',
    priority: 'HIGH',
  });
  const [rcaBusy, setRcaBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadingD(true);
    try {
      const [detRes, evRes, rcaRes] = await Promise.all([
        fetch(`/api/incidents/${incident.id}`, { cache: 'no-store' }),
        fetch(`/api/incidents/${incident.id}/evidence`, { cache: 'no-store' }),
        fetch(`/api/incidents/${incident.id}/rca-capa`, { cache: 'no-store' }),
      ]);
      if (detRes.ok) {
        const d = await detRes.json();
        setDetail(d);
        if (d.vehicle_id) {
          setGroundForm((g) => ({ ...g, vehicleId: g.vehicleId || d.vehicle_id }));
        }
      }
      if (evRes.ok) {
        const ed = await evRes.json();
        setEvidenceList(ed.evidence ?? []);
      }
      if (rcaRes.ok) {
        const rd = await rcaRes.json();
        if (rd.rca) {
          setRcaForm({
            preventability: rd.rca.preventability ?? 'PENDING',
            faultParty: rd.rca.faultParty ?? 'UNKNOWN',
            primaryCause: rd.rca.primaryCause ?? '',
            contributingFactors: rd.rca.contributingFactors ?? [],
            fiveWhys: rd.rca.fiveWhys?.length ? rd.rca.fiveWhys : DEFAULT_FIVE_WHYS.map((w) => ({ ...w })),
            rootCauseSummary: rd.rca.rootCauseSummary ?? '',
            lessonsLearned: rd.rca.lessonsLearned ?? '',
            assessedBy: rd.rca.assessedBy,
            assessedAt: rd.rca.assessedAt,
          });
        }
        setCapaList(rd.capaActions ?? []);
      }
    } catch { /* silent */ }
    finally { setLoadingD(false); }
  }, [incident.id]);

  useEffect(() => { load(); }, [load]);

  async function groundVehicleAndOpenWo() {
    setAdvancing(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/incidents/${incident.id}/ground-vehicle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: groundForm.vehicleId || (detail?.vehicle_id ?? incident.vehicle_id) || null,
          damageDescription: groundForm.damageDescription || null,
          estimatedCostAed: groundForm.estimatedCostAed ? Number(groundForm.estimatedCostAed) : null,
          priority: groundForm.priority,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotice(
          `🔧 Vehicle ${data.plateNumber ?? ''} grounded to MAINTENANCE${data.workOrderNo ? ` · Work Order ${data.workOrderNo} opened!` : ''}`,
        );
        setShowGround(false);
        await load();
        onUpdated();
      } else {
        setNotice(`⚠️ ${data.error ?? 'Failed to ground vehicle'}`);
      }
    } catch {
      setNotice('⚠️ Network error grounding vehicle');
    } finally {
      setAdvancing(false);
    }
  }

  function onFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setNotice('⚠️ File exceeds 10 MB limit');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setEvForm((f) => ({
        ...f,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        fileSize: file.size,
        fileData: typeof reader.result === 'string' ? reader.result : '',
      }));
    };
    reader.readAsDataURL(file);
  }

  async function uploadEvidence(e: React.FormEvent) {
    e.preventDefault();
    if (!evForm.fileName.trim() || (!evForm.fileData && !evForm.fileUrl.trim())) {
      setNotice('⚠️ Choose a file or enter a file name + URL');
      return;
    }
    setEvBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/incidents/${incident.id}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evidenceType: evForm.evidenceType,
          fileName: evForm.fileName.trim(),
          fileUrl: evForm.fileUrl.trim() || null,
          fileData: evForm.fileData || null,
          mimeType: evForm.mimeType || null,
          fileSize: evForm.fileSize || null,
          caption: evForm.caption.trim() || null,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setEvForm({ evidenceType: 'PHOTO', fileName: '', fileUrl: '', fileData: '', mimeType: '', fileSize: 0, caption: '' });
        setNotice('📎 Evidence uploaded to incident vault');
        await load();
      } else {
        setNotice(`⚠️ ${d.error ?? 'Upload failed'}`);
      }
    } finally {
      setEvBusy(false);
    }
  }

  async function deleteEvidence(evidenceId: string) {
    setEvBusy(true);
    try {
      await fetch(`/api/incidents/${incident.id}/evidence?evidenceId=${encodeURIComponent(evidenceId)}`, {
        method: 'DELETE',
      });
      await load();
    } finally {
      setEvBusy(false);
    }
  }

  async function saveRca(e: React.FormEvent) {
    e.preventDefault();
    setRcaBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/incidents/${incident.id}/rca-capa`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rcaForm),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotice('📋 5-Whys Root Cause Analysis saved');
        await load();
        onUpdated();
      } else {
        setNotice(`⚠️ ${d.error ?? 'Failed to save RCA'}`);
      }
    } finally {
      setRcaBusy(false);
    }
  }

  async function createCapa(e: React.FormEvent) {
    e.preventDefault();
    if (!capaForm.title.trim() || !capaForm.ownerName.trim()) return;
    setRcaBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/incidents/${incident.id}/rca-capa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(capaForm),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setCapaForm({ actionType: 'CORRECTIVE', title: '', description: '', ownerName: '', dueDate: '', priority: 'HIGH' });
        setNotice('✅ CAPA task assigned');
        await load();
      } else {
        setNotice(`⚠️ ${d.error ?? 'Failed to add CAPA'}`);
      }
    } finally {
      setRcaBusy(false);
    }
  }

  async function updateCapaStatus(capaId: string, status: string) {
    setRcaBusy(true);
    try {
      await fetch(`/api/incidents/${incident.id}/rca-capa`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capaId, status }),
      });
      await load();
    } finally {
      setRcaBusy(false);
    }
  }

  async function deleteCapa(capaId: string) {
    setRcaBusy(true);
    try {
      await fetch(`/api/incidents/${incident.id}/rca-capa?capaId=${encodeURIComponent(capaId)}`, {
        method: 'DELETE',
      });
      await load();
    } finally {
      setRcaBusy(false);
    }
  }

  async function addNote() {
    if (!note.trim()) return;
    setSaving(true);
    try {
      await fetch(`/api/incidents/${incident.id}/notes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteType, content: note, author: author || 'Officer' }),
      });
      setNote('');
      load(); onUpdated();
    } catch { /* silent */ }
    finally { setSaving(false); }
  }

  async function transition(status: IncStatus, extra?: Record<string, string>) {
    setAdvancing(true);
    try {
      await fetch(`/api/incidents/${incident.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'transition', status, ...extra }),
      });
      load(); onUpdated();
    } catch { /* silent */ }
    finally { setAdvancing(false); }
  }

  async function outsourceRecovery() {
    setAdvancing(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/incidents/${incident.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'outsource_recovery',
          recoveryType,
          destinationWorkshop,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.exchangeRequest?.requestNumber) {
        setNotice(`🌐 Published to Recovery Exchange Network: ${data.exchangeRequest.requestNumber}`);
        setShowOutsource(false);
        load();
        onUpdated();
      }
    } catch { /* silent */ }
    finally { setAdvancing(false); }
  }

  async function dispatchAmbulanceFromIncident() {
    const target = detail ?? incident;
    setAdvancing(true);
    setNotice(null);
    try {
      const res = await fetch('/api/ambulance/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          priority: target.severity === 'CRITICAL' ? 'CRITICAL' : target.severity === 'HIGH' ? 'HIGH' : 'MEDIUM',
          pickupLocation: target.location || `Incident ${target.incident_no ?? target.id.slice(0, 8)}`,
          pickupLat: target.lat ?? null,
          pickupLng: target.lng ?? null,
          chiefComplaint: `${target.incident_type}: ${target.description ?? 'Emergency response requested'}`.slice(0, 240),
          requiredLevel: target.severity === 'CRITICAL' ? 'ALS' : 'BLS',
          incidentId: target.id,
          autoDispatch: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.callNo) {
        setNotice(`🚑 Ambulance Call ${data.callNo} logged & auto-dispatch triggered!`);
        load();
        onUpdated();
      } else {
        setNotice(`⚠️ Failed to dispatch ambulance: ${data.error ?? 'Unknown error'}`);
      }
    } catch {
      setNotice('⚠️ Network error dispatching ambulance');
    } finally {
      setAdvancing(false);
    }
  }

  const inc = detail ?? incident;
  const stCfg = STATUS_CFG[inc.status] ?? STATUS_CFG.OPEN;
  const svCfg = SEVERITY_CFG[inc.severity] ?? SEVERITY_CFG.MEDIUM;
  const canOutsourceRecovery =
    (inc.incident_type === 'BREAKDOWN' || inc.incident_type === 'ACCIDENT') &&
    inc.status !== 'RESOLVED' &&
    inc.status !== 'CLOSED';
  const triage = detail?.triageAssessment ?? null;
  const linkedCall = detail?.linkedAmbulanceCall ?? null;

  const NOTE_TYPE_COLORS: Record<string, string> = {
    INVESTIGATION: 'text-amber-400', ESCALATION: 'text-red-400', UPDATE: 'text-blue-400', RESOLUTION: 'text-emerald-400',
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={onClose}>
      <div className="w-full max-w-xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] sticky top-0 bg-[var(--bg-surface)] z-10 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xl">{TYPE_ICON[inc.incident_type] ?? '⚠️'}</span>
                <p className="text-[var(--text-main)] font-bold">{inc.incident_no ?? inc.id.slice(0, 8)}</p>
                {inc.module_source && (
                  <span className="text-[10px] px-2 py-0.5 rounded bg-[var(--bg-surface-hover)] text-[var(--text-faint)] font-mono">
                    {inc.module_source}
                  </span>
                )}
              </div>
              <div className="flex gap-2 mt-1.5 flex-wrap">
                <span className={`text-xs px-2 py-0.5 rounded-full border ${stCfg.bg} ${stCfg.color} ${stCfg.border}`}>
                  {stCfg.icon} {stCfg.label}
                </span>
                <span className={`text-xs px-2 py-0.5 rounded-full border ${svCfg.bg} ${svCfg.color} ${svCfg.border}`}>
                  {svCfg.icon} {svCfg.label}
                </span>
                {inc.injuries_reported && (
                  <span className="text-xs px-2 py-0.5 rounded-full border bg-rose-600/20 text-rose-300 border-rose-500/40">
                    🩺 Injuries Reported
                  </span>
                )}
                {inc.vehicle_grounded && (
                  <span className="text-xs px-2 py-0.5 rounded-full border bg-amber-500/20 text-amber-300 border-amber-500/40 font-semibold">
                    🔧 Grounded{inc.work_order_no ? ` · ${inc.work_order_no}` : ''}
                  </span>
                )}
              </div>
            </div>
            <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl flex-shrink-0">✕</button>
          </div>

          {/* Drawer Tabs */}
          <div className="flex gap-1 bg-black/20 p-1 rounded-xl border border-[var(--border-subtle)]">
            {([
              { id: 'overview', label: 'Overview', icon: AlertCircle },
              { id: 'evidence', label: `Evidence (${evidenceList.length})`, icon: Paperclip },
              { id: 'rca',      label: '5-Whys RCA', icon: ClipboardList },
              { id: 'capa',     label: `CAPA (${capaList.filter((c) => c.status !== 'VERIFIED').length})`, icon: CheckSquare },
            ] as const).map((t) => {
              const Icon = t.icon;
              return (
                <button key={t.id} onClick={() => setDrawerTab(t.id)}
                  className={`flex-1 inline-flex items-center justify-center gap-1 text-[11px] font-semibold py-1.5 px-2 rounded-lg transition-colors ${
                    drawerTab === t.id
                      ? 'bg-red-600/25 text-red-200 border border-red-500/35'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                  }`}>
                  <Icon className="w-3 h-3" /> {t.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-5 py-4 space-y-5">
          {notice && (
            <div className="rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-3.5 py-2.5 text-xs text-cyan-200 font-semibold">
              {notice}
            </div>
          )}

          {drawerTab === 'evidence' && (
            <div className="space-y-4">
              <form onSubmit={uploadEvidence} className="rounded-xl border border-[var(--border-subtle)] bg-black/15 p-3.5 space-y-3">
                <p className="text-xs font-bold text-[var(--text-main)] flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-cyan-400" /> Upload Evidence (Photo / Dashcam / Video / PDF)
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <select value={evForm.evidenceType} onChange={(e) => setEvForm((f) => ({ ...f, evidenceType: e.target.value }))}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-2 text-xs text-[var(--text-main)]">
                    <option value="PHOTO">📷 Scene Photo</option>
                    <option value="DASHCAM">🎥 Dashcam Clip</option>
                    <option value="VIDEO">🎬 Video</option>
                    <option value="POLICE_REPORT">👮 Police / Saaed PDF</option>
                    <option value="WITNESS_STATEMENT">📝 Witness Statement</option>
                    <option value="AUDIO">🎙️ Voice / Call Audio</option>
                    <option value="DOCUMENT">📄 Other Document</option>
                  </select>
                  <input type="file" accept="image/*,video/*,audio/*,application/pdf" onChange={onFilePicked}
                    className="text-[11px] text-[var(--text-muted)] file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border-0 file:bg-cyan-600/25 file:text-cyan-200 file:text-[11px] file:font-semibold" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input value={evForm.fileName} onChange={(e) => setEvForm((f) => ({ ...f, fileName: e.target.value }))}
                    placeholder="File name (auto-filled on upload)"
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <input value={evForm.fileUrl} onChange={(e) => setEvForm((f) => ({ ...f, fileUrl: e.target.value }))}
                    placeholder="Or paste external URL (dashcam cloud)"
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                </div>
                <input value={evForm.caption} onChange={(e) => setEvForm((f) => ({ ...f, caption: e.target.value }))}
                  placeholder="Caption / chain-of-custody notes…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                <button type="submit" disabled={evBusy}
                  className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold disabled:opacity-40">
                  {evBusy ? 'Uploading…' : '📎 Save to Evidence Vault'}
                </button>
              </form>

              {evidenceList.length === 0 ? (
                <div className="text-center py-8 text-xs text-[var(--text-faint)] border border-dashed border-[var(--border-subtle)] rounded-xl">
                  No evidence files attached yet. Upload scene photos, dashcam footage, or police reports above.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {evidenceList.map((ev) => {
                    const src = ev.fileData || ev.fileUrl;
                    const isImage = ev.mimeType?.startsWith('image/') || ev.evidenceType === 'PHOTO';
                    return (
                      <div key={ev.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                {ev.evidenceType.replace('_', ' ')}
                              </span>
                              <span className="text-xs font-semibold text-[var(--text-main)]">{ev.fileName}</span>
                            </div>
                            <p className="text-[11px] text-[var(--text-faint)] mt-0.5">
                              {ev.uploadedBy ?? 'Officer'} · {new Date(ev.createdAt).toLocaleString('en-AE', { dateStyle: 'short', timeStyle: 'short' })}
                              {ev.fileSize ? ` · ${(ev.fileSize / 1024).toFixed(0)} KB` : ''}
                            </p>
                            {ev.caption && <p className="text-xs text-[var(--text-muted)] mt-1">{ev.caption}</p>}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {src && (
                              <a href={src} download={ev.fileName} target="_blank" rel="noreferrer"
                                className="text-[11px] px-2 py-1 rounded bg-white/10 text-[var(--text-main)] hover:bg-white/20">
                                Open
                              </a>
                            )}
                            <button disabled={evBusy} onClick={() => void deleteEvidence(ev.id)}
                              className="p-1 rounded text-red-400 hover:bg-red-500/15 disabled:opacity-40" title="Delete evidence">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {isImage && src && (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img src={src} alt={ev.fileName} className="w-full max-h-48 object-cover rounded-lg border border-white/10" />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {drawerTab === 'rca' && (
            <form onSubmit={saveRca} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-[var(--text-muted)]">Preventability Classification</label>
                  <select value={rcaForm.preventability} onChange={(e) => setRcaForm((r) => ({ ...r, preventability: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-main)]">
                    <option value="PENDING">⏳ Pending Assessment</option>
                    <option value="PREVENTABLE">🔴 Preventable</option>
                    <option value="NON_PREVENTABLE">🟢 Non-Preventable</option>
                    <option value="CONTRIBUTING">🟠 Contributing Factors</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--text-muted)]">Primary Fault Party</label>
                  <select value={rcaForm.faultParty} onChange={(e) => setRcaForm((r) => ({ ...r, faultParty: e.target.value }))}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]">
                    <option value="UNKNOWN">Unknown / Under Review</option>
                    <option value="DRIVER">Fleet Driver</option>
                    <option value="THIRD_PARTY">Third-Party Motorist</option>
                    <option value="MECHANICAL">Mechanical / Maintenance</option>
                    <option value="ROAD_WEATHER">Road / Weather Hazard</option>
                    <option value="DISPATCH">Dispatch / Scheduling</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Primary Cause</label>
                <input value={rcaForm.primaryCause} onChange={(e) => setRcaForm((r) => ({ ...r, primaryCause: e.target.value }))}
                  placeholder="e.g. Rear-end collision due to insufficient following distance in wet conditions"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
              </div>

              <div>
                <label className="text-xs text-[var(--text-muted)] block mb-1.5">Contributing Factors</label>
                <div className="flex flex-wrap gap-1.5">
                  {CONTRIBUTING_FACTOR_OPTIONS.map((factor) => {
                    const active = rcaForm.contributingFactors.includes(factor);
                    return (
                      <button key={factor} type="button"
                        onClick={() =>
                          setRcaForm((r) => ({
                            ...r,
                            contributingFactors: active
                              ? r.contributingFactors.filter((x) => x !== factor)
                              : [...r.contributingFactors, factor],
                          }))
                        }
                        className={`text-[11px] px-2.5 py-1 rounded-lg border transition-colors ${
                          active
                            ? 'bg-amber-500/20 border-amber-500/40 text-amber-200 font-semibold'
                            : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                        }`}>
                        {active ? '✓ ' : '+ '}{factor}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold text-red-300 uppercase tracking-wider">5-Whys Root Cause Chain</p>
                {rcaForm.fiveWhys.map((w, idx) => (
                  <div key={w.step} className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">{w.question}</label>
                    <input
                      value={w.answer}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRcaForm((r) => ({
                          ...r,
                          fiveWhys: r.fiveWhys.map((item, i) => (i === idx ? { ...item, answer: val } : item)),
                        }));
                      }}
                      placeholder={`Enter answer for Why #${w.step}…`}
                      className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-main)]"
                    />
                  </div>
                ))}
              </div>

              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Root Cause Summary</label>
                <textarea rows={2} value={rcaForm.rootCauseSummary} onChange={(e) => setRcaForm((r) => ({ ...r, rootCauseSummary: e.target.value }))}
                  placeholder="Concise final root cause finding…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
              </div>

              <div className="space-y-1">
                <label className="text-xs text-[var(--text-muted)]">Lessons Learned / Fleet Advisory</label>
                <textarea rows={2} value={rcaForm.lessonsLearned} onChange={(e) => setRcaForm((r) => ({ ...r, lessonsLearned: e.target.value }))}
                  placeholder="Key safety takeaway to broadcast in toolbox talks…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
              </div>

              <button type="submit" disabled={rcaBusy}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-40">
                {rcaBusy ? 'Saving RCA…' : '💾 Save 5-Whys Root Cause Analysis'}
              </button>
            </form>
          )}

          {drawerTab === 'capa' && (
            <div className="space-y-4">
              <form onSubmit={createCapa} className="rounded-xl border border-[var(--border-subtle)] bg-black/15 p-3.5 space-y-2.5">
                <p className="text-xs font-bold text-[var(--text-main)]">+ Assign Corrective / Preventive Action (CAPA)</p>
                <div className="grid grid-cols-2 gap-2">
                  <select value={capaForm.actionType} onChange={(e) => setCapaForm((f) => ({ ...f, actionType: e.target.value }))}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-2 text-xs text-[var(--text-main)]">
                    <option value="CORRECTIVE">Corrective Action (Fix Now)</option>
                    <option value="PREVENTIVE">Preventive Action (Systemic)</option>
                  </select>
                  <select value={capaForm.priority} onChange={(e) => setCapaForm((f) => ({ ...f, priority: e.target.value }))}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-2 text-xs text-[var(--text-main)]">
                    <option value="CRITICAL">CRITICAL</option>
                    <option value="HIGH">HIGH</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="LOW">LOW</option>
                  </select>
                </div>
                <input required value={capaForm.title} onChange={(e) => setCapaForm((f) => ({ ...f, title: e.target.value }))}
                  placeholder="Action title (e.g. Defensive driving refresher for driver)"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                <div className="grid grid-cols-2 gap-2">
                  <input required value={capaForm.ownerName} onChange={(e) => setCapaForm((f) => ({ ...f, ownerName: e.target.value }))}
                    placeholder="Action Owner *"
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                  <input type="date" value={capaForm.dueDate} onChange={(e) => setCapaForm((f) => ({ ...f, dueDate: e.target.value }))}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
                </div>
                <textarea rows={2} value={capaForm.description} onChange={(e) => setCapaForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Verification criteria & deliverables…"
                  className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
                <button type="submit" disabled={rcaBusy}
                  className="w-full py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold disabled:opacity-40">
                  {rcaBusy ? 'Adding…' : '+ Add CAPA Action'}
                </button>
              </form>

              {capaList.length === 0 ? (
                <div className="text-center py-8 text-xs text-[var(--text-faint)] border border-dashed border-[var(--border-subtle)] rounded-xl">
                  No CAPA actions created for this incident yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {capaList.map((c) => {
                    const isVerified = c.status === 'VERIFIED';
                    return (
                      <div key={c.id} className={`rounded-xl border p-3 space-y-2 ${
                        isVerified ? 'bg-emerald-500/5 border-emerald-500/25' : 'bg-[var(--bg-surface)]/80 border-[var(--border-subtle)]'
                      }`}>
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                c.actionType === 'CORRECTIVE' ? 'bg-orange-500/20 text-orange-300' : 'bg-sky-500/20 text-sky-300'
                              }`}>{c.actionType}</span>
                              <span className="text-xs font-semibold text-[var(--text-main)]">{c.title}</span>
                            </div>
                            <p className="text-[11px] text-[var(--text-faint)] mt-0.5">
                              Owner: <strong className="text-[var(--text-muted)]">{c.ownerName}</strong>
                              {c.dueDate ? ` · Due ${c.dueDate}` : ''} · Priority {c.priority}
                            </p>
                            {c.description && <p className="text-xs text-[var(--text-muted)] mt-1">{c.description}</p>}
                          </div>
                          <button disabled={rcaBusy} onClick={() => void deleteCapa(c.id)}
                            className="p-1 rounded text-red-400 hover:bg-red-500/15" title="Delete CAPA">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            isVerified ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                          }`}>{c.status.replace(/_/g, ' ')}</span>
                          <div className="flex gap-1.5">
                            {c.status === 'OPEN' && (
                              <button disabled={rcaBusy} onClick={() => void updateCapaStatus(c.id, 'IN_PROGRESS')}
                                className="text-[11px] px-2.5 py-1 rounded bg-amber-500/20 text-amber-200 font-semibold">
                                Start
                              </button>
                            )}
                            {c.status !== 'VERIFIED' && (
                              <button disabled={rcaBusy} onClick={() => void updateCapaStatus(c.id, 'VERIFIED')}
                                className="text-[11px] px-2.5 py-1 rounded bg-emerald-600/25 border border-emerald-500/40 text-emerald-200 font-semibold">
                                ✓ Verify Closed
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {drawerTab === 'overview' && (<>

          {/* Grounded Vehicle & Workshop Work Order Banner */}
          {inc.vehicle_grounded && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-amber-200">
                <Wrench className="w-4 h-4 text-amber-400" />
                <span>
                  Vehicle grounded to <strong>MAINTENANCE</strong>
                  {inc.work_order_no ? ` · Work Order ${inc.work_order_no}` : ''}
                  {inc.estimated_cost_aed ? ` · Est. AED ${Number(inc.estimated_cost_aed).toLocaleString()}` : ''}
                </span>
              </div>
              <Link href="/maintenance" className="text-amber-300 underline font-semibold">
                Workshop →
              </Link>
            </div>
          )}

          {/* Linked Ambulance Call Banner */}
          {linkedCall && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-rose-200">
                <Ambulance className="w-4 h-4 text-rose-400" />
                <span>
                  Linked Call <strong>{linkedCall.callNo}</strong> · {linkedCall.status}
                  {linkedCall.vehiclePlate ? ` (${linkedCall.vehiclePlate})` : ''}
                </span>
              </div>
              {hasAmbulance && (
                <Link href="/ambulance/calls" className="text-rose-300 underline font-semibold">
                  View →
                </Link>
              )}
            </div>
          )}

          {/* AI Auto-Triage Assessment Panel */}
          {triage && (
            <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-violet-300">
                  <Sparkles className="w-3.5 h-3.5" /> AI Auto-Triage Assessment
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-500/30">
                  {triage.aiSeverity} · {triage.dispatchPriority} · Score {Math.round(triage.triageScore * 100)}%
                </span>
              </div>
              {triage.aiRecommendation && (
                <p className="text-xs text-[var(--text-main)] leading-relaxed">{triage.aiRecommendation}</p>
              )}
              {triage.nearestUnitCode && (
                <p className="text-[11px] text-emerald-300">
                  🚑 Nearest Available Unit: <strong>{triage.nearestUnitCode}</strong>
                  {triage.nearestUnitEtaMin != null ? ` (ETA ~${triage.nearestUnitEtaMin} min)` : ''}
                </p>
              )}
              {triage.riskFactors.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {triage.riskFactors.map((rf, idx) => (
                    <span key={idx} className="text-[10px] px-2 py-0.5 rounded bg-black/20 text-amber-200 border border-amber-500/20">
                      {rf}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Details */}
          <div className="space-y-2 text-sm">
            {inc.description && <p className="text-[var(--text-muted)] bg-[var(--bg-surface)]/60 rounded-xl p-3 text-sm">{inc.description}</p>}
            {[
              ['📍 Location',  inc.location],
              ['🧭 GPS',       inc.lat != null && inc.lng != null ? `${Number(inc.lat).toFixed(5)}, ${Number(inc.lng).toFixed(5)}` : null],
              ['📅 Date',      inc.incident_date ? new Date(inc.incident_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null],
              ['🚗 Vehicle',   inc.vehicle_plate],
              ['👤 Driver',    inc.driver_name],
              ['👮 Police Ref', inc.police_report ? (inc.police_report_no || 'Filed (no ref #)') : null],
              ['🧑 Assigned',  inc.assigned_to],
              ['⚡ Action',    inc.action_taken],
            ].map(([label, val]) => val ? (
              <div key={label as string} className="flex gap-3 text-xs">
                <span className="text-[var(--text-faint)] flex-shrink-0 w-24">{label}</span>
                <span className="text-[var(--text-main)]">{val}</span>
              </div>
            ) : null)}
          </div>

          {/* Workflow Actions */}
          {inc.status !== 'CLOSED' && (
            <div>
              <p className="text-xs text-red-400 uppercase tracking-wider font-semibold mb-2">Actions</p>
              <div className="flex flex-wrap gap-2">
                {inc.status === 'REPORTED' || inc.status === 'OPEN' ? (
                  <button disabled={advancing} onClick={() => transition('UNDER_INVESTIGATION')}
                    className="text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-2 rounded-lg hover:bg-amber-500/30 transition-colors disabled:opacity-50">
                    🔍 Start Investigation
                  </button>
                ) : null}
                {hasAmbulance && !linkedCall && inc.status !== 'RESOLVED' && (
                  <button disabled={advancing} onClick={() => void dispatchAmbulanceFromIncident()}
                    className="text-xs font-semibold bg-rose-600/25 text-rose-200 border border-rose-500/40 px-3 py-2 rounded-lg hover:bg-rose-600/35 transition-colors disabled:opacity-50">
                    🚑 Dispatch Ambulance
                  </button>
                )}
                {!inc.vehicle_grounded && (
                  <button disabled={advancing} onClick={() => setShowGround((v) => !v)}
                    className="text-xs font-semibold bg-amber-600/25 text-amber-200 border border-amber-500/40 px-3 py-2 rounded-lg hover:bg-amber-600/35 transition-colors disabled:opacity-50">
                    🔧 Ground Vehicle &amp; Open WO
                  </button>
                )}
                {canOutsourceRecovery ? (
                  <button disabled={advancing} onClick={() => setShowOutsource((v) => !v)}
                    className="text-xs font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 px-3 py-2 rounded-lg hover:bg-cyan-500/30 transition-colors disabled:opacity-50">
                    🌐 Outsource Recovery
                  </button>
                ) : null}
                {(inc.status === 'UNDER_INVESTIGATION' || inc.status === 'INVESTIGATING' || inc.status === 'IN_PROGRESS') ? (
                  <button disabled={advancing} onClick={() => setShowEscalate(true)}
                    className="text-xs font-semibold bg-red-500/20 text-red-300 border border-red-500/30 px-3 py-2 rounded-lg hover:bg-red-500/30 transition-colors disabled:opacity-50">
                    🚨 Escalate
                  </button>
                ) : null}
                {inc.status !== 'RESOLVED' ? (
                  <button disabled={advancing} onClick={() => setShowResolve(true)}
                    className="text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-3 py-2 rounded-lg hover:bg-emerald-500/30 transition-colors disabled:opacity-50">
                    ✅ Resolve
                  </button>
                ) : null}
                {inc.status === 'RESOLVED' ? (
                  <button disabled={advancing} onClick={() => transition('CLOSED')}
                    className="text-xs font-semibold bg-[var(--bg-surface-hover)] text-[var(--text-muted)] border border-[var(--border-subtle)] px-3 py-2 rounded-lg transition-colors disabled:opacity-50">
                    🔒 Close
                  </button>
                ) : null}
              </div>

              {showGround && (
                <div className="mt-3 bg-amber-500/10 border border-amber-500/35 rounded-xl p-3.5 space-y-2.5">
                  <p className="text-xs text-amber-300 font-bold">🔧 Auto-Ground Damaged Vehicle &amp; Open Maintenance Work Order</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Marks the asset as <strong>MAINTENANCE</strong>, pulls it off active Dispatch/Ambulance pools, and creates a corrective <strong>FWO</strong> work order.
                  </p>
                  {!inc.vehicle_id && (
                    <select value={groundForm.vehicleId} onChange={(e) => setGroundForm((g) => ({ ...g, vehicleId: e.target.value }))}
                      className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]">
                      <option value="">— Select vehicle to ground —</option>
                      {vehicles.map((v) => (
                        <option key={v.id} value={v.id}>{v.plate_number ?? v.licensePlate ?? v.id.slice(0, 8)} {v.model ? `· ${v.model}` : ''}</option>
                      ))}
                    </select>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <input type="number" min="0" value={groundForm.estimatedCostAed}
                      onChange={(e) => setGroundForm((g) => ({ ...g, estimatedCostAed: e.target.value }))}
                      placeholder="Est. repair cost (AED)"
                      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]" />
                    <select value={groundForm.priority} onChange={(e) => setGroundForm((g) => ({ ...g, priority: e.target.value }))}
                      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]">
                      <option value="CRITICAL">WO Priority: CRITICAL</option>
                      <option value="HIGH">WO Priority: HIGH</option>
                      <option value="MEDIUM">WO Priority: MEDIUM</option>
                    </select>
                  </div>
                  <textarea rows={2} value={groundForm.damageDescription}
                    onChange={(e) => setGroundForm((g) => ({ ...g, damageDescription: e.target.value }))}
                    placeholder="Damage notes for workshop inspection…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)] resize-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setShowGround(false)} className="text-xs text-[var(--text-muted)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">Cancel</button>
                    <button disabled={advancing} onClick={() => void groundVehicleAndOpenWo()}
                      className="text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white px-3.5 py-1.5 rounded-lg disabled:opacity-40">
                      {advancing ? 'Grounding…' : 'Confirm Grounding & Open WO'}
                    </button>
                  </div>
                </div>
              )}

              {showOutsource && (
                <div className="mt-3 bg-cyan-500/10 border border-cyan-500/30 rounded-xl p-3 space-y-2.5">
                  <p className="text-xs text-cyan-300 font-semibold">🌐 Outsource to Private Recovery Exchange Network</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] text-[var(--text-muted)] block mb-1">Recovery Equipment</label>
                      <select value={recoveryType} onChange={(e) => setRecoveryType(e.target.value)}
                        className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]">
                        <option value="FLATBED">Flatbed Recovery</option>
                        <option value="WHEEL_LIFT">Wheel-Lift Tow</option>
                        <option value="HEAVY_CRANE">Heavy Crane Recovery</option>
                        <option value="WINCH_OFFROAD">Winch / Off-Road</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-[var(--text-muted)] block mb-1">Destination Workshop</label>
                      <input value={destinationWorkshop} onChange={(e) => setDestinationWorkshop(e.target.value)}
                        className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]" />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => setShowOutsource(false)} className="text-xs text-[var(--text-muted)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">Cancel</button>
                    <button disabled={advancing} onClick={() => void outsourceRecovery()}
                      className="text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
                      {advancing ? 'Publishing RFQ…' : 'Publish Recovery RFQ'}
                    </button>
                  </div>
                </div>
              )}

              {showEscalate && (
                <div className="mt-3 bg-red-500/10 border border-red-500/20 rounded-xl p-3 space-y-2">
                  <p className="text-xs text-red-300 font-semibold">Escalate to</p>
                  <input value={escalateTo} onChange={(e) => setEscalateTo(e.target.value)} placeholder="e.g. Fleet Manager, Safety Officer…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setShowEscalate(false)} className="text-xs text-[var(--text-muted)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">Cancel</button>
                    <button disabled={advancing || !escalateTo.trim()} onClick={() => { transition('ESCALATED', { escalationLevel: escalateTo, assignedTo: escalateTo }); setShowEscalate(false); }}
                      className="text-xs font-semibold bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
                      {advancing ? '…' : 'Escalate'}
                    </button>
                  </div>
                </div>
              )}

              {showResolve && (
                <div className="mt-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-3 space-y-2">
                  <p className="text-xs text-emerald-300 font-semibold">Resolution Details</p>
                  <textarea value={resolveNote} onChange={(e) => setResolveNote(e.target.value)} rows={2}
                    placeholder="How was this resolved?"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none resize-none" />
                  <input value={resolveBy} onChange={(e) => setResolveBy(e.target.value)} placeholder="Resolved by (name)"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setShowResolve(false)} className="text-xs text-[var(--text-muted)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">Cancel</button>
                    <button disabled={advancing} onClick={() => { transition('RESOLVED', { resolutionNotes: resolveNote, resolvedBy: resolveBy }); setShowResolve(false); }}
                      className="text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">
                      {advancing ? '…' : '✅ Resolve'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Timeline / Notes */}
          <div>
            <p className="text-xs text-red-400 uppercase tracking-wider font-semibold mb-3">Investigation Notes</p>
            {loadingD ? (
              <div className="animate-pulse space-y-2">{[...Array(3)].map((_, i) => <div key={i} className="h-10 bg-[var(--bg-surface)] rounded-lg" />)}</div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {(!detail?.notes || detail.notes.length === 0) ? (
                  <p className="text-xs text-[var(--text-faint)] text-center py-4">No notes yet — add the first investigation note below.</p>
                ) : detail.notes.map((n) => (
                  <div key={n.id} className="bg-[var(--bg-surface)]/60 rounded-xl p-3">
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`text-[10px] font-semibold uppercase ${NOTE_TYPE_COLORS[n.note_type] ?? 'text-[var(--text-muted)]'}`}>{n.note_type}</span>
                      <span className="text-[var(--text-faint)] text-[10px]">{n.author}</span>
                      <span className="text-slate-700 text-[10px] ml-auto">{new Date(n.created_at).toLocaleString('en-AE', { dateStyle: 'short', timeStyle: 'short' })}</span>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">{n.content}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-3 space-y-2">
              <div className="flex gap-2">
                {(['INVESTIGATION', 'ESCALATION', 'UPDATE', 'RESOLUTION'] as const).map((t) => (
                  <button key={t} onClick={() => setNoteType(t)}
                    className={`text-[10px] font-semibold px-2 py-1 rounded-lg border transition-colors ${
                      noteType === t ? 'bg-red-500/20 text-red-300 border-red-500/30' : 'bg-[var(--bg-surface)] text-[var(--text-faint)] border-[var(--border-subtle)]'
                    }`}>
                    {t}
                  </button>
                ))}
              </div>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2}
                placeholder="Add investigation note…"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none resize-none" />
              <div className="flex gap-2">
                <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Your name"
                  className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                <button onClick={addNote} disabled={saving || !note.trim()}
                  className="text-xs font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg transition-colors">
                  {saving ? '…' : '+ Note'}
                </button>
              </div>
            </div>
          </div>
          </>)}
        </div>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function ActiveIncidentsPage() {
  const { user, tenant, permissions } = usePermissions();
  const hasAmbulance = canOpenModule('ambulance', {
    roleCode: user?.roleCode,
    enabledModules: tenant?.enabledModules,
    permissions,
  });

  const [incidents, setIncidents]     = useState<Incident[]>([]);
  const [vehicles,  setVehicles]      = useState<VehicleOpt[]>([]);
  const [drivers,   setDrivers]       = useState<DriverOpt[]>([]);
  const [loading,   setLoading]       = useState(true);
  const [search,    setSearch]        = useState('');
  const [typeFilter, setTypeFilter]   = useState<IncType | 'ALL'>('ALL');
  const [statusFilter, setStatus]     = useState<IncStatus | 'ACTIVE' | 'ALL'>('ACTIVE');
  const [sevFilter, setSevFilter]     = useState<IncSeverity | 'ALL'>('ALL');
  const [page, setPage]               = useState(1);
  const [pagination, setPagination]   = useState({ page: 1, limit: 50, total: 0, pages: 1 });
  const [showNew,   setShowNew]       = useState(false);
  const [selected,  setSelected]      = useState<Incident | null>(null);
  const [lastLiveAt, setLastLiveAt]   = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '50' });
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (sevFilter !== 'ALL')    qs.set('severity', sevFilter);
      if (typeFilter !== 'ALL')   qs.set('type', typeFilter);
      if (search.trim())          qs.set('search', search.trim());

      const res = await fetch(`/api/incidents?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setIncidents(d.incidents ?? []);
        setPagination(d.pagination ?? { page, limit: 50, total: (d.incidents ?? []).length, pages: 1 });
      }
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, [page, statusFilter, sevFilter, typeFilter, search]);

  useEffect(() => { load(); }, [load]);

  // Real-time SSE push updates for Incident Management
  useRealtimeChannel(['incidents:live', 'emergency:sla'], () => {
    setLastLiveAt(new Date().toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    void load();
  });

  useEffect(() => {
    Promise.all([
      fetch('/api/vehicles?limit=100').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/drivers?limit=100').then((r) => (r.ok ? r.json() : null)),
    ]).then(([vd, dd]) => {
      if (vd) setVehicles(Array.isArray(vd) ? vd : vd.data ?? vd.vehicles ?? []);
      if (dd) setDrivers(Array.isArray(dd) ? dd : dd.data ?? dd.drivers ?? []);
    }).catch(() => {});
  }, []);

  const statCounts = {
    active:        incidents.filter((i) => ACTIVE_STATUSES.includes(i.status)).length,
    escalated:     incidents.filter((i) => i.status === 'ESCALATED').length,
    investigating: incidents.filter((i) => i.status === 'UNDER_INVESTIGATION' || i.status === 'INVESTIGATING').length,
    resolved:      incidents.filter((i) => i.status === 'RESOLVED').length,
    critical:      incidents.filter((i) => i.severity === 'CRITICAL').length,
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Management</h1>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
              <Radio className="w-3 h-3 animate-pulse" /> Live SSE{lastLiveAt ? ` · ${lastLiveAt}` : ''}
            </span>
          </div>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            Report → AI Auto-Triage → Evidence Vault → 5-Whys RCA &amp; CAPA → Workshop Auto-Grounding → Resolve
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="text-xs text-[var(--text-muted)] border border-[var(--border-subtle)] px-3 py-2 rounded-xl hover:border-[var(--border-strong)] hover:text-[var(--text-main)] transition-colors">↺</button>
          <button onClick={() => setShowNew(true)}
            className="text-sm font-semibold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl transition-colors">
            🚨 Report Incident
          </button>
        </div>
      </div>

      <StatGrid cols={5}>
        <KpiCard label="Active (Page)" value={statCounts.active} icon={AlertCircle} accent="rose" />
        <KpiCard label="Escalated" value={statCounts.escalated} icon={Siren} accent="rose" />
        <KpiCard label="Investigating" value={statCounts.investigating} icon={Search} accent="amber" />
        <KpiCard label="Resolved" value={statCounts.resolved} icon={CheckCircle2} accent="emerald" />
        <KpiCard label="Critical" value={statCounts.critical} icon={AlertTriangle} accent="rose" />
      </StatGrid>

      {(statCounts.critical > 0 || statCounts.escalated > 0) && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-2xl px-5 py-3 flex items-center gap-3">
          <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
          <span className="text-red-300 text-sm font-medium">
            {statCounts.escalated > 0 ? `${statCounts.escalated} escalated incident${statCounts.escalated > 1 ? 's' : ''} require immediate attention.` : ''}
            {statCounts.critical > 0 ? ` ${statCounts.critical} critical severity incident${statCounts.critical > 1 ? 's' : ''} active.` : ''}
          </span>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <input type="text" placeholder="Search by number, description, location, police ref…"
          value={search} onChange={(e) => { setPage(1); setSearch(e.target.value); }}
          className="flex-1 min-w-[200px] bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-4 py-2.5 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />

        <div className="flex gap-1 bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl overflow-hidden p-1">
          {(['ACTIVE', 'ALL', 'RESOLVED', 'CLOSED'] as const).map((s) => (
            <button key={s} onClick={() => { setPage(1); setStatus(s); }}
              className={`text-xs px-3 py-1.5 rounded-lg transition-colors font-medium ${
                statusFilter === s ? 'bg-red-500/20 text-red-300' : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}>{s}</button>
          ))}
        </div>

        <select value={sevFilter} onChange={(e) => { setPage(1); setSevFilter(e.target.value as IncSeverity | 'ALL'); }}
          className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-3 py-2.5 text-sm text-[var(--text-main)] focus:outline-none">
          <option value="ALL">All Severity</option>
          {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_CFG[s].icon} {s}</option>)}
        </select>

        <select value={typeFilter} onChange={(e) => { setPage(1); setTypeFilter(e.target.value as IncType | 'ALL'); }}
          className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-3 py-2.5 text-sm text-[var(--text-main)] focus:outline-none">
          <option value="ALL">All Types</option>
          {INCIDENT_TYPES.map((t) => <option key={t} value={t}>{TYPE_ICON[t]} {t.replace('_', ' ')}</option>)}
        </select>
      </div>

      {/* Incident table */}
      <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <span className="text-sm text-[var(--text-muted)] font-medium">
            {pagination.total} incident{pagination.total !== 1 ? 's' : ''} (Page {pagination.page}/{pagination.pages})
          </span>
        </div>

        {loading ? (
          <div className="animate-pulse p-4 space-y-3">
            {[...Array(5)].map((_, i) => <div key={i} className="h-12 bg-[var(--bg-surface)] rounded-xl" />)}
          </div>
        ) : incidents.length === 0 ? (
          <div className="py-16 text-center">
            <div className="text-5xl mb-3">🚨</div>
            <p className="text-[var(--text-muted)] text-sm">No incidents found</p>
            <button onClick={() => setShowNew(true)} className="mt-4 text-sm font-semibold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl transition-colors">Report First Incident</button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-xs text-[var(--text-faint)] uppercase tracking-wider">
                  <th className="text-left px-5 py-3">Incident</th>
                  <th className="text-left px-3 py-3">Type</th>
                  <th className="text-left px-3 py-3">Severity / AI</th>
                  <th className="text-left px-3 py-3">Status</th>
                  <th className="text-left px-3 py-3">Asset</th>
                  <th className="text-left px-3 py-3">Location</th>
                  <th className="text-left px-3 py-3">Date</th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {incidents.map((inc) => {
                  const stCfg = STATUS_CFG[inc.status] ?? STATUS_CFG.OPEN;
                  const svCfg = SEVERITY_CFG[inc.severity] ?? SEVERITY_CFG.MEDIUM;
                  return (
                    <tr key={inc.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                      onClick={() => setSelected(inc)}>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-1.5">
                          <p className="text-[var(--text-main)] font-medium text-xs font-mono">{inc.incident_no ?? inc.id.slice(0, 8)}</p>
                          {inc.injuries_reported && <span title="Injuries reported" className="text-[10px]">🩺</span>}
                          {inc.vehicle_grounded && (
                            <span title={`Grounded ${inc.work_order_no ?? ''}`} className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">
                              🔧 {inc.work_order_no ?? 'Grounded'}
                            </span>
                          )}
                        </div>
                        {inc.description && <p className="text-[var(--text-faint)] text-xs mt-0.5 truncate max-w-[200px]">{inc.description}</p>}
                      </td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs">
                        {TYPE_ICON[inc.incident_type] ?? '⚠️'} {inc.incident_type.replace('_', ' ')}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className={`text-xs px-2 py-0.5 rounded-full border ${svCfg.bg} ${svCfg.color} ${svCfg.border}`}>
                            {svCfg.icon} {svCfg.label}
                          </span>
                          {inc.ai_severity && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 border border-violet-500/30">
                              AI:{inc.ai_severity}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${stCfg.bg} ${stCfg.color} ${stCfg.border}`}>
                          {stCfg.icon} {stCfg.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs max-w-[140px] truncate">
                        {[inc.vehicle_plate, inc.driver_name].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs max-w-[160px] truncate">{inc.location ?? '—'}</td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs whitespace-nowrap">
                        {new Date(inc.incident_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
                      </td>
                      <td className="px-3 py-3 text-xs" onClick={(e) => e.stopPropagation()}>
                        <button onClick={() => setSelected(inc)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-main)] px-2 py-1 rounded hover:bg-[var(--bg-surface-hover)] transition-colors">→</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagination.pages > 1 && (
          <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Page {pagination.page} of {pagination.pages}</span>
            <div className="flex gap-2">
              <button disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg border border-[var(--border-subtle)] disabled:opacity-40">← Prev</button>
              <button disabled={page >= pagination.pages} onClick={() => setPage((p) => Math.min(pagination.pages, p + 1))}
                className="px-3 py-1 rounded-lg border border-[var(--border-subtle)] disabled:opacity-40">Next →</button>
            </div>
          </div>
        )}
      </div>

      {showNew && (
        <ReportModal
          vehicles={vehicles}
          drivers={drivers}
          onClose={() => setShowNew(false)}
          onCreated={() => { setShowNew(false); load(); }}
        />
      )}
      {selected && (
        <IncidentDrawer
          incident={selected}
          vehicles={vehicles}
          hasAmbulance={hasAmbulance}
          onClose={() => setSelected(null)}
          onUpdated={load}
        />
      )}
    </div>
  );
}
