'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Link2, Lock } from 'lucide-react';
import type { ChainL1Candidate, CoupledDispatchMode } from '@/lib/logistics/drayage-domain';
import type { DrayageJob } from './types';

/** Timing check of the next L1 behind a coupled job. Dispatch waits for it, and for the risk tick when needed. */
export interface CoupledNextCheck {
  loading: boolean;
  blockers: string[];
  warnings: string[];
}

export interface CoupledTruckSectionProps {
  job: DrayageJob;
  nextJob: DrayageJob;
  mode: CoupledDispatchMode;
  hasMoreLegs: boolean;
  check: CoupledNextCheck;
  onCheck: (check: CoupledNextCheck) => void;
  acceptRisk: boolean;
  setAcceptRisk: (accept: boolean) => void;
}

/** Replaces the truck / driver / chassis pickers when the job is a coupled L1: they are locked to its own. */
export function CoupledTruckSection({
  job,
  nextJob,
  mode,
  hasMoreLegs,
  check,
  onCheck,
  acceptRisk,
  setAcceptRisk,
}: CoupledTruckSectionProps) {
  const [failed, setFailed] = useState('');
  const needsCheck = mode === 'RETURN_TO_PORT' || mode === 'PLAN_NEXT';

  useEffect(() => {
    setFailed('');
    if (!needsCheck) {
      onCheck({ loading: false, blockers: [], warnings: [] });
      return;
    }
    let cancelled = false;
    onCheck({ loading: true, blockers: [], warnings: [] });
    (async () => {
      try {
        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get_planned_next_candidates', jobId: job.id }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not check the next L1');
        if (cancelled) return;
        const next = (data.candidates as ChainL1Candidate[] | undefined)?.find((c) => c.jobId === nextJob.id);
        onCheck({
          loading: false,
          blockers: next
            ? next.blockers
            : [`no longer a pending, unassigned L1 at ${data.terminalName || 'the return terminal'}`],
          warnings: next?.warnings ?? [],
        });
      } catch (err) {
        // The server repeats every check on confirm, so a failed preview only shows the message
        if (cancelled) return;
        setFailed(err instanceof Error ? err.message : 'Could not check the next L1');
        onCheck({ loading: false, blockers: [], warnings: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [job.id, nextJob.id, needsCheck, onCheck]);

  const isExport = job.shipmentType === 'EXPORT';
  const explanation =
    mode === 'RETURN_TO_PORT'
      ? `${isExport ? 'Loading' : 'Unloading'} is complete. Confirming closes ${job.jobCode}, starts its L2 on this truck, then chains ${nextJob.jobCode}.`
      : mode === 'PLAN_NEXT'
        ? `${job.jobCode} is still at the customer. Confirming reserves ${nextJob.jobCode} for this truck; it starts when the driver taps Return to Port.${
            hasMoreLegs ? ' Later legs are not reserved: dispatch them once this truck has left.' : ''
          }`
        : `The empty container goes straight to ${nextJob.jobCode} on this truck, without returning to the port.`;

  return (
    <div data-testid="coupled-truck-lock" className="p-3.5 rounded-xl bg-teal-500/10 border border-teal-500/30 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold text-teal-300 flex items-center gap-1.5">
          <Link2 className="w-4 h-4" />
          Coupled on L1 ({job.jobCode})
        </span>
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-teal-300">
          <Lock className="w-3 h-3" />
          Locked
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {[
          ['Prime Mover', job.assignedVehiclePlate],
          ['Driver', job.assignedDriverName],
          ['Chassis', job.assignedTrailerPlate],
        ].map(([label, value]) => (
          <div key={label} className="p-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
            <div className="text-[10px] text-[var(--text-muted)]">{label}</div>
            <div className="font-bold text-[var(--text-main)] truncate">{value || 'Not set'}</div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-[var(--text-main)]">{explanation}</p>
      <p className="text-[10px] text-[var(--text-muted)]">To use another truck, detach the trailer first.</p>

      {check.loading && <p className="text-[11px] text-[var(--text-muted)]">Checking {nextJob.jobCode}...</p>}
      {failed && <p className="text-[11px] text-amber-300">{failed}</p>}
      {check.blockers.length > 0 && (
        <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] font-semibold flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{nextJob.jobCode} can&apos;t follow this job: {check.blockers.join('; ')}</span>
        </div>
      )}
      {check.blockers.length === 0 && check.warnings.length > 0 && (
        <label className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-semibold flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={acceptRisk} onChange={(e) => setAcceptRisk(e.target.checked)} />
          <span>Accept the timing risk: {check.warnings.join('; ')}</span>
        </label>
      )}
    </div>
  );
}
