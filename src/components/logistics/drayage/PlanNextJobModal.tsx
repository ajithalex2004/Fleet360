'use client';

import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, X } from 'lucide-react';
import { formatAbuDhabiDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import type { ChainL1Candidate } from '@/lib/logistics/drayage-domain';

/**
 * Remain Coupled, phase 2: plan the L1 this truck takes after its coupled job returns to the port.
 * The chosen L1 is reserved (nobody else can assign it). When the driver taps Return to Port it is re-checked
 * and chained on the same truck; Move to Yard or a detach releases it.
 */
export interface PlanNextJobModalProps {
  job: {
    id: string;
    jobCode: string;
    containerNumber: string;
    assignedVehiclePlate?: string | null;
    assignedDriverName?: string | null;
    plannedNextL1Id?: string | null;
  };
  /** Job code of the currently planned L1, when known. */
  currentPlanCode?: string | null;
  actor?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}

export function PlanNextJobModal({ job, currentPlanCode, actor, onClose, onSaved, onError }: PlanNextJobModalProps) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [candidates, setCandidates] = useState<ChainL1Candidate[]>([]);
  const [terminalName, setTerminalName] = useState('');
  const [expectedDropAt, setExpectedDropAt] = useState<string | null>(null);
  const [currentPlanId, setCurrentPlanId] = useState<string | null>(job.plannedNextL1Id ?? null);
  const [pickId, setPickId] = useState<string>(job.plannedNextL1Id ?? '');
  const [acceptRisk, setAcceptRisk] = useState(false);
  // Keep the latest error callback without re-running the candidate load on every parent render
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const post = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch('/api/logistics/drayage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, actor }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }, [actor]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await post({ action: 'get_planned_next_candidates', jobId: job.id });
        if (cancelled) return;
        setCandidates(Array.isArray(data.candidates) ? data.candidates : []);
        setTerminalName(data.terminalName || '');
        setExpectedDropAt(data.expectedDropAt || null);
        setCurrentPlanId(data.currentPlanJobId || null);
      } catch (err) {
        if (!cancelled) onErrorRef.current(err instanceof Error ? err.message : 'Could not load L1 jobs to plan');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [job.id, post]);

  const pick = candidates.find((c) => c.jobId === pickId) || null;
  const needsRiskAck = Boolean(pick && pick.warnings.length > 0);
  const currentPlan = candidates.find((c) => c.jobId === currentPlanId) || null;

  const handleSave = async () => {
    if (!pick) {
      onError('Pick the L1 to plan after this job');
      return;
    }
    if (needsRiskAck && !acceptRisk) {
      onError('Tick the box to accept the timing risk, or pick another L1');
      return;
    }
    try {
      setSubmitting(true);
      const data = await post({ action: 'set_planned_next_l1', jobId: job.id, nextL1JobId: pick.jobId, acceptRisk });
      onSaved(`${data.nextL1JobCode || pick.jobCode} planned after ${job.jobCode} and reserved for this truck`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not save the plan');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClear = async () => {
    try {
      setSubmitting(true);
      await post({ action: 'clear_planned_next_l1', jobId: job.id });
      onSaved(`Plan cleared: ${currentPlan?.jobCode || currentPlanCode || 'the L1'} is back in normal dispatch`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not clear the plan');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Plan next job"
    >
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-teal-400" />
              Plan Next Job: after {job.jobCode}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              When the driver taps <b>Return to Port</b>,{' '}
              <span className="font-mono font-bold text-[var(--text-main)]"><ContainerNo value={job.containerNumber} /></span> goes to{' '}
              <span className="font-bold text-[var(--text-main)]">{terminalName || 'the return terminal'}</span> and{' '}
              {job.assignedVehiclePlate || 'the same truck'}
              {job.assignedDriverName ? ` (${job.assignedDriverName})` : ''} then loads the L1 you plan here. The L1 is
              reserved until then; Move to Yard or a detach releases it.
            </p>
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

        {(currentPlan || currentPlanId) && (
          <div className="p-2.5 rounded-lg border border-teal-500/40 bg-teal-500/10 text-[11px] text-teal-200 flex items-center justify-between gap-2">
            <span>
              Planned now: <b>{currentPlan?.jobCode || currentPlanCode || currentPlanId}</b>
              {currentPlan ? ` (${currentPlan.containerNumber})` : ''}
            </span>
            <button
              type="button"
              onClick={() => void handleClear()}
              disabled={submitting}
              data-testid="plan-next-clear"
              className="px-2 py-1 rounded-md border border-rose-500/40 bg-rose-500/15 text-rose-300 text-[10px] font-bold disabled:opacity-50"
            >
              Clear plan
            </button>
          </div>
        )}

        <div className="text-[11px] text-[var(--text-muted)]">
          {expectedDropAt
            ? `Expected drop at ${terminalName}: about ${formatAbuDhabiTime(expectedDropAt)} (after the ETC). Pending, unassigned L1s from that terminal, best first. Greyed-out jobs can't go on this truck.`
            : 'Finding L1s from the return terminal…'}
        </div>

        {loading ? (
          <div className="text-[11px] text-[var(--text-muted)]">Loading…</div>
        ) : candidates.length === 0 ? (
          <div className="p-3 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
            No pending, unassigned L1 is waiting at {terminalName || 'the return terminal'}.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1" data-testid="plan-next-candidates">
            {candidates.map((c, idx) => {
              const blocked = c.blockers.length > 0;
              return (
                <label
                  key={c.jobId}
                  className={`flex items-start gap-2 p-2.5 rounded-lg border ${
                    blocked
                      ? 'border-[var(--border-subtle)] opacity-50 cursor-not-allowed'
                      : pickId === c.jobId
                        ? 'border-teal-500 bg-teal-500/10 cursor-pointer'
                        : 'border-[var(--border-subtle)] hover:border-teal-500/50 cursor-pointer'
                  }`}
                >
                  <input
                    type="radio"
                    name="plan-next-l1"
                    disabled={blocked}
                    checked={pickId === c.jobId}
                    onChange={() => {
                      setPickId(c.jobId);
                      setAcceptRisk(false);
                    }}
                    className="mt-0.5"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[var(--text-main)]">
                        {idx === 0 && !blocked && c.warnings.length === 0 ? '⭐ ' : ''}
                        {c.jobCode}
                        {c.jobId === currentPlanId ? ' (planned)' : ''}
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
        )}

        {needsRiskAck && pick && (
          <label className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={acceptRisk}
              onChange={(e) => setAcceptRisk(e.target.checked)}
              className="mt-0.5"
              data-testid="plan-next-accept-risk"
            />
            <span>Plan {pick.jobCode} anyway: {pick.warnings.join('; ').toLowerCase()}.</span>
          </label>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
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
            onClick={() => void handleSave()}
            disabled={submitting || !pick || (needsRiskAck && !acceptRisk)}
            data-testid="plan-next-save"
            className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {submitting ? 'Saving…' : pick && pick.jobId === currentPlanId ? 'Keep plan' : 'Plan & reserve'}
          </button>
        </div>
      </div>
    </div>
  );
}
