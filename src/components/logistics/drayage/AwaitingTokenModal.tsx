'use client';

import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Hourglass, Link2, X } from 'lucide-react';
import { formatAbuDhabiDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import type { ChainL1Candidate } from '@/lib/logistics/drayage-domain';

/**
 * Awaiting Token: the L2 is on its truck at the customer after a coupled Return to Port, and the driver waits
 * there until dispatch books the port token. Step 1 books the L2's token; step 2 (optional) chains the next L1
 * at the same terminal with its own token, so the truck runs a complete L2 → L1 cycle. Either way the L2 moves
 * on to Container Picked and the driver is told to leave for the port.
 */
export interface AwaitingTokenModalProps {
  job: {
    id: string;
    jobCode: string;
    containerNumber: string;
    terminalName?: string | null;
    returnTerminalName?: string | null;
    assignedVehiclePlate?: string | null;
    assignedDriverName?: string | null;
  };
  /** Job code of an L1 already chained after this L2 (planned the evening before or auto-chained). */
  chainedNextCode?: string | null;
  /** Minutes the truck has been waiting, when known. */
  waitingMinutes?: number | null;
  /**
   * Yard container: the L2 has no truck yet (the container was left in the customer's yard). Only its token is
   * booked here; Assign Fleet / Chain follow as usual once it is booked.
   */
  yardContainer?: boolean;
  actor?: string;
  onClose: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}

export function AwaitingTokenModal({
  job,
  chainedNextCode,
  waitingMinutes,
  yardContainer = false,
  actor,
  onClose,
  onDone,
  onError,
}: AwaitingTokenModalProps) {
  const [l2Token, setL2Token] = useState('');
  const showChainStep = !yardContainer;
  const [loading, setLoading] = useState(showChainStep && !chainedNextCode);
  const [submitting, setSubmitting] = useState(false);
  const [candidates, setCandidates] = useState<ChainL1Candidate[]>([]);
  const [terminalName, setTerminalName] = useState(job.returnTerminalName || job.terminalName || '');
  const [pickId, setPickId] = useState('');
  const [l1Token, setL1Token] = useState('');
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, actor }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    },
    [actor],
  );

  // Step 2 candidates: pending L1s collected at the terminal where this L2 drops (best first)
  useEffect(() => {
    if (chainedNextCode || !showChainStep) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await post({ action: 'get_chain_l1_candidates', jobId: job.id });
        if (cancelled) return;
        const list: ChainL1Candidate[] = Array.isArray(data.candidates) ? data.candidates : [];
        setCandidates(list);
        if (data.terminalName) setTerminalName(data.terminalName);
        const best = list.find((c) => c.blockers.length === 0 && c.warnings.length === 0);
        if (best) {
          setPickId(best.jobId);
          setL1Token(best.tokenNumber || '');
        }
      } catch (err) {
        if (!cancelled) onErrorRef.current(err instanceof Error ? err.message : 'Could not load L1 jobs to chain');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [job.id, chainedNextCode, showChainStep, post]);

  const pick = candidates.find((c) => c.jobId === pickId) || null;

  const submit = async (chain: boolean) => {
    const token = l2Token.trim();
    if (!token) {
      onError(`Enter the port token for ${job.jobCode} first`);
      return;
    }
    try {
      setSubmitting(true);
      if (chain && pick) {
        if (!l1Token.trim()) {
          onError(`Enter the port token for ${pick.jobCode} (pickup at ${terminalName || 'the terminal'})`);
          return;
        }
        const data = await post({
          action: 'chain_l2_with_l1',
          jobId: job.id,
          nextL1JobId: pick.jobId,
          l2TokenNumber: token,
          tokenNumber: l1Token.trim(),
        });
        onDone(
          `🎫 ${job.jobCode}: token ${token} booked, driver released to the port. ${data.l1JobCode || pick.jobCode} chained next on ${
            job.assignedVehiclePlate || 'the same truck'
          }`,
        );
      } else {
        await post({ action: 'book_job_token', jobId: job.id, tokenNumber: token });
        if (yardContainer) {
          onDone(`🎫 ${job.jobCode}: token ${token} booked. The L2 is ready to dispatch: use Assign Fleet or Chain`);
          return;
        }
        onDone(
          `🎫 ${job.jobCode}: token ${token} booked, driver released to the port${
            chainedNextCode ? `. Next job: ${chainedNextCode}` : '. Truck is free after the drop'
          }`,
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not book the token');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Book port token"
    >
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-amber-500/50 shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <Hourglass className="w-4 h-4 text-amber-400 animate-pulse" />
              Book Port Token: {job.jobCode}
            </h3>
            {yardContainer ? (
              <p className="text-xs text-[var(--text-muted)] mt-1">
                <span className="font-mono font-bold text-[var(--text-main)]">{job.containerNumber}</span> was left in the
                customer&apos;s yard. Book the port token for the empty return to {terminalName || 'the port'} before
                dispatching a truck to it.
              </p>
            ) : (
            <p className="text-xs text-[var(--text-muted)] mt-1">
              {job.assignedVehiclePlate || 'The truck'}
              {job.assignedDriverName ? ` (${job.assignedDriverName})` : ''} is waiting at the customer with{' '}
              <span className="font-mono font-bold text-[var(--text-main)]"><ContainerNo value={job.containerNumber} /></span>
              {typeof waitingMinutes === 'number' ? ` for ${waitingMinutes} min` : ''}. Booking the token lets the
              driver leave for {terminalName || 'the port'}.
            </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1 rounded-lg hover:bg-[var(--bg-main)] text-[var(--text-muted)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step 1: the L2's own drop token */}
        <div className="space-y-1.5">
          <label htmlFor="awaiting-token-l2" className="text-[11px] font-bold text-[var(--text-main)]">
            1. Port token for {job.jobCode} (drop at {terminalName || 'the terminal'})
          </label>
          <input
            id="awaiting-token-l2"
            data-testid="awaiting-token-l2-input"
            value={l2Token}
            onChange={(e) => setL2Token(e.target.value.toUpperCase())}
            placeholder="DPW-123456"
            autoFocus
            className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] text-sm font-mono text-[var(--text-main)]"
          />
        </div>

        {/* Step 2: chain the truck's next L1 at the same terminal */}
        {showChainStep && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-[var(--text-main)] flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5 text-cyan-400" />
            2. Chain the next L1 for this truck (optional)
          </div>
          {chainedNextCode ? (
            <div className="p-2.5 rounded-lg border border-teal-500/40 bg-teal-500/10 text-[11px] text-teal-200">
              Already chained: <b>{chainedNextCode}</b> runs on this truck after the drop.
            </div>
          ) : loading ? (
            <div className="text-[11px] text-[var(--text-muted)]">Finding L1s at {terminalName || 'the terminal'}…</div>
          ) : candidates.length === 0 ? (
            <div className="p-2.5 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
              No pending L1 is waiting at {terminalName || 'the terminal'}. The truck will be free after the drop.
            </div>
          ) : (
            <>
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1" data-testid="awaiting-token-candidates">
                {candidates.map((c, idx) => {
                  const blocked = c.blockers.length > 0;
                  return (
                    <label
                      key={c.jobId}
                      className={`flex items-start gap-2 p-2.5 rounded-lg border ${
                        blocked
                          ? 'border-[var(--border-subtle)] opacity-50 cursor-not-allowed'
                          : pickId === c.jobId
                            ? 'border-cyan-500 bg-cyan-500/10 cursor-pointer'
                            : 'border-[var(--border-subtle)] hover:border-cyan-500/50 cursor-pointer'
                      }`}
                    >
                      <input
                        type="radio"
                        name="awaiting-token-next-l1"
                        disabled={blocked}
                        checked={pickId === c.jobId}
                        onChange={() => {
                          setPickId(c.jobId);
                          setL1Token(c.tokenNumber || '');
                        }}
                        className="mt-0.5"
                      />
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[var(--text-main)]">
                            {idx === 0 && !blocked && c.warnings.length === 0 ? '⭐ ' : ''}
                            {c.jobCode}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-main)]">
                            <ContainerNo value={c.containerNumber} /> · {c.containerSize} {c.containerType}
                          </span>
                        </span>
                        <span className="block text-[11px] text-[var(--text-muted)] truncate">
                          {c.terminalName} → {c.warehouseName}
                          {c.customerName ? ` · ${c.customerName}` : ''}
                        </span>
                        <span className="block text-[11px] text-[var(--text-muted)]">
                          {c.doExpiryDate ? `DO until ${formatAbuDhabiDate(c.doExpiryDate)}` : 'No DO expiry set'}
                          {c.pcsSlotStart ? ` · Slot ${formatAbuDhabiTime(c.pcsSlotStart)}` : ''}
                        </span>
                        {(c.blockers.length > 0 || c.warnings.length > 0) && (
                          <span className="flex flex-wrap gap-1 mt-1">
                            {c.blockers.map((r) => (
                              <span key={r} className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 text-[10px] font-semibold">
                                ✕ {r}
                              </span>
                            ))}
                            {c.warnings.map((r) => (
                              <span key={r} className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-semibold">
                                ⚠ {r}
                              </span>
                            ))}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
              {pick && (
                <div className="space-y-1">
                  <label htmlFor="awaiting-token-l1" className="text-[11px] font-semibold text-[var(--text-main)]">
                    Port token for {pick.jobCode} (pickup at {terminalName || 'the terminal'})
                  </label>
                  <input
                    id="awaiting-token-l1"
                    data-testid="awaiting-token-l1-input"
                    value={l1Token}
                    onChange={(e) => setL1Token(e.target.value.toUpperCase())}
                    placeholder="DPW-654321"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] text-sm font-mono text-[var(--text-main)]"
                  />
                  {pick.warnings.length > 0 && (
                    <p className="text-[10px] text-amber-300">Chaining accepts: {pick.warnings.join('; ').toLowerCase()}.</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit(false)}
            disabled={submitting}
            data-testid="awaiting-token-book-only"
            className="px-3 py-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 text-amber-300 text-xs font-bold disabled:opacity-50"
          >
            {chainedNextCode || yardContainer ? 'Book token' : 'Book token only'}
          </button>
          {!chainedNextCode && pick && (
            <button
              type="button"
              onClick={() => void submit(true)}
              disabled={submitting}
              data-testid="awaiting-token-book-and-chain"
              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold disabled:opacity-50"
            >
              Book token &amp; chain {pick.jobCode}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
