'use client';
/**
 * The SOS warning on every office screen: a red panel and a siren when a
 * driver presses SOS, until someone acknowledges it (for the whole company)
 * or the incident is closed.
 *
 * Shown to people who may view Incidents. Those who may also create incidents can
 * acknowledge; the others can only silence it on their own screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { usePermissions } from '@/contexts/PermissionContext';
import { canOpenModule } from '@/lib/nav/module-visibility';
import { useSiren } from '@/app/incidents/monitor/siren';
import type { SosWarning } from '@/lib/incidents/sos-feed';
import {
  OPEN_INCIDENT_EVENT, SOS_FAILURES_BEFORE_NOTICE, SOS_POLL_MS, isOfficeScreen, pressKey, pressedAgo,
} from '@/lib/incidents/sos-alarm';

const SIREN_EVERY_MS = 6_000;
const SHOWN = 3;

export default function SosAlarm() {
  const pathname = usePathname() ?? '/';
  const { user, tenant, permissions, canView, isAuthenticated } = usePermissions();
  const allowed = isAuthenticated && canView('incidents') && canOpenModule('incidents', {
    roleCode: user?.roleCode, enabledModules: tenant?.enabledModules, permissions, navPermissions: tenant?.navPermissions,
  });
  if (!allowed || !isOfficeScreen(pathname)) return null;
  // Keyed by company and person: switching either starts afresh.
  return <Alarm key={`${tenant?.id}:${user?.id}`} />;
}

function Alarm() {
  const { canCreate } = usePermissions();
  const mayAcknowledge = canCreate('incidents');
  const [warnings, setWarnings] = useState<SosWarning[]>([]);
  const [silenced, setSilenced] = useState<ReadonlySet<string>>(new Set());
  // Once silenced, the panel shrinks to a button so the page can be used.
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);
  const { play, stop, blocked } = useSiren(null);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetch('/api/incidents/sos', { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(String(res.status));
      const d = (await res.json()) as { warnings: SosWarning[] };
      if (mine !== seq.current) return;
      setWarnings(d.warnings);
      setNow(Date.now());
      setFailures(0);
    } catch {
      // Keep what is on screen: a failed check does not mean the SOS is over.
      if (mine === seq.current) setFailures((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    void load();
    // Also while the tab is in the background: that is when the siren matters most.
    const t = setInterval(() => void load(), SOS_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  const sounding = warnings.some((w) => !silenced.has(pressKey(w)));
  useEffect(() => {
    if (!sounding || blocked) return;
    play();
    const t = setInterval(play, SIREN_EVERY_MS);
    return () => { clearInterval(t); stop(); };
  }, [sounding, blocked, play, stop]);

  const hide = () => { setSilenced(new Set(warnings.map(pressKey))); setExpanded(false); };

  const acknowledge = async (w: SosWarning) => {
    setBusy(w.id);
    setError(null);
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(w.id)}/sos-ack`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pressedAt: w.pressedAt }),
      });
      if (res.ok) setWarnings((list) => list.filter((x) => pressKey(x) !== pressKey(w)));
      else if (res.status === 409) setError('The driver has pressed SOS again. Check the new details, then acknowledge.');
      else setError('Could not acknowledge the SOS. Try again.');
    } catch {
      setError('Could not acknowledge the SOS. Check your connection and try again.');
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (warnings.length === 0) {
    if (failures < SOS_FAILURES_BEFORE_NOTICE) return null;
    return (
      <div role="status" className="fixed bottom-4 left-1/2 z-[9990] -translate-x-1/2 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-amber-950 shadow-lg">
        ⚠️ SOS warnings are not updating. Check your connection or reload the page.
      </div>
    );
  }

  if (!sounding && !expanded) {
    return (
      <button type="button" onClick={() => setExpanded(true)} data-testid="sos-alarm-small"
        className="fixed bottom-4 left-1/2 z-[9990] -translate-x-1/2 rounded-full border-2 border-white bg-red-700 px-5 py-2.5 text-sm font-bold text-white shadow-2xl hover:bg-red-600">
        🚨 {warnings.length} SOS not acknowledged · Show
      </button>
    );
  }

  return (
    <section role="alert" aria-label="Driver SOS" data-testid="sos-alarm"
      className="fixed left-1/2 top-3 z-[9990] max-h-[85vh] w-[min(40rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-y-auto rounded-2xl border-2 border-white bg-red-700 text-white shadow-2xl">
      <div className="flex items-center justify-between gap-3 px-4 pt-3">
        <h2 className="text-lg font-extrabold">
          🚨 {warnings.length === 1 ? 'Driver SOS' : `${warnings.length} driver SOS alerts`}
        </h2>
        <button type="button" onClick={hide}
          className="rounded-lg border border-white/60 px-3 py-1.5 text-xs font-semibold hover:bg-white/10">
          {sounding ? '🔇 Silence on this screen' : 'Hide'}
        </button>
      </div>
      {sounding && blocked && <p className="px-4 pt-1 text-xs font-semibold">🔈 Click anywhere to turn on the siren.</p>}
      {error && <p className="mx-4 mt-2 rounded-lg bg-white px-3 py-2 text-xs font-semibold text-red-800">{error}</p>}
      {failures >= SOS_FAILURES_BEFORE_NOTICE && (
        <p className="mx-4 mt-2 rounded-lg bg-amber-300 px-3 py-2 text-xs font-semibold text-amber-950">These details are not updating. Check your connection.</p>
      )}
      <ul className="divide-y divide-white/25 px-4 pb-2">
        {warnings.slice(0, SHOWN).map((w) => (
          <li key={w.id} className="py-3">
            <p className="text-base font-bold">
              {w.medical && '🚑 Medical emergency: '}{w.driverName ?? 'Driver not known'}
            </p>
            <p className="mt-0.5 text-sm">
              Vehicle: <strong>{w.vehicle ?? 'not known'}</strong> · Location: <strong>{w.location ?? 'not available'}</strong>
            </p>
            <p className="mt-0.5 text-xs text-red-50">
              {w.repeated ? 'Pressed again' : 'Pressed'} {pressedAgo(w.pressedAt, now)}{w.incidentNo ? ` · ${w.incidentNo}` : ''}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {mayAcknowledge && (
                <button type="button" disabled={busy !== null} onClick={() => void acknowledge(w)}
                  className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-red-800 hover:bg-red-50 disabled:opacity-60">
                  {busy === w.id ? 'Acknowledging…' : 'Acknowledge'}
                </button>
              )}
              <Link href={`/incidents/active?incident=${encodeURIComponent(w.id)}`}
                onClick={() => window.dispatchEvent(new CustomEvent(OPEN_INCIDENT_EVENT, { detail: w.id }))}
                className="rounded-lg border border-white px-4 py-2 text-sm font-bold hover:bg-white/10">
                Open incident
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {warnings.length > SHOWN && (
        <p className="px-4 pb-3 text-xs font-semibold">
          and {warnings.length - SHOWN} more in <Link href="/incidents/active" className="underline">Active incidents</Link>
        </p>
      )}
    </section>
  );
}
