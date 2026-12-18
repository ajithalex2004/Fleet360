'use client';

import type React from 'react';
import { X, Zap } from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatAbuDhabiDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import type {
  DrayageJob,
  DrayageTrailer,
  MappedDriver,
  MappedVehicle,
} from './types';
import type { MergeNextL1Candidate } from '@/lib/logistics/drayage-domain';

export interface MergeJobsModalProps {
  mergeJob: DrayageJob | null;
  mergeReturnTerminal: string;
  closeMerge: () => void;
  mergeVehicleId: string;
  setMergeVehicleId: React.Dispatch<React.SetStateAction<string>>;
  vehicles: MappedVehicle[];
  drivers: MappedDriver[];
  setMergeDriverId: React.Dispatch<React.SetStateAction<string>>;
  primeMovers: MappedVehicle[];
  mergeDriverId: string;
  mergeTrailerId: string;
  setMergeTrailerId: React.Dispatch<React.SetStateAction<string>>;
  trailers: DrayageTrailer[];
  mergeToken: string;
  setMergeToken: React.Dispatch<React.SetStateAction<string>>;
  mergeSlotStartHour: number;
  setMergeSlotStartHour: React.Dispatch<React.SetStateAction<number>>;
  formatShortHourAmPm: (hour24: number) => string;
  formatTwoHourWindowLabel: (startHour: number) => string;
  mergeWithNextL1: boolean;
  setMergeWithNextL1: React.Dispatch<React.SetStateAction<boolean>>;
  mergeExpectedDropAt: string | null;
  mergeCandidatesLoading: boolean;
  mergeCandidates: MergeNextL1Candidate[];
  mergeNextL1Id: string;
  setMergeNextL1Id: React.Dispatch<React.SetStateAction<string>>;
  setMergeNextL1Token: React.Dispatch<React.SetStateAction<string>>;
  mergeNextL1Token: string;
  mergeSubmitting: boolean;
  handleConfirmMerge: () => Promise<void>;
}

export function MergeJobsModal({
  mergeJob,
  mergeReturnTerminal,
  closeMerge,
  mergeVehicleId,
  setMergeVehicleId,
  vehicles,
  drivers,
  setMergeDriverId,
  primeMovers,
  mergeDriverId,
  mergeTrailerId,
  setMergeTrailerId,
  trailers,
  mergeToken,
  setMergeToken,
  mergeSlotStartHour,
  setMergeSlotStartHour,
  formatShortHourAmPm,
  formatTwoHourWindowLabel,
  mergeWithNextL1,
  setMergeWithNextL1,
  mergeExpectedDropAt,
  mergeCandidatesLoading,
  mergeCandidates,
  mergeNextL1Id,
  setMergeNextL1Id,
  setMergeNextL1Token,
  mergeNextL1Token,
  mergeSubmitting,
  handleConfirmMerge,
}: MergeJobsModalProps) {
  if (!mergeJob) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Merge Jobs"
    >
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <Zap className="w-4 h-4 text-teal-400" />
              Merge Jobs: {mergeJob.jobCode} → Direct to Port
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              Container <span className="font-mono font-bold text-[var(--text-main)]"><ContainerNo value={mergeJob.containerNumber} /></span> is
              collected at the {mergeJob.warehouseName} ramp and taken straight to{' '}
              <span className="font-bold text-[var(--text-main)]">{mergeReturnTerminal || mergeJob.terminalName}</span>, with no yard
              shunt. The L1 closes and its L2 is created and assigned to this truck now.
            </p>
          </div>
          <button type="button" onClick={closeMerge} className="p-1 rounded-lg hover:bg-[var(--bg-main)]" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div className="space-y-1">
            <label className="font-semibold text-[var(--text-muted)]">Prime Mover *</label>
            <SearchableSelect
              value={mergeVehicleId}
              onChange={(val) => {
                setMergeVehicleId(val);
                const veh = vehicles.find((v) => v.id === val);
                const drv =
                  (veh?.assignedDriverId ? drivers.find((d) => d.id === veh.assignedDriverId) : null) ||
                  drivers.find((d) => d.assignedVehicleId === val);
                if (drv) setMergeDriverId(drv.id);
              }}
              options={primeMovers.map((v) => ({
                value: v.id,
                label: `${v.plateNumber} · ${v.make} ${v.model}`,
                sublabel: v.status === 'ON_DRAYAGE_TRIP' ? 'On a drayage trip' : 'Available',
                badge: v.status === 'ON_DRAYAGE_TRIP' ? 'Busy' : 'Free',
              }))}
              placeholder="Select prime mover"
            />
          </div>
          <div className="space-y-1">
            <label className="font-semibold text-[var(--text-muted)]">Driver *</label>
            <SearchableSelect
              value={mergeDriverId}
              onChange={(val) => setMergeDriverId(val)}
              options={drivers.map((d) => ({ value: d.id, label: d.fullName, sublabel: d.status, badge: d.complianceOk ? 'OK' : 'Check' }))}
              placeholder="Select driver"
            />
          </div>
          <div className="space-y-1">
            <label className="font-semibold text-[var(--text-muted)]">Chassis / Trailer *</label>
            <SearchableSelect
              value={mergeTrailerId}
              onChange={(val) => setMergeTrailerId(val)}
              options={trailers.map((t) => ({
                value: t.id,
                label: `${t.plateNumber} · ${t.trailerType}`,
                sublabel: `Master: ${t.masterStatus}`,
                badge: t.operationalStatus,
              }))}
              placeholder="Select chassis"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-muted)]">
                Port Token for the L2 (drop) <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={mergeToken}
                onChange={(e) => setMergeToken(e.target.value.toUpperCase())}
                placeholder="Required"
                data-testid="merge-l2-token"
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono outline-none focus:border-teal-500"
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-muted)]">Token Slot (2 hrs)</label>
              <select
                value={mergeSlotStartHour}
                onChange={(e) => setMergeSlotStartHour(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] outline-none focus:border-teal-500"
              >
                {Array.from({ length: 24 }, (_, hr) => (
                  <option key={hr} value={hr}>
                    {formatShortHourAmPm(hr)} ({formatTwoHourWindowLabel(hr)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Optional: Merge + Next L1 */}
          <label className="flex items-start gap-2 p-3 rounded-xl border border-teal-500/30 bg-teal-500/5 cursor-pointer">
            <input
              type="checkbox"
              checked={mergeWithNextL1}
              onChange={(e) => setMergeWithNextL1(e.target.checked)}
              className="mt-0.5"
              data-testid="merge-next-l1-toggle"
            />
            <span>
              <span className="font-bold text-[var(--text-main)]">Then continue with an L1 import (Merge + Next L1)</span>
              <span className="block text-[11px] text-[var(--text-muted)] mt-0.5">
                After dropping at {mergeReturnTerminal || 'the terminal'}, the same truck collects the next L1 from that
                terminal. Both jobs are linked and leave Smart Analysis.
              </span>
            </span>
          </label>

          {mergeWithNextL1 && (
            <div className="space-y-2">
              <div className="text-[11px] text-[var(--text-muted)]">
                {mergeExpectedDropAt
                  ? `Expected drop at ${mergeReturnTerminal}: about ${formatAbuDhabiTime(mergeExpectedDropAt)}. Showing unassigned L1s from that terminal that fit this chassis, with a valid DO and a slot after the drop (best first).`
                  : 'Finding L1s from the same terminal…'}
              </div>
              {mergeCandidatesLoading ? (
                <div className="text-[11px] text-[var(--text-muted)]">Loading…</div>
              ) : mergeCandidates.length === 0 ? (
                <div className="p-3 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                  No unassigned L1 from {mergeReturnTerminal || 'this terminal'} fits this chassis with a valid DO and token slot
                  after the expected drop. You can still merge on its own.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                  {mergeCandidates.map((c, idx) => (
                    <label
                      key={c.jobId}
                      className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer ${
                        mergeNextL1Id === c.jobId
                          ? 'border-teal-500 bg-teal-500/10'
                          : 'border-[var(--border-subtle)] hover:border-teal-500/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="merge-next-l1"
                        checked={mergeNextL1Id === c.jobId}
                        onChange={() => {
                          setMergeNextL1Id(c.jobId);
                          setMergeNextL1Token(c.tokenNumber || '');
                        }}
                        className="mt-0.5"
                      />
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[var(--text-main)]">
                            {idx === 0 ? '⭐ ' : ''}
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
                        {c.reasons.length > 0 && (
                          <span className="flex flex-wrap gap-1 mt-1">
                            {c.reasons.map((r) => (
                              <span key={r} className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-300 text-[10px] font-semibold">
                                {r}
                              </span>
                            ))}
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {mergeWithNextL1 && mergeNextL1Id && (
          <div className="space-y-1 text-xs">
            <label className="font-semibold text-[var(--text-muted)]">
              Port Token for the next L1 (pickup) <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              value={mergeNextL1Token}
              onChange={(e) => setMergeNextL1Token(e.target.value.toUpperCase())}
              placeholder="Required"
              data-testid="merge-next-l1-token"
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono outline-none focus:border-teal-500"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={closeMerge}
            disabled={mergeSubmitting}
            className="px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmMerge()}
            disabled={
              mergeSubmitting ||
              !mergeToken.trim() ||
              (mergeWithNextL1 && (!mergeNextL1Id || !mergeNextL1Token.trim()))
            }
            data-testid="merge-jobs-confirm"
            className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {mergeSubmitting
              ? 'Merging…'
              : mergeWithNextL1
                ? 'Confirm Merge + Next L1'
                : 'Confirm Merge'}
          </button>
        </div>
      </div>
    </div>
  );
}
