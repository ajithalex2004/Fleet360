'use client';
/**
 * Incidents › My settings (IMS guide Setting(s)): the signed-in user's
 * default page (opened when they first enter Incidents in a session) and
 * time zone (times shown in Incidents and the reports' days and shifts).
 * Personal: each user has their own.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { DEFAULT_PAGES, type DefaultPage } from '@/lib/incidents/user-settings';
import { useIncidentPrefs } from '../prefs';

// Fallback when the browser can't list zones (Intl.supportedValuesOf is 2022+).
const COMMON_ZONES = [
  'Asia/Dubai', 'Asia/Riyadh', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Kuwait', 'Asia/Muscat', 'Asia/Karachi', 'Asia/Kolkata',
  'Asia/Manila', 'Asia/Singapore', 'Africa/Cairo', 'Europe/London', 'Europe/Paris', 'America/New_York', 'UTC',
];

function allZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list?.length) return list.includes('UTC') ? list : [...list, 'UTC'];
  } catch { /* fall back */ }
  return COMMON_ZONES;
}

function offsetLabel(zone: string, at: Date): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value;
    return part ? part.replace('GMT', 'UTC') : '';
  } catch { return ''; }
}

export default function IncidentSettingsPage() {
  const prefs = useIncidentPrefs();
  const [page, setPage] = useState<DefaultPage>('dashboard');
  const [zone, setZone] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => new Date());
  const zones = useMemo(allZones, []);
  const browser = useMemo(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } }, []);

  useEffect(() => {
    if (!prefs.loaded) return;
    setPage(prefs.defaultPage);
    setZone(prefs.timeZone ?? '');
  }, [prefs.loaded, prefs.defaultPage, prefs.timeZone]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);

  const previewZone = zone || browser;
  const preview = (() => {
    try { return new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'medium', timeZone: previewZone }).format(now); } catch { return ''; }
  })();

  async function save() {
    setSaving(true); setMsg(null);
    try {
      const res = await fetch('/api/incidents/preferences', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPage: page, timeZone: zone || null }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ ok: false, text: d.error ?? 'Save failed' }); return; }
      await prefs.reload();
      setMsg({ ok: true, text: 'Saved. Times across Incidents now use this zone.' });
    } finally { setSaving(false); }
  }

  const field = 'w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none focus:border-red-500/40 disabled:opacity-60';

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">My settings</h1>
        <p className="text-[var(--text-muted)] text-xs mt-0.5">Your own Incidents settings. Other users keep theirs.</p>
      </div>

      {prefs.loaded && !prefs.editable && (
        <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">
          Saving settings needs database migration 20261227090000_incident_attachments_settings. Until then Incidents opens on the
          Dashboard and shows times in your browser&apos;s zone.
        </p>
      )}

      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-5 space-y-2">
        <label className="block text-sm font-semibold text-[var(--text-main)]" htmlFor="default-page">Default page</label>
        <p className="text-xs text-[var(--text-muted)]">Opened when you first come to Incidents in a browser session. The Dashboard stays one click away.</p>
        <select id="default-page" value={page} disabled={!prefs.editable} onChange={(e) => setPage(e.target.value as DefaultPage)} className={field}>
          {DEFAULT_PAGES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </section>

      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-5 space-y-2">
        <label className="block text-sm font-semibold text-[var(--text-main)]" htmlFor="time-zone">Time zone</label>
        <p className="text-xs text-[var(--text-muted)]">Used for every time shown in Incidents, and for the days, hours and shifts in the reports.</p>
        <select id="time-zone" value={zone} disabled={!prefs.editable} onChange={(e) => setZone(e.target.value)} className={field}>
          <option value="">This browser&apos;s zone ({browser} {offsetLabel(browser, now)})</option>
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')} {offsetLabel(z, now)}</option>)}
        </select>
        <p className="text-xs text-[var(--text-faint)]">Now in {previewZone}: <span className="text-[var(--text-main)]">{preview}</span></p>
      </section>

      <div className="flex items-center gap-3">
        <button onClick={() => void save()} disabled={!prefs.editable || saving}
          className="text-sm font-semibold px-4 py-2 rounded-lg bg-red-600 text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save settings'}</button>
        {msg && <span className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-red-300'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
