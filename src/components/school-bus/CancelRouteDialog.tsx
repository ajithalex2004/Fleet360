'use client';
/**
 * Cancels a school bus route and shows which guardians were messaged, so the
 * dispatcher knows whom to phone. Messages go out in the background; this
 * polls until every student has a result, or nothing has changed for a while.
 */
import { useEffect, useRef, useState } from 'react';

interface Person { id: string; name: string; guardians: Array<{ name: string | null; phone: string | null }> }
interface Preview { students: number; noContact: number }
interface Progress extends Preview { sent: number; notSent: Person[]; waiting: Person[] }

const POLL_MS = 2_000;
/** Longer than one student's sends can take when a provider hangs. */
const STALLED_MS = 90_000;

const plural = (n: number) => `${n} student${n === 1 ? '' : 's'}`;

export function CancelRouteDialog({ route, onCancelled, onClose }: {
  route: { id: string; name: string; status: string };
  onCancelled: () => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [cancelledAt, setCancelledAt] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stalled, setStalled] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const url = `/api/school-bus/routes/${route.id}/cancellation`;

  useEffect(() => {
    reasonRef.current?.focus();
    fetch(url).then(r => (r.ok ? r.json() : null)).then(setPreview).catch(() => {});
  }, [url]);

  useEffect(() => {
    if (!cancelledAt) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let lastWaiting = -1;
    let lastChange = Date.now();
    const poll = async () => {
      try {
        const r = await fetch(`${url}?since=${encodeURIComponent(cancelledAt)}`);
        if (stopped) return;
        if (r.ok) {
          const p: Progress = await r.json();
          if (stopped) return;
          setProgress(p);
          if (p.waiting.length === 0) return;
          if (p.waiting.length !== lastWaiting) { lastWaiting = p.waiting.length; lastChange = Date.now(); }
        }
      } catch { /* try again below */ }
      if (stopped) return;
      if (Date.now() - lastChange > STALLED_MS) { setStalled(true); return; }
      timer = setTimeout(poll, POLL_MS);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [cancelledAt, url]);

  async function cancelRoute() {
    setSaving(true);
    setError('');
    try {
      const r = await fetch(`/api/school-bus/routes/${route.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.error ?? 'The route was not cancelled'); return; }
      setCancelledAt(d.cancelledAt);
      onCancelled();
    } catch {
      setError('Network error. Refresh the board to check whether the route was cancelled.');
    } finally {
      setSaving(false);
    }
  }

  const finished = stalled || progress?.waiting.length === 0;
  const toCall = progress ? [...progress.notSent, ...(stalled ? progress.waiting : [])] : [];
  const button = 'px-4 py-2.5 rounded-xl border text-sm font-semibold transition-all disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="cancel-route-title"
        onKeyDown={e => { if (e.key === 'Escape' && !saving && !cancelledAt) onClose(); }}
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 space-y-4 shadow-2xl">
        <h2 id="cancel-route-title" className="text-lg font-bold text-[var(--text-main)]">
          {cancelledAt ? `${route.name} is cancelled` : `Cancel ${route.name}?`}
        </h2>

        {!cancelledAt ? (
          <>
            {route.status === 'IN_PROGRESS' && (
              <p className="rounded-xl bg-red-500/10 border border-red-500/25 p-3 text-sm text-red-300">
                This bus is on its route, so children may be on board. Speak to the driver first.
              </p>
            )}
            <p className="text-sm text-[var(--text-muted)]">
              {preview?.students === 0
                ? 'No students are linked to this route, so no guardian will be messaged.'
                : `Guardians of ${preview ? plural(preview.students) : 'every student'} on this route will be told by WhatsApp and email.`}
              {!!preview?.noContact && ` ${plural(preview.noContact)} of these ${preview.noContact === 1 ? 'has' : 'have'} no guardian phone or email.`}
            </p>
            <label className="block text-sm text-[var(--text-main)]">
              Reason (guardians will see this)
              <textarea ref={reasonRef} value={reason} onChange={e => setReason(e.target.value)} maxLength={300} rows={3}
                placeholder="For example: vehicle breakdown"
                className="mt-1.5 w-full rounded-xl bg-transparent border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-main)]" />
            </label>
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={onClose} disabled={saving}
                className={`${button} border-[var(--border-subtle)] text-[var(--text-muted)]`}>Keep route</button>
              <button onClick={cancelRoute} disabled={saving}
                className={`${button} bg-red-500/20 border-red-500/30 text-red-400 hover:bg-red-500/30`}>
                {saving ? 'Cancelling…' : preview?.students === 0 ? 'Cancel route' : 'Cancel and tell guardians'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p role="status" className="text-sm text-[var(--text-muted)]">
              {!progress
                ? (stalled ? 'Could not check the messages. Please phone the guardians.' : 'Telling guardians…')
                : progress.students === 0
                  ? 'No students are linked to this route, so no guardian was messaged.'
                  : `${finished ? 'Message sent' : 'Telling guardians… sent'} for ${progress.sent} of ${plural(progress.students)}.`}
            </p>
            {toCall.length > 0 && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 p-3 text-sm">
                <p className="font-semibold text-red-300">Please phone these guardians. No message was confirmed as sent.</p>
                <ul className="mt-2 space-y-2">
                  {toCall.map(p => (
                    <li key={p.id} className="text-[var(--text-main)]">
                      {p.name}
                      <span className="block text-xs text-[var(--text-muted)]">
                        {p.guardians.map(g => [g.name, g.phone ?? 'no phone'].filter(Boolean).join(': ')).join(' · ') || 'No guardian details saved'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!!progress?.sent && finished && (
              <p className="text-xs text-[var(--text-muted)]">
                Sent does not always mean received. If the bus was due soon, phone the guardians as well.
              </p>
            )}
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
