'use client';
/**
 * Cancels a school bus route, or one trip of it, and shows which guardians were messaged, so the
 * dispatcher knows whom to phone. Messages go out in the background; this
 * polls until every student has a result, or nothing has changed for a while.
 */
import { useEffect, useRef, useState } from 'react';

interface Person { id: string; name: string; guardians: Array<{ name: string | null; phone: string | null }> }
interface Preview { students: number; noContact: number; /** Trips: the date has passed, nobody is messaged. */ past?: boolean }
interface Progress extends Preview { sent: number; notSent: Person[]; waiting: Person[] }

const POLL_MS = 2_000;
/** Longer than one student's sends can take when a provider hangs. */
const STALLED_MS = 90_000;

const plural = (n: number) => `${n} student${n === 1 ? '' : 's'}`;

export function CancelBusDialog({ kind, id, name, inProgress, reasons, onCancelled, onClose }: {
  kind: 'route' | 'trip';
  id: string;
  name: string;
  inProgress: boolean;
  /** Reasons to choose from; the text box then adds details. None is preselected, as guardians read it. */
  reasons?: string[];
  onCancelled: () => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [tell, setTell] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [cancelledAt, setCancelledAt] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stalled, setStalled] = useState(false);
  const [told, setTold] = useState(true);
  const detailsRef = useRef<HTMLTextAreaElement>(null);
  const base = `/api/school-bus/${kind}s/${id}`;
  const url = `${base}/cancellation`;

  useEffect(() => {
    detailsRef.current?.focus();
    fetch(url).then(r => (r.ok ? r.json() : null)).then(setPreview).catch(() => {});
  }, [url]);

  useEffect(() => {
    if (!cancelledAt || !told) return;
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
  }, [cancelledAt, told, url]);

  async function cancel() {
    setSaving(true);
    setError('');
    try {
      const r = await fetch(kind === 'trip' ? `${base}/action` : base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kind === 'trip'
          ? { action: 'cancel', reason, notes: details, notify: tell }
          : { action: 'cancel', reason: details }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.error ?? `The ${kind} was not cancelled`); return; }
      setTold(d.students > 0);
      setCancelledAt(d.cancelledAt);
      onCancelled();
    } catch {
      setError(`Network error. Refresh the page to check whether the ${kind} was cancelled.`);
    } finally {
      setSaving(false);
    }
  }

  const willTell = tell && !preview?.past && preview?.students !== 0;
  const finished = !told || stalled || progress?.waiting.length === 0;
  const toCall = progress ? [...progress.notSent, ...(stalled ? progress.waiting : [])] : [];
  const button = 'px-4 py-2.5 rounded-xl border text-sm font-semibold transition-all disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="cancel-bus-title"
        onKeyDown={e => { if (e.key === 'Escape' && !saving && !cancelledAt) onClose(); }}
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 space-y-4 shadow-2xl">
        <h2 id="cancel-bus-title" className="text-lg font-bold text-[var(--text-main)]">
          {cancelledAt ? `${name} is cancelled` : `Cancel ${name}?`}
        </h2>

        {!cancelledAt ? (
          <>
            {inProgress && (
              <p className="rounded-xl bg-red-500/10 border border-red-500/25 p-3 text-sm text-red-300">
                This bus is on its route, so children may be on board. Speak to the driver first.
              </p>
            )}
            <p className="text-sm text-[var(--text-muted)]">
              {preview?.past
                ? 'This trip’s date has passed, so no guardian will be messaged.'
                : preview?.students === 0
                  ? 'No students are linked to this route, so no guardian will be messaged.'
                  : !tell
                    ? 'No guardian will be messaged. Please make sure no child is waiting for this bus.'
                    : `Guardians of ${preview ? plural(preview.students) : 'every student'} on this route will be told by WhatsApp and email.`}
              {willTell && !!preview?.noContact && ` ${plural(preview.noContact)} of these ${preview.noContact === 1 ? 'has' : 'have'} no guardian phone or email.`}
            </p>
            {kind === 'trip' && !preview?.past && preview?.students !== 0 && (
              <label className="flex items-center gap-2 text-sm text-[var(--text-main)]">
                <input type="checkbox" checked={tell} onChange={e => setTell(e.target.checked)} />
                Tell guardians
              </label>
            )}
            {reasons && (
              <label className="block text-sm text-[var(--text-main)]">
                {willTell ? 'Reason (guardians will see this)' : 'Reason'}
                <select value={reason} onChange={e => setReason(e.target.value)}
                  className="mt-1.5 w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-main)]">
                  <option value="" disabled>Choose a reason</option>
                  {reasons.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
            <label className="block text-sm text-[var(--text-main)]">
              {reasons ? 'Details' : 'Reason'}{willTell && ' (guardians will see this)'}
              <textarea ref={detailsRef} value={details} onChange={e => setDetails(e.target.value)} maxLength={300} rows={3}
                placeholder={reasons ? 'Optional' : 'For example: vehicle breakdown'}
                className="mt-1.5 w-full rounded-xl bg-transparent border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-main)]" />
            </label>
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={onClose} disabled={saving}
                className={`${button} border-[var(--border-subtle)] text-[var(--text-muted)]`}>Keep {kind}</button>
              <button onClick={cancel} disabled={saving || (!!reasons && !reason)}
                className={`${button} bg-red-500/20 border-red-500/30 text-red-400 hover:bg-red-500/30`}>
                {saving ? 'Cancelling…' : willTell ? 'Cancel and tell guardians' : `Cancel ${kind}`}
              </button>
            </div>
          </>
        ) : (
          <>
            <p role="status" className="text-sm text-[var(--text-muted)]">
              {!told
                ? 'No guardian was messaged.'
                : !progress
                ? (stalled ? 'Could not check the messages. Please phone the guardians.' : 'Telling guardians…')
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
