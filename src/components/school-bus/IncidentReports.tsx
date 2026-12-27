'use client';
/**
 * Drivers' incident reports waiting for the office, shown at the top of the
 * Dispatch Board and Trips pages. Guardians are told only when someone with
 * School Bus "approve" sends a message from here; others do not see this.
 */
import { useCallback, useEffect, useState } from 'react';
import { usePermissions } from '@/contexts/PermissionContext';
import { GuardianMessages, plural, useGuardianMessages } from '@/components/school-bus/GuardianMessages';

interface Report {
  id: string;
  tripCode: string | null;
  routeName: string | null;
  reportedAt: string;
  severity: string | null;
  text: string | null;
}

const REFRESH_MS = 30_000;
const MAX_TEXT = 1000;

const tripName = (r: Report) => [r.routeName ?? 'Trip', r.tripCode].filter(Boolean).join(' · ');
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai',
});

export function IncidentReports() {
  const allowed = usePermissions().canApprove('school-bus');
  const [reports, setReports] = useState<Report[]>([]);
  const [failed, setFailed] = useState(false);
  const [reviewing, setReviewing] = useState<Report | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/school-bus/incidents');
      // A driver login holding "approve" is refused by the server: show nothing.
      if (r.status === 403) { setReports([]); setFailed(false); return; }
      setFailed(!r.ok);
      if (r.ok) setReports((await r.json()).reports ?? []);
    } catch { setFailed(true); }
  }, []);

  useEffect(() => {
    if (!allowed) return;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [allowed, load]);

  if (!allowed) return null;
  return (
    <>
      {failed && (
        <p role="alert" className="rounded-2xl bg-red-500/10 border border-red-500/30 px-5 py-3 text-sm text-red-300">
          Could not check for new incident reports. Trying again every 30 seconds.
        </p>
      )}
      {reports.length > 0 && (
        <section aria-label="Incident reports" className="rounded-2xl bg-red-500/10 border border-red-500/40 p-5 space-y-3">
          <p className="font-semibold text-red-300">
            {reports.length === 1 ? '1 incident report needs' : `${reports.length} incident reports need`} a decision. Guardians have not been told.
          </p>
          <ul className="space-y-2">
            {reports.map(r => (
              <li key={r.id} className="flex items-start justify-between gap-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3">
                <div className="min-w-0 text-sm">
                  <p className="font-semibold text-[var(--text-main)]">{tripName(r)}</p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {when(r.reportedAt)}{r.severity && ` · Severity: ${r.severity.toLowerCase()}`}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[var(--text-main)]">{r.text || 'No description'}</p>
                </div>
                <button onClick={() => setReviewing(r)}
                  className="flex-shrink-0 px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/30 text-red-300 text-sm font-semibold hover:bg-red-500/30">
                  Review
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {reviewing && <ReviewDialog key={reviewing.id} report={reviewing} onDecided={load} onClose={() => setReviewing(null)} />}
    </>
  );
}

function ReviewDialog({ report, onDecided, onClose }: { report: Report; onDecided: () => void; onClose: () => void }) {
  const url = `/api/school-bus/incidents/${report.id}/approval`;
  const [preview, setPreview] = useState<{ students: number; noContact: number } | null>(null);
  const [text, setText] = useState((report.text ?? '').slice(0, MAX_TEXT));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** Set once decided here: how many students' guardians are being messaged. */
  const [students, setStudents] = useState<number | null>(null);
  const messages = useGuardianMessages(students ? url : null);

  useEffect(() => {
    fetch(url).then(r => (r.ok ? r.json() : null)).then(setPreview).catch(() => {});
  }, [url]);

  async function decide(decision: 'send' | 'dismiss') {
    setSaving(true);
    setError('');
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, text }),
      });
      const d = await r.json();
      if (r.ok || r.status === 409) onDecided();
      if (!r.ok) { setError(d.error ?? 'The decision was not saved'); return; }
      setStudents(d.students);
    } catch {
      setError('Network error. Close this and check whether the report is still listed.');
    } finally {
      setSaving(false);
    }
  }

  const decided = students !== null;
  const finished = !students || messages.finished;
  const nobody = preview?.students === 0;
  const button = 'px-4 py-2.5 rounded-xl border text-sm font-semibold transition-all disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="incident-title"
        onKeyDown={e => { if (e.key === 'Escape' && !saving && !decided) onClose(); }}
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 space-y-4 shadow-2xl">
        <h2 id="incident-title" className="text-lg font-bold text-[var(--text-main)]">Incident on {tripName(report)}</h2>
        {!decided ? (
          <>
            <div className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
              <p className="text-xs text-[var(--text-muted)]">Driver’s report, {when(report.reportedAt)}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-[var(--text-main)]">{report.text || 'No description'}</p>
            </div>
            <label className="block text-sm text-[var(--text-main)]">
              Message to guardians
              <textarea autoFocus value={text} onChange={e => setText(e.target.value)} maxLength={MAX_TEXT} rows={4}
                className="mt-1.5 w-full rounded-xl bg-transparent border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-main)]" />
            </label>
            <p className="text-sm text-[var(--text-muted)]">
              {nobody
                ? 'No students are due on this trip, so no guardian can be messaged.'
                : `Your text goes into the incident message, sent by WhatsApp and email to guardians of ${preview ? plural(preview.students) : 'every student'} on this route. Excused students are left out.`}
              {!!preview?.noContact && ` ${preview.noContact} of them ${preview.noContact === 1 ? 'has' : 'have'} no guardian phone or email saved.`}
            </p>
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button onClick={onClose} disabled={saving}
                className={`${button} border-[var(--border-subtle)] text-[var(--text-muted)]`}>Decide later</button>
              <button onClick={() => decide('dismiss')} disabled={saving}
                className={`${button} border-[var(--border-subtle)] text-[var(--text-main)]`}>Don’t tell guardians</button>
              <button onClick={() => decide('send')} disabled={saving || nobody || !text.trim()}
                className={`${button} bg-red-500/20 border-red-500/30 text-red-300 hover:bg-red-500/30`}>
                {saving ? 'Saving…' : 'Send to guardians'}
              </button>
            </div>
          </>
        ) : (
          <>
            <GuardianMessages messages={messages} told={students > 0} />
            <div className="flex justify-end">
              <button onClick={onClose} className={`${button} border-[var(--border-subtle)] text-[var(--text-main)]`}>
                {finished ? 'Done' : 'Close (messages keep sending)'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
