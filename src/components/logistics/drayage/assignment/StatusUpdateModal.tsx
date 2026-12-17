'use client';

import type React from 'react';
import {
  drayageStatusRequiresTruck,
  evaluateDispatcherJobReassignState,
  isDrayageJobWithoutTruck,
  isDrayageL1OnlyStatus,
  isDrayageL2Job,
} from '@/lib/logistics/drayage-domain';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Truck,
  X,
  Zap,
} from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import { StatusPill } from '@/components/ui/page-theme';
import { formatDrayageStatusLabel } from '@/lib/logistics/drayage-driver-status';
import type { DrayageJob } from './types';

export interface StatusUpdateModalProps {
  statusUpdateJob: DrayageJob | null;
  getRecommendedNextDriverStatus: (job: DrayageJob) => { nextStatus: string; label: string; placement?: 'RAMP' | 'YARD' };
  selectedTargetStatus: string;
  setStatusUpdateJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  handleOpenAssign: (job: DrayageJob) => void;
  doesJobRequireInspection: (job: DrayageJob) => boolean;
  getActiveJobInspectionLabels: (job: DrayageJob) => string[];
  submittingStatusUpdate: boolean;
  handleConfirmOperatorStatusUpdate: (overrideStatus?: string, overridePlacement?: 'RAMP' | 'YARD') => Promise<void>;
  setSelectedTargetStatus: React.Dispatch<React.SetStateAction<string>>;
  selectedPlacementLocation: 'RAMP' | 'YARD';
  setSelectedPlacementLocation: React.Dispatch<React.SetStateAction<'RAMP' | 'YARD'>>;
  selectedEtcHours: number;
  setSelectedEtcHours: React.Dispatch<React.SetStateAction<number>>;
  statusUpdateNotes: string;
  setStatusUpdateNotes: React.Dispatch<React.SetStateAction<string>>;
}

export function StatusUpdateModal({
  statusUpdateJob,
  getRecommendedNextDriverStatus,
  selectedTargetStatus,
  setStatusUpdateJob,
  handleOpenAssign,
  doesJobRequireInspection,
  getActiveJobInspectionLabels,
  submittingStatusUpdate,
  handleConfirmOperatorStatusUpdate,
  setSelectedTargetStatus,
  selectedPlacementLocation,
  setSelectedPlacementLocation,
  selectedEtcHours,
  setSelectedEtcHours,
  statusUpdateNotes,
  setStatusUpdateNotes,
}: StatusUpdateModalProps) {
  if (!statusUpdateJob) return null;

  const recNext = getRecommendedNextDriverStatus(statusUpdateJob);
  const currentDisp = evaluateDispatcherJobReassignState(statusUpdateJob).displayStatus;
  const isRampSelected = selectedTargetStatus.toUpperCase().includes('RAMP');
  // A job with no truck and no driver can't be assigned, accepted or moving: Assign Fleet comes first
  const noTruck = isDrayageJobWithoutTruck(statusUpdateJob);
  // An L2 (return to port) can't be given the L1's ramp / yard / detach / Reassign steps
  const isL2 = isDrayageL2Job(statusUpdateJob);
  const l1OnlyForL2 = (status: string) => isL2 && isDrayageL1OnlyStatus(status);
  const truckBlocked = (status: string) => noTruck && drayageStatusRequiresTruck(status);
  const optionBlocked = (status: string) => truckBlocked(status) || l1OnlyForL2(status);
  const recNextBlocked = truckBlocked(recNext.nextStatus);
  const recNextL1Only = l1OnlyForL2(recNext.nextStatus);
  const selectedBlocked = optionBlocked(selectedTargetStatus);
  const openAssignFromStatus = () => {
    const target = statusUpdateJob;
    setStatusUpdateJob(null);
    handleOpenAssign(target);
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-emerald-500/40 shadow-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <h4 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-emerald-400" />
              <span>Operations Status Update ({statusUpdateJob.jobCode})</span>
            </h4>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              Container <strong className="font-mono text-[var(--text-main)]"><ContainerNo value={statusUpdateJob.containerNumber} /></strong> ({statusUpdateJob.containerSize}) · Driver: <strong className="text-[var(--text-main)]">{statusUpdateJob.assignedDriverName || 'Unassigned'}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setStatusUpdateJob(null)}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3.5 text-xs">
          {/* Auto-Sync Banner */}
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-bold text-emerald-300 flex items-center gap-1.5 text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Automatic Two-Way Driver App Status Sync</span>
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Updating the status here immediately syncs to the assigned driver&apos;s mobile app (<strong className="text-[var(--text-main)]">{statusUpdateJob.assignedDriverName || 'Driver App'}</strong>) and advances their next action step.
              </div>
            </div>
          </div>

          {noTruck && (
            <div
              data-testid="status-update-no-truck"
              className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 flex items-center justify-between gap-2"
            >
              <div className="space-y-0.5">
                <div className="font-bold text-amber-300 flex items-center gap-1.5 text-[11px]">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>No truck or driver assigned</span>
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  Assign a truck and driver first. Until then this job can&apos;t be set to Assigned, Accepted or any driving status.
                </div>
              </div>
              <button
                type="button"
                onClick={openAssignFromStatus}
                data-testid="status-update-assign-fleet"
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[11px] font-bold hover:bg-amber-500/30"
              >
                <Truck className="w-3.5 h-3.5" />
                <span>Assign Fleet</span>
              </button>
            </div>
          )}

          {/* Current Status & 1-Tap Recommended Next Driver Step */}
          <div className="p-3 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] block">
                Current Job Status
              </span>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <StatusPill status={currentDisp} label={formatDrayageStatusLabel(currentDisp, statusUpdateJob.shipmentType)} />
                {doesJobRequireInspection(statusUpdateJob) ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-500/15 text-purple-300 border border-purple-500/30">
                    🛃 Inspection Required ({getActiveJobInspectionLabels(statusUpdateJob).join(', ') || 'Hold Active'})
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                    ✓ Green Channel (Under Inspection Auto-Bypassed)
                  </span>
                )}
              </div>
            </div>

            {recNextBlocked ? (
              <button
                type="button"
                onClick={openAssignFromStatus}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm transition-colors"
              >
                <Truck className="w-3.5 h-3.5" />
                <span>Next step: Assign Fleet</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={submittingStatusUpdate || recNextL1Only}
                title={recNextL1Only ? 'This is an L1 step; it cannot be set on an L2 (return to port)' : undefined}
                onClick={() => handleConfirmOperatorStatusUpdate(recNext.nextStatus, recNext.placement)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>1-Click Advance: {recNext.label}</span>
              </button>
            )}
          </div>

          {/* Or Select Any Target Status */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
              Or Select Any Target Status (Override / Multi-Step Sync)
            </label>
            <select
              value={selectedTargetStatus}
              onChange={(e) => setSelectedTargetStatus(e.target.value)}
              className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-emerald-500/40 text-[var(--text-main)] font-semibold outline-none focus:border-emerald-400 text-xs cursor-pointer"
            >
              <option value="PENDING" disabled={optionBlocked('PENDING')}>PENDING</option>
              <option value="ASSIGNED" disabled={optionBlocked('ASSIGNED')}>ASSIGNED</option>
              <option value="ACCEPTED" disabled={optionBlocked('ACCEPTED')}>ACCEPTED (Job Accepted by Driver)</option>
              <option value="CONTAINER_PICKED" disabled={optionBlocked('CONTAINER_PICKED')}>CONTAINER_PICKED (Picked at Port / WH)</option>
              <option value="UNDER_INSPECTION" disabled={optionBlocked('UNDER_INSPECTION')}>UNDER_INSPECTION (Port / Customs Inspection)</option>
              <option value="EN_ROUTE_WAREHOUSE" disabled={optionBlocked('EN_ROUTE_WAREHOUSE')}>EN_ROUTE_WAREHOUSE (In Transit to Warehouse)</option>
              <option value="PLACED_AT_RAMP" disabled={optionBlocked('PLACED_AT_RAMP')}>PLACED_AT_RAMP (Placed @ Warehouse Ramp)</option>
              <option value="PLACED_AT_YARD" disabled={optionBlocked('PLACED_AT_YARD')}>PLACED_AT_YARD (Placed @ Warehouse Yard)</option>
              <option value="TRAILER_DETACHED" disabled={optionBlocked('TRAILER_DETACHED')}>TRAILER_DETACHED (Trailer Detached)</option>
              <option value="MT_Reassign to Yard" disabled={optionBlocked('MT_Reassign to Yard')}>MT_Reassign to Yard</option>
              <option value="FCL_Reassign to Yard" disabled={optionBlocked('FCL_Reassign to Yard')}>FCL_Reassign to Yard</option>
              <option value="FCL_Reassign to Ramp" disabled={optionBlocked('FCL_Reassign to Ramp')}>FCL_Reassign to Ramp</option>
              <option value="MT_Reassign to Ramp" disabled={optionBlocked('MT_Reassign to Ramp')}>MT_Reassign to Ramp</option>
              <option value="RE-ASSIGNED" disabled={optionBlocked('RE-ASSIGNED')}>RE-ASSIGNED</option>
              <option value="TRAILER_ATTACHED" disabled={optionBlocked('TRAILER_ATTACHED')}>TRAILER_ATTACHED (Reassign Coupled)</option>
              <option value="REASSIGN_PLACED_AT_RAMP" disabled={optionBlocked('REASSIGN_PLACED_AT_RAMP')}>REASSIGN_PLACED_AT_RAMP (Shunted to Ramp)</option>
              <option value="REASSIGN_PLACED_AT_YARD" disabled={optionBlocked('REASSIGN_PLACED_AT_YARD')}>REASSIGN_PLACED_AT_YARD (Shunted to Yard)</option>
              <option value="REMAIN_COUPLED" disabled={optionBlocked('REMAIN_COUPLED')}>REMAIN_COUPLED (Keep Trailer Coupled at Placement)</option>
              <option value="UNLOAD_LOAD_COMPLETE" disabled={optionBlocked('UNLOAD_LOAD_COMPLETE')}>{statusUpdateJob.shipmentType === 'EXPORT' ? 'LOADING COMPLETED (Coupled: loading done, awaiting return)' : 'UNLOADING COMPLETED (Coupled: unloading done, awaiting return)'}</option>
              <option value="SHUNTING_TO_YARD" disabled={optionBlocked('SHUNTING_TO_YARD')}>SHUNTING_TO_YARD (Coupled: Move to Yard, reason in notes)</option>
              <option value="SHUNTING_TO_RAMP" disabled={optionBlocked('SHUNTING_TO_RAMP')}>SHUNTING_TO_RAMP (Coupled: Move to Ramp)</option>
              <option value="RETURN_TO_PORT" disabled={optionBlocked('RETURN_TO_PORT')}>RETURN_TO_PORT (Coupled: Return to Port as L2, same truck)</option>
              <option value="READY_FOR_PICKUP" disabled={optionBlocked('READY_FOR_PICKUP')}>READY_FOR_PICKUP (Ready for L2 Return)</option>
              <option value="EN_ROUTE_TERMINAL" disabled={optionBlocked('EN_ROUTE_TERMINAL')}>EN_ROUTE_TERMINAL (L2 In Transit to Port)</option>
              <option value="ARRIVED_AT_PORT" disabled={optionBlocked('ARRIVED_AT_PORT')}>ARRIVED_AT_PORT (L2 Arrived at Port Gate)</option>
              <option value="CONTAINER_DROPPED" disabled={optionBlocked('CONTAINER_DROPPED')}>CONTAINER_DROPPED (L2 Empty Dropped at Port)</option>
              <option value="COMPLETED" disabled={optionBlocked('COMPLETED')}>COMPLETED</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
                Placement Location
              </label>
              <select
                value={selectedPlacementLocation}
                onChange={(e) => setSelectedPlacementLocation(e.target.value as 'RAMP' | 'YARD')}
                className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold outline-none focus:border-emerald-400 text-xs cursor-pointer"
              >
                <option value="RAMP">RAMP (Offloading Dock)</option>
                <option value="YARD">YARD (Container Yard)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
                Ramp Offload ETC Timer {isRampSelected ? '*' : '(If at Ramp)'}
              </label>
              <select
                value={selectedEtcHours}
                onChange={(e) => setSelectedEtcHours(Number(e.target.value))}
                className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold outline-none focus:border-emerald-400 text-xs cursor-pointer"
              >
                <option value={1}>1 Hour ETC</option>
                <option value={2}>2 Hours ETC</option>
                <option value={3}>3 Hours ETC (Standard)</option>
                <option value={4}>4 Hours ETC</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
              Operator Note / Reason (Synced to Audit Log &amp; Driver App)
            </label>
            <input
              type="text"
              value={statusUpdateNotes}
              onChange={(e) => setStatusUpdateNotes(e.target.value)}
              placeholder="e.g. Driver unable to update due to port network dead-zone — updated by Operations"
              className="w-full p-2.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] outline-none focus:border-emerald-400 text-xs"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => setStatusUpdateJob(null)}
            className="px-3.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submittingStatusUpdate || selectedBlocked}
            title={
              l1OnlyForL2(selectedTargetStatus)
                ? 'This is an L1 step; it cannot be set on an L2 (return to port)'
                : selectedBlocked
                ? 'Assign a truck and driver first (Assign Fleet)'
                : undefined
            }
            onClick={() => handleConfirmOperatorStatusUpdate()}
            className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500 transition-colors shadow-sm disabled:opacity-50"
          >
            {submittingStatusUpdate ? 'Syncing Status...' : `Update to ${selectedTargetStatus} & Sync Driver App`}
          </button>
        </div>
      </div>
    </div>
  );
}
