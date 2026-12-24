'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { ShieldCheck, Ambulance, Radio, CheckCircle2, Wrench } from 'lucide-react';
import { PageHeader, KpiCard, StatGrid } from '@/components/ui/page-theme';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';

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

export default function AmbulanceCapabilitiesPage() {
  const [units, setUnits] = useState<CapabilityUnit[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<CapabilityUnit | null>(null);
  const [form, setForm] = useState({
    level: 'BLS' as 'BLS' | 'ALS' | 'ICU',
    operationalStatus: 'READY' as CapabilityUnit['operationalStatus'],
    paramedicId: '',
    paramedicCertified: true,
    expiresAt: '',
    equipment: [] as string[],
    zoneId: '',
    notes: '',
  });
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/ambulance/capabilities', { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setUnits(d.units ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useRealtimeChannel(['ambulance:cad'], () => { void load(); });

  useEffect(() => {
    void load();
    fetch('/api/drivers?limit=100')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setDrivers(Array.isArray(d) ? d : d.data ?? d.drivers ?? []); })
      .catch(() => {});
  }, [load]);

  function openEdit(u: CapabilityUnit) {
    setEditing(u);
    setForm({
      level: u.level,
      operationalStatus: u.configured ? u.operationalStatus : 'READY',
      paramedicId: u.paramedicId ?? '',
      paramedicCertified: u.configured ? u.paramedicCertified : true,
      expiresAt: u.expiresAt ? u.expiresAt.slice(0, 10) : '',
      equipment: u.equipment,
      zoneId: u.zoneId ?? '',
      notes: u.notes ?? '',
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      const res = await fetch('/api/ambulance/capabilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: editing.vehicleId,
          ...form,
          paramedicId: form.paramedicId || null,
          expiresAt: form.expiresAt ? new Date(`${form.expiresAt}T23:59:59Z`).toISOString() : null,
          zoneId: form.zoneId || null,
          notes: form.notes || null,
          checkInAvailability: true,
        }),
      });
      const d = await res.json();
      setToast({
        msg: res.ok ? '✅ Capability saved & synced to CAD dispatch pool' : (d.error ?? 'Failed to save'),
        ok: res.ok,
      });
      setTimeout(() => setToast(null), 4000);
      if (res.ok) {
        setEditing(null);
        await load();
      }
    } finally {
      setSaving(false);
    }
  }

  async function removeCap(vehicleId: string) {
    setSaving(true);
    try {
      const res = await fetch(`/api/ambulance/capabilities?vehicleId=${encodeURIComponent(vehicleId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setEditing(null);
        await load();
      }
    } finally {
      setSaving(false);
    }
  }

  const readyCount = units.filter((u) => u.configured && u.operationalStatus === 'READY' && u.paramedicCertified).length;
  const alsIcuCount = units.filter((u) => u.configured && (u.level === 'ALS' || u.level === 'ICU')).length;
  const maintCount = units.filter((u) => u.operationalStatus === 'MAINTENANCE').length;

  return (
    <div className="space-y-6">
      {toast && (
        <div className={`fixed top-6 right-6 z-50 px-5 py-3 rounded-xl border text-sm font-semibold shadow-xl ${
          toast.ok ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-300' : 'bg-red-500/20 border-red-500/30 text-red-300'
        }`}>{toast.msg}</div>
      )}

      <PageHeader
        title="Ambulance Capabilities & Readiness"
        subtitle="BLS / ALS / ICU clinical tiers, on-board medical equipment & paramedic certification gating"
        icon={ShieldCheck}
        accent="emerald"
        actions={
          <>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-3 py-1.5 rounded-full">
              <Radio className="w-3 h-3 animate-pulse" /> Live SSE
            </span>
            <Link href="/ambulance/dispatch"
              className="px-4 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-sm font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]">
              Open CAD Board →
            </Link>
          </>
        }
      />

      <StatGrid cols={4}>
        <KpiCard label="Total Units" value={units.length} icon={Ambulance} accent="blue" />
        <KpiCard label="Certified Ready" value={readyCount} icon={CheckCircle2} accent="emerald" />
        <KpiCard label="ALS / ICU" value={alsIcuCount} icon={ShieldCheck} accent="cyan" />
        <KpiCard label="Maintenance" value={maintCount} icon={Wrench} accent={maintCount > 0 ? 'amber' : 'slate'} />
      </StatGrid>

      <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-4 py-3 text-xs text-emerald-200">
        Auto-Dispatch matches emergencies only against units marked <strong>READY</strong> with{' '}
        <strong>Paramedic Certified = Yes</strong>, unexpired certification, and matching BLS/ALS/ICU equipment tags.
      </div>

      {loading ? (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(3)].map((_, i) => <div key={i} className="h-44 rounded-2xl bg-[var(--bg-surface)]/60 animate-pulse" />)}
        </div>
      ) : units.length === 0 ? (
        <div className="rounded-2xl bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] p-12 text-center text-sm text-[var(--text-faint)]">
          No vehicles with usage = AMBULANCE found in this tenant.
        </div>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {units.map((u) => {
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
                  }`}>{u.configured ? u.level : 'UNCONFIGURED'}</span>
                </div>
                <div className="text-xs space-y-1 text-[var(--text-muted)]">
                  <div>Readiness: <strong className={isReady ? 'text-emerald-400' : 'text-amber-300'}>{u.operationalStatus}</strong> · Crew: {u.paramedicName ?? 'Unassigned'}</div>
                  <div>Certified: <strong>{u.paramedicCertified ? 'Yes' : 'No'}</strong>{u.expiresAt ? ` (exp ${u.expiresAt.slice(0, 10)})` : ''}</div>
                  {u.zoneId && <div>Standby Zone: <strong className="font-mono">{u.zoneId}</strong></div>}
                  <div className="flex flex-wrap gap-1 pt-1">
                    {u.equipment.length > 0
                      ? u.equipment.map((eq) => (
                          <span key={eq} className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-faint)]">{eq.replace('_', ' ')}</span>
                        ))
                      : <span className="text-[10px] text-[var(--text-faint)] italic">No equipment tagged</span>}
                  </div>
                </div>
                <button onClick={() => openEdit(u)}
                  className="w-full py-2 rounded-xl bg-[var(--bg-surface-hover)] hover:brightness-110 border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)]">
                  ⚙️ Configure Capability &amp; Check In
                </button>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setEditing(null)}>
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h2 className="text-[var(--text-main)] font-bold">Configure Ambulance Capability</h2>
                <p className="text-xs text-[var(--text-faint)]">{editing.plateNumber ?? editing.vehicleId.slice(0, 8)}</p>
              </div>
              <button onClick={() => setEditing(null)} className="text-[var(--text-faint)] hover:text-[var(--text-main)] text-xl">✕</button>
            </div>
            <form onSubmit={save} className="px-6 py-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <select value={form.level} onChange={(e) => setForm((f) => ({ ...f, level: e.target.value as 'BLS' | 'ALS' | 'ICU' }))}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                  <option value="BLS">BLS — Basic Life Support</option>
                  <option value="ALS">ALS — Advanced Life Support</option>
                  <option value="ICU">ICU — Critical Care / MICU</option>
                </select>
                <select value={form.operationalStatus} onChange={(e) => setForm((f) => ({ ...f, operationalStatus: e.target.value as CapabilityUnit['operationalStatus'] }))}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                  <option value="READY">READY</option>
                  <option value="BUSY">BUSY</option>
                  <option value="MAINTENANCE">MAINTENANCE</option>
                  <option value="OFFLINE">OFFLINE</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <select value={form.paramedicId} onChange={(e) => setForm((f) => ({ ...f, paramedicId: e.target.value }))}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]">
                  <option value="">— Select crew member —</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>{d.name || [d.first_name, d.last_name].filter(Boolean).join(' ') || d.id.slice(0, 8)}</option>
                  ))}
                </select>
                <input value={form.zoneId} onChange={(e) => setForm((f) => ({ ...f, zoneId: e.target.value }))} placeholder="Standby Zone"
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)]" />
              </div>
              <div className="grid grid-cols-2 gap-3 items-center">
                <label className="flex items-center gap-2 text-xs text-emerald-300 cursor-pointer">
                  <input type="checkbox" checked={form.paramedicCertified} onChange={(e) => setForm((f) => ({ ...f, paramedicCertified: e.target.checked }))} className="accent-emerald-500 w-4 h-4" />
                  Paramedic Certified
                </label>
                <input type="date" value={form.expiresAt} onChange={(e) => setForm((f) => ({ ...f, expiresAt: e.target.value }))}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)]" />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {STANDARD_EQUIPMENT.map((item) => {
                  const active = form.equipment.includes(item);
                  return (
                    <button key={item} type="button"
                      onClick={() => setForm((f) => ({ ...f, equipment: active ? f.equipment.filter((x) => x !== item) : [...f.equipment, item] }))}
                      className={`text-xs px-2.5 py-1.5 rounded-lg border ${
                        active ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 font-semibold' : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                      }`}>
                      {active ? '✓ ' : '+ '}{item.replace('_', ' ')}
                    </button>
                  );
                })}
              </div>
              <textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} rows={2} placeholder="Shift inspection notes…"
                className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-xs text-[var(--text-main)] resize-none" />
              <div className="flex justify-between items-center gap-2">
                {editing.configured ? (
                  <button type="button" disabled={saving} onClick={() => void removeCap(editing.vehicleId)}
                    className="text-xs px-3 py-2 rounded-lg border border-red-500/30 text-red-300 hover:bg-red-500/10">
                    Remove
                  </button>
                ) : <span />}
                <div className="flex gap-2">
                  <button type="button" onClick={() => setEditing(null)} className="text-xs px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)]">Cancel</button>
                  <button type="submit" disabled={saving} className="text-xs font-bold px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40">
                    {saving ? 'Saving…' : 'Save & Check In'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
