'use client';

import React, { useMemo } from 'react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import {
  DRAYAGE_AWAITING_TOKEN,
  canChangeDrayageReturnTerminal,
  canEditDrayageEtc,
  canPlanNextJob,
  canPrebookL2Token,
  evaluateDispatcherJobReassignState,
  isChainableL2,
  isDrayageJobCoupled,
  isDrayageL2AwaitingDispatchToken,
  isDrayageReassignStatus,
  isDrayageTokenMissing,
  isMergeableIntoL2,
  isDrayageJobReopened,
} from '@/lib/logistics/drayage-domain';
import {
  ArrowUpDown,
  CalendarClock,
  CheckCircle2,
  Clock,
  Hourglass,
  Key,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Sparkles,
  Truck,
  Zap,
} from 'lucide-react';
import {
  formatDrayageStatusLabel,
  getDrayageDispatcherStatus,
  getDrayageDriverStatus,
} from '@/lib/logistics/drayage-driver-status';
import { getStatusPillClass } from '@/components/ui/page-theme';
import { describeEtcCountdown, formatEtcDubai } from '@/components/logistics/drayage/ExtendEtcModal';
import { RowActionsMenu } from '@/components/logistics/drayage/RowActionsMenu';
import FleetDataGrid from '@/components/ui/FleetDataGrid';
import type { DataGridColumn } from '@/components/ui/FleetDataGrid';
import type { DrayageDriverStatusTone } from '@/lib/logistics/drayage-driver-status';
import type { DemurrageRisk, DrayageJob } from './types';
import type { RowActionItem } from '@/components/logistics/drayage/RowActionsMenu';

/** Chip colours by Driver App tone, for statuses without a dedicated StatusPill colour. */
const DRIVER_STATUS_TONE_WEB_CLASSES: Record<DrayageDriverStatusTone, string> = {
  amber: 'bg-amber-500/10 border-amber-500/30 text-amber-300',
  orange: 'bg-orange-500/10 border-orange-500/30 text-orange-300',
  blue: 'bg-blue-500/10 border-blue-500/30 text-blue-300',
  sky: 'bg-sky-500/10 border-sky-500/30 text-sky-300',
  cyan: 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300',
  purple: 'bg-purple-500/10 border-purple-500/30 text-purple-300',
  violet: 'bg-violet-500/10 border-violet-500/30 text-violet-300',
  indigo: 'bg-indigo-500/10 border-indigo-500/30 text-indigo-300',
  emerald: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300',
  teal: 'bg-teal-500/10 border-teal-500/30 text-teal-300',
  slate: 'bg-slate-500/10 border-slate-500/30 text-slate-300',
};

export interface JobAssignmentTableProps {
  handleOpenChangeReturnTerminal: (job: DrayageJob) => void;
  getDemurrageRisk: (job: DrayageJob) => DemurrageRisk;
  formatJobTokenWindowBadge: (job: DrayageJob) => string | null;
  setEditingTokenJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  setNewTokenValue: React.Dispatch<React.SetStateAction<string>>;
  setEditTokenSlotStartHour: React.Dispatch<React.SetStateAction<number>>;
  extractStartHourFromJob: (job: DrayageJob | null | undefined) => number;
  getActiveJobInspectionLabels: (job: DrayageJob) => string[];
  handleOpenStatusUpdate: (job: DrayageJob) => void;
  getAwaitingTokenMinutes: (job: DrayageJob) => number | null;
  awaitingTokenLimit: number;
  isJobCompletedOrSuperseded: (j: DrayageJob) => boolean;
  prebookL2TokenRef: React.RefObject<(job: DrayageJob) => Promise<void>>;
  openEtcRef: React.RefObject<(job: DrayageJob) => void>;
  jobs: DrayageJob[];
  setEditJobTarget: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  openAwaitingTokenRef: React.RefObject<(job: DrayageJob) => void>;
  handleBookToken: (job: DrayageJob) => Promise<void>;
  openPlanNextRef: React.RefObject<(job: DrayageJob) => void>;
  openMergeRef: React.RefObject<(job: DrayageJob) => void>;
  openChainRef: React.RefObject<(job: DrayageJob) => void>;
  handleOpenAssign: (job: DrayageJob) => void;
  activeQueueJobs: DrayageJob[];
  loading: boolean;
  selectedJobIds: string[];
  setSelectedJobIds: React.Dispatch<React.SetStateAction<string[]>>;
  awaitingTokenJobs: DrayageJob[];
  setAwaitingTokenJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  completedJobsCount: number;
  setShowCompletedJobs: React.Dispatch<React.SetStateAction<boolean>>;
  showCompletedJobs: boolean;
  handleOpenBogieModal: () => void;
  handleRunAutoPilot: (jobIdsToOptimize?: string[]) => void;
}

/** What the dispatcher has to know before working a reopened L1: the later job that already has its container. */
function describeReopenedJob(job: DrayageJob, jobs: DrayageJob[]): string {
  const next =
    jobs.find((j) => j.jobPhase === 'L2' && j.parentJobId === job.id) ??
    jobs.find((j) => j.id === job.streetTurnJobId);
  if (!next) return 'Reopened';
  return `Reopened: ${next.jobCode} already exists (${formatDrayageStatusLabel(next.status, next.shipmentType)})`;
}

export function JobAssignmentTable({
  handleOpenChangeReturnTerminal,
  getDemurrageRisk,
  formatJobTokenWindowBadge,
  setEditingTokenJob,
  setNewTokenValue,
  setEditTokenSlotStartHour,
  extractStartHourFromJob,
  getActiveJobInspectionLabels,
  handleOpenStatusUpdate,
  getAwaitingTokenMinutes,
  awaitingTokenLimit,
  isJobCompletedOrSuperseded,
  prebookL2TokenRef,
  openEtcRef,
  jobs,
  setEditJobTarget,
  openAwaitingTokenRef,
  handleBookToken,
  openPlanNextRef,
  openMergeRef,
  openChainRef,
  handleOpenAssign,
  activeQueueJobs,
  loading,
  selectedJobIds,
  setSelectedJobIds,
  awaitingTokenJobs,
  setAwaitingTokenJob,
  completedJobsCount,
  setShowCompletedJobs,
  showCompletedJobs,
  handleOpenBogieModal,
  handleRunAutoPilot,
}: JobAssignmentTableProps) {
  const assignmentColumns: DataGridColumn<DrayageJob>[] = useMemo(() => [
    {
      key: 'jobCode',
      header: 'Job & Phase',
      accessor: (j) => `${j.jobCode} ${j.jobPhase}`,
      filter: 'text',
      render: (job) => (
        <div className="font-bold font-mono text-[var(--text-main)] flex items-center gap-1.5 whitespace-nowrap">
          <span>{job.jobCode}</span>
          <span
            className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
              job.jobPhase === 'L2'
                ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                : 'bg-blue-500/15 text-blue-400 border border-blue-500/30'
            }`}
          >
            {job.jobPhase}
          </span>
        </div>
      ),
    },
    {
      key: 'container',
      header: 'Container',
      accessor: (j) => `${j.containerNumber} ${j.containerSize} ${j.containerType || ''}`.trim(),
      filter: 'text',
      render: (job) => (
        <div className="font-mono font-semibold flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-[var(--text-main)]"><ContainerNo value={job.containerNumber} /></span>
          <span className="text-[10px] font-normal text-[var(--text-muted)]">({job.containerSize})</span>
        </div>
      ),
    },
    {
      key: 'customerName',
      header: 'Customer',
      accessor: (j) => j.customerName || '—',
      filter: 'text',
      render: (job) => (
        <div className="text-xs font-medium text-[var(--text-main)] max-w-[170px] truncate" title={job.customerName || '—'}>
          {job.customerName || '—'}
        </div>
      ),
    },
    {
      key: 'clientDestination',
      header: 'Client Destination',
      accessor: (j) => `${j.warehouseName || ''} ${j.customerPortal?.clientName || ''}`.trim() || '—',
      filter: 'text',
      render: (job) => (
        <div className="max-w-[190px]">
          <div className="text-xs font-medium text-[var(--text-main)] truncate" title={job.warehouseName || '—'}>
            {job.warehouseName || '—'}
          </div>
          {job.customerPortal?.clientName && job.customerPortal.clientName !== job.warehouseName && (
            <div className="text-[10px] text-[var(--text-muted)] truncate" title={job.customerPortal.clientName}>
              {job.customerPortal.clientName}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'terminalName',
      header: 'Terminal & L2 Return',
      accessor: (j) =>
        `${j.terminalName || ''} ${j.returnTerminalName || ''} ${j.originTerminalName || ''}`.trim() || '—',
      filter: 'text',
      render: (job) => {
        const originTerm = (job.originTerminalName || job.terminalName || '').trim();
        const returnTerm = (job.returnTerminalName || job.terminalName || '').trim();
        const isRedirected = Boolean(originTerm && returnTerm && originTerm.toLowerCase() !== returnTerm.toLowerCase());
        const canChangeReturn = canChangeDrayageReturnTerminal(job);

        return (
          <div className="max-w-[195px] space-y-1">
            <div
              className="text-xs font-medium text-[var(--text-main)] truncate"
              title={
                job.jobPhase === 'L2'
                  ? `L2 Drop-off Terminal: ${returnTerm || '—'}`
                  : `L1 Pickup Terminal: ${job.terminalName || '—'}`
              }
            >
              {job.jobPhase === 'L2' ? returnTerm || '—' : job.terminalName || '—'}
            </div>
            {isRedirected && (
              <div
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/35 text-[10px] font-bold text-violet-300 max-w-full truncate"
                title={
                  job.jobPhase === 'L2'
                    ? `Redirected L2 Empty Return from ${originTerm} ➜ ${returnTerm}`
                    : `L2 Empty Return redirected from ${originTerm} ➜ ${returnTerm}`
                }
              >
                <span>↪ L2 Return: {returnTerm}</span>
              </div>
            )}
            <div>
              {canChangeReturn ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleOpenChangeReturnTerminal(job);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25 text-[10px] font-bold transition-colors whitespace-nowrap"
                  title="Unlocked: Change L2 Empty Return Terminal (from Container Picked on L1 through L2 - PENDING)"
                >
                  <ArrowUpDown className="w-2.5 h-2.5 shrink-0" />
                  <span>Change Return</span>
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-500/10 border border-[var(--border-subtle)] text-[var(--text-muted)] text-[9px] font-semibold opacity-65 cursor-not-allowed whitespace-nowrap"
                  title={
                    job.jobPhase === 'L2'
                      ? 'Locked: L2 Return Terminal is locked after L2 - PENDING (Vehicle Assigned)'
                      : 'Locked: Change Return Terminal unlocks once the container is picked up at the port (Container Picked)'
                  }
                >
                  <Lock className="w-2.5 h-2.5 shrink-0" />
                  <span>Return Locked</span>
                </span>
              )}
            </div>
          </div>
        );
      },
    },
    {
      key: 'demurrage',
      header: 'Demurrage / DO Risk',
      accessor: (j) => getDemurrageRisk(j).badgeText,
      filter: 'text',
      render: (job) => {
        const risk = getDemurrageRisk(job);
        return (
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border ${risk.colorClass}`}>
            {risk.badgeText}
          </span>
        );
      },
    },
    {
      key: 'tokenNumber',
      header: 'Port Gate Token & PCS',
      accessor: (j) =>
        `${j.tokenNumber || 'No Token'} ${formatJobTokenWindowBadge(j) || ''}`.trim(),
      filter: 'text',
      render: (job) => {
        const slotWindowBadge = formatJobTokenWindowBadge(job);
        return (
          <div className="space-y-1">
            {job.tokenNumber ? (
              <div className="space-y-0.5">
                <div className="flex items-center gap-1 font-mono font-bold text-emerald-400">
                  <Key className="w-3 h-3 shrink-0" />
                  <span>{job.tokenNumber}</span>
                  <button
                    onClick={() => {
                      setEditingTokenJob(job);
                      setNewTokenValue(job.tokenNumber || '');
                      setEditTokenSlotStartHour(extractStartHourFromJob(job));
                    }}
                    className="text-[10px] text-[var(--text-muted)] hover:text-blue-400 ml-1 underline"
                  >
                    Edit
                  </button>
                </div>
                {slotWindowBadge && (
                  <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/25 text-[10px] font-semibold text-blue-300">
                    <Clock className="w-2.5 h-2.5 text-blue-400 shrink-0" />
                    <span>{slotWindowBadge}</span>
                  </div>
                )}
              </div>
            ) : (
              <span className="text-[var(--text-muted)] italic text-[11px]">No Token</span>
            )}
            {(job.inspectionStatus === 'HOLD_PENDING' || job.inspectionStatus === 'INSPECTION_BOOKED') && (
              <span className="inline-block px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {(() => {
                  const labels = getActiveJobInspectionLabels(job);
                  if (labels.length === 1 && labels[0] === 'Dubai Customs') {
                    return 'Dubai Customs Hold Pending';
                  }
                  return labels.length > 0
                    ? `Inspection Hold: ${labels.join(' + ')}`
                    : 'Customs Hold Pending';
                })()}
              </span>
            )}
            {job.doStatus === 'EXPIRED' && (
              <span className="inline-block px-1.5 py-0.2 rounded text-[9px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
                eDO Expired
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'assignedAssets',
      header: 'Assigned Assets',
      accessor: (j) =>
        j.assignedVehiclePlate
          ? `${j.assignedVehiclePlate} ${j.assignedDriverName || ''} ${j.assignedTrailerPlate || ''}`
          : j.assignedTrailerPlate
          ? `Pending Assignment (${j.assignedTrailerPlate})`
          : 'Pending Assignment',
      filter: 'text',
      render: (job) => {
        const reassignState = evaluateDispatcherJobReassignState(job);
        const isAssigned = Boolean(job.assignedVehicleId) && !isDrayageReassignStatus(job.status) && !reassignState.canReassign;
        return isAssigned ? (
          <div className="space-y-0.5">
            <div className="font-semibold">{job.assignedVehiclePlate}</div>
            <div className="text-[10px] text-[var(--text-muted)]">
              {job.assignedDriverName} · {job.assignedTrailerPlate || 'Chassis'}
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">
            <span
              className={`text-[11px] font-semibold block ${
                reassignState.reassignLabel === 'FCL_Reassign to Yard'
                  ? 'text-purple-400'
                  : 'text-amber-400'
              }`}
            >
              {reassignState.canReassign && reassignState.reassignLabel
                ? `Awaiting ${reassignState.reassignLabel}`
                : 'Pending Assignment'}
            </span>
            {job.assignedTrailerPlate && (
              <div className="text-[10px] text-[var(--text-muted)]">
                Linked Chassis: {job.assignedTrailerPlate}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      accessor: (j) => formatDrayageStatusLabel(evaluateDispatcherJobReassignState(j).displayStatus, j.shipmentType),
      filter: 'select',
      selectOptions: [
        'PENDING',
        'ASSIGNED',
        'RE-ASSIGNED',
        'AWAITING_TOKEN',
        'MT_Reassign to Yard',
        'FCL_Reassign to Yard',
        'FCL_Reassign to Ramp',
        'MT_Reassign to Ramp',
        'IN_TRANSIT',
        'PLACED_AT_RAMP',
        'REASSIGN_PLACED_AT_RAMP',
        'PLACED_AT_YARD',
        'REASSIGN_PLACED_AT_YARD',
        'UNLOADING COMPLETED',
        'LOADING COMPLETED',
        'SHUNTING_TO_YARD',
        'SHUNTING_TO_RAMP',
        'TRAILER_DETACHED',
        'REASSIGN_TRAILER_DETACHED',
        'CONTAINER_DETACHED',
        'READY_FOR_PICKUP',
        'COMPLETED',
      ],
      render: (job) => {
        const reassignState = evaluateDispatcherJobReassignState(job);
        const coupled = job.jobPhase === 'L1' && isDrayageJobCoupled(job);
        const driverStatus = getDrayageDriverStatus(job);
        return (
          <div className="flex flex-col items-start gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleOpenStatusUpdate(job);
            }}
            className="inline-flex items-center gap-1 group rounded-lg focus:outline-none"
            title={`Click to update status for ${job.jobCode} (Syncs automatically with Driver App)`}
          >
            {isDrayageL2AwaitingDispatchToken(job) ? (
              <span
                data-testid="yard-awaiting-token-pill"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold font-mono border shadow-sm bg-amber-500 text-white border-amber-300"
                title="The container is in the customer's yard. Book the port token before dispatching a truck."
              >
                <Hourglass className="w-3 h-3" />
                AWAITING TOKEN
              </span>
            ) : (job.status || '').toUpperCase() === DRAYAGE_AWAITING_TOKEN ? (
              (() => {
                const mins = getAwaitingTokenMinutes(job);
                const overdue = mins !== null && mins >= awaitingTokenLimit;
                return (
                  <span
                    data-testid="awaiting-token-pill"
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold font-mono border shadow-sm ${
                      overdue ? 'bg-rose-600 text-white border-rose-300' : 'bg-amber-500 text-white border-amber-300'
                    }`}
                    title={`The driver is waiting at the customer for the port token${
                      mins !== null ? ` (${mins} min)` : ''
                    }. Book it to release the truck.`}
                  >
                    <Hourglass className="w-3 h-3 animate-pulse" />
                    AWAITING TOKEN{mins !== null ? ` · ${mins}m` : ''}
                  </span>
                );
              })()
            ) : (
              (() => {
                // One chip: the dispatcher wording (Driver App wording, but PENDING = Pending Assignment) of the
                // status to act on (the derived reassign label once it applies). The stored code is in the tooltip.
                const chip = getDrayageDispatcherStatus({ ...job, status: reassignState.displayStatus });
                const storedCode = formatDrayageStatusLabel(job.status, job.shipmentType) || '—';
                const colour =
                  getStatusPillClass(reassignState.displayStatus) ?? DRIVER_STATUS_TONE_WEB_CLASSES[chip.tone];
                const hint = [
                  `Status: ${storedCode}`,
                  job.assignedVehicleId && driverStatus.label !== chip.label
                    ? `Driver App shows: ${driverStatus.label}`
                    : null,
                  `Click to update status for ${job.jobCode}`,
                ]
                  .filter(Boolean)
                  .join('\n');
                return (
                  <span
                    data-testid="job-status-chip"
                    data-status={job.status || ''}
                    data-tone={chip.tone}
                    title={hint}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight max-w-[220px] text-left ${colour}`}
                  >
                    <span className="whitespace-normal">{chip.label}</span>
                  </span>
                );
              })()
            )}
            {isDrayageTokenMissing(job) && (job.status || '').toUpperCase() !== DRAYAGE_AWAITING_TOKEN && (
              <span
                data-testid="token-missing-badge"
                className="inline-flex items-center px-1.5 py-0.5 rounded-md border border-rose-500/40 bg-rose-500/15 text-rose-300 text-[10px] font-bold whitespace-nowrap"
                title="Started by the driver or the system without a real port token. Book it: ⋮ → Book Port Token"
              >
                🎫 Token missing
              </span>
            )}
            {coupled && (
              <span
                data-testid="coupled-badge"
                className="inline-flex items-center px-1.5 py-0.5 rounded-md border border-teal-500/40 bg-teal-500/15 text-teal-300 text-[10px] font-bold whitespace-nowrap"
                title={`Remain Coupled: ${job.assignedVehiclePlate || 'the truck'} stays on this job until the container leaves the customer`}
              >
                🔗 Coupled
              </span>
            )}
            <RefreshCw className="w-3 h-3 text-[var(--text-faint)] group-hover:text-emerald-400 transition-colors shrink-0" />
          </button>
          {isDrayageJobReopened(job) && (
            <span
              data-testid="reopened-job-note"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-semibold leading-tight max-w-[220px] bg-orange-500/10 border-orange-500/30 text-orange-300"
              title="This L1 was finished and then reopened. Check that its container isn't already being moved by another job."
            >
              <RefreshCw className="w-3 h-3 shrink-0" />
              <span className="whitespace-normal">{describeReopenedJob(job, jobs)}</span>
            </span>
          )}
          {isDrayageL2AwaitingDispatchToken(job) && (
            <span
              data-testid="yard-awaiting-token-note"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-semibold leading-tight max-w-[220px] bg-amber-500/10 border-amber-500/30 text-amber-300"
            >
              <Key className="w-3 h-3 shrink-0" />
              <span className="whitespace-normal">Container in yard: book port token before dispatch</span>
            </span>
          )}
          {!isJobCompletedOrSuperseded(job) && canPrebookL2Token(job) && (
            job.l2PrebookedToken ? (
              <span
                data-testid="l2-token-prebooked"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-semibold bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                title="The L2 return gets this token when the trailer is detached at the yard"
              >
                <Key className="w-3 h-3 shrink-0" />
                L2 token: {job.l2PrebookedToken}
              </span>
            ) : (
              <button
                type="button"
                data-testid="l2-token-prebook"
                onClick={(e) => {
                  e.stopPropagation();
                  void prebookL2TokenRef.current(job);
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-bold bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25"
                title="Book the port token for the L2 empty return now, so the container can be dispatched as soon as it is left in the yard"
              >
                <Key className="w-3 h-3 shrink-0" />
                Pre-book return (L2) token
              </button>
            )
          )}
          </div>
        );
      },
    },
    {
      key: 'etc',
      header: 'ETC',
      sortable: true,
      filter: false,
      accessor: (j) => (j.etcTime && canEditDrayageEtc(j) ? formatEtcDubai(j.etcTime) : null),
      render: (job) => {
        if (!canEditDrayageEtc(job)) return <span className="text-[11px] text-[var(--text-faint)]">—</span>;
        const cd = describeEtcCountdown(job.etcTime);
        const tone =
          cd.minutesLeft === null
            ? 'border-[var(--border-subtle)] text-[var(--text-muted)]'
            : cd.minutesLeft <= 0
              ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
              : cd.minutesLeft <= 60
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
        return (
          <button
            type="button"
            data-testid="etc-cell"
            onClick={(e) => {
              e.stopPropagation();
              openEtcRef.current(job);
            }}
            className={`inline-flex flex-col items-start px-2 py-1 rounded-lg border text-left leading-tight hover:opacity-90 ${tone}`}
            title="Offloading ETC (Dubai time). Click to extend or set a new time."
          >
            <span className="text-[11px] font-bold whitespace-nowrap">
              {job.etcTime ? formatEtcDubai(job.etcTime) : 'No ETC set'}
            </span>
            <span className="text-[10px] font-semibold whitespace-nowrap">
              {cd.text || 'Click to set'} · Extend
            </span>
          </button>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      sortable: false,
      filter: false,
      // Row layout: [primary action] [Merge → Port when possible] [⋮ every other action]
      render: (job) => {
        const reassignState = evaluateDispatcherJobReassignState(job);
        const stUpper = (job.status || '').toUpperCase();
        const completed = isJobCompletedOrSuperseded(job);
        const plannedNextCode = job.plannedNextL1Id
          ? jobs.find((j) => j.id === job.plannedNextL1Id)?.jobCode || 'planned L1'
          : null;

        // ⋮ menu: everything that isn't the row's next step
        const menuItems: RowActionItem[] = [
          {
            key: 'edit',
            label: 'Edit Job',
            icon: <Pencil className="w-3.5 h-3.5" />,
            testId: 'row-action-edit',
            tone: 'blue',
            onSelect: () => setEditJobTarget(job),
          },
          {
            key: 'status',
            label: 'Update Status',
            hint: 'Syncs with the driver app',
            icon: <RefreshCw className="w-3.5 h-3.5" />,
            testId: 'row-action-update-status',
            tone: 'emerald',
            onSelect: () => handleOpenStatusUpdate(job),
          },
        ];
        if (!completed && isDrayageL2AwaitingDispatchToken(job)) {
          menuItems.push({
            key: 'token',
            label: 'Book Port Token',
            hint: 'Container in yard: needed before dispatch',
            icon: <Key className="w-3.5 h-3.5" />,
            testId: 'row-action-book-token',
            tone: 'amber',
            onSelect: () => openAwaitingTokenRef.current(job),
          });
        }
        if (!completed && job.assignedVehicleId) {
          const missing = isDrayageTokenMissing(job);
          menuItems.push({
            key: 'token',
            label: missing ? 'Book Port Token' : 'Change Port Token',
            hint: missing ? 'Token missing: started without one' : job.tokenNumber ? `Current: ${job.tokenNumber}` : undefined,
            icon: <Key className="w-3.5 h-3.5" />,
            testId: 'row-action-book-token',
            tone: missing ? 'rose' : 'amber',
            onSelect: () =>
              stUpper === DRAYAGE_AWAITING_TOKEN ? openAwaitingTokenRef.current(job) : void handleBookToken(job),
          });
        }
        if (!completed && canPlanNextJob(job)) {
          menuItems.push({
            key: 'plan-next',
            label: plannedNextCode ? 'Change Planned Next Job' : 'Plan Next Job',
            hint: plannedNextCode ? `Planned: ${plannedNextCode} (reserved)` : 'Reserve the L1 for after Return to Port',
            icon: <CalendarClock className="w-3.5 h-3.5" />,
            testId: 'plan-next-job-button',
            tone: 'violet',
            onSelect: () => openPlanNextRef.current(job),
          });
        }
        const menu = <RowActionsMenu items={menuItems} label={`More actions for ${job.jobCode}`} />;

        // Merge Jobs stays visible: container still at the ramp -> straight to the port as the L2
        const mergeBtn =
          !completed && isMergeableIntoL2(job) ? (
            <button
              type="button"
              onClick={() => openMergeRef.current(job)}
              data-testid="merge-jobs-button"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-teal-500/40 bg-teal-500/15 text-teal-300 hover:bg-teal-500/25 text-[11px] font-bold transition-colors whitespace-nowrap"
              title="Merge Jobs: skip the yard shunt and take this container straight to the port as its L2 (optionally followed by the next L1)"
            >
              <Zap className="w-3 h-3" />
              <span>Merge → Port</span>
            </button>
          ) : null;

        // Chain Next L1 and Extend ETC are kept out of the menu too: they're the most used actions
        const chainBtn =
          !completed && isChainableL2(job) && stUpper !== DRAYAGE_AWAITING_TOKEN && !isDrayageL2AwaitingDispatchToken(job) ? (
            <button
              type="button"
              onClick={() => openChainRef.current(job)}
              data-testid="chain-jobs-button"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-400 hover:bg-cyan-500/25 text-[11px] font-bold transition-colors whitespace-nowrap"
              title="Chain Next L1: the same truck loads an L1 at the drop terminal"
            >
              <Link2 className="w-3 h-3" />
              <span>Chain L1</span>
            </button>
          ) : null;
        const etcBtn =
          !completed && canEditDrayageEtc(job) ? (
            <button
              type="button"
              onClick={() => openEtcRef.current(job)}
              data-testid="row-action-extend-etc"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-orange-500/40 bg-orange-500/15 text-orange-400 hover:bg-orange-500/25 text-[11px] font-bold transition-colors whitespace-nowrap"
              title={job.etcTime ? `Extend ETC (now ${formatEtcDubai(job.etcTime)})` : 'Set an ETC for this job'}
            >
              <Clock className="w-3 h-3" />
              <span>{job.etcTime ? 'Extend ETC' : 'Set ETC'}</span>
            </button>
          ) : null;

        // Primary action: the dispatcher's next step for this row (always visible)
        let primary: React.ReactNode;
        if (completed) {
          primary = (
            <span
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-500/10 border border-[var(--border-subtle)] text-[var(--text-muted)] text-[11px] font-semibold cursor-not-allowed opacity-60 whitespace-nowrap"
              title={
                job.jobPhase === 'L1' && job.l2Activated
                  ? 'L1 leg is completed and L2 Empty Return has been activated'
                  : 'Job is completed'
              }
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
              <span>{job.jobPhase === 'L1' && job.l2Activated ? 'L2 Activated' : 'Completed'}</span>
            </span>
          );
        } else if (isDrayageL2AwaitingDispatchToken(job)) {
          // Container left in the customer's yard with no port token: book it before any truck is dispatched
          primary = (
            <button
              type="button"
              onClick={() => openAwaitingTokenRef.current(job)}
              data-testid="row-primary-action"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-500 text-white hover:bg-amber-400 text-[11px] font-bold transition-colors whitespace-nowrap shadow-sm"
              title="Book the port token for this L2 before assigning a truck"
            >
              <Key className="w-3 h-3" />
              <span>Book Token</span>
            </button>
          );
        } else if (stUpper === DRAYAGE_AWAITING_TOKEN) {
          // The driver is waiting at the customer: booking the token (and optionally chaining the next L1) releases them
          primary = (
            <button
              type="button"
              onClick={() => openAwaitingTokenRef.current(job)}
              data-testid="row-primary-action"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-500 text-white hover:bg-amber-400 text-[11px] font-bold transition-colors whitespace-nowrap shadow-sm"
              title="Book the port token for this L2 (and chain the next L1): the driver is waiting"
            >
              <Hourglass className="w-3 h-3 animate-pulse" />
              <span>Book Token</span>
            </button>
          );
        } else if (stUpper === 'PENDING' && job.reservedForJobId) {
          // Reserved as another truck's planned next job: no other assignment
          const holder = jobs.find((j) => j.id === job.reservedForJobId);
          primary = (
            <span
              data-testid="reserved-next-job-badge"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-teal-500/40 bg-teal-500/10 text-teal-300 text-[11px] font-bold whitespace-nowrap"
              title={`Reserved as the planned next job of ${holder?.jobCode || 'another job'} (${holder?.assignedVehiclePlate || 'its truck'}). Clear that plan to assign it elsewhere.`}
            >
              <CalendarClock className="w-3 h-3" />
              <span>Reserved for {holder?.jobCode || 'planned truck'}</span>
            </span>
          );
        } else if (reassignState.canReassign && reassignState.reassignLabel) {
          // Directional Reassign (Placed at Yard -> to Ramp; Placed at Ramp + 1st Alert -> to Yard)
          const isToRamp = reassignState.originLocation === 'YARD';
          const isFclToYard = reassignState.reassignLabel === 'FCL_Reassign to Yard';
          primary = (
            <button
              type="button"
              onClick={() => handleOpenAssign(job)}
              data-testid="row-primary-action"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors whitespace-nowrap shadow-sm ${
                isToRamp
                  ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300 hover:bg-indigo-600/30'
                  : isFclToYard
                    ? 'bg-purple-500/20 border-purple-500/40 text-purple-300 hover:bg-purple-500/30'
                    : 'bg-amber-500/20 border-amber-500/40 text-amber-300 hover:bg-amber-500/30'
              }`}
              title={`Reassign Prime Mover & Driver (${reassignState.reassignLabel})`}
            >
              <RefreshCw className="w-3 h-3" />
              <span>{reassignState.reassignLabel}</span>
            </button>
          );
        } else if (reassignState.isWaitingForFirstRampAlert && reassignState.reassignLabel) {
          // At the ramp before the first ETC alert: the reassign is shown but locked until T-15m
          primary = (
            <button
              type="button"
              disabled
              data-testid="row-primary-action"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-500/10 border border-[var(--border-subtle)] text-[var(--text-muted)] text-[11px] font-semibold cursor-not-allowed opacity-55 whitespace-nowrap"
              title={`Reassign is disabled while offloading at Ramp${
                reassignState.minsLeft !== null ? ` (${reassignState.minsLeft}m left)` : ''
              }. Unlocks as "${reassignState.reassignLabel}" upon First Alert (T-15m).`}
            >
              <Clock className="w-3 h-3 text-amber-400" />
              <span>{reassignState.reassignLabel}</span>
            </button>
          );
        } else {
          // Pending -> Assign Fleet; in-progress leg -> Reassign
          primary = (
            <button
              type="button"
              onClick={() => handleOpenAssign(job)}
              data-testid="row-primary-action"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600/15 border border-blue-500/30 text-blue-400 hover:bg-blue-600/25 text-[11px] font-semibold transition-colors whitespace-nowrap"
            >
              {stUpper !== 'PENDING' && job.assignedVehicleId ? 'Reassign' : 'Assign Fleet'}
            </button>
          );
        }

        return (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            {primary}
            {mergeBtn}
            {chainBtn}
            {etcBtn}
            {menu}
          </div>
        );
      },
    },
  ], [
    getDemurrageRisk,
    handleOpenAssign,
    handleOpenChangeReturnTerminal,
    handleOpenStatusUpdate,
    isJobCompletedOrSuperseded,
    extractStartHourFromJob,
    formatJobTokenWindowBadge,
    getAwaitingTokenMinutes,
    awaitingTokenLimit,
  ]);

  return (
    <FleetDataGrid<DrayageJob>
      rows={activeQueueJobs}
      columns={assignmentColumns}
      getRowId={(j) => j.id}
      loading={loading}
      emptyMessage="No active drayage jobs in queue"
      gridName="DrayageAssignmentGrid"
      frozenColumns={3}
      numbered={true}
      selectable={true}
      stickyBottomScrollbar={true}
      tableMinWidth="max(2100px, calc(100% + 520px))"
      rowClassName={(job) => {
        if (isDrayageL2AwaitingDispatchToken(job)) return 'row-yard-awaiting-token';
        if ((job.status || '').toUpperCase() === DRAYAGE_AWAITING_TOKEN) {
          const mins = getAwaitingTokenMinutes(job);
          return mins !== null && mins >= awaitingTokenLimit ? 'row-awaiting-token-overdue' : 'row-awaiting-token';
        }
        const evalState = evaluateDispatcherJobReassignState(job);
        const normDisplay = (evalState.displayStatus || '')
          .trim()
          .toUpperCase()
          .replace(/_/g, ' ');
        const rawUpper = (job.status || '').trim().toUpperCase().replace(/_/g, ' ');
        if (normDisplay === 'MT REASSIGN TO YARD' || rawUpper === 'MT REASSIGN TO YARD' || rawUpper === 'MT REASSIGN') {
          return 'row-mt-reassign-yard';
        }
        if (normDisplay === 'FCL REASSIGN TO YARD' || rawUpper === 'FCL REASSIGN TO YARD' || rawUpper === 'FCL REASSIGN') {
          return 'row-fcl-reassign-yard';
        }
        return '';
      }}
      selectedIds={new Set(selectedJobIds)}
      onSelectionChange={(ids) =>
        setSelectedJobIds(
          Array.from(ids).filter((id) => {
            const target = jobs.find((j) => j.id === id);
            return target ? !isJobCompletedOrSuperseded(target) : false;
          }),
        )
      }
      toolbar={{
        title: 'Drayage Jobs Queue',
        search: true,
        columns: true,
        density: true,
        filters: true,
        exportCsv: true,
        exportName: 'drayage_job_assignment',
        actions: (
          <div className="flex flex-wrap items-center gap-2">
            {awaitingTokenJobs.length > 0 && (
              <button
                type="button"
                data-testid="awaiting-token-count"
                onClick={() => setAwaitingTokenJob(awaitingTokenJobs[0])}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-500 text-white text-xs font-bold shadow-sm animate-pulse hover:animate-none"
                title={`Drivers waiting for a port token: ${awaitingTokenJobs.map((j) => j.jobCode).join(', ')}. Click to book the first one.`}
              >
                <Hourglass className="w-3.5 h-3.5" />
                <span>Awaiting Token ({awaitingTokenJobs.length})</span>
              </button>
            )}
            <div className="hidden sm:flex items-center gap-1.5 mr-1">
              <span
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-400 border border-amber-500/40"
                title="Rows highlighted in Amber indicate MT Reassign to Yard"
              >
                <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                <span>MT Reassign</span>
              </span>
              <span
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[10px] font-bold bg-purple-500/15 text-purple-400 border border-purple-500/40"
                title="Rows highlighted in Purple indicate FCL Reassign to Yard"
              >
                <span className="w-2 h-2 rounded-full bg-purple-400 shrink-0" />
                <span>FCL Reassign</span>
              </span>
            </div>
            {completedJobsCount > 0 && (
              <button
                type="button"
                onClick={() => setShowCompletedJobs((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  showCompletedJobs
                    ? 'bg-slate-700 text-white border-slate-600'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]'
                }`}
                title="Show or hide completed L1/L2 jobs in the table"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>{showCompletedJobs ? 'Hide Completed' : `Show Completed (${completedJobsCount})`}</span>
              </button>
            )}
            {selectedJobIds.length === 2 && (
              <button
                onClick={handleOpenBogieModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 transition-colors shadow-sm"
                title="Pair exactly two 20FT containers onto a single prime mover & chassis"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Pair 2x20FT as Bogie Trip
              </button>
            )}
            {selectedJobIds.length > 2 && (
              <button
                onClick={() => handleRunAutoPilot(selectedJobIds)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold transition-all shadow-md shadow-indigo-500/20"
                title="Batch dispatch selected jobs across multiple prime movers & drivers via Auto-Pilot"
              >
                <Zap className="w-3.5 h-3.5 fill-current" />
                Batch Dispatch ({selectedJobIds.length} Jobs across Fleet)
              </button>
            )}
            {selectedJobIds.length === 1 && (
              <button
                onClick={() => {
                  const job = jobs.find((j) => j.id === selectedJobIds[0]);
                  if (job) handleOpenAssign(job);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-main)] text-xs font-semibold hover:bg-[var(--bg-surface)] transition-colors"
              >
                <Truck className="w-3.5 h-3.5 text-blue-400" />
                Assign Single Job
              </button>
            )}
          </div>
        ),
      }}
    />
  );
}
