'use client';

import type React from 'react';
import {
  ArrowUpDown,
  CheckCircle2,
  Sparkles,
  X,
} from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import type { DrayageJob, DrayageTerminal } from './types';

export interface ReturnTerminalModalProps {
  changingReturnTerminalJob: DrayageJob | null;
  setChangingReturnTerminalJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  newReturnTerminalId: string;
  setNewReturnTerminalId: React.Dispatch<React.SetStateAction<string>>;
  terminals: DrayageTerminal[];
  unassignedJobs: DrayageJob[];
  returnTerminalReason: string;
  setReturnTerminalReason: React.Dispatch<React.SetStateAction<string>>;
  submittingReturnTerminal: boolean;
  handleConfirmReturnTerminalChange: () => Promise<void>;
}

export function ReturnTerminalModal({
  changingReturnTerminalJob,
  setChangingReturnTerminalJob,
  newReturnTerminalId,
  setNewReturnTerminalId,
  terminals,
  unassignedJobs,
  returnTerminalReason,
  setReturnTerminalReason,
  submittingReturnTerminal,
  handleConfirmReturnTerminalChange,
}: ReturnTerminalModalProps) {
  if (!changingReturnTerminalJob) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-cyan-500/40 shadow-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <h4 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <ArrowUpDown className="w-4 h-4 text-cyan-400" />
              <span>Change L2 Empty Return Terminal ({changingReturnTerminalJob.jobCode})</span>
            </h4>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              Container <strong className="font-mono text-[var(--text-main)]"><ContainerNo value={changingReturnTerminalJob.containerNumber} /></strong> ({changingReturnTerminalJob.containerSize}) · Consignee: <strong className="text-[var(--text-main)]">{changingReturnTerminalJob.warehouseName}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setChangingReturnTerminalJob(null)}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3.5 text-xs">
          {/* Eligibility Window Banner */}
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-bold text-emerald-300 flex items-center gap-1.5 text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Unlocked Eligibility Window ({changingReturnTerminalJob.jobPhase} · {changingReturnTerminalJob.status})</span>
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Unlocked from <code className="font-mono">EN_ROUTE_WAREHOUSE</code> (post-port exit) through <code className="font-mono">PLACED_AT_RAMP</code> / <code className="font-mono">PLACED_AT_YARD</code> / <code className="font-mono">MT_Reassign to Yard</code>, <code className="font-mono">READY_FOR_PICKUP</code>, and <code className="font-mono">L2 - PENDING</code>.
              </div>
            </div>
          </div>

          {/* Origin vs Current Return Terminal Summary */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] block">
                L1 Origin Pickup Terminal
              </span>
              <strong className="text-xs text-[var(--text-main)] block truncate">
                {changingReturnTerminalJob.originTerminalName || changingReturnTerminalJob.terminalName}
              </strong>
            </div>
            <div className="p-2.5 rounded-xl bg-[var(--bg-main)] border border-cyan-500/30 space-y-0.5">
              <span className="text-[10px] uppercase tracking-wider text-cyan-400 block">
                Current L2 Return Terminal
              </span>
              <strong className="text-xs text-cyan-300 block truncate">
                {changingReturnTerminalJob.returnTerminalName || changingReturnTerminalJob.terminalName}
              </strong>
            </div>
          </div>

          {/* Target L2 Return Terminal Selector */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
              New L2 Empty Return Terminal *
            </label>
            <select
              value={newReturnTerminalId}
              onChange={(e) => setNewReturnTerminalId(e.target.value)}
              className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-cyan-500/40 text-[var(--text-main)] font-semibold outline-none focus:border-cyan-400 text-xs cursor-pointer"
            >
              {terminals.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.code} · {t.emirate})
                </option>
              ))}
            </select>
          </div>

          {/* Live Smart Analysis Impact Preview */}
          {(() => {
            const targetTerm = terminals.find((t) => t.id === newReturnTerminalId);
            if (!targetTerm) return null;
            const matchingOutboundL1 = unassignedJobs.filter(
              (j) =>
                j.jobPhase === 'L1' &&
                j.status === 'PENDING' &&
                !j.trailerDetached &&
                (j.terminalName || '').trim().toLowerCase() === targetTerm.name.trim().toLowerCase(),
            );
            return (
              <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 space-y-1">
                <div className="font-bold text-blue-300 flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                    <span>Smart Analysis Live Impact @ {targetTerm.name}</span>
                  </span>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-blue-500/20 text-blue-300">
                    {matchingOutboundL1.length} Pending L1 Pickup(s)
                  </span>
                </div>
                <p className="text-[10px] text-[var(--text-muted)]">
                  {matchingOutboundL1.length > 0
                    ? `✓ Redirecting L2 return to ${targetTerm.name} unlocks immediate Port Terminal Reload / 3-Leg Daisy-Chain pairing with ${matchingOutboundL1.map((j) => j.jobCode).slice(0, 3).join(', ')} (0.0 km terminal handoff).`
                    : `ℹ️ ${targetTerm.name} currently has 0 pending L1 pickups. Smart Backhaul Hold Advisor will monitor DO free time to prevent an empty return if needed.`}
                </p>
              </div>
            );
          })()}

          {/* Reason / Shipping Line Instruction */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
              Redirection Reason / Shipping Line Instruction (Optional)
            </label>
            <input
              type="text"
              value={returnTerminalReason}
              onChange={(e) => setReturnTerminalReason(e.target.value)}
              placeholder="e.g. Shipping line empty depot redirection / Berth congestion at origin terminal"
              className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] outline-none focus:border-cyan-400 text-xs"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => setChangingReturnTerminalJob(null)}
            className="px-3.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submittingReturnTerminal || !newReturnTerminalId}
            onClick={handleConfirmReturnTerminalChange}
            className="px-4 py-1.5 rounded-lg bg-cyan-600 text-white text-xs font-bold hover:bg-cyan-500 transition-colors shadow-sm disabled:opacity-50"
          >
            {submittingReturnTerminal ? 'Updating Return Terminal...' : 'Confirm Return Terminal Change'}
          </button>
        </div>
      </div>
    </div>
  );
}
