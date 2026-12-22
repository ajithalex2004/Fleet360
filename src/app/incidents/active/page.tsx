'use client';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AlertCircle, Siren, Search, CheckCircle2, AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';
import { Pager } from '../pager';
import IncidentLocationField, { formatPoint, mapsUrl, type IncidentPoint } from '@/components/incidents/IncidentLocationField';

// ── Types ─────────────────────────────────────────────────────────────────────
type IncStatus   = 'REPORTED' | 'OPEN' | 'UNDER_INVESTIGATION' | 'IN_PROGRESS' | 'ESCALATED' | 'RESOLVED' | 'CLOSED';
type IncSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
type IncType     = 'ACCIDENT' | 'BREAKDOWN' | 'DELAY' | 'MEDICAL' | 'PASSENGER_COMPLAINT' | 'OTHER';

interface Note { id: string; note_type: string; content: string; author: string | null; created_at: string }
interface Incident {
  id: string; incident_no: string | null; incident_type: IncType; severity: IncSeverity;
  status: IncStatus; description: string | null; location: string | null;
  incident_date: string; created_at: string; updated_at: string;
  resolved_at?: string | null; escalated_at?: string | null;
  investigation_started_at?: string | null;
  vehicle_plate?: string | null; driver_name?: string | null;
  assigned_to?: string | null; escalation_level?: string | null;
  resolution_notes?: string | null;
  notes?: Note[];
  // Present once migration 20261222090000_incident_coordinates has run.
  latitude?: number | null; longitude?: number | null;
  location_accuracy_m?: number | null; location_source?: 'GPS' | 'MAP' | null;
  // List rows carry the triage headline; the detail call carries the full assessment.
  triage_ai_severity?: IncSeverity | null;
  triage_severity_changed?: boolean | null;
  triage_dispatch_priority?: string | null;
  triage?: Triage | null;
  pending_escalation?: { id: string; to_severity: string | null; requested_at: string | null } | null;
}

/** Assessment from the incident-triage agent (see src/lib/incidents/triage-view.ts). */
interface Triage {
  ai_severity: IncSeverity; reported_severity: string; severity_changed: boolean;
  method: 'AI_ADVISORY' | 'RULES';
  dispatch_priority: string | null; response_target_min: number | null;
  nearest_unit_code: string | null; nearest_unit_eta_min: number | null;
  recommendation: string | null; risk_factors: string[]; actions_suggested: string[];
  assessed_at: string | null;
}

// ── Config ────────────────────────────────────────────────────────────────────
const SEVERITY_CFG: Record<IncSeverity, { label: string; color: string; bg: string; border: string; icon: string }> = {
  CRITICAL: { label: 'Critical', icon: '🔴', color: 'text-red-300',    bg: 'bg-red-500/20',    border: 'border-red-500/40'    },
  HIGH:     { label: 'High',     icon: '🟠', color: 'text-orange-300', bg: 'bg-orange-500/20', border: 'border-orange-500/30' },
  MEDIUM:   { label: 'Medium',   icon: '🟡', color: 'text-amber-300',  bg: 'bg-amber-500/20',  border: 'border-amber-500/30'  },
  LOW:      { label: 'Low',      icon: '🟢', color: 'text-[var(--text-muted)]',  bg: 'bg-slate-500/20',  border: 'border-slate-500/30'  },
};

const STATUS_CFG: Record<IncStatus, { label: string; icon: string; color: string; bg: string; border: string; next: string | null }> = {
  REPORTED:             { label: 'Reported',             icon: '📢', color: 'text-sky-300',     bg: 'bg-sky-500/10',     border: 'border-sky-500/30',     next: 'UNDER_INVESTIGATION' },
  OPEN:                 { label: 'Open',                 icon: '🔓', color: 'text-red-300',     bg: 'bg-red-500/10',     border: 'border-red-500/30',     next: 'UNDER_INVESTIGATION' },
  UNDER_INVESTIGATION:  { label: 'Investigating',        icon: '🔍', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'RESOLVED'             },
  IN_PROGRESS:          { label: 'In Progress',          icon: '⚙️', color: 'text-amber-300',   bg: 'bg-amber-500/10',   border: 'border-amber-500/30',   next: 'RESOLVED'             },
  ESCALATED:            { label: 'Escalated',            icon: '🚨', color: 'text-red-300',     bg: 'bg-red-500/10',     border: 'border-red-500/30',     next: 'RESOLVED'             },
  RESOLVED:             { label: 'Resolved',             icon: '✅', color: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/30', next: 'CLOSED'               },
  CLOSED:               { label: 'Closed',               icon: '🔒', color: 'text-[var(--text-muted)]',   bg: 'bg-slate-500/10',   border: 'border-slate-500/30',   next: null                   },
};

const TYPE_ICON: Record<string, string> = {
  ACCIDENT: '💥', BREAKDOWN: '🔧', DELAY: '⏱️', MEDICAL: '🚑', PASSENGER_COMPLAINT: '📢', OTHER: '⚠️',
};
const INCIDENT_TYPES: IncType[] = ['ACCIDENT', 'BREAKDOWN', 'DELAY', 'MEDICAL', 'PASSENGER_COMPLAINT', 'OTHER'];
const SEVERITIES: IncSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

// ── Report Modal ──────────────────────────────────────────────────────────────
function ReportModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [form, setForm] = useState({
    incidentType: 'ACCIDENT' as IncType, severity: 'MEDIUM' as IncSeverity,
    description: '', location: '',
    incidentDate: new Date().toISOString().slice(0, 10),
  });
  const [point, setPoint] = useState<IncidentPoint | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setErr('');
    try {
      const res = await fetch('/api/incidents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          ...(point ? {
            latitude: point.latitude, longitude: point.longitude,
            locationAccuracyM: point.accuracyM, locationSource: point.source,
          } : {}),
        }),
      });
      if (res.ok) onCreated(); else { const d = await res.json(); setErr(d.error ?? 'Failed'); }
    } catch { setErr('Network error'); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-lg" onClick={e => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-[var(--text-main)] font-semibold">🚨 Report Incident</h2>
          <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
        </div>
        <form onSubmit={save} className="px-6 py-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Type</label>
              <select value={form.incidentType} onChange={set('incidentType')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none focus:border-red-500/40">
                {INCIDENT_TYPES.map(t => <option key={t} value={t}>{TYPE_ICON[t]} {t.replace('_', ' ')}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Severity</label>
              <select value={form.severity} onChange={set('severity')}
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none">
                {SEVERITIES.map(s => <option key={s} value={s}>{SEVERITY_CFG[s].icon} {s}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Location</label>
            <IncidentLocationField
              text={form.location}
              point={point}
              onTextChange={v => setForm(f => ({ ...f, location: v }))}
              onPointChange={setPoint}
              inputClassName="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Description *</label>
            <textarea value={form.description} onChange={set('description')} required rows={3}
              placeholder="Describe the incident in detail…"
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40 resize-none" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Incident Date</label>
            <input type="date" value={form.incidentDate} onChange={set('incidentDate')}
              className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none" />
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

// ── AI Triage ─────────────────────────────────────────────────────────────────
const SEVERITY_RANK: Record<string, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
// Mirrors TRIAGE_STATUSES in src/lib/agents/incident-triage/agent.ts.
const TRIAGE_STATUSES: IncStatus[] = ['REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'IN_PROGRESS', 'ESCALATED'];

function severityShift(reported: string | null | undefined, ai: string | null | undefined): 'up' | 'down' | null {
  const r = SEVERITY_RANK[reported ?? ''] ?? 0;
  const a = SEVERITY_RANK[ai ?? ''] ?? 0;
  if (!r || !a || r === a) return null;
  return a > r ? 'up' : 'down';
}

/** Small "AI: HIGH ↑" chip for the list when triage disagrees with the reported severity. */
function TriageChip({ reported, ai }: { reported: string | null | undefined; ai: IncSeverity | null | undefined }) {
  const shift = severityShift(reported, ai);
  if (!ai || !shift) return null;
  const cfg = SEVERITY_CFG[ai] ?? SEVERITY_CFG.MEDIUM;
  return (
    <span title={`AI triage rates this ${ai} (reported ${reported})`}
      className={`ml-1.5 text-[10px] px-1.5 py-0.5 rounded-full border ${cfg.bg} ${cfg.color} ${cfg.border}`}>
      AI: {cfg.label} {shift === 'up' ? '↑' : '↓'}
    </span>
  );
}

function TriagePanel({ triage, pending, status }: {
  triage: Triage | null | undefined;
  pending: Incident['pending_escalation'];
  status: IncStatus;
}) {
  const heading = <p className="text-xs text-violet-300 uppercase tracking-wider font-semibold mb-2">🤖 AI Triage</p>;

  if (!triage) {
    return (
      <div>
        {heading}
        <p className="text-xs text-[var(--text-faint)] bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl p-3">
          {TRIAGE_STATUSES.includes(status)
            ? 'Not assessed yet. The triage agent assesses active incidents when it runs.'
            : 'No assessment. The triage agent only assesses active incidents, not resolved or closed ones.'}
        </p>
      </div>
    );
  }

  const aiCfg = SEVERITY_CFG[triage.ai_severity] ?? SEVERITY_CFG.MEDIUM;
  const shift = severityShift(triage.reported_severity, triage.ai_severity);
  const pendingTo = pending?.to_severity ? (SEVERITY_CFG[pending.to_severity as IncSeverity]?.label ?? pending.to_severity) : null;

  return (
    <div>
      {heading}
      <div className="bg-violet-500/5 border border-violet-500/20 rounded-xl p-3.5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-0.5 rounded-full border ${aiCfg.bg} ${aiCfg.color} ${aiCfg.border}`}>
            {aiCfg.icon} AI severity: {aiCfg.label}
          </span>
          {shift && (
            <span className={shift === 'up' ? 'text-red-300' : 'text-[var(--text-muted)]'}>
              {shift === 'up' ? '↑ Higher' : '↓ Lower'} than reported ({triage.reported_severity})
            </span>
          )}
          <span className="ml-auto text-[10px] text-[var(--text-faint)] border border-[var(--border-subtle)] rounded-full px-2 py-0.5">
            {triage.method === 'AI_ADVISORY' ? 'AI advisory' : 'Rules-based'}
          </span>
        </div>

        {pending && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200 flex items-center justify-between gap-2">
            <span>⏳ Escalation{pendingTo ? ` to ${pendingTo}` : ''} proposed by the agent is awaiting approval.</span>
            <Link href="/ai-platform" className="shrink-0 font-semibold text-amber-300 hover:text-amber-100">Review →</Link>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-[var(--bg-surface)]/60 px-3 py-2">
            <p className="text-[var(--text-faint)]">Dispatch priority</p>
            <p className="text-[var(--text-main)] font-semibold mt-0.5">
              {triage.dispatch_priority ?? '—'}
              {triage.response_target_min != null && (
                <span className="text-[var(--text-muted)] font-normal"> · respond ≤ {triage.response_target_min} min</span>
              )}
            </p>
          </div>
          <div className="rounded-lg bg-[var(--bg-surface)]/60 px-3 py-2">
            <p className="text-[var(--text-faint)]">Nearest unit</p>
            <p className="text-[var(--text-main)] font-semibold mt-0.5">
              {triage.nearest_unit_code ?? <span title="No available unit with a known position, or the incident's position could not be determined. See the recommendation.">Not determined</span>}
              {triage.nearest_unit_code && triage.nearest_unit_eta_min != null && (
                <span className="text-[var(--text-muted)] font-normal" title="Straight-line estimate from the unit's last GPS position to the incident"> · ~{triage.nearest_unit_eta_min} min</span>
              )}
            </p>
          </div>
        </div>

        {triage.recommendation && (
          <div>
            <p className="text-[var(--text-faint)] mb-1">Recommendation</p>
            <p className="text-[var(--text-main)] leading-relaxed whitespace-pre-line">{triage.recommendation}</p>
          </div>
        )}

        {triage.actions_suggested.length > 0 && (
          <div>
            <p className="text-[var(--text-faint)] mb-1">Suggested actions</p>
            <ul className="list-disc pl-4 space-y-0.5 text-[var(--text-muted)]">
              {triage.actions_suggested.map((a, i) => <li key={i}>{a}</li>)}
            </ul>
          </div>
        )}

        {triage.risk_factors.length > 0 && (
          <div>
            <p className="text-[var(--text-faint)] mb-1">Risk factors</p>
            <div className="flex flex-wrap gap-1.5">
              {triage.risk_factors.map((r, i) => (
                <span key={i} className="px-2 py-0.5 rounded-full border border-[var(--border-subtle)] text-[var(--text-muted)]">{r}</span>
              ))}
            </div>
          </div>
        )}

        {triage.assessed_at && (
          <p className="text-[10px] text-[var(--text-faint)]">
            Assessed {new Date(triage.assessed_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </p>
        )}
      </div>
    </div>
  );
}

// ── Incident Detail Drawer ────────────────────────────────────────────────────
function IncidentDrawer({ incident, onClose, onUpdated }: { incident: Incident; onClose: () => void; onUpdated: () => void }) {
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
  const [exchangeRfqNotice, setExchangeRfqNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadingD(true);
    try {
      const res = await fetch(`/api/incidents/${incident.id}`);
      if (res.ok) setDetail(await res.json());
    } catch { /* silent */ }
    finally { setLoadingD(false); }
  }, [incident.id]);

  useEffect(() => { load(); }, [load]);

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
    setExchangeRfqNotice(null);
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
        setExchangeRfqNotice(`Published to Recovery Exchange Network: ${data.exchangeRequest.requestNumber}`);
        setShowOutsource(false);
        load();
        onUpdated();
      }
    } catch { /* silent */ }
    finally { setAdvancing(false); }
  }

  const inc = detail ?? incident;
  const stCfg = STATUS_CFG[inc.status] ?? STATUS_CFG.OPEN;
  const svCfg = SEVERITY_CFG[inc.severity] ?? SEVERITY_CFG.MEDIUM;
  const canOutsourceRecovery =
    (inc.incident_type === 'BREAKDOWN' || inc.incident_type === 'ACCIDENT') &&
    inc.status !== 'RESOLVED' &&
    inc.status !== 'CLOSED';

  const NOTE_TYPE_COLORS: Record<string, string> = {
    INVESTIGATION: 'text-amber-400', ESCALATION: 'text-red-400', UPDATE: 'text-blue-400', RESOLUTION: 'text-emerald-400',
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={onClose}>
      <div className="w-full max-w-lg h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] overflow-y-auto shadow-2xl"
        onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] sticky top-0 bg-[var(--bg-surface)] z-10">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xl">{TYPE_ICON[inc.incident_type] ?? '⚠️'}</span>
                <p className="text-[var(--text-main)] font-bold">{inc.incident_no ?? inc.id.slice(0, 8)}</p>
              </div>
              <div className="flex gap-2 mt-1.5">
                <span className={`text-xs px-2 py-0.5 rounded-full border ${stCfg.bg} ${stCfg.color} ${stCfg.border}`}>
                  {stCfg.icon} {stCfg.label}
                </span>
                <span className={`text-xs px-2 py-0.5 rounded-full border ${svCfg.bg} ${svCfg.color} ${svCfg.border}`}>
                  {svCfg.icon} {svCfg.label}
                </span>
              </div>
            </div>
            <button onClick={onClose} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl flex-shrink-0">✕</button>
          </div>
        </div>

        <div className="px-5 py-4 space-y-5">
          {exchangeRfqNotice && (
            <div className="rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-3.5 py-2.5 text-xs text-cyan-200 font-semibold">
              🌐 {exchangeRfqNotice}
            </div>
          )}

          {/* Details */}
          <div className="space-y-2 text-sm">
            {inc.description && <p className="text-[var(--text-muted)] bg-[var(--bg-surface)]/60 rounded-xl p-3 text-sm">{inc.description}</p>}
            {[
              ['📍 Location',  inc.location],
              ['📅 Date',      inc.incident_date ? new Date(inc.incident_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null],
              ['🚗 Vehicle',   (inc as unknown as Record<string, unknown>).vehicle_plate as string | null],
              ['👤 Driver',    (inc as unknown as Record<string, unknown>).driver_name as string | null],
              ['🧑 Assigned',  inc.assigned_to],
            ].map(([label, val]) => val ? (
              <div key={label as string} className="flex gap-3 text-xs">
                <span className="text-[var(--text-faint)] flex-shrink-0 w-24">{label}</span>
                <span className="text-[var(--text-main)]">{val}</span>
              </div>
            ) : null)}
          </div>

          {inc.latitude != null && inc.longitude != null && (
            <a href={mapsUrl({ latitude: inc.latitude, longitude: inc.longitude })} target="_blank" rel="noreferrer"
              className="-mt-2 inline-flex items-center gap-1.5 text-xs text-emerald-300 hover:text-emerald-200">
              🗺️ {formatPoint({ latitude: inc.latitude, longitude: inc.longitude })}
              <span className="text-[var(--text-faint)]">
                · {inc.location_source === 'GPS'
                    ? `GPS${inc.location_accuracy_m != null ? ` ±${Math.round(inc.location_accuracy_m)} m` : ''}`
                    : 'Map pin'} · Open in Google Maps ↗
              </span>
            </a>
          )}

          {!loadingD && <TriagePanel triage={detail?.triage} pending={detail?.pending_escalation} status={inc.status} />}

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
                {canOutsourceRecovery ? (
                  <button disabled={advancing} onClick={() => setShowOutsource(v => !v)}
                    className="text-xs font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 px-3 py-2 rounded-lg hover:bg-cyan-500/30 transition-colors disabled:opacity-50">
                    🌐 Outsource Recovery to Exchange
                  </button>
                ) : null}
                {(inc.status === 'UNDER_INVESTIGATION' || inc.status === 'IN_PROGRESS') ? (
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
                    className="text-xs font-semibold bg-[var(--bg-surface-hover)] text-[var(--text-muted)] border border-[var(--border-subtle)] px-3 py-2 rounded-lg hover:bg-[var(--bg-surface-hover)] transition-colors disabled:opacity-50">
                    🔒 Close
                  </button>
                ) : null}
              </div>

              {/* Outsource Recovery to Private Partner Exchange Network form */}
              {showOutsource && (
                <div className="mt-3 bg-cyan-500/10 border border-cyan-500/30 rounded-xl p-3 space-y-2.5">
                  <p className="text-xs text-cyan-300 font-semibold">🌐 Outsource to Private Recovery Exchange Network</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] text-[var(--text-muted)] block mb-1">Recovery Equipment</label>
                      <select
                        value={recoveryType}
                        onChange={e => setRecoveryType(e.target.value)}
                        className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]"
                      >
                        <option value="FLATBED">Flatbed Recovery</option>
                        <option value="WHEEL_LIFT">Wheel-Lift Tow</option>
                        <option value="HEAVY_CRANE">Heavy Crane Recovery</option>
                        <option value="WINCH_OFFROAD">Winch / Off-Road</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-[var(--text-muted)] block mb-1">Destination Workshop</label>
                      <input
                        value={destinationWorkshop}
                        onChange={e => setDestinationWorkshop(e.target.value)}
                        className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text-main)]"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => setShowOutsource(false)} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] transition-colors">Cancel</button>
                    <button disabled={advancing} onClick={() => void outsourceRecovery()}
                      className="text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50">
                      {advancing ? 'Publishing RFQ…' : 'Publish Recovery RFQ'}
                    </button>
                  </div>
                </div>
              )}

              {/* Escalate form */}
              {showEscalate && (
                <div className="mt-3 bg-red-500/10 border border-red-500/20 rounded-xl p-3 space-y-2">
                  <p className="text-xs text-red-300 font-semibold">Escalate to</p>
                  <input value={escalateTo} onChange={e => setEscalateTo(e.target.value)} placeholder="e.g. Fleet Manager, Safety Officer…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setShowEscalate(false)} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] transition-colors">Cancel</button>
                    <button disabled={advancing || !escalateTo.trim()} onClick={() => { transition('ESCALATED', { escalationLevel: escalateTo, assignedTo: escalateTo }); setShowEscalate(false); }}
                      className="text-xs font-semibold bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50">
                      {advancing ? '…' : 'Escalate'}
                    </button>
                  </div>
                </div>
              )}

              {/* Resolve form */}
              {showResolve && (
                <div className="mt-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-3 space-y-2">
                  <p className="text-xs text-emerald-300 font-semibold">Resolution Details</p>
                  <textarea value={resolveNote} onChange={e => setResolveNote(e.target.value)} rows={2}
                    placeholder="How was this resolved?"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none resize-none" />
                  <input value={resolveBy} onChange={e => setResolveBy(e.target.value)} placeholder="Resolved by (name)"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                  <div className="flex gap-2">
                    <button onClick={() => setShowResolve(false)} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] transition-colors">Cancel</button>
                    <button disabled={advancing} onClick={() => { transition('RESOLVED', { resolutionNotes: resolveNote, resolvedBy: resolveBy }); setShowResolve(false); }}
                      className="text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50">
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
                ) : detail.notes.map(n => (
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

            {/* Add note */}
            <div className="mt-3 space-y-2">
              <div className="flex gap-2">
                {(['INVESTIGATION', 'ESCALATION', 'UPDATE', 'RESOLUTION'] as const).map(t => (
                  <button key={t} onClick={() => setNoteType(t)}
                    className={`text-[10px] font-semibold px-2 py-1 rounded-lg border transition-colors ${
                      noteType === t ? 'bg-red-500/20 text-red-300 border-red-500/30' : 'bg-[var(--bg-surface)] text-[var(--text-faint)] border-[var(--border-subtle)]'
                    }`}>
                    {t}
                  </button>
                ))}
              </div>
              <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
                placeholder="Add investigation note…"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none resize-none" />
              <div className="flex gap-2">
                <input value={author} onChange={e => setAuthor(e.target.value)} placeholder="Your name"
                  className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none" />
                <button onClick={addNote} disabled={saving || !note.trim()}
                  className="text-xs font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg transition-colors">
                  {saving ? '…' : '+ Note'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
interface StatCounts { active: number; escalated: number; investigating: number; resolved: number; critical: number }
const EMPTY_COUNTS: StatCounts = { active: 0, escalated: 0, investigating: 0, resolved: 0, critical: 0 };
const PAGE_SIZE = 50;

export default function ActiveIncidentsPage() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading,   setLoading]   = useState(true);
  const [search,    setSearch]    = useState('');
  const [typeFilter, setTypeFilter] = useState<IncType | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<IncStatus | 'ACTIVE' | 'ALL'>('ACTIVE');
  const [sevFilter, setSevFilter]   = useState<IncSeverity | 'ALL'>('ALL');
  const [showNew,   setShowNew]   = useState(false);
  const [selected,  setSelected]  = useState<Incident | null>(null);
  const [query,     setQuery]     = useState('');
  const [page,      setPage]      = useState(1);
  const [total,     setTotal]     = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [statCounts, setStatCounts] = useState<StatCounts>(EMPTY_COUNTS);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq  = useRef(0);

  // Search, filters and paging run in SQL (GET /api/incidents?view=list), so
  // older incidents are reachable and the KPI counts cover every incident.
  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        view: 'list', status: statusFilter, severity: sevFilter, type: typeFilter,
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
      setStatCounts(d.counts ?? EMPTY_COUNTS);
      if (typeof d.page === 'number' && d.page !== page) setPage(d.page);
    } catch { /* silent */ }
    finally { if (seq === requestSeq.current) setLoading(false); }
  }, [statusFilter, sevFilter, typeFilter, query, page]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);

  function handleSearch(v: string) {
    setSearch(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setPage(1); setQuery(v.trim()); }, 400);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Management</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">Full workflow: Report → Investigate → Outsource Recovery / Escalate → Resolve → Close</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="text-xs text-[var(--text-muted)] border border-[var(--border-subtle)] px-3 py-2 rounded-xl hover:border-[var(--border-strong)] hover:text-[var(--text-main)] transition-colors">↺</button>
          <button onClick={() => setShowNew(true)}
            className="text-sm font-semibold bg-red-600 hover:bg-red-500 text-white px-4 py-2 rounded-xl transition-colors">
            🚨 Report Incident
          </button>
        </div>
      </div>

      {/* Stats */}
      <StatGrid cols={5}>
        <KpiCard label="Active" value={statCounts.active} icon={AlertCircle} accent="rose" />
        <KpiCard label="Escalated" value={statCounts.escalated} icon={Siren} accent="rose" />
        <KpiCard label="Investigating" value={statCounts.investigating} icon={Search} accent="amber" />
        <KpiCard label="Resolved" value={statCounts.resolved} icon={CheckCircle2} accent="emerald" />
        <KpiCard label="Critical" value={statCounts.critical} icon={AlertTriangle} accent="rose" />
      </StatGrid>

      {/* Critical / Escalated alert banner */}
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
        <input type="text" placeholder="Search by number, description, location…"
          value={search} onChange={e => handleSearch(e.target.value)}
          className="flex-1 min-w-[200px] bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-4 py-2.5 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40" />

        {/* Status filter */}
        <div className="flex gap-1 bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl overflow-hidden p-1">
          {(['ACTIVE', 'ALL', 'RESOLVED', 'CLOSED'] as const).map(s => (
            <button key={s} onClick={() => { setStatusFilter(s); setPage(1); }}
              className={`text-xs px-3 py-1.5 rounded-lg transition-colors font-medium ${
                statusFilter === s ? 'bg-red-500/20 text-red-300' : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}>{s}</button>
          ))}
        </div>

        <select value={sevFilter} onChange={e => { setSevFilter(e.target.value as IncSeverity | 'ALL'); setPage(1); }}
          className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-3 py-2.5 text-sm text-[var(--text-main)] focus:outline-none">
          <option value="ALL">All Severity</option>
          {SEVERITIES.map(s => <option key={s} value={s}>{SEVERITY_CFG[s].icon} {s}</option>)}
        </select>

        <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value as IncType | 'ALL'); setPage(1); }}
          className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-xl px-3 py-2.5 text-sm text-[var(--text-main)] focus:outline-none">
          <option value="ALL">All Types</option>
          {INCIDENT_TYPES.map(t => <option key={t} value={t}>{TYPE_ICON[t]} {t.replace('_', ' ')}</option>)}
        </select>
      </div>

      {/* Incident table */}
      <div className="bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <span className="text-sm text-[var(--text-muted)] font-medium">{total} incident{total !== 1 ? 's' : ''}</span>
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
                  <th className="text-left px-3 py-3">Severity</th>
                  <th className="text-left px-3 py-3">Status</th>
                  <th className="text-left px-3 py-3">Location</th>
                  <th className="text-left px-3 py-3">Date</th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {incidents.map(inc => {
                  const stCfg = STATUS_CFG[inc.status] ?? STATUS_CFG.OPEN;
                  const svCfg = SEVERITY_CFG[inc.severity] ?? SEVERITY_CFG.MEDIUM;
                  return (
                    <tr key={inc.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                      onClick={() => setSelected(inc)}>
                      <td className="px-5 py-3">
                        <p className="text-[var(--text-main)] font-medium text-xs font-mono">{inc.incident_no ?? inc.id.slice(0, 8)}</p>
                        {inc.description && <p className="text-[var(--text-faint)] text-xs mt-0.5 truncate max-w-[200px]">{inc.description}</p>}
                      </td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs">
                        {TYPE_ICON[inc.incident_type] ?? '⚠️'} {inc.incident_type.replace('_', ' ')}
                      </td>
                      <td className="px-3 py-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${svCfg.bg} ${svCfg.color} ${svCfg.border}`}>
                          {svCfg.icon} {svCfg.label}
                        </span>
                        <TriageChip reported={inc.severity} ai={inc.triage_ai_severity} />
                      </td>
                      <td className="px-3 py-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${stCfg.bg} ${stCfg.color} ${stCfg.border}`}>
                          {stCfg.icon} {stCfg.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs max-w-[160px] truncate">{inc.location ?? '—'}</td>
                      <td className="px-3 py-3 text-[var(--text-muted)] text-xs">
                        {new Date(inc.incident_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
                      </td>
                      <td className="px-3 py-3 text-xs" onClick={e => e.stopPropagation()}>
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
        <Pager page={page} pageCount={pageCount} total={total} pageSize={PAGE_SIZE} onPage={setPage} disabled={loading} />
      </div>

      {showNew && <ReportModal onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); load(); }} />}
      {selected && <IncidentDrawer incident={selected} onClose={() => setSelected(null)} onUpdated={load} />}
    </div>
  );
}
