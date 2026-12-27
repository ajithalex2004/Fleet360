'use client';
/**
 * How messages to guardians are going, and whom to phone. Messages go out in
 * the background; the hook polls until every student has a result, or nothing
 * has changed for a while.
 */
import { useEffect, useState } from 'react';

interface Person { id: string; name: string; guardians: Array<{ name: string | null; phone: string | null }> }
interface Progress { students: number; sent: number; notSent: Person[]; waiting: Person[] }
export interface GuardianMessagesState { progress: Progress | null; stalled: boolean; finished: boolean }

const POLL_MS = 2_000;
/** Longer than one student's sends can take when a provider hangs. */
const STALLED_MS = 90_000;

export const plural = (n: number) => `${n} student${n === 1 ? '' : 's'}`;

/** `url` answers with Progress; null while there is nothing to follow. */
export function useGuardianMessages(url: string | null): GuardianMessagesState {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!url) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let lastWaiting = -1;
    let lastChange = Date.now();
    const poll = async () => {
      try {
        const r = await fetch(url);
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
  }, [url]);

  return { progress, stalled, finished: stalled || progress?.waiting.length === 0 };
}

export function GuardianMessages({ messages: { progress, stalled, finished }, told }: {
  messages: GuardianMessagesState;
  /** False when nobody was to be messaged. */
  told: boolean;
}) {
  const toCall = progress ? [...progress.notSent, ...(stalled ? progress.waiting : [])] : [];
  return (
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
          Sent does not always mean received. If it is urgent, phone the guardians as well.
        </p>
      )}
    </>
  );
}
