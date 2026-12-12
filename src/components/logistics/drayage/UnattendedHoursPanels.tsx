'use client';

import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';

import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Moon, Truck, Undo2 } from 'lucide-react';
import type { OvernightChainDecision } from '@/lib/logistics/drayage-domain';

interface NeedsNextJob {
  id: string;
  jobCode: string;
  status: string;
  containerNumber: string;
  terminalName: string;
  returnTerminalName?: string | null;
  assignedVehiclePlate: string | null;
  assignedDriverName: string | null;
  pcsTokenStatus?: string | null;
}

export interface UnattendedHoursPanelsProps<T extends NeedsNextJob> {
  /** L2s on their way to the port with a truck but no next job. */
  needsNextJobs: T[];
  onChainNext: (job: T) => void;
  actor?: string;
  /** Bump to reload the overnight decisions (e.g. after the page reloads its data). */
  refreshKey?: number;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}

const fmtDubai = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Dubai',
  });

/**
 * Remain Coupled phase 3, Job Assignment:
 * - Overnight decisions: next L1s the system chained outside dispatcher hours, each with Undo until Container Picked.
 * - Needs next L1: trucks heading to the port on an L2 with no next job, each with Chain Next L1.
 */
export function UnattendedHoursPanels<T extends NeedsNextJob>({
  needsNextJobs,
  onChainNext,
  actor,
  refreshKey,
  onChanged,
  onError,
}: UnattendedHoursPanelsProps<T>) {
  const [decisions, setDecisions] = useState<OvernightChainDecision[]>([]);
  const [undoingId, setUndoingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_overnight_decisions', hours: 24 }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.decisions)) setDecisions(data.decisions);
    } catch {
      // the panel simply stays as it was; the next refresh tries again
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load, refreshKey]);

  const handleUndo = async (d: OvernightChainDecision) => {
    if (
      !window.confirm(
        `Undo ${d.l1JobCode}? It goes back to Pending with no truck, and ${d.vehiclePlate || 'the truck'} is free after ${d.l2JobCode || 'its drop'}.`,
      )
    ) {
      return;
    }
    try {
      setUndoingId(d.l1JobId);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'undo_chained_next_l1', jobId: d.l1JobId, reason: 'overnight auto-chain undone', actor }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not undo the chained job');
      onChanged(`${d.l1JobCode} is back in the queue; ${d.vehiclePlate || 'the truck'} is free after its drop`);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not undo the chained job');
    } finally {
      setUndoingId(null);
    }
  };

  if (decisions.length === 0 && needsNextJobs.length === 0) return null;

  return (
    <div className="grid gap-3 lg:grid-cols-2" data-testid="unattended-hours-panels">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[var(--text-main)] flex items-center gap-1.5">
            <Moon className="w-3.5 h-3.5 text-indigo-400" />
            Overnight decisions (last 24h)
          </h3>
          <span className="text-[10px] text-[var(--text-muted)]">Auto-chained outside dispatcher hours</span>
        </div>
        {decisions.length === 0 ? (
          <div className="text-[11px] text-[var(--text-muted)]">No automatic chains in the last 24 hours.</div>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1" data-testid="overnight-decisions">
            {decisions.map((d) => (
              <div key={d.logId} className="flex items-start justify-between gap-2 p-2 rounded-lg border border-[var(--border-subtle)]">
                <div className="min-w-0 text-[11px]">
                  <div className="font-bold text-[var(--text-main)]">
                    {d.l1JobCode} <span className="font-mono font-normal text-[var(--text-muted)]"><ContainerNo value={d.containerNumber} /></span>
                  </div>
                  <div className="text-[var(--text-muted)] truncate">
                    After {d.l2JobCode || 'L2'} · {d.vehiclePlate || 'truck'} ({d.driverName || 'driver'}) · {fmtDubai(d.decidedAt)}
                  </div>
                  <div className="text-[var(--text-muted)] truncate">
                    {d.terminalName} ➔ {d.warehouseName} · {d.undone ? 'Undone' : d.l1Status.replace(/_/g, ' ')}
                  </div>
                  {d.tokenMissing && !d.undone && (
                    <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 text-[10px] font-bold">
                      🎫 Token missing: book it on {d.l1JobCode}
                    </span>
                  )}
                </div>
                {d.canUndo ? (
                  <button
                    type="button"
                    onClick={() => void handleUndo(d)}
                    disabled={undoingId === d.l1JobId}
                    data-testid="overnight-undo"
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-300 text-[11px] font-bold disabled:opacity-50"
                    title="Put this L1 back in the queue (possible until Container Picked)"
                  >
                    <Undo2 className="w-3 h-3" />
                    {undoingId === d.l1JobId ? 'Undoing…' : 'Undo'}
                  </button>
                ) : (
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)]">{d.undone ? 'Undone' : 'Locked'}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[var(--text-main)] flex items-center gap-1.5">
            <Truck className="w-3.5 h-3.5 text-amber-400" />
            Needs next L1 ({needsNextJobs.length})
          </h3>
          <span className="text-[10px] text-[var(--text-muted)]">Trucks free after their drop</span>
        </div>
        {needsNextJobs.length === 0 ? (
          <div className="text-[11px] text-[var(--text-muted)]">Every truck heading to the port has a next job.</div>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1" data-testid="needs-next-l1">
            {needsNextJobs.map((j) => {
              const awaitingToken = j.status.toUpperCase() === 'AWAITING_TOKEN';
              return (
              <div
                key={j.id}
                className={`flex items-center justify-between gap-2 p-2 rounded-lg border ${
                  awaitingToken ? 'border-amber-400 bg-amber-500/15' : 'border-[var(--border-subtle)]'
                }`}
              >
                <div className="min-w-0 text-[11px]">
                  <div className="font-bold text-[var(--text-main)]">
                    {j.assignedVehiclePlate || 'Truck'} · {j.assignedDriverName || 'driver'}
                  </div>
                  <div className="text-[var(--text-muted)] truncate">
                    {j.jobCode} <span className="font-mono"><ContainerNo value={j.containerNumber} /></span> ➔ {j.returnTerminalName || j.terminalName} ·{' '}
                    {j.status.replace(/_/g, ' ')}
                  </div>
                  {awaitingToken ? (
                    <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-500 text-white text-[10px] font-bold">
                      ⏳ Awaiting Token: driver waiting at the customer, free after the drop
                    </span>
                  ) : (
                    String(j.pcsTokenStatus || '').toUpperCase() === 'MISSING' && (
                      <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 text-[10px] font-bold">
                        🎫 Token missing
                      </span>
                    )
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onChainNext(j)}
                  data-testid="needs-next-chain"
                  className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-300 text-[11px] font-bold"
                >
                  <Link2 className="w-3 h-3" />
                  {awaitingToken ? 'Book Token & Chain' : 'Chain Next L1'}
                </button>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
