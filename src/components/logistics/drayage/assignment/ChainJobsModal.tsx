'use client';

import type React from 'react';
import { Link2, X } from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatAbuDhabiDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import type {
  DrayageJob,
  DrayageTrailer,
  MappedDriver,
  MappedVehicle,
} from './types';
import type { ChainAssignedTruck, ChainL1Candidate } from '@/lib/logistics/drayage-domain';

export interface ChainJobsModalProps {
  chainJob: DrayageJob | null;
  chainTerminal: string;
  closeChain: () => void;
  chainAssignedTruck: ChainAssignedTruck | null;
  chainVehicleId: string;
  setChainVehicleId: React.Dispatch<React.SetStateAction<string>>;
  vehicles: MappedVehicle[];
  drivers: MappedDriver[];
  setChainDriverId: React.Dispatch<React.SetStateAction<string>>;
  primeMovers: MappedVehicle[];
  chainDriverId: string;
  chainTrailerId: string;
  setChainTrailerId: React.Dispatch<React.SetStateAction<string>>;
  trailers: DrayageTrailer[];
  chainL2Token: string;
  setChainL2Token: React.Dispatch<React.SetStateAction<string>>;
  chainToken: string;
  setChainToken: React.Dispatch<React.SetStateAction<string>>;
  chainExpectedDropAt: string | null;
  chainLoading: boolean;
  chainCandidates: ChainL1Candidate[];
  chainL1Id: string;
  setChainL1Id: React.Dispatch<React.SetStateAction<string>>;
  setChainAcceptRisk: React.Dispatch<React.SetStateAction<boolean>>;
  chainNeedsRiskAck: boolean;
  selectedChainCandidate: ChainL1Candidate | null;
  chainAcceptRisk: boolean;
  chainSubmitting: boolean;
  handleConfirmChain: () => Promise<void>;
}

export function ChainJobsModal({
  chainJob,
  chainTerminal,
  closeChain,
  chainAssignedTruck,
  chainVehicleId,
  setChainVehicleId,
  vehicles,
  drivers,
  setChainDriverId,
  primeMovers,
  chainDriverId,
  chainTrailerId,
  setChainTrailerId,
  trailers,
  chainL2Token,
  setChainL2Token,
  chainToken,
  setChainToken,
  chainExpectedDropAt,
  chainLoading,
  chainCandidates,
  chainL1Id,
  setChainL1Id,
  setChainAcceptRisk,
  chainNeedsRiskAck,
  selectedChainCandidate,
  chainAcceptRisk,
  chainSubmitting,
  handleConfirmChain,
}: ChainJobsModalProps) {
  if (!chainJob) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Chain Jobs"
    >
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <Link2 className="w-4 h-4 text-cyan-400" />
              Chain Jobs: {chainJob.jobCode} + next L1
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              The truck drops <span className="font-mono font-bold text-[var(--text-main)]"><ContainerNo value={chainJob.containerNumber} /></span> at{' '}
              <span className="font-bold text-[var(--text-main)]">{chainTerminal || chainJob.terminalName}</span>, then loads the L1
              you pick from that same terminal. Both jobs are linked and leave Smart Analysis.
            </p>
          </div>
          <button type="button" onClick={closeChain} className="p-1 rounded-lg hover:bg-[var(--bg-main)]" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          {chainAssignedTruck ? (
            <div className="p-3 rounded-xl border border-cyan-500/30 bg-cyan-500/5 text-[11px] text-[var(--text-muted)]">
              <span className="font-bold text-[var(--text-main)]">Same truck as {chainJob.jobCode}:</span>{' '}
              {chainAssignedTruck.vehiclePlate || 'Prime mover'} · {chainAssignedTruck.driverName || 'Driver'} ·{' '}
              {chainAssignedTruck.trailerPlate || 'Chassis'}. The L2 keeps its progress; the L1 is added to this truck.
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <label className="font-semibold text-[var(--text-muted)]">Prime Mover *</label>
                <SearchableSelect
                  value={chainVehicleId}
                  onChange={(val) => {
                    setChainVehicleId(val);
                    const veh = vehicles.find((v) => v.id === val);
                    const drv =
                      (veh?.assignedDriverId ? drivers.find((d) => d.id === veh.assignedDriverId) : null) ||
                      drivers.find((d) => d.assignedVehicleId === val);
                    if (drv) setChainDriverId(drv.id);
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
                  value={chainDriverId}
                  onChange={(val) => setChainDriverId(val)}
                  options={drivers.map((d) => ({ value: d.id, label: d.fullName, sublabel: d.status, badge: d.complianceOk ? 'OK' : 'Check' }))}
                  placeholder="Select driver"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-[var(--text-muted)]">Chassis / Trailer *</label>
                <SearchableSelect
                  value={chainTrailerId}
                  onChange={(val) => setChainTrailerId(val)}
                  options={trailers.map((t) => ({
                    value: t.id,
                    label: `${t.plateNumber} · ${t.trailerType}`,
                    sublabel: `Master: ${t.masterStatus}`,
                    badge: t.operationalStatus,
                  }))}
                  placeholder="Select chassis"
                />
              </div>
            </>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-muted)]">
                Port Token for the L2 (drop) <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={chainL2Token}
                onChange={(e) => setChainL2Token(e.target.value.toUpperCase())}
                placeholder="Required"
                data-testid="chain-l2-token"
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono outline-none focus:border-cyan-500"
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-[var(--text-muted)]">
                Port Token for the L1 (pickup) <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={chainToken}
                onChange={(e) => setChainToken(e.target.value.toUpperCase())}
                placeholder="Required"
                data-testid="chain-l1-token"
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] text-[var(--text-muted)]">
              {chainExpectedDropAt
                ? `Expected drop at ${chainTerminal}: about ${formatAbuDhabiTime(chainExpectedDropAt)}. All pending, unassigned L1s from that terminal (best first). Greyed-out jobs can't go on this truck.`
                : 'Finding L1s from the same terminal…'}
            </div>
            {chainLoading ? (
              <div className="text-[11px] text-[var(--text-muted)]">Loading…</div>
            ) : chainCandidates.length === 0 ? (
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                No pending, unassigned L1 is waiting at {chainTerminal || 'this terminal'}.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1" data-testid="chain-candidates">
                {chainCandidates.map((c, idx) => {
                  const blocked = c.blockers.length > 0;
                  return (
                    <label
                      key={c.jobId}
                      className={`flex items-start gap-2 p-2.5 rounded-lg border ${
                        blocked
                          ? 'border-[var(--border-subtle)] opacity-50 cursor-not-allowed'
                          : chainL1Id === c.jobId
                            ? 'border-cyan-500 bg-cyan-500/10 cursor-pointer'
                            : 'border-[var(--border-subtle)] hover:border-cyan-500/50 cursor-pointer'
                      }`}
                    >
                      <input
                        type="radio"
                        name="chain-next-l1"
                        disabled={blocked}
                        checked={chainL1Id === c.jobId}
                        onChange={() => {
                          setChainL1Id(c.jobId);
                          setChainAcceptRisk(false);
                          setChainToken(c.tokenNumber || '');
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
                        {(c.blockers.length > 0 || c.warnings.length > 0 || c.reasons.length > 0) && (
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
                            {!blocked &&
                              c.reasons.map((r) => (
                                <span key={r} className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[10px] font-semibold">
                                  {r}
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
            {chainNeedsRiskAck && selectedChainCandidate && (
              <label className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={chainAcceptRisk}
                  onChange={(e) => setChainAcceptRisk(e.target.checked)}
                  className="mt-0.5"
                  data-testid="chain-accept-risk"
                />
                <span>
                  Chain {selectedChainCandidate.jobCode} anyway: {selectedChainCandidate.warnings.join('; ').toLowerCase()}.
                </span>
              </label>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={closeChain}
            disabled={chainSubmitting}
            className="px-4 py-2 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmChain()}
            disabled={
              chainSubmitting ||
              !selectedChainCandidate ||
              (chainNeedsRiskAck && !chainAcceptRisk) ||
              !chainToken.trim() ||
              !chainL2Token.trim()
            }
            data-testid="chain-jobs-confirm"
            className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {chainSubmitting ? 'Chaining…' : 'Confirm Chain'}
          </button>
        </div>
      </div>
    </div>
  );
}
