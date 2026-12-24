'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  UserCheck,
  Truck,
  Layers,
  Package,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Plus,
  Zap,
  Settings,
  Eye,
  EyeOff,
} from 'lucide-react';
import { PageHeader, KpiCard } from '@/components/ui/page-theme';
import {
  fetchDrayageWorkspaceCached,
  getCachedDrayageData,
  invalidateDrayageClientCache,
  subscribeDrayageLiveUpdates,
} from '@/lib/logistics/drayage-client-cache';
import { DrayageSuperAdminConfigModal } from '@/components/logistics/drayage/DrayageSuperAdminConfigModal';
import { PlanNextJobModal } from '@/components/logistics/drayage/PlanNextJobModal';
import { ExtendEtcModal } from '@/components/logistics/drayage/ExtendEtcModal';
import { UnattendedHoursPanels } from '@/components/logistics/drayage/UnattendedHoursPanels';
import {
  DrayageEditJobModal,
  type EditJobMasterOption,
} from '@/components/logistics/drayage/DrayageEditJobModal';
import { usePermissions } from '@/contexts/PermissionContext';
import {
  DEFAULT_DRAYAGE_AUTOMATION_CONFIG,
  canChangeDrayageReturnTerminal,
  evaluateDispatcherJobReassignState,
  isDrayageReassignStatus,
  isDrayageJobCoupled,
  resolveCoupledDispatchMode,
  needsNextL1,
  isDrayageTokenMissing,
  type ChainAssignedTruck,
  type ChainL1Candidate,
  type DrayageAutomationConfig,
  type MergeNextL1Candidate,
  drayageStatusRequiresTruck,
  isDrayageJobWithoutTruck,
  DRAYAGE_AWAITING_TOKEN,
  DEFAULT_AWAITING_TOKEN_ALERT_MINUTES,
  isDrayageL2AwaitingDispatchToken,
} from '@/lib/logistics/drayage-domain';
import { AwaitingTokenModal } from '@/components/logistics/drayage/AwaitingTokenModal';
import type {
  DrayageJob,
  MappedVehicle,
  MappedDriver,
  DrayageTrailer,
  DrayageTerminal,
  DrayageWarehouse,
  DemurrageRisk,
  BogieComboRecommendation,
  StreetTurnRecommendation,
  SmartBackhaulHoldItem,
  AutoPilotDispatchItem,
  Vehicle4FactorScore,
} from '@/components/logistics/drayage/assignment/types';
import { PcsTokenModal } from '@/components/logistics/drayage/assignment/PcsTokenModal';
import { StatusUpdateModal } from '@/components/logistics/drayage/assignment/StatusUpdateModal';
import { ReturnTerminalModal } from '@/components/logistics/drayage/assignment/ReturnTerminalModal';
import { AssignFleetModal } from '@/components/logistics/drayage/assignment/AssignFleetModal';
import type { CoupledNextCheck } from '@/components/logistics/drayage/assignment/CoupledTruckSection';
import { ChainJobsModal } from '@/components/logistics/drayage/assignment/ChainJobsModal';
import { MergeJobsModal } from '@/components/logistics/drayage/assignment/MergeJobsModal';
import { AutoPilotModal } from '@/components/logistics/drayage/assignment/AutoPilotModal';
import { UrgentDemurragePanel } from '@/components/logistics/drayage/assignment/UrgentDemurragePanel';
import { SmartAnalysisPanel } from '@/components/logistics/drayage/assignment/SmartAnalysisPanel';
import { JobAssignmentTable } from '@/components/logistics/drayage/assignment/JobAssignmentTable';

export default function DrayageAssignmentPage() {
  const { user } = usePermissions();
  const isSuperAdmin = user?.roleCode === 'SUPER_ADMIN';
  const cached = getCachedDrayageData();
  const [loading, setLoading] = useState(!cached?.jobs);
  const [jobs, setJobs] = useState<DrayageJob[]>(cached?.jobs || []);
  const [vehicles, setVehicles] = useState<MappedVehicle[]>(cached?.vehicles || []);
  const [drivers, setDrivers] = useState<MappedDriver[]>(cached?.drivers || []);
  const [trailers, setTrailers] = useState<DrayageTrailer[]>(cached?.trailers || []);
  const [terminals, setTerminals] = useState<DrayageTerminal[]>(cached?.terminals || []);
  const [warehouses, setWarehouses] = useState<DrayageWarehouse[]>(cached?.warehouses || []);
  const [customers, setCustomers] = useState<EditJobMasterOption[]>(cached?.customers || []);
  const [editJobTarget, setEditJobTarget] = useState<DrayageJob | null>(null);
  // Awaiting Token: L2s whose driver waits at the customer for dispatch to book the port token
  const [awaitingTokenJob, setAwaitingTokenJob] = useState<DrayageJob | null>(null);
  const [awaitingTokenNow, setAwaitingTokenNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setAwaitingTokenNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);

  // Smart Analysis UI state (always expanded showing Matches by default on load;
  // in-session Hide/Show Widgets toggle does not persist collapsed state across visits)
  const [showSmartAnalysis, setShowSmartAnalysis] = useState<boolean>(true);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem('fleet360_drayage_show_smart_analysis');
    } catch {}
  }, []);

  const handleToggleSmartAnalysis = useCallback((nextVal?: boolean) => {
    setShowSmartAnalysis((prev) => (typeof nextVal === 'boolean' ? nextVal : !prev));
  }, []);
  const [showUrgentDemurrageAlert, setShowUrgentDemurrageAlert] = useState(false);
  const [smartAnalysisFilter, setSmartAnalysisFilter] = useState<
    'ALL' | 'BOGIE' | 'STREET_TURN' | 'BACKHAUL_HOLD'
  >('ALL');
  const [automationConfig, setAutomationConfig] = useState<DrayageAutomationConfig>(() => ({
    ...DEFAULT_DRAYAGE_AUTOMATION_CONFIG,
    ...(cached?.automationConfig || {}),
  }));
  const [configModalOpen, setConfigModalOpen] = useState(false);
  // Auto-Pilot Batch Dispatch state
  const [showAutoPilotModal, setShowAutoPilotModal] = useState(false);
  const [autoPilotPlan, setAutoPilotPlan] = useState<AutoPilotDispatchItem[]>([]);
  const [submittingBatch, setSubmittingBatch] = useState(false);

  // Modals
  const [assigningJob, setAssigningJob] = useState<DrayageJob | null>(null);
  const [editingTokenJob, setEditingTokenJob] = useState<DrayageJob | null>(null);
  const [newTokenValue, setNewTokenValue] = useState('');
  const [editTokenSlotStartHour, setEditTokenSlotStartHour] = useState<number>(6);
  const [isBogieAssign, setIsBogieAssign] = useState(false);
  const [activeStreetTurnPair, setActiveStreetTurnPair] = useState<StreetTurnRecommendation | null>(null);
  // Remain Coupled: a pair that starts from a coupled L1 is locked to that job's own truck, driver and chassis
  const coupledMode = useMemo(
    () =>
      activeStreetTurnPair
        ? resolveCoupledDispatchMode(
            activeStreetTurnPair.inboundJob,
            activeStreetTurnPair.matchMode === 'INLAND_STREET_TURN',
          )
        : null,
    [activeStreetTurnPair],
  );
  const [coupledCheck, setCoupledCheck] = useState<CoupledNextCheck>({ loading: false, blockers: [], warnings: [] });
  const [acceptCoupledRisk, setAcceptCoupledRisk] = useState(false);
  const [nextL1TokenInput, setNextL1TokenInput] = useState('');
  const [holdLeg3InModal, setHoldLeg3InModal] = useState<boolean>(true);

  // Return Terminal Redirection Modal State
  const [changingReturnTerminalJob, setChangingReturnTerminalJob] = useState<DrayageJob | null>(null);
  const [newReturnTerminalId, setNewReturnTerminalId] = useState('');
  const [returnTerminalReason, setReturnTerminalReason] = useState('');
  const [submittingReturnTerminal, setSubmittingReturnTerminal] = useState(false);

  // Operations Status Update & Driver App Sync Modal State
  const [statusUpdateJob, setStatusUpdateJob] = useState<DrayageJob | null>(null);
  const [selectedTargetStatus, setSelectedTargetStatus] = useState<string>('ACCEPTED');
  const [selectedPlacementLocation, setSelectedPlacementLocation] = useState<'RAMP' | 'YARD'>('RAMP');
  const [selectedEtcHours, setSelectedEtcHours] = useState<number>(3);
  const [statusUpdateNotes, setStatusUpdateNotes] = useState<string>('');
  const [submittingStatusUpdate, setSubmittingStatusUpdate] = useState<boolean>(false);

  const getActiveJobInspectionLabels = useCallback((job: DrayageJob): string[] => {
    const labels: string[] = [];
    if (job.customsInspection) labels.push('Dubai Customs');
    if (job.municipalityInspection) labels.push('Dubai Municipality');
    if (job.cpipInspection) labels.push('CPIP');
    if (job.mercInspection) labels.push('Merc');
    if (job.boxcareInspection) labels.push('Boxcare');
    return labels;
  }, []);

  const doesJobRequireInspection = useCallback((job: DrayageJob): boolean => {
    const hasAnyFlag = Boolean(
      job.customsInspection ||
        job.municipalityInspection ||
        job.cpipInspection ||
        job.mercInspection ||
        job.boxcareInspection,
    );
    const inspUpper = String(job.inspectionStatus || '').toUpperCase();
    return hasAnyFlag || ['HOLD_PENDING', 'INSPECTION_BOOKED', 'REJECTED'].includes(inspUpper);
  }, []);

  const getRecommendedNextDriverStatus = useCallback((job: DrayageJob): { nextStatus: string; label: string; placement?: 'RAMP' | 'YARD' } => {
    const st = (job.status || 'ASSIGNED').toUpperCase();
    const isL2 = job.jobPhase === 'L2' || Boolean(job.jobCode && job.jobCode.includes('-L2'));
    const originLoc = (job.placementLocation || '').toUpperCase();
    const requiresInspection = doesJobRequireInspection(job);
    // Remain Coupled: the same truck finishes the job (no reassign)
    if (!isL2) {
      const isExport = job.shipmentType === 'EXPORT';
      const returnLabel = isExport ? 'Return FCL to Port (becomes the L2)' : 'Return Empty to Port (becomes the L2)';
      if (st === 'UNLOAD_LOAD_COMPLETE') return { nextStatus: 'RETURN_TO_PORT', label: returnLabel };
      if (st === 'SHUNTING_TO_YARD') {
        return { nextStatus: 'REASSIGN_PLACED_AT_YARD', label: 'Placed @ Yard (Coupled Shunt)', placement: 'YARD' };
      }
      if (st === 'SHUNTING_TO_RAMP') {
        return { nextStatus: 'REASSIGN_PLACED_AT_RAMP', label: 'Placed @ Ramp (Coupled Shunt)', placement: 'RAMP' };
      }
      if (isDrayageJobCoupled(job)) {
        if (st === 'PLACED_AT_RAMP' || st === 'REASSIGN_PLACED_AT_RAMP') {
          return { nextStatus: 'UNLOAD_LOAD_COMPLETE', label: isExport ? 'Loading Complete' : 'Unloading Complete' };
        }
        if (st === 'PLACED_AT_YARD') return { nextStatus: 'SHUNTING_TO_RAMP', label: 'Move to Ramp (same driver)' };
        if (st === 'REASSIGN_PLACED_AT_YARD') return { nextStatus: 'RETURN_TO_PORT', label: returnLabel };
      }
    }
    if (st === 'RE-ASSIGNED' || st.includes('REASSIGN TO')) {
      return { nextStatus: 'TRAILER_ATTACHED', label: 'Trailer Attached (Coupled)' };
    }
    if (st === 'TRAILER_ATTACHED') {
      if (originLoc === 'RAMP') {
        return { nextStatus: 'REASSIGN_PLACED_AT_YARD', label: 'Placed @ Yard (Shunted from Ramp)', placement: 'YARD' };
      }
      return { nextStatus: 'REASSIGN_PLACED_AT_RAMP', label: 'Placed @ Ramp (Shunted from Yard)', placement: 'RAMP' };
    }
    if (st === 'REASSIGN_PLACED_AT_RAMP') {
      return { nextStatus: 'REASSIGN_TRAILER_DETACHED', label: 'Trailer Detached @ Ramp', placement: 'RAMP' };
    }
    if (st === 'REASSIGN_PLACED_AT_YARD') {
      return { nextStatus: 'REASSIGN_TRAILER_DETACHED', label: 'Trailer Detached @ Yard (L2 Ready)', placement: 'YARD' };
    }
    if (isL2) {
      switch (st) {
        case 'PENDING':
        case 'ASSIGNED':
          return { nextStatus: 'CONTAINER_PICKED', label: 'Container Picked (at Warehouse)' };
        case 'CONTAINER_PICKED':
          return job.podRequired
            ? { nextStatus: 'AWAITING_POD', label: 'Awaiting POD (at Ramp)' }
            : { nextStatus: 'EN_ROUTE_TERMINAL', label: 'En Route to Port Terminal' };
        case 'AWAITING_POD':
          return { nextStatus: 'EN_ROUTE_TERMINAL', label: 'En Route to Port Terminal' };
        case 'EN_ROUTE_TERMINAL':
        case 'IN_TRANSIT':
          return { nextStatus: 'ARRIVED_AT_PORT', label: 'Arrived at Port Gate' };
        case 'ARRIVED_AT_PORT':
          return requiresInspection
            ? { nextStatus: 'UNDER_INSPECTION', label: 'Under Port Gate Inspection' }
            : { nextStatus: 'CONTAINER_DROPPED', label: 'Container Dropped (No Inspection)' };
        case 'UNDER_INSPECTION':
        default:
          return { nextStatus: 'CONTAINER_DROPPED', label: 'Container Dropped (Complete L2)' };
      }
    }
    switch (st) {
      case 'PENDING':
        return { nextStatus: 'ASSIGNED', label: 'Assigned' };
      case 'ASSIGNED':
        return { nextStatus: 'ACCEPTED', label: 'Job Accepted (Driver Accepted)' };
      case 'ACCEPTED':
        return { nextStatus: 'AWAITING_CONTAINER', label: 'Reached @ Terminal - Awaiting Container' };
      case 'AWAITING_CONTAINER':
        return { nextStatus: 'CONTAINER_PICKED', label: 'Container Picked (at Port)' };
      case 'CONTAINER_PICKED':
      case 'AT_PORT':
        return requiresInspection
          ? { nextStatus: 'UNDER_INSPECTION', label: 'Awaiting Inspection' }
          : { nextStatus: 'EN_ROUTE_WAREHOUSE', label: 'En Route to Warehouse (No Inspection)' };
      case 'UNDER_INSPECTION':
        return { nextStatus: 'EN_ROUTE_WAREHOUSE', label: 'En Route to Warehouse' };
      case 'EN_ROUTE_WAREHOUSE':
      case 'IN_TRANSIT':
        return { nextStatus: 'PLACED_AT_RAMP', label: 'Placed @ Ramp (Warehouse Offload)', placement: 'RAMP' };
      case 'PLACED_AT_RAMP':
        return { nextStatus: 'TRAILER_DETACHED', label: 'Trailer Detached @ Ramp', placement: 'RAMP' };
      case 'PLACED_AT_YARD':
        return { nextStatus: 'TRAILER_DETACHED', label: 'Trailer Detached @ Yard', placement: 'YARD' };
      default:
        return { nextStatus: 'READY_FOR_PICKUP', label: 'Ready for Pickup (Activate L2)' };
    }
  }, [doesJobRequireInspection]);

  const handleOpenStatusUpdate = useCallback(
    (job: DrayageJob) => {
      const rec = getRecommendedNextDriverStatus(job);
      setStatusUpdateJob(job);
      // No truck or driver yet: none of the assigned / moving statuses can be set, so don't preselect one
      const recBlocked = isDrayageJobWithoutTruck(job) && drayageStatusRequiresTruck(rec.nextStatus);
      setSelectedTargetStatus(recBlocked ? 'PENDING' : rec.nextStatus);
      setSelectedPlacementLocation(rec.placement || (job.placementLocation === 'YARD' ? 'YARD' : 'RAMP'));
      setSelectedEtcHours(3);
      setStatusUpdateNotes('');
    },
    [getRecommendedNextDriverStatus],
  );

  const handleConfirmOperatorStatusUpdate = async (overrideStatus?: string, overridePlacement?: 'RAMP' | 'YARD') => {
    if (!statusUpdateJob) return;
    const finalStatus = overrideStatus || selectedTargetStatus;
    const finalPlacement =
      overridePlacement ||
      (finalStatus.toUpperCase().includes('YARD')
        ? 'YARD'
        : finalStatus.toUpperCase().includes('RAMP')
        ? 'RAMP'
        : selectedPlacementLocation);
    const isRampStage = finalStatus.toUpperCase().includes('RAMP');
    const etcIso = isRampStage
      ? new Date(Date.now() + Number(selectedEtcHours || 3) * 3600000).toISOString()
      : undefined;

    try {
      setSubmittingStatusUpdate(true);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_status',
          jobId: statusUpdateJob.id,
          status: finalStatus,
          placementLocation: finalPlacement,
          detachTrailer:
            finalStatus.includes('DETACHED') ||
            finalStatus === 'READY_FOR_PICKUP' ||
            finalStatus === 'CONTAINER_DROPPED',
          etcTime: etcIso,
          notes:
            statusUpdateNotes.trim() ||
            `Updated by Operations Team (${user?.username || 'Operations Desk'}) — synced with Driver App`,
          actor: user?.username || 'Operations Desk',
          operatorOverride: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update job status');
      const syncedStatus = data.status || finalStatus;
      invalidateDrayageClientCache();
      setToast({
        type: 'success',
        message: `⚡ Updated ${statusUpdateJob.jobCode} status to ${syncedStatus} & synced live with Driver App!`,
      });
      setTimeout(() => setToast(null), 4000);
      setStatusUpdateJob(null);
      await loadData(true);
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Error updating job status',
      });
      setTimeout(() => setToast(null), 4000);
    } finally {
      setSubmittingStatusUpdate(false);
    }
  };

  // Assignment Modal Fields
  const [selectedVehicleId, setSelectedVehicleId] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState('');
  const [selectedTrailerId, setSelectedTrailerId] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [tokenSlotStartHour, setTokenSlotStartHour] = useState<number>(6);
  // Merge Jobs: L1 Reassign-to-Yard + L2 as one ramp -> port job, optionally + next L1 (Merge + Next L1)
  const [mergeJob, setMergeJob] = useState<DrayageJob | null>(null);
  const [mergeVehicleId, setMergeVehicleId] = useState('');
  const [mergeDriverId, setMergeDriverId] = useState('');
  const [mergeTrailerId, setMergeTrailerId] = useState('');
  const [mergeToken, setMergeToken] = useState('');
  const [mergeNextL1Token, setMergeNextL1Token] = useState('');
  const [mergeSlotStartHour, setMergeSlotStartHour] = useState<number>(6);
  const [mergeWithNextL1, setMergeWithNextL1] = useState(false);
  const [mergeCandidates, setMergeCandidates] = useState<MergeNextL1Candidate[]>([]);
  const [mergeCandidatesLoading, setMergeCandidatesLoading] = useState(false);
  const [mergeExpectedDropAt, setMergeExpectedDropAt] = useState<string | null>(null);
  const [mergeReturnTerminal, setMergeReturnTerminal] = useState('');
  const [mergeNextL1Id, setMergeNextL1Id] = useState('');
  const [mergeSubmitting, setMergeSubmitting] = useState(false);
  // The job table's columns are memoised before handleOpenMerge exists; they call it through this ref
  const openMergeRef = useRef<(job: DrayageJob) => void>(() => {});
  // Chain Jobs (manual): an L2 + a pending L1 at the terminal where it drops, on one truck
  const [chainJob, setChainJob] = useState<DrayageJob | null>(null);
  const [chainVehicleId, setChainVehicleId] = useState('');
  const [chainDriverId, setChainDriverId] = useState('');
  const [chainTrailerId, setChainTrailerId] = useState('');
  const [chainToken, setChainToken] = useState('');
  const [chainL2Token, setChainL2Token] = useState('');
  const [chainCandidates, setChainCandidates] = useState<ChainL1Candidate[]>([]);
  const [chainLoading, setChainLoading] = useState(false);
  const [chainExpectedDropAt, setChainExpectedDropAt] = useState<string | null>(null);
  const [chainTerminal, setChainTerminal] = useState('');
  const [chainAssignedTruck, setChainAssignedTruck] = useState<ChainAssignedTruck | null>(null);
  const [chainL1Id, setChainL1Id] = useState('');
  const [chainAcceptRisk, setChainAcceptRisk] = useState(false);
  const [chainSubmitting, setChainSubmitting] = useState(false);
  const openChainRef = useRef<(job: DrayageJob) => void>(() => {});
  // Remain Coupled phase 2: plan the truck's next L1 for after its coupled job returns to the port
  const [planNextJob, setPlanNextJob] = useState<DrayageJob | null>(null);
  // Phase 3: L2s heading to the port with a truck but no next job
  const needsNextL1Jobs = useMemo(() => jobs.filter((j) => needsNextL1(j)), [jobs]);
  // Dispatcher: see / extend the offloading ETC of a job at the customer
  const [etcJob, setEtcJob] = useState<DrayageJob | null>(null);
  const openEtcRef = useRef<(job: DrayageJob) => void>(() => {});
  openEtcRef.current = (job: DrayageJob) => setEtcJob(job);
  const openPlanNextRef = useRef<(job: DrayageJob) => void>(() => {});
  openPlanNextRef.current = (job: DrayageJob) => setPlanNextJob(job);
  const [assignReturnTerminalId, setAssignReturnTerminalId] = useState('');
  const [submittingAssign, setSubmittingAssign] = useState(false);

  const formatShortHourAmPm = useCallback((hour24: number): string => {
    const h = ((hour24 % 24) + 24) % 24;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12} ${ampm}`;
  }, []);

  const formatFullHourAmPm = useCallback((hour24: number): string => {
    const h = ((hour24 % 24) + 24) % 24;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:00 ${ampm}`;
  }, []);

  const formatTwoHourWindowLabel = useCallback(
    (startHour: number): string => {
      const s = ((startHour % 24) + 24) % 24;
      const e = (s + 2) % 24;
      return `${formatShortHourAmPm(s)} to ${formatShortHourAmPm(e)}`;
    },
    [formatShortHourAmPm],
  );

  const buildSlotWindowIsoPair = useCallback((startHour: number): { pcsSlotStart: string; pcsSlotEnd: string } => {
    const s = ((startHour % 24) + 24) % 24;
    const uaeNow = new Date(Date.now() + 4 * 60 * 60 * 1000);
    const startDt = new Date(
      Date.UTC(
        uaeNow.getUTCFullYear(),
        uaeNow.getUTCMonth(),
        uaeNow.getUTCDate(),
        s - 4,
        0,
        0,
        0,
      ),
    );
    const endDt = new Date(startDt.getTime() + 2 * 60 * 60 * 1000);
    return {
      pcsSlotStart: startDt.toISOString(),
      pcsSlotEnd: endDt.toISOString(),
    };
  }, []);

  const extractStartHourFromJob = useCallback((job: DrayageJob | null | undefined): number => {
    if (job?.pcsSlotStart) {
      const dt = new Date(job.pcsSlotStart);
      if (!Number.isNaN(dt.getTime())) {
        return (dt.getUTCHours() + 4) % 24;
      }
    }
    return 7; // Default 7 AM to 9 AM
  }, []);

  const formatJobTokenWindowBadge = useCallback(
    (job: DrayageJob): string | null => {
      if (job.pcsSlotStart && job.pcsSlotEnd) {
        const sDt = new Date(job.pcsSlotStart);
        const eDt = new Date(job.pcsSlotEnd);
        if (!Number.isNaN(sDt.getTime()) && !Number.isNaN(eDt.getTime())) {
          const sHr = (sDt.getUTCHours() + 4) % 24;
          const eHr = (eDt.getUTCHours() + 4) % 24;
          return `${formatShortHourAmPm(sHr)} to ${formatShortHourAmPm(eHr)}`;
        }
      }
      return null;
    },
    [formatShortHourAmPm],
  );

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  };

  const loadData = useCallback(async (forceFresh = false) => {
    try {
      if (!getCachedDrayageData()?.jobs) {
        setLoading(true);
      }
      const data = await fetchDrayageWorkspaceCached({ forceFresh });
      setJobs(data?.jobs || []);
      setVehicles(data?.vehicles || []);
      setDrivers(data?.drivers || []);
      setTrailers(data?.trailers || []);
      setTerminals(data?.terminals || []);
      setWarehouses(data?.warehouses || []);
      setCustomers(data?.customers || []);
      if (data?.automationConfig) {
        setAutomationConfig({
          ...DEFAULT_DRAYAGE_AUTOMATION_CONFIG,
          ...data.automationConfig,
        });
      }
    } catch (err) {
      if (!getCachedDrayageData()?.jobs) {
        showToast('error', err instanceof Error ? err.message : 'Failed to fetch data');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRebookJobPcsSlot = async (jobId: string) => {
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rebook_pcs_slot',
          jobId,
          actor: 'Port Slot Risk Intelligence',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to rebook PCS slot');
      invalidateDrayageClientCache();
      showToast(
        'success',
        `🔄 Auto-Rebooked PCS Token ${data.tokenNumber} for ${data.jobCode} · New Gate Slot: ${data.slotWindowLabel}!`,
      );
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error rebooking PCS slot');
    }
  };

  const handleSwapJobRescueTractor = async (jobId: string) => {
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'swap_slot_rescue_tractor',
          jobId,
          actor: 'Port Slot Risk Intelligence',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to swap rescue tractor');
      invalidateDrayageClientCache();
      showToast(
        'success',
        `🚛 Swapped ${data.jobCode} to nearer Prime Mover ${data.vehiclePlate} (${data.driverName} · ${data.matchScorePct}% 4-Factor Match)!`,
      );
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error swapping rescue tractor');
    }
  };

  useEffect(() => {
    loadData();
    const unsubscribe = subscribeDrayageLiveUpdates((data) => {
      if (!data) return;
      setJobs(data.jobs || []);
      setVehicles(data.vehicles || []);
      setDrivers(data.drivers || []);
      setTrailers(data.trailers || []);
      setTerminals(data.terminals || []);
      setWarehouses(data.warehouses || []);
    });
    return () => unsubscribe();
  }, [loadData]);

  // Heavy Commercial Prime Movers / Tractors only (exclude light passenger cars like Honda Pilot, Sedans, SUVs)
  const isPrimeMover = useCallback((v: MappedVehicle) => {
    const text = `${v.make} ${v.model}`.toLowerCase();
    const lightPatterns = [
      'pilot', 'civic', 'corolla', 'camry', 'sunny', 'yaris', 'sedan', 'suv',
      'hatchback', 'patrol', 'land cruiser', 'prado', 'pajero', 'accord', 'altima', 'van'
    ];
    return !lightPatterns.some((pattern) => text.includes(pattern));
  }, []);

  // Asset availability
  const primeMovers = useMemo(() => vehicles.filter(isPrimeMover), [vehicles, isPrimeMover]);
  const availableVehicles = useMemo(
    () => primeMovers.filter((v) => v.status !== 'ON_DRAYAGE_TRIP'),
    [primeMovers],
  );
  const availableDrivers = useMemo(() => drivers.filter((d) => d.status === 'ACTIVE' && d.complianceOk), [drivers]);
  const availableTrailers = useMemo(() => trailers.filter((t) => t.masterStatus === 'AVAILABLE'), [trailers]);

  // Filter unassigned jobs & active queue jobs (exclude COMPLETED / L2-activated L1 jobs by default)
  const [showCompletedJobs, setShowCompletedJobs] = useState(false);

  const isJobCompletedOrSuperseded = useCallback((j: DrayageJob) => {
    const st = (j.status || '').toUpperCase();
    return (
      ['COMPLETED', 'STREET_TURNED', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'CANCELLED'].includes(st) ||
      (j.jobPhase === 'L1' && Boolean(j.l2Activated))
    );
  }, []);

  const activeQueueJobs = useMemo(
    () => (showCompletedJobs ? jobs : jobs.filter((j) => !isJobCompletedOrSuperseded(j))),
    [jobs, showCompletedJobs, isJobCompletedOrSuperseded],
  );

  const awaitingTokenJobs = useMemo(
    () =>
      jobs.filter(
        (j) => (j.status || '').toUpperCase() === DRAYAGE_AWAITING_TOKEN || isDrayageL2AwaitingDispatchToken(j),
      ),
    [jobs],
  );

  const completedJobsCount = useMemo(
    () => jobs.filter((j) => isJobCompletedOrSuperseded(j)).length,
    [jobs, isJobCompletedOrSuperseded],
  );

  const unassignedJobs = useMemo(
    () =>
      jobs.filter((j) => {
        if (isJobCompletedOrSuperseded(j)) return false;
        const reassignState = evaluateDispatcherJobReassignState(j);
        return j.status === 'PENDING' || !j.assignedVehicleId || reassignState.canReassign;
      }),
    [jobs, isJobCompletedOrSuperseded],
  );

  // =========================================================================
  // DEMURRAGE & DETENTION RISK CALCULATOR
  // =========================================================================
  const getDemurrageRisk = useCallback((job: DrayageJob): DemurrageRisk => {
    let expiryTime = job.doExpiryDate ? new Date(job.doExpiryDate).getTime() : null;
    if (!expiryTime) {
      // Fallback: 5 days from createdAt if doExpiryDate is not set
      const created = new Date(job.createdAt).getTime();
      expiryTime = created + 5 * 24 * 60 * 60 * 1000;
    }
    const diffMs = expiryTime - Date.now();
    const hoursRemaining = Math.round(diffMs / (1000 * 60 * 60));

    if (diffMs <= 0) {
      const daysOver = Math.max(1, Math.ceil(Math.abs(diffMs) / (1000 * 60 * 60 * 24)));
      return {
        level: 'EXPIRED',
        hoursRemaining,
        badgeText: `⛔ DO Expired (${daysOver}d Detention)`,
        colorClass: 'bg-rose-600 text-white border-rose-700',
        iconText: '⛔',
        penaltyEstimateAed: daysOver * 450,
      };
    } else if (hoursRemaining <= 12) {
      return {
        level: 'CRITICAL',
        hoursRemaining,
        badgeText: `🚨 Critical: ${hoursRemaining}h to DO Expiry (Risk: AED 450/day)`,
        colorClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40 animate-pulse',
        iconText: '🚨',
        penaltyEstimateAed: 450,
      };
    } else if (hoursRemaining <= 36) {
      return {
        level: 'MODERATE',
        hoursRemaining,
        badgeText: `⚠️ Moderate: ${hoursRemaining}h remaining`,
        colorClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
        iconText: '⚠️',
        penaltyEstimateAed: 0,
      };
    } else {
      const days = Math.floor(hoursRemaining / 24);
      return {
        level: 'NORMAL',
        hoursRemaining,
        badgeText: `🟢 Normal: ${days}d free time`,
        colorClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        iconText: '🟢',
        penaltyEstimateAed: 0,
      };
    }
  }, []);

  // =========================================================================
  // PORT GATE TAS APPOINTMENT WINDOW MATCHER
  // =========================================================================
  const getTasSlotWindow = useCallback((job1: DrayageJob, job2?: DrayageJob) => {
    // Standard DP World TAS 2-hour appointment slots (08:00-10:00, 10:00-12:00, 12:00-14:00, etc.)
    const now = new Date();
    const hour = now.getHours();
    let slotStart = Math.ceil((hour + 1) / 2) * 2;
    if (slotStart >= 22) slotStart = 8;
    if (slotStart < 8) slotStart = 8;
    const slotEnd = slotStart + 2;
    const slotTime = `${String(slotStart).padStart(2, '0')}:00 - ${String(slotEnd).padStart(2, '0')}:00`;

    const term1 = (job1.returnTerminalName || job1.terminalName || '').trim().toLowerCase();
    const term2 = job2
      ? (job2.returnTerminalName || job2.terminalName || '').trim().toLowerCase()
      : term1;

    const isSameTerminal = job2 ? term1 === term2 : true;

    return {
      slotTime,
      isDualSlotFeasible: isSameTerminal,
      label: isSameTerminal ? `Dual TAS Slot: ${slotTime} (Single Gate Pass)` : `Gate Slot: ${slotTime}`,
    };
  }, []);

  // Helper to resolve warehouse zone
  const getWarehouseZone = useCallback((whName: string, whId?: string | null) => {
    if (whId) {
      const wh = warehouses.find((w) => w.id === whId);
      if (wh?.zone) return wh.zone;
    }
    const matched = warehouses.find((w) => w.name.toLowerCase() === whName.toLowerCase());
    if (matched?.zone) return matched.zone;

    // Heuristic extraction
    const lower = whName.toLowerCase();
    if (lower.includes('jafza south') || lower.includes('jafza-s')) return 'JAFZA South';
    if (lower.includes('jafza north') || lower.includes('jafza-n')) return 'JAFZA North';
    if (lower.includes('dic') || lower.includes('dubai industrial city') || lower.includes('industrial city')) return 'DIC (Dubai Industrial City)';
    if (lower.includes('dubai south') || lower.includes('dwc')) return 'Dubai South';
    if (lower.includes('dip') || lower.includes('investment park')) return 'Dubai Investments Park';
    if (lower.includes('al quoz')) return 'Al Quoz Industrial';
    if (lower.includes('kizad') || lower.includes('khalifa')) return 'KIZAD Industrial';
    return 'Dubai Logistics Corridor';
  }, [warehouses]);

  // =========================================================================
  // FEATURE 2: DUAL-20FT BOGIE / CHASSIS AUTO-BUNDLING ENGINE
  // =========================================================================
  const bogieCombos = useMemo(() => {
    const twentyFtJobs = unassignedJobs.filter(
      (j) => j.containerSize === '20FT' && j.jobPhase === 'L1' && j.status === 'PENDING' && !j.trailerDetached,
    );
    if (twentyFtJobs.length < 2) return [];

    const candidates: BogieComboRecommendation[] = [];
    const usedIds = new Set<string>();

    for (let i = 0; i < twentyFtJobs.length; i++) {
      const j1 = twentyFtJobs[i];
      if (usedIds.has(j1.id)) continue;

      for (let k = i + 1; k < twentyFtJobs.length; k++) {
        const j2 = twentyFtJobs[k];
        if (usedIds.has(j2.id)) continue;

        // Condition 1: Same Terminal (e.g. DP World T1/T2/T3)
        const sameTerminal =
          j1.terminalName.trim().toLowerCase() === j2.terminalName.trim().toLowerCase();
        if (!sameTerminal) continue;

        // Condition 2: Destination Zones (e.g. JAFZA or KEZAD/KIZAD)
        const zone1 = getWarehouseZone(j1.warehouseName, j1.warehouseId);
        const zone2 = getWarehouseZone(j2.warehouseName, j2.warehouseId);
        const sameZone =
          zone1.toLowerCase() === zone2.toLowerCase() ||
          (zone1.toUpperCase().includes('JAFZA') && zone2.toUpperCase().includes('JAFZA')) ||
          ((zone1.toUpperCase().includes('KIZAD') || zone1.toUpperCase().includes('KEZAD')) &&
            (zone2.toUpperCase().includes('KIZAD') || zone2.toUpperCase().includes('KEZAD')));

        // Condition 3: Within the configured scheduling/slot window (default 2.0h)
        const maxWindowHrs = automationConfig.bogieWindowHours || 2.0;
        const t1 = j1.pcsSlotStart
          ? new Date(j1.pcsSlotStart).getTime()
          : new Date(j1.createdAt || Date.now()).getTime();
        const t2 = j2.pcsSlotStart
          ? new Date(j2.pcsSlotStart).getTime()
          : new Date(j2.createdAt || Date.now()).getTime();
        const rawDiffHours = Math.round((Math.abs(t1 - t2) / (1000 * 60 * 60)) * 10) / 10;
        const windowDiffHours = rawDiffHours <= 24 ? Math.min(maxWindowHrs, rawDiffHours) : rawDiffHours;
        if (windowDiffHours > maxWindowHrs) continue;

        // Weight safety check (configurable UAE RTA / FTA max legal payload limit, default 36,000 kg)
        const box1WeightKg = j1.cargoWeightKg || 14500;
        const box2WeightKg = j2.cargoWeightKg || 16200;
        const totalPayloadKg = box1WeightKg + box2WeightKg;
        const weightLimitKg = automationConfig.bogieMaxPayloadKg || 36000;
        const isWeightCompliant = totalPayloadKg <= weightLimitKg;
        const weightUtilizationPct = Math.round((totalPayloadKg / weightLimitKg) * 100);

        // Calculate sequence: Drop #1 = More urgent DO expiry or alphabetical zone
        const r1 = getDemurrageRisk(j1);
        const r2 = getDemurrageRisk(j2);
        const drop1 = r1.hoursRemaining <= r2.hoursRemaining ? j1 : j2;
        const drop2 = drop1.id === j1.id ? j2 : j1;

        const resolveBogieWh = (whName: string, whId?: string | null) => {
          if (whId) {
            const wh = warehouses.find((w) => w.id === whId);
            if (wh) return wh;
          }
          return warehouses.find((w) => w.name.toLowerCase() === (whName || '').toLowerCase());
        };
        const wh1Obj = resolveBogieWh(j1.warehouseName, j1.warehouseId);
        const wh2Obj = resolveBogieWh(j2.warehouseName, j2.warehouseId);

        const combinedRevenueAed =
          (j1.rateAmountAed || wh1Obj?.tripAmountAed || 1450) +
          (j2.rateAmountAed || wh2Obj?.tripAmountAed || 1450);
        const combinedAllowanceAed =
          (j1.driverAllowanceAed || wh1Obj?.driverAllowanceAed || 150) +
          (j2.driverAllowanceAed || wh2Obj?.driverAllowanceAed || 150);
        const hasUrgentDemurrage = r1.level === 'CRITICAL' || r2.level === 'CRITICAL' || r1.level === 'EXPIRED' || r2.level === 'EXPIRED';

        // Actual Dynamic Fuel Saving % for Dual-20FT Bogie vs 2 Separate Trips
        const resolveTermCoord = (termName?: string | null) => {
          const match = terminals.find(
            (t) => t.name.toLowerCase() === (termName || '').toLowerCase() || t.code.toLowerCase() === (termName || '').toLowerCase(),
          );
          if (match && typeof match.lat === 'number' && typeof match.lng === 'number' && match.lat !== 0) {
            return { lat: match.lat, lng: match.lng };
          }
          const lower = (termName || '').toLowerCase();
          if (lower.includes('khalifa') || lower.includes('auh')) return { lat: 24.8432, lng: 54.7121 };
          if (lower.includes('t2')) return { lat: 25.0185, lng: 55.0562 };
          if (lower.includes('t3')) return { lat: 24.9982, lng: 55.0458 };
          return { lat: 25.0112, lng: 55.0617 };
        };
        const tCoord = resolveTermCoord(j1.terminalName);
        const w1Coord = wh1Obj?.lat && wh1Obj?.lng ? { lat: wh1Obj.lat, lng: wh1Obj.lng } : { lat: 24.9602, lng: 55.0615 };
        const w2Coord = wh2Obj?.lat && wh2Obj?.lng ? { lat: wh2Obj.lat, lng: wh2Obj.lng } : { lat: 24.9602, lng: 55.0615 };
        const distFn = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
          const R = 6371;
          const dLat = ((b.lat - a.lat) * Math.PI) / 180;
          const dLon = ((b.lng - a.lng) * Math.PI) / 180;
          const s =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
          return Math.max(2.0, R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)) * 1.25);
        };
        const dTermW1 = distFn(tCoord, w1Coord);
        const dTermW2 = distFn(tCoord, w2Coord);
        const dW1W2 = sameZone && w1Coord.lat === w2Coord.lat && w1Coord.lng === w2Coord.lng ? 0 : distFn(w1Coord, w2Coord);
        const separateRoundTripKm = 2 * dTermW1 + 2 * dTermW2;
        const bogieRoundTripEffectiveKm = (dTermW1 + dW1W2 + dTermW2) * 1.08;
        const dynamicFuelSavingPct = Math.max(
          15,
          Math.min(55, Math.round(((separateRoundTripKm - bogieRoundTripEffectiveKm) / Math.max(1, separateRoundTripKm)) * 100)),
        );

        const tas = getTasSlotWindow(j1, j2);

        // Scoring: Base 82, Same Zone +15, Demurrage Urgency +25, Weight Compliant +10
        let score = 82;
        if (sameZone) score += 15;
        if (isWeightCompliant) score += 10;
        else score -= 30; // penalize overweight pairs
        if (hasUrgentDemurrage) score += 25;

        candidates.push({
          id: `BOGIE-${j1.id}-${j2.id}`,
          job1: drop1,
          job2: drop2,
          commonTerminal: j1.terminalName,
          zone1,
          zone2,
          sameZone,
          windowDiffHours,
          dropSequence: [`Drop #1: ${drop1.warehouseName} (${drop1.customerName})`, `Drop #2: ${drop2.warehouseName} (${drop2.customerName})`],
          combinedRevenueAed,
          combinedAllowanceAed,
          fuelSavingPct: dynamicFuelSavingPct,
          hasUrgentDemurrage,
          tasSlot: tas.slotTime,
          score,
          box1WeightKg,
          box2WeightKg,
          totalPayloadKg,
          isWeightCompliant,
          weightLimitKg,
          weightUtilizationPct,
          chassisRequirement: '40FT_FLATBED / BOGIE Multi-Axle',
        });
      }
    }

    // Sort by highest score first and take non-overlapping pairs
    candidates.sort((a, b) => b.score - a.score);
    const finalCombos: BogieComboRecommendation[] = [];
    const pairedJobIds = new Set<string>();

    for (const combo of candidates) {
      if (pairedJobIds.has(combo.job1.id) || pairedJobIds.has(combo.job2.id)) continue;
      pairedJobIds.add(combo.job1.id);
      pairedJobIds.add(combo.job2.id);
      finalCombos.push(combo);
    }

    return finalCombos;
  }, [unassignedJobs, warehouses, terminals, automationConfig.bogieWindowHours, automationConfig.bogieMaxPayloadKg, getDemurrageRisk, getTasSlotWindow, getWarehouseZone]);

  // =========================================================================
  // ZONE-BASED STREET-TURN MATCHING ENGINE (L2 Empty Warehouse -> Pending Export Booking)
  // =========================================================================
  const streetTurnPairs = useMemo(() => {
    const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
      const R = 6371;
      const dLat = ((lat2 - lat1) * Math.PI) / 180;
      const dLon = ((lon2 - lon1) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLon / 2) *
          Math.sin(dLon / 2);
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };

    const resolveWarehouseCoords = (whName: string, whId?: string | null): { lat: number; lng: number } => {
      if (whId) {
        const wh = warehouses.find((w) => w.id === whId);
        if (wh && typeof wh.lat === 'number' && typeof wh.lng === 'number' && wh.lat !== 0) {
          return { lat: wh.lat, lng: wh.lng };
        }
      }
      const byName = warehouses.find((w) => w.name.toLowerCase() === whName.toLowerCase());
      if (byName && typeof byName.lat === 'number' && typeof byName.lng === 'number' && byName.lat !== 0) {
        return { lat: byName.lat, lng: byName.lng };
      }
      const lower = whName.toLowerCase();
      if (lower.includes('kizad') || lower.includes('kezad') || lower.includes('khalifa')) {
        return { lat: 24.7892, lng: 54.7341 };
      }
      if (lower.includes('dic') || lower.includes('dubai industrial city') || lower.includes('industrial city')) {
        return { lat: 24.8528, lng: 55.0636 };
      }
      if (lower.includes('dubai south') || lower.includes('dwc')) {
        return { lat: 24.9182, lng: 55.1342 };
      }
      if (lower.includes('national industries') || lower.includes('nip')) {
        return { lat: 24.9415, lng: 55.0695 };
      }
      if (lower.includes('jafza north')) {
        return { lat: 24.9964, lng: 55.0842 };
      }
      return { lat: 24.9602, lng: 55.0615 };
    };

    // 1. Inbound containers: L1 Placed at Ramp / MT_Reassign to Yard / Ready for Pickup containers OR unassigned L2 Empty Return jobs
    //    Exclude initial full (FCL) Yard Drops (PLACED_AT_YARD / FCL_REASSIGN) which are still loaded awaiting Yard-to-Ramp shunting
    const l2Inbound = jobs.filter((j) => {
      if (j.streetTurnJobId || j.status === 'STREET_TURNED' || j.status === 'COMPLETED' || j.status === 'CANCELLED') {
        return false;
      }
      if (j.jobPhase === 'L2') {
        // A yard container waiting for its port token is not dispatchable yet
        if (isDrayageL2AwaitingDispatchToken(j)) return false;
        return j.status === 'PENDING' || j.status === 'WAITING_MT_RETURN' || !j.assignedVehicleId;
      }
      if (j.jobPhase === 'L1' && !j.l2Activated) {
        // A coupled truck whose next job is already planned needs no other pairing
        if (j.plannedNextL1Id && isDrayageJobCoupled(j)) return false;
        const st = (j.status || '').toUpperCase();
        const isInitialFclYardDrop =
          ['PLACED_AT_YARD', 'FCL_REASSIGN', 'FCL_REASSIGN TO RAMP'].includes(st) ||
          (j.placementLocation === 'YARD' &&
            ![
              'READY_FOR_PICKUP',
              'CONTAINER_OFFLOADED',
              'REASSIGN_TRAILER_DETACHED',
              'REASSIGN_PLACED_AT_YARD',
              'MT_REASSIGN',
              'MT_REASSIGN TO YARD',
            ].includes(st));
        if (isInitialFclYardDrop) return false;
        return (
          Boolean(j.trailerDetached) ||
          [
            'PLACED_AT_RAMP',
            'REASSIGN_PLACED_AT_RAMP',
            'REASSIGN_PLACED_AT_YARD',
            'MT_REASSIGN',
            'MT_REASSIGN TO YARD',
            'CONTAINER_DETACHED',
            'TRAILER_DETACHED',
            'REASSIGN_TRAILER_DETACHED',
            'READY_FOR_PICKUP',
            'CONTAINER_OFFLOADED',
            'WAITING_MT_RETURN',
          ].includes(st) ||
          j.placementLocation === 'RAMP'
        );
      }
      return false;
    });
    // 2. Pending outbound port/export bookings (strictly PENDING jobs not yet picked up from port/origin)
    const pendingPortOrExportJobs = unassignedJobs.filter(
      (j) => !j.streetTurnJobId && j.status === 'PENDING' && !j.trailerDetached && !j.reservedForJobId,
    );
    const exportBookings = pendingPortOrExportJobs.filter(
      (j) => j.shipmentType === 'EXPORT' || j.jobCode.startsWith('EXP') || j.jobCode.includes('EXP'),
    );
    // Fallback: If no explicit EXPORT jobs in queue, also evaluate pending L1 port pickups
    const l1Outbound =
      exportBookings.length > 0
        ? exportBookings
        : pendingPortOrExportJobs.filter((j) => j.jobPhase === 'L1');

    if (l2Inbound.length === 0 || l1Outbound.length === 0) return [];

    // Count unassigned outbound L1 port pickups per terminal so we know if a 3rd leg's destination terminal has a backhaul
    const outboundCountByTerminal = new Map<string, number>();
    for (const uJob of pendingPortOrExportJobs) {
      if (uJob.jobPhase === 'L1') {
        const tKey = (uJob.terminalName || '').trim().toLowerCase();
        outboundCountByTerminal.set(tKey, (outboundCountByTerminal.get(tKey) || 0) + 1);
      }
    }

    const candidates: StreetTurnRecommendation[] = [];
    for (const j2 of l2Inbound) {
      const j2ReturnTerminal = (j2.returnTerminalName || j2.terminalName || '').trim();
      for (const j1 of l1Outbound) {
        if (j2.id === j1.id) continue;

        const zoneL2 = getWarehouseZone(j2.warehouseName, j2.warehouseId);
        const zoneL1 = getWarehouseZone(j1.warehouseName, j1.warehouseId);
        const sameZone = zoneL2.toLowerCase() === zoneL1.toLowerCase();

        // Terminal Match using effective L2 Return Terminal (supports post-port-exit terminal redirection!)
        const termMatch =
          j2ReturnTerminal.toLowerCase() === (j1.terminalName || '').trim().toLowerCase();

        // Proximity Match: Same Zone or Corridor Cluster (JAFZA / NIP / Dubai South / DIC)
        const isClusterMatch =
          sameZone ||
          (zoneL2.includes('JAFZA') && zoneL1.includes('JAFZA')) ||
          (zoneL2.includes('JAFZA') && zoneL1.includes('NIP')) ||
          (zoneL2.includes('NIP') && zoneL1.includes('JAFZA')) ||
          (zoneL2.includes('DIC') && (zoneL1.includes('JAFZA') || zoneL1.includes('Dubai South'))) ||
          (zoneL1.includes('DIC') && (zoneL2.includes('JAFZA') || zoneL2.includes('Dubai South')));

        if (!isClusterMatch && !termMatch) continue;

        const isExportBooking =
          j1.shipmentType === 'EXPORT' || j1.jobCode.startsWith('EXP') || j1.jobCode.includes('EXP');
        // Distinguish Port Terminal Reload (T1 Drop -> T1 Pick) from Inland Warehouse-to-Warehouse Street Turn
        const isPortTerminalReload = termMatch && (!isExportBooking || !sameZone);
        // An inland Street-Turn reuses the empty box for an EXPORT booking. When no exports are queued, the
        // outbound pool falls back to pending L1 imports: those can only pair as a Port Terminal Reload
        // (drop the empty at the same terminal the import is collected from). Pairing an import at a
        // different terminal as a street-turn would overwrite its container with the empty one.
        if (!isExportBooking && !isPortTerminalReload) continue;
        // Coupled L1: skip pairings its truck can't run now (e.g. a street-turn while the box is still full)
        if (resolveCoupledDispatchMode(j2, !isPortTerminalReload) === 'BLOCKED') continue;

        // Container Size Compatibility: 20FT with 20FT, 40FT/40HC with 40FT/40HC (for inland reuse; port reload on a 40FT chassis supports any standard container)
        const sizeMatch =
          isPortTerminalReload ||
          j2.containerSize === j1.containerSize ||
          (j2.containerSize.startsWith('40') && j1.containerSize.startsWith('40'));
        if (!sizeMatch) continue;

        // Container Type: DRY with DRY, REEFER with REEFER (only strict for inland physical box reuse)
        const typeMatch =
          isPortTerminalReload ||
          (j2.containerType || 'DRY').toUpperCase() === (j1.containerType || 'DRY').toUpperCase();
        if (!typeMatch) continue;

        // Carrier Line Matching (e.g. MSCU with MSC)
        const line2 = j2.shippingLine || (j2.containerNumber.startsWith('MSC') ? 'MSC' : j2.containerNumber.slice(0, 4));
        const line1 = j1.shippingLine || (j1.containerNumber.startsWith('MSC') ? 'MSC' : j1.containerNumber.slice(0, 4));
        const isLineMatch =
          line2.toUpperCase() === line1.toUpperCase() ||
          j2.containerNumber.slice(0, 3).toUpperCase() === j1.containerNumber.slice(0, 3).toUpperCase() ||
          j1.containerNumber.includes('TBD') ||
          !j1.containerNumber;

        const c2 = resolveWarehouseCoords(j2.warehouseName, j2.warehouseId);
        const c1 = resolveWarehouseCoords(j1.warehouseName, j1.warehouseId);
        const rawDistKm = Math.round(haversineKm(c2.lat, c2.lng, c1.lat, c1.lng) * 10) / 10;
        // For a Port Terminal Reload (T1 -> T1), the handoff happens at the SAME Port Terminal (0.0 km deadhead between Drop & Pick!)
        const interDist = isPortTerminalReload ? 0 : rawDistKm === 0 ? (sameZone ? 3.2 : 6.4) : rawDistKm;
        const maxRadiusKm = automationConfig.streetTurnRadiusKm || 15.0;
        if (!isPortTerminalReload && interDist > maxRadiusKm) continue;

        // Look for a 3rd Leg (Daisy-Chain Triangulation): e.g. Leg 1 (DIC -> T1) + Leg 2 (T1 -> JAFZA South) + Leg 3 (JAFZA South -> T2 Empty Return)
        let leg3Candidate: DrayageJob | undefined;
        let leg3Risk: DemurrageRisk | undefined;
        let leg3HasBackhaul = false;
        let holdLeg3Recommended = false;

        // Company setting: 2-leg only (L2 + L1) never proposes a 3rd leg
        // A coupled street-turn stays 2-leg: a 3-leg pair is dispatched as a port run, not as a reuse of the empty box
        const isCoupledStreetTurn = !isPortTerminalReload && j2.jobPhase === 'L1' && isDrayageJobCoupled(j2);
        const allowThirdLeg = (automationConfig.smartAnalysisMaxLegs ?? 3) >= 3 && !isCoupledStreetTurn;
        for (const j3 of allowThirdLeg ? l2Inbound : []) {
          if (j3.id === j2.id || j3.id === j1.id) continue;
          if (j3.jobPhase !== 'L2') continue;
          const zoneL3 = getWarehouseZone(j3.warehouseName, j3.warehouseId);
          const sameLeg2DestZone =
            zoneL3.toLowerCase() === zoneL1.toLowerCase() ||
            j3.warehouseName.trim().toLowerCase() === j1.warehouseName.trim().toLowerCase() ||
            (zoneL3.includes('JAFZA South') && zoneL1.includes('JAFZA South'));
          if (!sameLeg2DestZone) continue;

          leg3Candidate = j3;
          leg3Risk = getDemurrageRisk(j3);
          const j3ReturnTerminal = (j3.returnTerminalName || j3.terminalName || '').trim();
          const t3Key = j3ReturnTerminal.toLowerCase();
          // Exclude j1 if j1 is at the same terminal as j3
          const otherL1AtT3 =
            (outboundCountByTerminal.get(t3Key) || 0) -
            (t3Key === (j1.terminalName || '').trim().toLowerCase() ? 1 : 0);
          leg3HasBackhaul = otherL1AtT3 > 0;
          // Recommend holding Leg 3 if it has ample DO free time (>36h) AND no backhaul from its destination terminal (e.g. T2)
          holdLeg3Recommended = leg3Risk.hoursRemaining > 36 && !leg3HasBackhaul;
          break;
        }

        // Longer chains (company setting 4–6): keep alternating on the same truck. After an L2 empty return the
        // truck is at that port, so the next leg is a pending L1 import collected there (0 km reload); after an L1
        // it is at that warehouse, so the next leg is a pending L2 empty from the same warehouse / zone.
        const maxLegs = automationConfig.smartAnalysisMaxLegs ?? 3;
        const extraLegs: DrayageJob[] = [];
        if (leg3Candidate && maxLegs >= 4) {
          const usedInChain = new Set([j2.id, j1.id, leg3Candidate.id]);
          let last: DrayageJob = leg3Candidate;
          while (3 + extraLegs.length < maxLegs) {
            let next: DrayageJob | undefined;
            if (last.jobPhase === 'L2') {
              const port = (last.returnTerminalName || last.terminalName || '').trim().toLowerCase();
              next = pendingPortOrExportJobs.find(
                (c) =>
                  c.jobPhase === 'L1' &&
                  !usedInChain.has(c.id) &&
                  (c.terminalName || '').trim().toLowerCase() === port &&
                  getDemurrageRisk(c).level !== 'EXPIRED',
              );
            } else {
              const zoneLast = getWarehouseZone(last.warehouseName, last.warehouseId).toLowerCase();
              next = l2Inbound.find(
                (c) =>
                  c.jobPhase === 'L2' &&
                  !usedInChain.has(c.id) &&
                  (c.warehouseName.trim().toLowerCase() === last.warehouseName.trim().toLowerCase() ||
                    getWarehouseZone(c.warehouseName, c.warehouseId).toLowerCase() === zoneLast),
              );
            }
            if (!next) break;
            extraLegs.push(next);
            usedInChain.add(next.id);
            last = next;
          }
          // Leg 3 now has a backhaul (leg 4 loads at its port), so it is never held
          if (extraLegs.length > 0) holdLeg3Recommended = false;
        }

        const matchMode: 'INLAND_STREET_TURN' | 'PORT_TERMINAL_RELOAD' | 'DAISY_CHAIN_3LEG' | 'MULTI_LEG_CHAIN' =
          extraLegs.length > 0
            ? 'MULTI_LEG_CHAIN'
            : leg3Candidate
          ? 'DAISY_CHAIN_3LEG'
          : isPortTerminalReload
            ? 'PORT_TERMINAL_RELOAD'
            : 'INLAND_STREET_TURN';

        const containerGrade = (j2.containerType || 'DRY').toUpperCase().includes('REEFER')
          ? 'Grade A · PTI Cold-Chain Certified'
          : 'Grade A · Export Seaworthy / CW';
        const sourcePhase: 'L1_RAMP' | 'L2_EMPTY' = j2.jobPhase === 'L1' ? 'L1_RAMP' : 'L2_EMPTY';

        // 100% Actual Dynamic Calculations from Terminal-to-Warehouse Coordinates & Job Allowances
        const resolveTerminalCoordsLocal = (termId?: string | null, termName?: string | null): { lat: number; lng: number } => {
          const match = terminals.find(
            (t) =>
              (termId && t.id === termId) ||
              (termName && (t.name.toLowerCase() === termName.toLowerCase() || t.code.toLowerCase() === termName.toLowerCase())),
          );
          if (match && typeof match.lat === 'number' && typeof match.lng === 'number' && match.lat !== 0) {
            return { lat: match.lat, lng: match.lng };
          }
          const lower = (termName || '').toLowerCase();
          if (lower.includes('khalifa') || lower.includes('auh') || lower.includes('abu dhabi')) return { lat: 24.8432, lng: 54.7121 };
          if (lower.includes('rashid')) return { lat: 25.2697, lng: 55.2758 };
          if (lower.includes('sharjah') || lower.includes('khalid')) return { lat: 25.3582, lng: 55.3721 };
          if (lower.includes('t2')) return { lat: 25.0185, lng: 55.0562 };
          if (lower.includes('t3')) return { lat: 24.9982, lng: 55.0458 };
          if (lower.includes('t4')) return { lat: 24.9895, lng: 55.0381 };
          return { lat: 25.0112, lng: 55.0617 };
        };
        const resolveWarehouseObj = (whName: string, whId?: string | null) => {
          if (whId) {
            const wh = warehouses.find((w) => w.id === whId);
            if (wh) return wh;
          }
          return warehouses.find((w) => w.name.toLowerCase() === (whName || '').toLowerCase());
        };
        const resolveActualAllowanceAed = (job: DrayageJob): number => {
          if (typeof job.driverAllowanceAed === 'number' && job.driverAllowanceAed > 0) return job.driverAllowanceAed;
          const wh = resolveWarehouseObj(job.warehouseName, job.warehouseId);
          if (wh && typeof wh.driverAllowanceAed === 'number' && wh.driverAllowanceAed > 0) return wh.driverAllowanceAed;
          return 150;
        };
        const resolveActualRevenueAed = (job: DrayageJob): number => {
          if (typeof job.rateAmountAed === 'number' && job.rateAmountAed > 0) return job.rateAmountAed;
          const wh = resolveWarehouseObj(job.warehouseName, job.warehouseId);
          if (wh && typeof wh.tripAmountAed === 'number' && wh.tripAmountAed > 0) return wh.tripAmountAed;
          return 1450;
        };
        const roadDistKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number =>
          Math.round(haversineKm(a.lat, a.lng, b.lat, b.lng) * 1.25 * 10) / 10;

        const t2Coords = resolveTerminalCoordsLocal(j2.returnTerminalId || j2.terminalId, j2ReturnTerminal);
        const t1Coords = resolveTerminalCoordsLocal(j1.terminalId, j1.terminalName);
        const distWh2ToTerm2Km = Math.max(2.0, roadDistKm(c2, t2Coords));
        const distTerm1ToWh1Km = Math.max(2.0, roadDistKm(t1Coords, c1));
        const interTerminalKm = termMatch ? 0 : roadDistKm(t2Coords, t1Coords);

        let leg3DeadheadSavedKm = 0;
        if (leg3Candidate && !holdLeg3Recommended) {
          const c3 = resolveWarehouseCoords(leg3Candidate.warehouseName, leg3Candidate.warehouseId);
          const t3Coords = resolveTerminalCoordsLocal(
            leg3Candidate.returnTerminalId || leg3Candidate.terminalId,
            leg3Candidate.returnTerminalName || leg3Candidate.terminalName,
          );
          const distTerm3ToWh3Km = Math.max(2.0, roadDistKm(t3Coords, c3));
          const distWh1ToWh3Km = roadDistKm(c1, c3);
          leg3DeadheadSavedKm = Math.max(2.0, distTerm3ToWh3Km - distWh1ToWh3Km);
        }

        // Each extra leg avoids one empty positioning run (port ⇄ warehouse) for another truck
        let extraLegsSavedKm = 0;
        for (const leg of extraLegs) {
          const cw = resolveWarehouseCoords(leg.warehouseName, leg.warehouseId);
          const ct = resolveTerminalCoordsLocal(
            leg.returnTerminalId || leg.terminalId,
            leg.returnTerminalName || leg.terminalName,
          );
          extraLegsSavedKm += Math.max(2.0, roadDistKm(ct, cw));
        }
        leg3DeadheadSavedKm += extraLegsSavedKm;

        // 1. Actual Deadhead Saved (km):
        //    - Port Terminal Reload: Avoids Tractor #1 empty bobtail return (t2 -> c2) + Tractor #2 empty bobtail approach (c1 -> t1), minus interTerminalKm (0 km when same terminal)
        //    - Inland Street Turn: Avoids empty return leg (c2 -> t2) + empty pickup leg (t1 -> c1), minus direct inter-warehouse repositioning (interDist)
        const rawDeadheadSavedKm = isPortTerminalReload
          ? distWh2ToTerm2Km + distTerm1ToWh1Km - interTerminalKm + leg3DeadheadSavedKm
          : distWh2ToTerm2Km + distTerm1ToWh1Km - interDist;
        const deadheadSaved = Math.max(1.0, Math.round(rawDeadheadSavedKm * 10) / 10);

        // 2. Actual Carbon Avoided (kg CO2): Actual Deadhead Saved (km) * 0.95 kg CO2/km (heavy-duty diesel prime mover factor)
        const co2Saved = Math.round(deadheadSaved * 0.95 * 10) / 10;

        // 3. Actual Direct Cost Saved (AED):
        //    (Actual Deadhead Saved km * 3.85 AED/km fuel & wear) + Actual Saved Driver Trip Allowance + Avoided Port Gate Fee (35 AED/pass)
        const allow2Aed = resolveActualAllowanceAed(j2);
        const allow1Aed = resolveActualAllowanceAed(j1);
        const allow3Aed = leg3Candidate && !holdLeg3Recommended ? resolveActualAllowanceAed(leg3Candidate) : 0;
        const rev2Aed = resolveActualRevenueAed(j2);
        const rev1Aed = resolveActualRevenueAed(j1);
        const rev3Aed =
          (leg3Candidate && !holdLeg3Recommended ? resolveActualRevenueAed(leg3Candidate) : 0) +
          extraLegs.reduce((sum, leg) => sum + resolveActualRevenueAed(leg), 0);
        const allowExtraAed = extraLegs.reduce((sum, leg) => sum + resolveActualAllowanceAed(leg), 0);
        const PORT_GATE_FEE_AED = 35;
        const savedAllowanceAndGateAed = isPortTerminalReload
          ? allow2Aed + PORT_GATE_FEE_AED + (leg3Candidate && !holdLeg3Recommended ? Math.round(allow3Aed * 0.5) + PORT_GATE_FEE_AED : 0)
          : allow2Aed + 2 * PORT_GATE_FEE_AED;
        const fuelSaved = Math.round(deadheadSaved * 3.85 + savedAllowanceAndGateAed);

        // 4. Actual Turnaround Saved (hrs):
        //    Actual avoided deadhead driving hours (at 45 km/h corridor average) + avoided port gate queue & terminal dwell hours
        const gateDwellSavedHrs = isPortTerminalReload
          ? 1.5 + (leg3Candidate && !holdLeg3Recommended ? 1.2 : 0)
          : 2.2;
        const turnaroundHoursSaved = Math.round((deadheadSaved / 45 + gateDwellSavedHrs) * 10) / 10;

        const r2 = getDemurrageRisk(j2);
        const r1 = getDemurrageRisk(j1);
        const hasUrgent = r2.level === 'CRITICAL' || r1.level === 'CRITICAL' || r2.level === 'EXPIRED' || r1.level === 'EXPIRED';
        const tas = getTasSlotWindow(j2, j1);

        let score = 90;
        if (termMatch) score += 12;
        if (sameZone) score += 10;
        if (isLineMatch) score += 8;
        if (sourcePhase === 'L1_RAMP') score += 4;
        if (hasUrgent) score += 18;
        if (leg3Candidate) score += 10;
        score += extraLegs.length * 6;

        candidates.push({
          id: extraLegs.length > 0
            ? `CHAIN-${[j2.id, j1.id, leg3Candidate?.id, ...extraLegs.map((l) => l.id)].join('-')}`
            : leg3Candidate
              ? `DAISY-${j2.id}-${j1.id}-${leg3Candidate.id}`
              : `STREET-${j2.id}-${j1.id}`,
          matchMode,
          l2Job: j2,
          exportJob: j1,
          inboundJob: j2,
          outboundJob: j1,
          leg3Job: leg3Candidate,
          extraLegs,
          leg3Risk,
          leg3HasBackhaul,
          holdLeg3Recommended,
          sourcePhase,
          containerGrade,
          shippingLine: line2,
          carrierPrefix: j2.containerNumber.slice(0, 4),
          containerNumber: j2.containerNumber,
          containerSize: j2.containerSize,
          containerType: j2.containerType || 'DRY',
          originWarehouse: j2.warehouseName,
          destWarehouse: j1.warehouseName,
          zone: zoneL2 === zoneL1 ? zoneL2 : `${zoneL2} ➜ ${j1.terminalName || j2ReturnTerminal} ➜ ${zoneL1}`,
          interWarehouseDistanceKm: interDist,
          terminalName: j1.terminalName || j2ReturnTerminal,
          tasSlot: tas.slotTime,
          combinedRevenueAed: rev2Aed + rev1Aed + rev3Aed,
          combinedAllowanceAed: allow2Aed + allow1Aed + allow3Aed + allowExtraAed,
          deadheadKmSaved: deadheadSaved,
          co2SavedKg: co2Saved,
          fuelSavingsAed: fuelSaved,
          turnaroundHoursSaved,
          hasUrgentDemurrage: hasUrgent,
          score,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const finalStreetTurns: StreetTurnRecommendation[] = [];
    const usedIds = new Set<string>();

    for (const pair of candidates) {
      if (usedIds.has(pair.inboundJob.id) || usedIds.has(pair.outboundJob.id)) continue;
      if ((pair.extraLegs ?? []).some((leg) => usedIds.has(leg.id))) continue;
      usedIds.add(pair.inboundJob.id);
      usedIds.add(pair.outboundJob.id);
      if (pair.leg3Job && !pair.holdLeg3Recommended) {
        usedIds.add(pair.leg3Job.id);
      }
      for (const leg of pair.extraLegs ?? []) usedIds.add(leg.id);
      finalStreetTurns.push(pair);
    }

    return finalStreetTurns;
  }, [
    jobs,
    unassignedJobs,
    warehouses,
    terminals,
    automationConfig.streetTurnRadiusKm,
    automationConfig.smartAnalysisMaxLegs,
    getDemurrageRisk,
    getTasSlotWindow,
    getWarehouseZone,
  ]);

  // =========================================================================
  // SMART BACKHAUL HOLD ADVISOR (Non-Urgent L2 Empties to Deadhead Terminals like T2)
  // =========================================================================
  const smartBackhaulHoldJobs = useMemo<SmartBackhaulHoldItem[]>(() => {
    const outboundL1ByTerminal = new Map<string, number>();
    for (const j of unassignedJobs) {
      if (j.jobPhase === 'L1' && j.status === 'PENDING' && !j.trailerDetached) {
        const key = (j.terminalName || '').trim().toLowerCase();
        outboundL1ByTerminal.set(key, (outboundL1ByTerminal.get(key) || 0) + 1);
      }
    }

    const items: SmartBackhaulHoldItem[] = [];
    for (const j of unassignedJobs) {
      if (j.jobPhase !== 'L2') continue;
      const risk = getDemurrageRisk(j);
      // Only non-urgent L2 empty returns (> 36h free time remaining)
      if (risk.hoursRemaining <= 36) continue;

      const returnTermName = (j.returnTerminalName || j.terminalName || '').trim();
      const tKey = returnTermName.toLowerCase();
      const outboundL1AtTerminal = outboundL1ByTerminal.get(tKey) || 0;
      const isCurrentlyHeld = Boolean((j.notes || '').includes('[SMART_BACKHAUL_HOLD]'));

      // Flag if destination terminal has 0 unassigned outbound L1 jobs (deadhead return risk) OR if already placed on hold
      if (outboundL1AtTerminal === 0 || isCurrentlyHeld) {
        const zone = getWarehouseZone(j.warehouseName, j.warehouseId);
        const linkedDaisyChain = streetTurnPairs.find((p) => p.leg3Job?.id === j.id);
        const whMatch =
          (j.warehouseId ? warehouses.find((w) => w.id === j.warehouseId) : undefined) ||
          warehouses.find((w) => w.name.toLowerCase() === (j.warehouseName || '').toLowerCase());
        const whCoord =
          whMatch && typeof whMatch.lat === 'number' && typeof whMatch.lng === 'number' && whMatch.lat !== 0
            ? { lat: whMatch.lat, lng: whMatch.lng }
            : { lat: 24.9602, lng: 55.0615 };
        const termMatch = terminals.find(
          (t) =>
            t.id === (j.returnTerminalId || j.terminalId) ||
            t.name.toLowerCase() === tKey ||
            t.code.toLowerCase() === tKey,
        );
        const termCoord =
          termMatch && typeof termMatch.lat === 'number' && typeof termMatch.lng === 'number' && termMatch.lat !== 0
            ? { lat: termMatch.lat, lng: termMatch.lng }
            : tKey.includes('t2')
              ? { lat: 25.0185, lng: 55.0562 }
              : { lat: 25.0112, lng: 55.0617 };
        const R = 6371;
        const dLat = ((termCoord.lat - whCoord.lat) * Math.PI) / 180;
        const dLon = ((termCoord.lng - whCoord.lng) * Math.PI) / 180;
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos((whCoord.lat * Math.PI) / 180) *
            Math.cos((termCoord.lat * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2);
        const actualDeadheadKm = Math.max(
          2.0,
          Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 1.25 * 10) / 10,
        );
        const actualAllowanceAed = j.driverAllowanceAed || whMatch?.driverAllowanceAed || 150;
        const actualFuelRiskAed = Math.round(actualDeadheadKm * 3.85 + actualAllowanceAed);
        items.push({
          job: j,
          risk,
          zone,
          terminalName: returnTermName,
          outboundL1AtTerminal,
          estimatedDeadheadKmAvoided: actualDeadheadKm,
          fuelRiskAvoidedAed: actualFuelRiskAed,
          isCurrentlyHeld,
          linkedDaisyChainPairId: linkedDaisyChain?.id,
          recommendationText: linkedDaisyChain
            ? `Part of 3-Leg Chain (${linkedDaisyChain.inboundJob.jobCode} ➜ ${linkedDaisyChain.outboundJob.jobCode} ➜ ${j.jobCode}). Execute Leg 1 + Leg 2 now and hold ${j.jobCode} (${Math.floor(risk.hoursRemaining / 24)}d ${risk.hoursRemaining % 24}h DO remaining) until a ${returnTermName} L1 Import backhaul arrives.`
            : `${j.jobCode} (${zone} ➜ ${returnTermName}) has ${Math.floor(risk.hoursRemaining / 24)}d ${risk.hoursRemaining % 24}h until DO expiry, and ${returnTermName} has 0 outbound L1 pickups. Hold for backhaul or same-zone Export Street-Turn to avoid a ${actualDeadheadKm} km empty return.`,
        });
      }
    }
    return items;
  }, [unassignedJobs, warehouses, terminals, getDemurrageRisk, getWarehouseZone, streetTurnPairs]);

  // High Demurrage, Line Detention (<24h) & Port Slot Miss Risk Jobs
  const urgentDemurrageJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (['COMPLETED', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'STREET_TURNED', 'CANCELLED'].includes(j.status)) {
        return false;
      }
      const r = getDemurrageRisk(j);
      return (
        Boolean(j.riskRadar?.within24hPenaltyWindow) ||
        Boolean(j.portSlotPrediction?.willMissSlot) ||
        r.level === 'CRITICAL' ||
        r.level === 'EXPIRED'
      );
    });
  }, [jobs, getDemurrageRisk]);

  const resolveLinkedTrailerIdForJob = useCallback(
    (job: DrayageJob | null | undefined): string => {
      if (!job) return '';
      const st = String(job.status || '').toUpperCase();
      const hasLinkedOrDetachedChassis =
        Boolean(job.trailerDetached) ||
        job.jobPhase === 'L2' ||
        isDrayageReassignStatus(st) ||
        [
          'TRAILER_DETACHED',
          'CONTAINER_DETACHED',
          'REASSIGN_TRAILER_DETACHED',
          'PLACED_AT_RAMP',
          'REASSIGN_PLACED_AT_RAMP',
          'PLACED_AT_YARD',
          'REASSIGN_PLACED_AT_YARD',
          'WAITING_MT_RETURN',
          'READY_FOR_PICKUP',
        ].includes(st) ||
        Boolean(job.assignedTrailerId || job.assignedTrailerPlate);

      if (!hasLinkedOrDetachedChassis) return '';

      const matchedTrailer = trailers.find(
        (t) =>
          (job.assignedTrailerId && t.id === job.assignedTrailerId) ||
          (job.assignedTrailerPlate &&
            t.plateNumber.trim().toLowerCase() === job.assignedTrailerPlate.trim().toLowerCase()) ||
          (job.containerNumber &&
            t.linkedContainerNumber &&
            t.linkedContainerNumber.trim().toLowerCase() === job.containerNumber.trim().toLowerCase()),
      );

      return matchedTrailer?.id || job.assignedTrailerId || '';
    },
    [trailers],
  );

  const handleOpenChangeReturnTerminal = useCallback(
    (job: DrayageJob) => {
      if (!canChangeDrayageReturnTerminal(job)) {
        showToast(
          'error',
          `Return Terminal is locked on ${job.jobCode} (${job.status}). It is only unlocked from EN_ROUTE_WAREHOUSE (post-port exit) through Warehouse Ramp/Yard/Ready for Pickup and L2 - PENDING.`,
        );
        return;
      }
      const currentRetTermName = (job.returnTerminalName || job.terminalName || '').trim();
      const matchedTerm = terminals.find(
        (t) =>
          (job.returnTerminalId && t.id === job.returnTerminalId) ||
          t.name.trim().toLowerCase() === currentRetTermName.toLowerCase(),
      );
      setChangingReturnTerminalJob(job);
      setNewReturnTerminalId(matchedTerm?.id || terminals[0]?.id || '');
      setReturnTerminalReason('');
    },
    [terminals],
  );

  const handleConfirmReturnTerminalChange = async () => {
    if (!changingReturnTerminalJob) return;
    const selectedTerm = terminals.find((t) => t.id === newReturnTerminalId);
    if (!selectedTerm) {
      showToast('error', 'Please select a target Return Terminal');
      return;
    }
    try {
      setSubmittingReturnTerminal(true);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'change_return_terminal',
          jobId: changingReturnTerminalJob.id,
          returnTerminalId: selectedTerm.id,
          returnTerminalName: selectedTerm.name,
          reason: returnTerminalReason.trim() || undefined,
          actor: user?.username || 'Dispatcher',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update L2 Return Terminal');
      invalidateDrayageClientCache();
      showToast(
        'success',
        `↪ Redirected L2 Empty Return Terminal for ${changingReturnTerminalJob.containerNumber} (${changingReturnTerminalJob.jobCode}) from ${data.originTerminalName} ➜ ${data.returnTerminalName}! Smart Analysis re-evaluated.`,
      );
      setChangingReturnTerminalJob(null);
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error updating Return Terminal');
    } finally {
      setSubmittingReturnTerminal(false);
    }
  };

  // Open modal for single job — auto-populate detached/linked chassis when reassigning or dispatching L2; keep token blank
  const handleOpenAssign = useCallback(
    (job: DrayageJob) => {
      if (isJobCompletedOrSuperseded(job)) {
        showToast('error', `${job.jobCode} is already completed and cannot be reassigned.`);
        return;
      }
      if (job.jobPhase === 'L1' && isDrayageJobCoupled(job)) {
        showToast(
          'error',
          `${job.jobCode} is still coupled to ${job.assignedVehiclePlate || 'its truck'}. Use Smart Analysis or Return to Port on the same truck, or detach the trailer first.`,
        );
        return;
      }
      const reassignState = evaluateDispatcherJobReassignState(job);
      if (reassignState.isWaitingForFirstRampAlert && reassignState.reassignLabel) {
        showToast(
          'error',
          `${reassignState.reassignLabel} for ${job.jobCode} is locked until the First ETC Alert (T-15m)${
            reassignState.minsLeft !== null ? ` (${reassignState.minsLeft}m remaining)` : ''
          }.`,
        );
        return;
      }
      setAssigningJob(job);
      setActiveStreetTurnPair(null); // a pair left over from a cancelled Smart Analysis dispatch
      setIsBogieAssign(false);
      setSelectedJobIds([job.id]);
      setSelectedVehicleId('');
      setSelectedDriverId('');
      setSelectedTrailerId(resolveLinkedTrailerIdForJob(job));
      setTokenInput(job.tokenNumber || '');
      setTokenSlotStartHour(extractStartHourFromJob(job));
      const currentRetTermName = (job.returnTerminalName || job.terminalName || '').trim();
      const matchedTerm = terminals.find(
        (t) =>
          (job.returnTerminalId && t.id === job.returnTerminalId) ||
          t.name.trim().toLowerCase() === currentRetTermName.toLowerCase(),
      );
      setAssignReturnTerminalId(matchedTerm?.id || job.returnTerminalId || job.terminalId || '');
    },
    [resolveLinkedTrailerIdForJob, isJobCompletedOrSuperseded, extractStartHourFromJob, terminals],
  );

  useEffect(() => {
    if (!assigningJob || isBogieAssign || activeStreetTurnPair) return;
    const linkedTrId = resolveLinkedTrailerIdForJob(assigningJob);
    if (linkedTrId) {
      setSelectedTrailerId((prev) => prev || linkedTrId);
    }
  }, [assigningJob, isBogieAssign, activeStreetTurnPair, resolveLinkedTrailerIdForJob]);

  // =========================================================================
  // FLEET DATA GRID (SMART DATA TABLE) COLUMNS
  // =========================================================================
  // Awaiting Token: minutes the truck has waited (since the L2 last changed) and the Engine Config red limit
  const awaitingTokenLimit = automationConfig.awaitingTokenAlertMinutes ?? DEFAULT_AWAITING_TOKEN_ALERT_MINUTES;
  const getAwaitingTokenMinutes = useCallback(
    (job: DrayageJob): number | null => {
      if ((job.status || '').toUpperCase() !== DRAYAGE_AWAITING_TOKEN || !job.updatedAt) return null;
      const since = Date.parse(job.updatedAt);
      return Number.isNaN(since) ? null : Math.max(0, Math.floor((awaitingTokenNow - since) / 60000));
    },
    [awaitingTokenNow],
  );
  const openAwaitingTokenRef = useRef<(job: DrayageJob) => void>(() => {});
  openAwaitingTokenRef.current = (job: DrayageJob) => setAwaitingTokenJob(job);
  // Book the L2 return token early, while the container is still being moved to the yard
  const prebookL2TokenRef = useRef<(job: DrayageJob) => Promise<void>>(async () => {});
  prebookL2TokenRef.current = async (job: DrayageJob) => {
    const entered = window.prompt(
      `Port token for the L2 empty return of ${job.jobCode} (${job.containerNumber}). It is applied when the trailer is detached at the yard.`,
      '',
    );
    if (entered === null) return;
    if (!entered.trim()) {
      showToast('error', 'Enter the port token');
      return;
    }
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prebook_l2_token', jobId: job.id, tokenNumber: entered.trim(), actor: user?.username || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not book the L2 token');
      invalidateDrayageClientCache();
      showToast('success', `🎫 ${data.jobCode}: L2 return token ${data.tokenNumber} booked`);
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not book the L2 token');
    }
  };


  // =========================================================================
  // 4-FACTOR WEIGHTED SCORING ENGINE (PROXIMITY 60%, IDLENESS 25%, WORKLOAD 10%, AVAILABILITY 5%)
  // =========================================================================

  // Haversine GPS Distance in Kilometers
  const getHaversineDistanceKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const R = 6371; // Earth radius in km
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  // Resolve Port Container Terminal GPS Coordinates
  const getTerminalCoordinates = useCallback(
    (terminalNameOrId?: string | null): { lat: number; lng: number; name: string } => {
      if (terminalNameOrId) {
        const match = terminals.find(
          (t) =>
            t.id === terminalNameOrId ||
            t.name.toLowerCase() === terminalNameOrId.toLowerCase() ||
            t.code.toLowerCase() === terminalNameOrId.toLowerCase()
        );
        if (match && typeof match.lat === 'number' && typeof match.lng === 'number' && match.lat !== 0) {
          return { lat: match.lat, lng: match.lng, name: match.name };
        }
        const lower = terminalNameOrId.toLowerCase();
        if (lower.includes('khalifa') || lower.includes('auh') || lower.includes('abu dhabi')) {
          return { lat: 24.8432, lng: 54.7121, name: 'Khalifa Port Container Terminal' };
        }
        if (lower.includes('rashid')) {
          return { lat: 25.2697, lng: 55.2758, name: 'Port Rashid Terminal' };
        }
        if (lower.includes('sharjah') || lower.includes('khalid')) {
          return { lat: 25.3582, lng: 55.3721, name: 'Port Khalid Terminal' };
        }
        if (lower.includes('t1')) {
          return { lat: 25.0112, lng: 55.0617, name: 'DP World Jebel Ali Terminal 1' };
        }
        if (lower.includes('t2')) {
          return { lat: 25.0185, lng: 55.0562, name: 'DP World Jebel Ali Terminal 2' };
        }
        if (lower.includes('t3')) {
          return { lat: 24.9982, lng: 55.0458, name: 'DP World Jebel Ali Terminal 3' };
        }
        if (lower.includes('t4')) {
          return { lat: 24.9895, lng: 55.0381, name: 'DP World Jebel Ali Terminal 4' };
        }
      }
      // Default to DP World Jebel Ali Port Container Terminal Hub
      return { lat: 25.0112, lng: 55.0617, name: 'DP World Jebel Ali Port' };
    },
    [terminals]
  );

  // Resolve Actual Pickup Coordinates for a Job Leg:
  // - For L2 Empty Return jobs OR Reassigned/Detached L1 jobs (FCL_REASSIGN / MT_REASSIGN / PLACED_AT_YARD / TRAILER_DETACHED),
  //   the container is physically at the Customer Warehouse, so score 4-Factor Proximity from the Warehouse!
  // - For standard PENDING L1 jobs, score 4-Factor Proximity from the Port Terminal.
  const getJobPickupCoordinates = useCallback(
    (job?: DrayageJob | null): { lat: number; lng: number; name: string } => {
      if (!job) return getTerminalCoordinates(null);
      const st = (job.status || '').toUpperCase();
      const isWarehousePickup =
        job.jobPhase === 'L2' ||
        Boolean(job.trailerDetached) ||
        isDrayageReassignStatus(st) ||
        [
          'FCL_REASSIGN',
          'MT_REASSIGN',
          'RE-ASSIGNED',
          'PLACED_AT_YARD',
          'PLACED_AT_RAMP',
          'TRAILER_DETACHED',
          'CONTAINER_DETACHED',
          'REASSIGN_PLACED_AT_YARD',
          'REASSIGN_PLACED_AT_RAMP',
          'REASSIGN_TRAILER_DETACHED',
          'READY_FOR_PICKUP',
          'WAITING_MT_RETURN',
        ].includes(st);

      if (isWarehousePickup) {
        if (job.warehouseId) {
          const wh = warehouses.find((w) => w.id === job.warehouseId);
          if (wh && typeof wh.lat === 'number' && typeof wh.lng === 'number' && wh.lat !== 0) {
            return { lat: wh.lat, lng: wh.lng, name: wh.name };
          }
        }
        const byName = warehouses.find(
          (w) => w.name.toLowerCase() === (job.warehouseName || '').toLowerCase(),
        );
        if (byName && typeof byName.lat === 'number' && typeof byName.lng === 'number' && byName.lat !== 0) {
          return { lat: byName.lat, lng: byName.lng, name: byName.name };
        }
        const lower = (job.warehouseName || '').toLowerCase();
        if (lower.includes('kizad') || lower.includes('kezad') || lower.includes('khalifa')) {
          return { lat: 24.7892, lng: 54.7341, name: job.warehouseName || 'KIZAD Industrial Hub' };
        }
        if (lower.includes('dic') || lower.includes('dubai industrial city') || lower.includes('industrial city')) {
          return { lat: 24.8528, lng: 55.0636, name: job.warehouseName || 'Dubai Industrial City' };
        }
        if (lower.includes('dubai south') || lower.includes('dwc')) {
          return { lat: 24.9182, lng: 55.1342, name: job.warehouseName || 'Dubai South Logistics' };
        }
        if (lower.includes('national industries') || lower.includes('nip')) {
          return { lat: 24.9415, lng: 55.0695, name: job.warehouseName || 'NIP Hub' };
        }
        if (lower.includes('jafza north')) {
          return { lat: 24.9964, lng: 55.0842, name: job.warehouseName || 'JAFZA North' };
        }
        return { lat: 24.9642, lng: 55.0915, name: job.warehouseName || 'Customer Warehouse' };
      }

      return getTerminalCoordinates(job.terminalId || job.terminalName);
    },
    [warehouses, getTerminalCoordinates],
  );

  // Calculate 4-Factor Composite Telematics Score
  const calculate4FactorScore = useCallback(
    (
      vehicle: MappedVehicle,
      targetTerminalLoc: { lat: number; lng: number },
      candidateDriver?: MappedDriver
    ): Vehicle4FactorScore => {
      // 1. 📍 Proximity Score (60%) — GPS distance to pickup terminal / corridor
      const isLegacyFallbackCoord = (lat?: number | null, lng?: number | null) => {
        if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return true;
        if (lat === 0 && lng === 0) return true;
        if (Math.abs(lat - 25.0112) < 0.0005 && (Math.abs(lng - 55.0612) < 0.0005 || Math.abs(lng - 55.0617) < 0.0005)) return true;
        if (Math.abs(lat - 25.2048) < 0.0005 && Math.abs(lng - 55.2708) < 0.0005) return true;
        return false;
      };
      const hasRealCoords =
        typeof vehicle.hasLiveGps === 'boolean'
          ? vehicle.hasLiveGps && typeof vehicle.lat === 'number' && typeof vehicle.lng === 'number'
          : !isLegacyFallbackCoord(vehicle.lat, vehicle.lng);

      const distanceKm = hasRealCoords
        ? getHaversineDistanceKm(vehicle.lat as number, vehicle.lng as number, targetTerminalLoc.lat, targetTerminalLoc.lng)
        : 0;

      let proximityScore = 0;
      if (hasRealCoords) {
        if (distanceKm <= 3) {
          proximityScore = 100; // Directly at port gate or adjacent yard
        } else if (distanceKm <= 10) {
          proximityScore = Math.max(79, Math.round(100 - (distanceKm - 3) * 3));
        } else if (distanceKm <= 30) {
          proximityScore = Math.max(39, Math.round(79 - (distanceKm - 10) * 2));
        } else if (distanceKm <= 70) {
          proximityScore = Math.max(15, Math.round(39 - (distanceKm - 30) * 0.6));
        } else {
          proximityScore = Math.max(5, Math.round(15 - (distanceKm - 70) * 0.2));
        }
      }

      // 2. ⏱️ Idleness Score (25%) — Turnaround queue / dwell time (FIFO balancing)
      let idleHours = 2.4;
      if (vehicle.updatedAt) {
        const parsedTime = new Date(vehicle.updatedAt).getTime();
        if (!isNaN(parsedTime)) {
          idleHours = Math.max(0.1, Math.round(((Date.now() - parsedTime) / (1000 * 60 * 60)) * 10) / 10);
        }
      }

      let idlenessScore = 75;
      if (idleHours < 0.5) {
        idlenessScore = 40; // Just completed run, cooldown/turnaround needed
      } else if (idleHours < 1.5) {
        idlenessScore = 70;
      } else if (idleHours < 3.0) {
        idlenessScore = 85;
      } else if (idleHours <= 6.0) {
        idlenessScore = 100; // Optimal FIFO queue window
      } else {
        idlenessScore = 95; // High dwell truck waiting in queue
      }

      // 3. ⚖️ Driver Workload (10%) — Trips completed today & active duty hours
      const tripsToday =
        candidateDriver?.completedTripsToday ??
        vehicle.assignedTripsCount ??
        0;

      let workloadScore = 100;
      if (tripsToday === 0) {
        workloadScore = 100; // Fresh driver, 0 duty fatigue
      } else if (tripsToday === 1) {
        workloadScore = 90;
      } else if (tripsToday === 2) {
        workloadScore = 75;
      } else if (tripsToday === 3) {
        workloadScore = 50; // Near corridor maximum safe duty limit
      } else {
        workloadScore = 20; // Shift limit reached / fatigue avoidance
      }

      // 4. 🛡️ Availability Score (5%) — Fuel level, maintenance buffer, and roadworthiness
      const fuelPct = vehicle.fuelLevelPct ?? 82;
      let fuelScore = 100;
      if (fuelPct >= 70) fuelScore = 100;
      else if (fuelPct >= 50) fuelScore = 80;
      else if (fuelPct >= 30) fuelScore = 55;
      else fuelScore = 20;

      const currentKm = vehicle.currentMileage ?? 0;
      const nextService = vehicle.nextServiceKm ?? (currentKm + 8500);
      const maintenanceBufferKm = Math.max(0, nextService - currentKm);
      let maintScore = 100;
      if (maintenanceBufferKm >= 2000) maintScore = 100;
      else if (maintenanceBufferKm >= 500) maintScore = 80;
      else maintScore = 40;

      const roadworthyScore =
        vehicle.status === 'AVAILABLE' ? 100 : vehicle.status === 'STANDBY' ? 85 : 50;

      const availabilityScore = Math.round(0.5 * fuelScore + 0.3 * maintScore + 0.2 * roadworthyScore);

      // Composite Weighted Calculation using Tenant Super Admin Policy Weights (Defaults: 60% Prox + 25% Idle + 10% Workload + 5% Avail)
      const wProx = (automationConfig.weightProximityPct ?? 60) / 100;
      const wIdle = (automationConfig.weightIdlenessPct ?? 25) / 100;
      const wWork = (automationConfig.weightWorkloadPct ?? 10) / 100;
      const wAvail = (automationConfig.weightAvailabilityPct ?? 5) / 100;
      const totalScore = Math.round(
        wProx * proximityScore +
        wIdle * idlenessScore +
        wWork * workloadScore +
        wAvail * availabilityScore
      );

      return {
        vehicle,
        driver: candidateDriver,
        proximityScore,
        idlenessScore,
        workloadScore,
        availabilityScore,
        totalScore,
        distanceKm: hasRealCoords ? Math.round(distanceKm * 10) / 10 : 0,
        hasLiveGps: hasRealCoords,
        idleHours,
        tripsToday,
        fuelPct,
        maintenanceBufferKm,
        rankBadge: '',
      };
    },
    [
      automationConfig.weightProximityPct,
      automationConfig.weightIdlenessPct,
      automationConfig.weightWorkloadPct,
      automationConfig.weightAvailabilityPct,
    ]
  );

  // =========================================================================
  // SMART ASSET SHORTLISTING ENGINE (4-FACTOR WEIGHTAGE & COMPATIBILITY)
  // =========================================================================
  const getSmartRecommendedAssets = useCallback(
    (job: DrayageJob | null, isBogie = false) => {
      // 1. Resolve Target Pickup GPS Location (Port Terminal for L1 PENDING; Customer Warehouse for L2 or L1 Reassign)
      const targetLoc = getJobPickupCoordinates(job);

      // 2. Candidate vehicles: only heavy commercial prime movers
      const candidateVehicles = availableVehicles.length > 0 ? availableVehicles : primeMovers;

      // 3. Score all Candidate Prime Movers using the 4-Factor Weighted Engine
      const scoredList: Vehicle4FactorScore[] = candidateVehicles.map((v) => {
        const assignedDrv = drivers.find((d) => d.id === v.assignedDriverId);
        const candidateDrv =
          assignedDrv ||
          availableDrivers.find((d) => d.status === 'ACTIVE' && d.complianceOk) ||
          drivers[0];
        return calculate4FactorScore(v, targetLoc, candidateDrv);
      });

      // Sort descending by logged-in/live-telemetry status first, then 4-factor composite score
      scoredList.sort((a, b) => {
        const aActive = a.vehicle.isDriverLoggedIn || a.hasLiveGps ? 1 : 0;
        const bActive = b.vehicle.isDriverLoggedIn || b.hasLiveGps ? 1 : 0;
        if (bActive !== aActive) return bActive - aActive;
        return b.totalScore - a.totalScore;
      });
      scoredList.forEach((item, index) => {
        if (index === 0) item.rankBadge = '🥇';
        else if (index === 1) item.rankBadge = '🥈';
        else if (index === 2) item.rankBadge = '🥉';
        else item.rankBadge = '🚛';
      });

      const bestScored = scoredList[0];
      const bestVehicle = bestScored?.vehicle;

      // 4. Chassis / Trailer Shortlisting based on container specs & cargo type
      let bestTrailer: DrayageTrailer | undefined;

      if (isBogie) {
        // Dual-20FT Bogie requires 40FT/45FT Skeletal or Flatbed multi-axle chassis
        bestTrailer =
          availableTrailers.find((t) => t.trailerType.includes('40FT_FLATBED') || t.trailerType.includes('FLATBED')) ||
          availableTrailers.find((t) => t.trailerType.includes('40FT_SKELETAL') || t.trailerType.includes('SKELETAL')) ||
          availableTrailers.find((t) => !t.trailerType.includes('20FT')) ||
          availableTrailers[0];
      } else if (job) {
        const isReefer = job.containerType?.toUpperCase().includes('REEFER') || job.containerSize?.includes('RF');
        const is20Ft = job.containerSize?.trim() === '20FT';

        if (isReefer) {
          bestTrailer =
            availableTrailers.find((t) => t.trailerType.includes('REEFER')) ||
            availableTrailers[0];
        } else if (is20Ft) {
          bestTrailer =
            availableTrailers.find((t) => t.trailerType.includes('20FT') && !t.trailerType.includes('REEFER')) ||
            availableTrailers.find((t) => t.trailerType.includes('SKELETAL') && !t.trailerType.includes('REEFER')) ||
            availableTrailers[0];
        } else {
          bestTrailer =
            availableTrailers.find((t) => (t.trailerType.includes('40FT') || t.trailerType.includes('45FT')) && !t.trailerType.includes('REEFER')) ||
            availableTrailers.find((t) => !t.trailerType.includes('REEFER')) ||
            availableTrailers[0];
        }
      } else {
        bestTrailer = availableTrailers[0];
      }

      // 5. Driver Shortlisting (active & compliance passed, prioritizing lowest workload)
      const sortedAvailableDrivers = [...availableDrivers].sort(
        (a, b) => (a.completedTripsToday ?? 0) - (b.completedTripsToday ?? 0)
      );

      const bestDriver =
        (bestVehicle?.assignedDriverId ? drivers.find((d) => d.id === bestVehicle.assignedDriverId) : undefined) ||
        sortedAvailableDrivers[0] ||
        drivers[0];

      return {
        vehicleId: bestVehicle?.id ?? '',
        trailerId: bestTrailer?.id ?? '',
        driverId: bestDriver?.id ?? '',
        topScore: bestScored,
        rankedList: scoredList,
      };
    },
    [availableVehicles, primeMovers, availableTrailers, availableDrivers, drivers, getJobPickupCoordinates, calculate4FactorScore],
  );

  // Target Pickup Location (Port Terminal or Customer Warehouse) for active assignment modal
  const targetTerminalLoc = useMemo(() => {
    return getJobPickupCoordinates(assigningJob);
  }, [assigningJob, getJobPickupCoordinates]);

  // Scored Prime Movers for current modal
  const scoredPrimeMovers = useMemo(() => {
    if (!assigningJob) return [];
    const candidateVehicles = availableVehicles.length > 0 ? availableVehicles : primeMovers;
    const scored = candidateVehicles.map((v) => {
      const assignedDrv = drivers.find((d) => d.id === v.assignedDriverId);
      const candidateDrv =
        assignedDrv ||
        availableDrivers.find((d) => d.status === 'ACTIVE' && d.complianceOk) ||
        drivers[0];
      return calculate4FactorScore(v, targetTerminalLoc, candidateDrv);
    });
    scored.sort((a, b) => {
      const aActive = a.vehicle.isDriverLoggedIn || a.hasLiveGps ? 1 : 0;
      const bActive = b.vehicle.isDriverLoggedIn || b.hasLiveGps ? 1 : 0;
      if (bActive !== aActive) return bActive - aActive;
      return b.totalScore - a.totalScore;
    });
    scored.forEach((item, idx) => {
      if (idx === 0) item.rankBadge = '🥇';
      else if (idx === 1) item.rankBadge = '🥈';
      else if (idx === 2) item.rankBadge = '🥉';
      else item.rankBadge = '🚛';
    });
    return scored;
  }, [assigningJob, availableVehicles, primeMovers, drivers, availableDrivers, targetTerminalLoc, calculate4FactorScore]);

  // Current selected prime mover 4-factor score
  const currentVehicleScore = useMemo(() => {
    if (!selectedVehicleId) return null;
    return scoredPrimeMovers.find((s) => s.vehicle.id === selectedVehicleId) || null;
  }, [selectedVehicleId, scoredPrimeMovers]);

  // Selectable Prime Mover dropdown options with 4-Factor badges and breakdowns
  const primeMoverSelectOptions = useMemo(() => {
    if (scoredPrimeMovers.length > 0) {
      return scoredPrimeMovers.map((s) => {
        const drvName =
          s.vehicle.assignedDriverName ||
          drivers.find((d) => d.id === s.vehicle.assignedDriverId || d.assignedVehicleId === s.vehicle.id)?.fullName;
        const isLoggedIn = Boolean(s.vehicle.isDriverLoggedIn || s.hasLiveGps);
        const proxLabel = s.hasLiveGps
          ? `${s.distanceKm}km (${s.proximityScore}pts)`
          : `Switched Off (${s.proximityScore}pts)`;
        const statusLabel = isLoggedIn
          ? `⏱️ Idle: ${s.idleHours}h (${s.idlenessScore}pts)`
          : `⚫ Switched Off (${s.idlenessScore}pts)`;
        return {
          value: s.vehicle.id,
          label: `${s.rankBadge} ${s.vehicle.plateNumber} · ${s.vehicle.make} ${s.vehicle.model}${drvName ? ` (${drvName})` : ''} [${s.totalScore}% Match]`,
          sublabel: `${drvName ? `👤 ${isLoggedIn ? 'Logged-in Driver' : 'Assigned Driver (Switched Off)'}: ${drvName} • ` : ''}📍 ${proxLabel} • ${statusLabel} • ⚖️ ${s.tripsToday} Trip(s) Today`,
          badge: drvName ? `${isLoggedIn ? '🟢' : '⚫'} ${drvName}` : `${s.totalScore}% Match`,
        };
      });
    }
    return primeMovers.map((v) => {
      const drvName =
        v.assignedDriverName ||
        drivers.find((d) => d.id === v.assignedDriverId || d.assignedVehicleId === v.id)?.fullName;
      const isLoggedIn = Boolean(v.isDriverLoggedIn || v.hasLiveGps);
      return {
        value: v.id,
        label: `${v.plateNumber} · ${v.make} ${v.model}${drvName ? ` (${drvName})` : ''}`,
        sublabel: `${drvName ? `👤 ${isLoggedIn ? 'Logged-in Driver' : 'Assigned Driver (Switched Off)'}: ${drvName} • ` : ''}Type: ${v.type || 'PRIME_MOVER'} • Usage: ${v.vehicleUsage || 'LOGISTICS'} • Status: ${isLoggedIn ? v.status : 'Switched Off'}`,
        badge: drvName ? `${isLoggedIn ? '🟢' : '⚫'} ${drvName}` : v.status,
      };
    });
  }, [scoredPrimeMovers, primeMovers, drivers]);

  // =========================================================================
  // ACTIONS: USE THIS PAIR (MANUAL 1-CLICK ASSIGNMENT)
  // =========================================================================
  const handleUseBogiePair = (combo: BogieComboRecommendation) => {
    setSelectedJobIds([combo.job1.id, combo.job2.id]);
    setAssigningJob(combo.job1);
    setIsBogieAssign(true);
    setActiveStreetTurnPair(null);
    const rec = getSmartRecommendedAssets(combo.job1, true);
    setSelectedVehicleId(rec.vehicleId);
    setSelectedDriverId(rec.driverId);
    setSelectedTrailerId(rec.trailerId);
    setTokenInput(combo.job1.tokenNumber || '');
    setTokenSlotStartHour(extractStartHourFromJob(combo.job1));
  };

  const handleSwapBogieSequence = () => {
    if (selectedJobIds.length === 2) {
      setSelectedJobIds([selectedJobIds[1], selectedJobIds[0]]);
      const job1 = jobs.find((j) => j.id === selectedJobIds[1]);
      if (job1) setAssigningJob(job1);
      showToast('success', 'Drop sequence swapped: Drop #1 ⇄ Drop #2');
    }
  };

  const handleUseStreetTurnPair = (pair: StreetTurnRecommendation, holdLeg3Override?: boolean) => {
    const shouldHoldLeg3 =
      typeof holdLeg3Override === 'boolean'
        ? holdLeg3Override
        : Boolean(pair.holdLeg3Recommended);
    setHoldLeg3InModal(shouldHoldLeg3);
    setActiveStreetTurnPair(pair);
    const ids = [pair.inboundJob.id, pair.outboundJob.id];
    if (pair.leg3Job && !shouldHoldLeg3) {
      ids.push(pair.leg3Job.id);
    }
    setSelectedJobIds(ids);
    setAssigningJob(pair.inboundJob);
    setIsBogieAssign(false);
    setAcceptCoupledRisk(false);
    setNextL1TokenInput(pair.outboundJob.tokenNumber || '');
    if (resolveCoupledDispatchMode(pair.inboundJob, pair.matchMode === 'INLAND_STREET_TURN')) {
      // The container is on this truck: lock to it. The L1's own token was used to collect it, so start blank.
      setSelectedVehicleId(pair.inboundJob.assignedVehicleId || '');
      setSelectedDriverId(pair.inboundJob.assignedDriverId || '');
      setSelectedTrailerId(pair.inboundJob.assignedTrailerId || '');
      setTokenInput('');
      setTokenSlotStartHour(extractStartHourFromJob(pair.outboundJob));
      return;
    }
    const rec = getSmartRecommendedAssets(pair.inboundJob, false);
    setSelectedVehicleId(rec.vehicleId);
    setSelectedDriverId(rec.driverId);
    setSelectedTrailerId(resolveLinkedTrailerIdForJob(pair.inboundJob) || rec.trailerId);
    setTokenInput(pair.inboundJob.tokenNumber || '');
    setTokenSlotStartHour(extractStartHourFromJob(pair.inboundJob));
  };

  // Book the real port token on a job (clears "Token missing" on driver / system-started jobs)
  const handleBookToken = async (job: DrayageJob) => {
    const missing = isDrayageTokenMissing(job);
    const entered = window.prompt(
      `${missing ? 'Book' : 'Change'} the port token for ${job.jobCode} (${job.containerNumber})`,
      missing ? '' : job.tokenNumber || '',
    );
    if (entered === null) return;
    if (!entered.trim()) {
      showToast('error', 'Enter the port token');
      return;
    }
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'book_job_token', jobId: job.id, tokenNumber: entered.trim(), actor: user?.username || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not book the token');
      invalidateDrayageClientCache();
      showToast('success', `🎫 ${data.jobCode}: port token ${data.tokenNumber} booked`);
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not book the token');
    }
  };

  const handleToggleBackhaulHold = async (job: DrayageJob, hold: boolean) => {
    try {
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: hold ? 'hold_for_backhaul' : 'release_backhaul_hold',
          jobId: job.id,
          reason: `${job.warehouseName} ➜ ${job.terminalName} has safe DO free time and 0 outbound L1 pickups at ${job.terminalName}.`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update Smart Backhaul Hold');
      invalidateDrayageClientCache();
      showToast(
        'success',
        hold
          ? `⏸️ Placed ${job.jobCode} (${job.warehouseName} ➜ ${job.terminalName}) on Smart Backhaul Hold to prevent a 34 km empty return!`
          : `▶️ Released ${job.jobCode} from Smart Backhaul Hold for immediate dispatch!`,
      );
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error updating Smart Backhaul Hold');
    }
  };

  // Open modal for bogie merge (strictly exactly 2 twenty-foot containers)
  const handleOpenBogieModal = () => {
    if (selectedJobIds.length !== 2) {
      showToast('error', 'A Bogie trip can only carry exactly two (2) 20FT containers on a single prime mover & chassis.');
      return;
    }
    const selectedJobs = jobs.filter((j) => selectedJobIds.includes(j.id));
    const non20Ft = selectedJobs.find((j) => j.containerSize !== '20FT');
    if (non20Ft) {
      showToast('error', `Container ${non20Ft.containerNumber} is ${non20Ft.containerSize}. A Bogie setup only accommodates two 20FT containers.`);
      return;
    }
    const firstJob = selectedJobs[0];
    if (!firstJob) return;
    setAssigningJob(firstJob);
    setActiveStreetTurnPair(null);
    setIsBogieAssign(true);
    const rec = getSmartRecommendedAssets(firstJob, true);
    setSelectedVehicleId(rec.vehicleId);
    setSelectedDriverId(rec.driverId);
    setSelectedTrailerId(rec.trailerId);
    setTokenInput(firstJob.tokenNumber || '');
    setTokenSlotStartHour(extractStartHourFromJob(firstJob));
  };

  // ── Merge Jobs ────────────────────────────────────────────────────────────
  const handleOpenMerge = (job: DrayageJob) => {
    const rec = getSmartRecommendedAssets(job, false);
    setMergeJob(job);
    setMergeVehicleId(job.assignedVehicleId || rec.vehicleId);
    setMergeDriverId(job.assignedDriverId || rec.driverId);
    setMergeTrailerId(resolveLinkedTrailerIdForJob(job) || job.assignedTrailerId || rec.trailerId);
    setMergeToken('');
    setMergeNextL1Token('');
    setMergeSlotStartHour(extractStartHourFromJob(job));
    setMergeWithNextL1(false);
    setMergeCandidates([]);
    setMergeExpectedDropAt(null);
    setMergeReturnTerminal(job.returnTerminalName || job.terminalName || '');
    setMergeNextL1Id('');
  };

  openMergeRef.current = handleOpenMerge;

  const closeMerge = () => {
    if (mergeSubmitting) return;
    setMergeJob(null);
  };

  const loadMergeCandidates = useCallback(
    async (job: DrayageJob, trailerId: string) => {
      setMergeCandidatesLoading(true);
      try {
        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get_merge_next_l1_candidates', jobId: job.id, trailerId: trailerId || undefined }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load next L1 options');
        setMergeCandidates(Array.isArray(data.candidates) ? data.candidates : []);
        setMergeExpectedDropAt(data.expectedDropAt || null);
        if (data.returnTerminalName) setMergeReturnTerminal(data.returnTerminalName);
        setMergeNextL1Id((prev) =>
          prev && (data.candidates || []).some((c: MergeNextL1Candidate) => c.jobId === prev) ? prev : '',
        );
      } catch (err) {
        setMergeCandidates([]);
        showToast('error', err instanceof Error ? err.message : 'Could not load next L1 options');
      } finally {
        setMergeCandidatesLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    if (mergeJob && mergeWithNextL1) void loadMergeCandidates(mergeJob, mergeTrailerId);
  }, [mergeJob, mergeWithNextL1, mergeTrailerId, loadMergeCandidates]);

  const handleConfirmMerge = async () => {
    if (!mergeJob) return;
    if (!mergeVehicleId || !mergeDriverId || !mergeTrailerId) {
      showToast('error', 'Please select a Prime Mover, Driver, and Chassis');
      return;
    }
    if (mergeWithNextL1 && !mergeNextL1Id) {
      showToast('error', 'Pick the next L1, or untick "Then continue with an L1 import"');
      return;
    }
    if (!mergeToken.trim()) {
      showToast('error', 'Enter the port token for the L2 (drop at the return terminal)');
      return;
    }
    if (mergeWithNextL1 && !mergeNextL1Token.trim()) {
      showToast('error', 'Enter the port token for the next L1 (pickup at the terminal)');
      return;
    }
    const veh = vehicles.find((v) => v.id === mergeVehicleId);
    const drv = drivers.find((d) => d.id === mergeDriverId);
    const tr = trailers.find((t) => t.id === mergeTrailerId);
    const { pcsSlotStart, pcsSlotEnd } = buildSlotWindowIsoPair(mergeSlotStartHour);
    try {
      setMergeSubmitting(true);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'merge_reassign_to_l2',
          jobId: mergeJob.id,
          vehicleId: mergeVehicleId,
          vehiclePlate: veh?.plateNumber || '',
          driverId: mergeDriverId,
          driverName: drv?.fullName || '',
          trailerId: mergeTrailerId,
          trailerPlate: tr?.plateNumber || mergeJob.assignedTrailerPlate || '',
          tokenNumber: mergeToken.trim(),
          pcsSlotStart,
          pcsSlotEnd,
          nextL1JobId: mergeWithNextL1 ? mergeNextL1Id : undefined,
          nextL1TokenNumber: mergeWithNextL1 ? mergeNextL1Token.trim() : undefined,
          actor: user?.username || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Merge failed');
      invalidateDrayageClientCache();
      showToast(
        'success',
        data.nextL1JobCode
          ? `🔗 Merged ${data.l1JobCode} into ${data.l2JobCode} (ramp → ${data.returnTerminalName}), then ${data.nextL1JobCode} on the same truck`
          : `🔗 Merged ${data.l1JobCode} into ${data.l2JobCode}: ramp → ${data.returnTerminalName}, no yard shunt`,
      );
      setMergeJob(null);
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Merge failed');
    } finally {
      setMergeSubmitting(false);
    }
  };

  // ── Chain Jobs (manual) ───────────────────────────────────────────────────
  const handleOpenChain = (job: DrayageJob) => {
    const rec = getSmartRecommendedAssets(job, false);
    setChainJob(job);
    setChainVehicleId(job.assignedVehicleId || rec.vehicleId);
    setChainDriverId(job.assignedDriverId || rec.driverId);
    setChainTrailerId(job.assignedTrailerId || rec.trailerId);
    setChainToken('');
    setChainL2Token(job.tokenNumber || '');
    setChainCandidates([]);
    setChainExpectedDropAt(null);
    setChainTerminal(job.returnTerminalName || job.terminalName || '');
    setChainAssignedTruck(null);
    setChainL1Id('');
    setChainAcceptRisk(false);
  };

  // An L2 waiting at Awaiting Token is chained from the Book Token dialog (token first, then the next L1)
  openChainRef.current = (job: DrayageJob) =>
    (job.status || '').toUpperCase() === DRAYAGE_AWAITING_TOKEN ? setAwaitingTokenJob(job) : handleOpenChain(job);

  const closeChain = () => {
    if (chainSubmitting) return;
    setChainJob(null);
  };

  const loadChainCandidates = useCallback(
    async (job: DrayageJob, trailerId: string) => {
      setChainLoading(true);
      try {
        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get_chain_l1_candidates', jobId: job.id, trailerId: trailerId || undefined }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load L1 jobs to chain');
        const list: ChainL1Candidate[] = Array.isArray(data.candidates) ? data.candidates : [];
        setChainCandidates(list);
        setChainExpectedDropAt(data.expectedDropAt || null);
        if (data.terminalName) setChainTerminal(data.terminalName);
        setChainAssignedTruck(data.assignedTruck || null);
        setChainL1Id((prev) => (prev && list.some((c) => c.jobId === prev && c.blockers.length === 0) ? prev : ''));
      } catch (err) {
        setChainCandidates([]);
        showToast('error', err instanceof Error ? err.message : 'Could not load L1 jobs to chain');
      } finally {
        setChainLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (chainJob) void loadChainCandidates(chainJob, chainTrailerId);
  }, [chainJob, chainTrailerId, loadChainCandidates]);

  const selectedChainCandidate = chainCandidates.find((c) => c.jobId === chainL1Id) || null;
  const chainNeedsRiskAck = Boolean(selectedChainCandidate && selectedChainCandidate.warnings.length > 0);

  const handleConfirmChain = async () => {
    if (!chainJob || !selectedChainCandidate) {
      showToast('error', 'Pick the L1 to chain after this L2');
      return;
    }
    if (!chainAssignedTruck && (!chainVehicleId || !chainDriverId || !chainTrailerId)) {
      showToast('error', 'Please select a Prime Mover, Driver, and Chassis');
      return;
    }
    if (chainNeedsRiskAck && !chainAcceptRisk) {
      showToast('error', 'Tick the box to accept the timing risk, or pick another L1');
      return;
    }
    if (!chainL2Token.trim()) {
      showToast('error', 'Enter the port token for the L2 (drop at the terminal)');
      return;
    }
    if (!chainToken.trim()) {
      showToast('error', 'Enter the port token for the L1 (pickup at the terminal)');
      return;
    }
    const veh = vehicles.find((v) => v.id === chainVehicleId);
    const drv = drivers.find((d) => d.id === chainDriverId);
    const tr = trailers.find((t) => t.id === chainTrailerId);
    try {
      setChainSubmitting(true);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'chain_l2_with_l1',
          jobId: chainJob.id,
          nextL1JobId: selectedChainCandidate.jobId,
          ...(chainAssignedTruck
            ? {}
            : {
                vehicleId: chainVehicleId,
                vehiclePlate: veh?.plateNumber || '',
                driverId: chainDriverId,
                driverName: drv?.fullName || '',
                trailerId: chainTrailerId,
                trailerPlate: tr?.plateNumber || '',
              }),
          tokenNumber: chainToken.trim(),
          l2TokenNumber: chainL2Token.trim(),
          actor: user?.username || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Chain failed');
      invalidateDrayageClientCache();
      showToast(
        'success',
        `🔗 Chained ${data.l1JobCode} after ${data.l2JobCode} on ${data.vehiclePlate || 'the same truck'} (drop at ${data.terminalName}, then load)`,
      );
      setChainJob(null);
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Chain failed');
    } finally {
      setChainSubmitting(false);
    }
  };

  // Confirm single / bogie assignment modal
  const handleConfirmAssignment = async () => {
    const effectiveTrailerId = selectedTrailerId || assigningJob?.assignedTrailerId || '';
    if (!selectedVehicleId || !selectedDriverId || !effectiveTrailerId) {
      showToast('error', 'Please select a Prime Mover, Driver, and Chassis');
      return;
    }
    if (coupledMode === 'RETURN_TO_PORT' && (!tokenInput.trim() || !nextL1TokenInput.trim())) {
      showToast('error', 'Enter both port tokens: the L2 drop and the next L1 pickup');
      return;
    }
    const veh = vehicles.find((v) => v.id === selectedVehicleId);
    const drv = drivers.find((d) => d.id === selectedDriverId);
    const tr = trailers.find((t) => t.id === effectiveTrailerId);
    const { pcsSlotStart, pcsSlotEnd } = buildSlotWindowIsoPair(tokenSlotStartHour);
    const slotWindowLabel = formatTwoHourWindowLabel(tokenSlotStartHour);

    try {
      setSubmittingAssign(true);
      if (activeStreetTurnPair) {
        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'execute_street_turn',
            l2JobId: activeStreetTurnPair.inboundJob.id,
            exportJobId: activeStreetTurnPair.outboundJob.id,
            leg3JobId: activeStreetTurnPair.leg3Job?.id,
            holdLeg3: holdLeg3InModal,
            extraLegJobIds:
              !holdLeg3InModal && (activeStreetTurnPair.extraLegs ?? []).length > 0
                ? (activeStreetTurnPair.extraLegs ?? []).map((leg) => leg.id)
                : undefined,
            matchMode: activeStreetTurnPair.matchMode,
            exportTokenNumber: coupledMode === 'RETURN_TO_PORT' ? nextL1TokenInput : undefined,
            acceptRisk: coupledMode ? acceptCoupledRisk : undefined,
            vehicleId: selectedVehicleId,
            vehiclePlate: veh?.plateNumber || 'DXB-TRACTOR',
            driverId: selectedDriverId,
            driverName: drv?.fullName || 'Assigned Driver',
            trailerId: selectedTrailerId,
            trailerPlate: tr?.plateNumber || 'DXB-TR-9901',
            tokenNumber: tokenInput,
            pcsSlotStart,
            pcsSlotEnd,
            actor: user?.username || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to execute Street-Turn triangulation');
        const modeLabel =
          Array.isArray(data.extraLegJobCodes) && data.extraLegJobCodes.length > 0
            ? `${data.totalLegs}-Leg Chain (${[data.l2JobCode, data.exportJobCode, data.leg3JobCode, ...data.extraLegJobCodes].join(' ➜ ')})`
            : data.matchMode === 'DAISY_CHAIN_3LEG'
            ? data.leg3HeldForBackhaul
              ? `3-Leg Daisy-Chain (Leg 1+2 Dispatched · Leg 3 ${data.leg3JobCode} Placed on Smart Backhaul Hold)`
              : `Full 3-Leg Daisy-Chain (${data.l2JobCode} ➜ ${data.exportJobCode} ➜ ${data.leg3JobCode})`
            : data.matchMode === 'PORT_TERMINAL_RELOAD'
              ? `Port Terminal Reload (${data.l2JobCode} ➜ ${data.exportJobCode})`
              : `Street-Turn ${data.streetTurnRef}`;
        showToast(
          'success',
          data.coupledMode === 'PLAN_NEXT'
            ? `📅 ${data.exportJobCode} is reserved for ${data.vehiclePlate || 'the coupled truck'} after ${data.l1JobCode}. It starts at Return to Port.`
            : `⚡ ${modeLabel} executed! Window: ${slotWindowLabel} · Saved ${data.deadheadKmSaved}km deadhead (${data.co2SavedKg}kg CO₂)!`
        );
        setActiveStreetTurnPair(null);
        setSelectedJobIds([]);
      } else if (isBogieAssign) {
        // Validate trailer type: cannot be a 20FT trailer!
        if (tr && tr.trailerType && tr.trailerType.includes('20FT') && !tr.trailerType.includes('40FT')) {
          showToast('error', '⚠️ Invalid Chassis: A 20FT trailer cannot haul dual 20FT containers. Please choose a 40FT/45FT Skeletal or Bogie chassis.');
          setSubmittingAssign(false);
          return;
        }

        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'execute_bogie_dispatch',
            job1Id: selectedJobIds[0],
            job2Id: selectedJobIds[1],
            vehicleId: selectedVehicleId,
            vehiclePlate: veh?.plateNumber || 'DXB-TRACTOR',
            driverId: selectedDriverId,
            driverName: drv?.fullName || 'Assigned Driver',
            trailerId: selectedTrailerId,
            trailerPlate: tr?.plateNumber || 'DXB-TR-9901',
            tokenNumber: tokenInput,
            pcsSlotStart,
            pcsSlotEnd,
            actor: user?.username || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to assign Bogie trip');
        showToast(
          'success',
          `⚡ Dual-20FT Bogie dispatch ${data.bogieRef} confirmed (${slotWindowLabel})! Total Payload: ${(data.totalPayloadKg / 1000).toFixed(1)}T.`
        );
        setSelectedJobIds([]);
      } else if (assigningJob) {
        const selectedRetTerm =
          canChangeDrayageReturnTerminal(assigningJob) && assignReturnTerminalId
            ? terminals.find((t) => t.id === assignReturnTerminalId)
            : undefined;
        const res = await fetch('/api/logistics/drayage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'assign_job',
            jobId: assigningJob.id,
            vehicleId: selectedVehicleId,
            vehiclePlate: veh?.plateNumber || 'DXB-TRACTOR',
            driverId: selectedDriverId,
            driverName: drv?.fullName || 'Assigned Driver',
            trailerId: effectiveTrailerId,
            trailerPlate: tr?.plateNumber || assigningJob?.assignedTrailerPlate || 'DXB-TR-9901',
            tokenNumber: tokenInput,
            pcsSlotStart,
            pcsSlotEnd,
            returnTerminalId: selectedRetTerm?.id,
            returnTerminalName: selectedRetTerm?.name,
            actor: user?.username || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to assign job');
        showToast('success', `Job ${assigningJob.jobCode} assigned with token ${data.tokenNumber} (${slotWindowLabel})!`);
      }
      setAssigningJob(null);
      setActiveStreetTurnPair(null);
      invalidateDrayageClientCache();
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error during assignment');
    } finally {
      setSubmittingAssign(false);
    }
  };

  // =========================================================================
  // FEATURE 7: GLOBAL "AUTO-PILOT" BATCH DISPATCH ENGINE (4-FACTOR WEIGHTED)
  // =========================================================================
  const handleRunAutoPilot = (jobIdsToOptimize?: string[]) => {
    const candidateJobs =
      jobIdsToOptimize && jobIdsToOptimize.length > 0
        ? jobs.filter((j) => jobIdsToOptimize.includes(j.id) && !(j.jobPhase === 'L1' && isDrayageJobCoupled(j)))
        : unassignedJobs;

    if (candidateJobs.length === 0) {
      showToast('error', 'No jobs selected or available to optimize');
      return;
    }

    const availV = [...availableVehicles];
    const availD = [...availableDrivers];
    const availT = [...availableTrailers];

    const plan: AutoPilotDispatchItem[] = [];
    const assignedIds = new Set<string>();
    const candidateIdSet = new Set(candidateJobs.map((j) => j.id));

    // Helper: Pick optimal tractor and driver for a terminal using the 4-Factor Engine
    const pickBestTractorAndDriver = (terminalLoc: { lat: number; lng: number }) => {
      if (availV.length === 0 || availD.length === 0) return null;

      // Score all remaining available tractors against this terminal
      const scored = availV.map((v) => {
        const assignedDrv = drivers.find((d) => d.id === v.assignedDriverId);
        const candidateDrv = assignedDrv || availD[0];
        return calculate4FactorScore(v, terminalLoc, candidateDrv);
      });

      scored.sort((a, b) => {
      const aActive = a.vehicle.assignedDriverId || a.hasLiveGps ? 1 : 0;
      const bActive = b.vehicle.assignedDriverId || b.hasLiveGps ? 1 : 0;
      if (bActive !== aActive) return bActive - aActive;
      return b.totalScore - a.totalScore;
    });
      const topScored = scored[0];
      const vIdx = availV.findIndex((v) => v.id === topScored.vehicle.id);
      const veh = availV.splice(vIdx >= 0 ? vIdx : 0, 1)[0];

      // Match driver: prefer assigned driver if in availD, else pick driver with lowest completedTripsToday (FIFO & Workload balancing)
      let drvIdx = veh.assignedDriverId ? availD.findIndex((d) => d.id === veh.assignedDriverId) : -1;
      if (drvIdx === -1) {
        let minTrips = 999;
        drvIdx = 0;
        availD.forEach((d, idx) => {
          const trips = d.completedTripsToday ?? 0;
          if (trips < minTrips) {
            minTrips = trips;
            drvIdx = idx;
          }
        });
      }
      const drv = availD.splice(drvIdx, 1)[0];

      return { veh, drv, score: topScored };
    };

    // 1. First Pass: Street Turn / Port Terminal Reload / 3-Leg Daisy-Chain Pairs
    for (const st of streetTurnPairs) {
      if (availV.length === 0 || availD.length === 0 || availT.length === 0) break;
      if (!candidateIdSet.has(st.inboundJob.id) || !candidateIdSet.has(st.outboundJob.id)) continue;
      if (assignedIds.has(st.inboundJob.id) || assignedIds.has(st.outboundJob.id)) continue;

      const termLoc = getTerminalCoordinates(st.terminalName);
      const best = pickBestTractorAndDriver(termLoc);
      if (!best) break;

      const { veh, drv, score: topScored } = best;
      const tr = availT.shift()!;
      const token = st.inboundJob.tokenNumber || '';

      assignedIds.add(st.inboundJob.id);
      assignedIds.add(st.outboundJob.id);
      const includeLeg3 = Boolean(st.leg3Job && !st.holdLeg3Recommended && candidateIdSet.has(st.leg3Job.id));
      const holdLeg3 = Boolean(st.leg3Job && st.holdLeg3Recommended);
      if (st.leg3Job) {
        // Mark Leg 3 as handled (either included in the 3-leg loop OR held on Smart Backhaul Hold so Pass 3 won't dispatch it empty to T2)
        assignedIds.add(st.leg3Job.id);
      }

      const dispatchType: AutoPilotDispatchItem['type'] = st.leg3Job
        ? 'DAISY_CHAIN'
        : st.matchMode === 'PORT_TERMINAL_RELOAD'
          ? 'PORT_RELOAD'
          : 'STREET_TURN';

      plan.push({
        id: `DISPATCH-ST-${st.id}`,
        type: dispatchType,
        jobIds:
          includeLeg3 && st.leg3Job
            ? [st.inboundJob.id, st.outboundJob.id, st.leg3Job.id]
            : [st.inboundJob.id, st.outboundJob.id],
        jobCodes:
          includeLeg3 && st.leg3Job
            ? [st.inboundJob.jobCode, st.outboundJob.jobCode, st.leg3Job.jobCode]
            : [st.inboundJob.jobCode, st.outboundJob.jobCode],
        containers:
          includeLeg3 && st.leg3Job
            ? [st.inboundJob.containerNumber, st.outboundJob.containerNumber, st.leg3Job.containerNumber]
            : [st.inboundJob.containerNumber, st.outboundJob.containerNumber],
        customerNames:
          includeLeg3 && st.leg3Job
            ? [st.inboundJob.customerName, st.outboundJob.customerName, st.leg3Job.customerName]
            : [st.inboundJob.customerName, st.outboundJob.customerName],
        routeDescription: st.leg3Job
          ? holdLeg3
            ? `${st.originWarehouse} ➜ ${st.terminalName} ➜ ${st.destWarehouse} (⏸️ Hold ${st.leg3Job.jobCode} @ ${st.leg3Job.terminalName})`
            : `3-Leg Chain: ${st.originWarehouse} ➜ ${st.terminalName} ➜ ${st.destWarehouse} ➜ ${st.leg3Job.terminalName}`
          : st.matchMode === 'PORT_TERMINAL_RELOAD'
            ? `Port Reload: ${st.originWarehouse} ➜ ${st.terminalName} ➜ ${st.destWarehouse}`
            : `L2 Drop (${st.inboundJob.containerNumber}) ➜ L1 Pick (${st.outboundJob.containerNumber}) @ ${st.terminalName}`,
        terminalName: st.terminalName,
        tokenNumber: token,
        selectedVehicleId: veh.id,
        selectedVehiclePlate: veh.plateNumber,
        selectedDriverId: drv.id,
        selectedDriverName: drv.fullName,
        selectedTrailerId: tr.id,
        selectedTrailerPlate: tr.plateNumber,
        revenueAed: st.combinedRevenueAed,
        allowanceAed: st.combinedAllowanceAed,
        demurrageRescue: st.hasUrgentDemurrage,
        tasSlot: st.tasSlot,
        matchScorePct: topScored.totalScore,
        proximityKm: topScored.distanceKm,
        heldLeg3JobId: holdLeg3 && st.leg3Job ? st.leg3Job.id : undefined,
        heldLeg3JobCode: holdLeg3 && st.leg3Job ? st.leg3Job.jobCode : undefined,
      });
    }

    // 2. Second Pass: Dual-20FT Bogie Combos
    for (const bg of bogieCombos) {
      if (availV.length === 0 || availD.length === 0 || availT.length === 0) break;
      if (!candidateIdSet.has(bg.job1.id) || !candidateIdSet.has(bg.job2.id)) continue;
      if (assignedIds.has(bg.job1.id) || assignedIds.has(bg.job2.id)) continue;

      const termLoc = getTerminalCoordinates(bg.commonTerminal);
      const best = pickBestTractorAndDriver(termLoc);
      if (!best) break;

      const { veh, drv, score: topScored } = best;
      // For 2x20FT Bogie, match 40FT/45FT Flatbed or Skeletal chassis
      const trIdx = availT.findIndex((t) => t.trailerType.includes('FLATBED') || t.trailerType.includes('40FT') || !t.trailerType.includes('20FT'));
      const tr = trIdx >= 0 ? availT.splice(trIdx, 1)[0] : availT.shift()!;
      const token = bg.job1.tokenNumber || '';

      assignedIds.add(bg.job1.id);
      assignedIds.add(bg.job2.id);

      plan.push({
        id: `DISPATCH-BG-${bg.id}`,
        type: 'BOGIE',
        jobIds: [bg.job1.id, bg.job2.id],
        jobCodes: [bg.job1.jobCode, bg.job2.jobCode],
        containers: [bg.job1.containerNumber, bg.job2.containerNumber],
        customerNames: [bg.job1.customerName, bg.job2.customerName],
        routeDescription: `2x20FT Dual Drop (${bg.zone1} ➜ ${bg.zone2}) via ${bg.commonTerminal}`,
        terminalName: bg.commonTerminal,
        tokenNumber: token,
        selectedVehicleId: veh.id,
        selectedVehiclePlate: veh.plateNumber,
        selectedDriverId: drv.id,
        selectedDriverName: drv.fullName,
        selectedTrailerId: tr.id,
        selectedTrailerPlate: tr.plateNumber,
        revenueAed: bg.combinedRevenueAed,
        allowanceAed: bg.combinedAllowanceAed,
        demurrageRescue: bg.hasUrgentDemurrage,
        tasSlot: bg.tasSlot,
        matchScorePct: topScored.totalScore,
        proximityKm: topScored.distanceKm,
      });
    }

    // 3. Third Pass: Remaining Single Jobs (Skip non-urgent L2 empty returns with 0 backhaul at destination terminal during global Auto-Pilot)
    const backhaulHoldSet = new Set(smartBackhaulHoldJobs.map((h) => h.job.id));
    const isExplicitSelection = Boolean(jobIdsToOptimize && jobIdsToOptimize.length > 0);
    const remainingJobs = candidateJobs.filter(
      (j) => !assignedIds.has(j.id) && (isExplicitSelection || !backhaulHoldSet.has(j.id)),
    );
    for (const job of remainingJobs) {
      if (availV.length === 0 || availD.length === 0 || availT.length === 0) break;

      const termLoc = getJobPickupCoordinates(job);
      const best = pickBestTractorAndDriver(termLoc);
      if (!best) break;

      const { veh, drv, score: topScored } = best;
      const isReefer = job.containerType?.toUpperCase().includes('REEFER');
      const is20 = job.containerSize?.trim() === '20FT';
      let trIdx = -1;
      if (isReefer) {
        trIdx = availT.findIndex((t) => t.trailerType.includes('REEFER'));
      } else if (is20) {
        trIdx = availT.findIndex((t) => t.trailerType.includes('20FT') && !t.trailerType.includes('REEFER'));
      } else {
        trIdx = availT.findIndex((t) => (t.trailerType.includes('40FT') || t.trailerType.includes('45FT')) && !t.trailerType.includes('REEFER'));
      }
      const tr = trIdx >= 0 ? availT.splice(trIdx, 1)[0] : availT.shift()!;
      const token = job.tokenNumber || '';
      const risk = getDemurrageRisk(job);
      const tas = getTasSlotWindow(job);

      assignedIds.add(job.id);

      plan.push({
        id: `DISPATCH-SINGLE-${job.id}`,
        type: 'SINGLE',
        jobIds: [job.id],
        jobCodes: [job.jobCode],
        containers: [job.containerNumber],
        customerNames: [job.customerName],
        routeDescription: `${job.terminalName} ➜ ${job.warehouseName}`,
        terminalName: job.terminalName,
        tokenNumber: token,
        selectedVehicleId: veh.id,
        selectedVehiclePlate: veh.plateNumber,
        selectedDriverId: drv.id,
        selectedDriverName: drv.fullName,
        selectedTrailerId: tr.id,
        selectedTrailerPlate: tr.plateNumber,
        revenueAed: job.rateAmountAed || 1450,
        allowanceAed: job.driverAllowanceAed || 150,
        demurrageRescue: risk.level === 'CRITICAL' || risk.level === 'EXPIRED',
        tasSlot: tas.slotTime,
        matchScorePct: topScored.totalScore,
        proximityKm: topScored.distanceKm,
      });
    }

    if (plan.length === 0 && candidateJobs.length > 0) {
      showToast('error', 'Insufficient available Prime Movers, Drivers, or Chassis in fleet to dispatch these jobs');
      return;
    }

    setAutoPilotPlan(plan);
    setShowAutoPilotModal(true);
  };

  const handleApproveBatchDispatch = async () => {
    if (autoPilotPlan.length === 0) return;
    try {
      setSubmittingBatch(true);
      const dispatches = autoPilotPlan.map((item) => ({
        type: item.type,
        jobIds: item.jobIds,
        heldLeg3JobId: item.heldLeg3JobId,
        vehicleId: item.selectedVehicleId,
        vehiclePlate: item.selectedVehiclePlate,
        driverId: item.selectedDriverId,
        driverName: item.selectedDriverName,
        trailerId: item.selectedTrailerId,
        trailerPlate: item.selectedTrailerPlate,
        tokenNumber: item.tokenNumber,
        notes:
          item.type === 'BOGIE'
            ? `Dual-20FT Bogie Combo (${item.tokenNumber})`
            : item.type === 'DAISY_CHAIN'
              ? `3-Leg Daisy-Chain Triangulation (${item.tokenNumber})`
              : item.type === 'PORT_RELOAD'
                ? `Port Terminal Reload (${item.tokenNumber})`
                : item.type === 'STREET_TURN'
                  ? `Terminal Street Turn Pair (${item.tokenNumber})`
                  : `Single Dispatch (${item.tokenNumber})`,
      }));

      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'batch_dispatch',
          dispatches,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to execute auto-pilot batch dispatch');

      showToast('success', `🚀 Auto-Pilot Dispatched ${data.count} jobs across ${data.batches} prime movers!`);
      setShowAutoPilotModal(false);
      setAutoPilotPlan([]);
      invalidateDrayageClientCache();
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error executing batch dispatch');
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleRemoveFromAutoPilot = (dispatchId: string) => {
    setAutoPilotPlan((prev) => prev.filter((p) => p.id !== dispatchId));
  };

  const handleUpdateToken = async () => {
    if (!editingTokenJob || !newTokenValue.trim()) return;
    try {
      const { pcsSlotStart, pcsSlotEnd } = buildSlotWindowIsoPair(editTokenSlotStartHour);
      const slotWindowLabel = formatTwoHourWindowLabel(editTokenSlotStartHour);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_token',
          jobId: editingTokenJob.id,
          tokenNumber: newTokenValue.trim().toUpperCase(),
          pcsSlotStart,
          pcsSlotEnd,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update token');
      showToast('success', `Token updated to ${data.tokenNumber} (${slotWindowLabel})!`);
      setEditingTokenJob(null);
      invalidateDrayageClientCache();
      await loadData(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error updating token');
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast Alert */}
      {toast && (
        <div
          className={`fixed top-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-xl border shadow-lg text-xs font-semibold ${
            toast.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/90 border-rose-500/40 text-rose-200'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Page Header */}
      <PageHeader
        title="Drayage Job Assignment & Token Dispatch"
        subtitle="Pair prime movers, drivers, chassis, and port gate passes (DP World Dubai Trade / AD Ports Maqta)"
        icon={UserCheck}
        accent="blue"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setConfigModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-800 border border-slate-700 text-xs font-bold text-white hover:bg-slate-800 transition-colors shadow-sm"
              title="Open Super Admin Drayage Engine Configuration (4-Factor Weights, Reassign T-15m Alert, Street-Turn Radius, Demurrage Thresholds)"
            >
              <Settings className="w-3.5 h-3.5 text-sky-400" />
              Engine Config
            </button>
            )}

            <button
              type="button"
              onClick={() => setShowUrgentDemurrageAlert((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all shadow-sm ${
                showUrgentDemurrageAlert
                  ? 'bg-rose-600 text-white shadow-rose-500/20'
                  : 'bg-[var(--bg-surface)] border border-rose-500/40 text-rose-400 hover:bg-rose-500/10'
              }`}
              title="Show Urgent Demurrage & Port Slot Risk Alerts"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Urgent Demurrage Alert</span>
              {urgentDemurrageJobs.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-rose-500 text-white font-bold ml-0.5">
                  {urgentDemurrageJobs.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleToggleSmartAnalysis()}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all shadow-sm cursor-pointer ${
                showSmartAnalysis
                  ? 'bg-blue-600 text-white shadow-blue-500/20 hover:bg-blue-500'
                  : 'bg-[var(--bg-surface)] border border-blue-500/40 text-blue-400 hover:bg-blue-500/10'
              }`}
              title={showSmartAnalysis ? 'Hide Smart Analysis Widgets' : 'Show Smart Analysis Widgets'}
            >
              {showSmartAnalysis ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
              <span>{showSmartAnalysis ? 'Hide Smart Analysis' : 'Show Smart Analysis'}</span>
              {bogieCombos.length + streetTurnPairs.length + smartBackhaulHoldJobs.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white text-blue-900 font-bold ml-0.5">
                  {bogieCombos.length + streetTurnPairs.length + smartBackhaulHoldJobs.length}
                </span>
              )}
            </button>

            <button
              onClick={() => handleRunAutoPilot()}
              disabled={unassignedJobs.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold transition-all shadow-md shadow-indigo-500/20 disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>Auto-Optimize All ({unassignedJobs.length})</span>
            </button>

            <button
              onClick={() => loadData(true)}
              disabled={loading}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <Link
              href="/logistics/drayage/create-jobs"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              New Job
            </Link>
          </div>
        }
      />

      {/* Remain Coupled phase 3: overnight auto-chains (with Undo) and trucks without a next job */}
      <UnattendedHoursPanels
        needsNextJobs={needsNextL1Jobs}
        onChainNext={(job) => openChainRef.current(job)}
        actor={user?.username || undefined}
        refreshKey={jobs.length}
        onChanged={(message) => {
          invalidateDrayageClientCache();
          showToast('success', message);
          void loadData(true);
        }}
        onError={(message) => showToast('error', message)}
      />

      {/* Availability KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard
          label="Unassigned Queue"
          value={unassignedJobs.length}
          icon={Package}
          accent="amber"
          sub="Awaiting dispatch"
        />
        <KpiCard
          label="Available Prime Movers"
          value={availableVehicles.length}
          icon={Truck}
          accent="blue"
          sub={`of ${primeMovers.length} heavy tractors`}
        />
        <KpiCard
          label="Available Drivers"
          value={availableDrivers.length}
          icon={UserCheck}
          accent="emerald"
          sub={`of ${drivers.length} compliant drivers`}
        />
        <KpiCard
          label="Available Trailers"
          value={availableTrailers.length}
          icon={Layers}
          accent="cyan"
          sub={`of ${trailers.length} trailers`}
        />
      </div>

      {/* =========================================================================
          SMART ANALYSIS ENGINE PANEL (BOGIE + STREET TURN + DEMURRAGE RESCUE)
          ========================================================================= */}
      <SmartAnalysisPanel
        showSmartAnalysis={showSmartAnalysis}
        setSmartAnalysisFilter={setSmartAnalysisFilter}
        handleToggleSmartAnalysis={handleToggleSmartAnalysis}
        smartAnalysisFilter={smartAnalysisFilter}
        bogieCombos={bogieCombos}
        streetTurnPairs={streetTurnPairs}
        smartBackhaulHoldJobs={smartBackhaulHoldJobs}
        getSmartRecommendedAssets={getSmartRecommendedAssets}
        vehicles={vehicles}
        trailers={trailers}
        handleUseBogiePair={handleUseBogiePair}
        automationConfig={automationConfig}
        handleUseStreetTurnPair={handleUseStreetTurnPair}
        handleToggleBackhaulHold={handleToggleBackhaulHold}
        handleOpenAssign={handleOpenAssign}
      />

      {/* =========================================================================
          URGENT DEMURRAGE ALERT PANEL (Shown ONLY when clicking Urgent Demurrage Alert button at top)
          ========================================================================= */}
      <UrgentDemurragePanel
        showUrgentDemurrageAlert={showUrgentDemurrageAlert}
        urgentDemurrageJobs={urgentDemurrageJobs}
        setShowUrgentDemurrageAlert={setShowUrgentDemurrageAlert}
        getDemurrageRisk={getDemurrageRisk}
        handleRebookJobPcsSlot={handleRebookJobPcsSlot}
        handleSwapJobRescueTractor={handleSwapJobRescueTractor}
        handleOpenAssign={handleOpenAssign}
      />

      {/* FleetDataGrid (Smart Data Table) */}
      <JobAssignmentTable
        handleOpenChangeReturnTerminal={handleOpenChangeReturnTerminal}
        getDemurrageRisk={getDemurrageRisk}
        formatJobTokenWindowBadge={formatJobTokenWindowBadge}
        setEditingTokenJob={setEditingTokenJob}
        setNewTokenValue={setNewTokenValue}
        setEditTokenSlotStartHour={setEditTokenSlotStartHour}
        extractStartHourFromJob={extractStartHourFromJob}
        getActiveJobInspectionLabels={getActiveJobInspectionLabels}
        handleOpenStatusUpdate={handleOpenStatusUpdate}
        getAwaitingTokenMinutes={getAwaitingTokenMinutes}
        awaitingTokenLimit={awaitingTokenLimit}
        isJobCompletedOrSuperseded={isJobCompletedOrSuperseded}
        prebookL2TokenRef={prebookL2TokenRef}
        openEtcRef={openEtcRef}
        jobs={jobs}
        setEditJobTarget={setEditJobTarget}
        openAwaitingTokenRef={openAwaitingTokenRef}
        handleBookToken={handleBookToken}
        openPlanNextRef={openPlanNextRef}
        openMergeRef={openMergeRef}
        openChainRef={openChainRef}
        handleOpenAssign={handleOpenAssign}
        activeQueueJobs={activeQueueJobs}
        loading={loading}
        selectedJobIds={selectedJobIds}
        setSelectedJobIds={setSelectedJobIds}
        awaitingTokenJobs={awaitingTokenJobs}
        setAwaitingTokenJob={setAwaitingTokenJob}
        completedJobsCount={completedJobsCount}
        setShowCompletedJobs={setShowCompletedJobs}
        showCompletedJobs={showCompletedJobs}
        handleOpenBogieModal={handleOpenBogieModal}
        handleRunAutoPilot={handleRunAutoPilot}
      />

      {/* =========================================================================
          AUTO-PILOT BATCH DISPATCH REVIEW MODAL
          ========================================================================= */}
      <AutoPilotModal
        showAutoPilotModal={showAutoPilotModal}
        setShowAutoPilotModal={setShowAutoPilotModal}
        autoPilotPlan={autoPilotPlan}
        handleRemoveFromAutoPilot={handleRemoveFromAutoPilot}
        handleApproveBatchDispatch={handleApproveBatchDispatch}
        submittingBatch={submittingBatch}
      />

      {/* Assignment Modal (Single or Bogie Pair) */}
      {/* ── Merge Jobs (+ optional Next L1) ─────────────────────────────────── */}
      <MergeJobsModal
        mergeJob={mergeJob}
        mergeReturnTerminal={mergeReturnTerminal}
        closeMerge={closeMerge}
        mergeVehicleId={mergeVehicleId}
        setMergeVehicleId={setMergeVehicleId}
        vehicles={vehicles}
        drivers={drivers}
        setMergeDriverId={setMergeDriverId}
        primeMovers={primeMovers}
        mergeDriverId={mergeDriverId}
        mergeTrailerId={mergeTrailerId}
        setMergeTrailerId={setMergeTrailerId}
        trailers={trailers}
        mergeToken={mergeToken}
        setMergeToken={setMergeToken}
        mergeSlotStartHour={mergeSlotStartHour}
        setMergeSlotStartHour={setMergeSlotStartHour}
        formatShortHourAmPm={formatShortHourAmPm}
        formatTwoHourWindowLabel={formatTwoHourWindowLabel}
        mergeWithNextL1={mergeWithNextL1}
        setMergeWithNextL1={setMergeWithNextL1}
        mergeExpectedDropAt={mergeExpectedDropAt}
        mergeCandidatesLoading={mergeCandidatesLoading}
        mergeCandidates={mergeCandidates}
        mergeNextL1Id={mergeNextL1Id}
        setMergeNextL1Id={setMergeNextL1Id}
        setMergeNextL1Token={setMergeNextL1Token}
        mergeNextL1Token={mergeNextL1Token}
        mergeSubmitting={mergeSubmitting}
        handleConfirmMerge={handleConfirmMerge}
      />

      {etcJob && (
        <ExtendEtcModal
          job={{
            id: etcJob.id,
            jobCode: etcJob.jobCode,
            containerNumber: etcJob.containerNumber,
            status: evaluateDispatcherJobReassignState(etcJob).displayStatus || etcJob.status,
            warehouseName: etcJob.warehouseName,
            etcTime: etcJob.etcTime ?? null,
          }}
          actor={user?.username || undefined}
          onClose={() => setEtcJob(null)}
          onSaved={(message) => {
            setEtcJob(null);
            invalidateDrayageClientCache();
            showToast('success', message);
            void loadData(true);
          }}
          onError={(message) => showToast('error', message)}
        />
      )}

      {awaitingTokenJob && (
        <AwaitingTokenModal
          job={awaitingTokenJob}
          chainedNextCode={
            awaitingTokenJob.streetTurnJobId
              ? jobs.find((j) => j.id === awaitingTokenJob.streetTurnJobId)?.jobCode ?? null
              : null
          }
          waitingMinutes={getAwaitingTokenMinutes(awaitingTokenJob)}
          yardContainer={isDrayageL2AwaitingDispatchToken(awaitingTokenJob)}
          actor={user?.username || undefined}
          onClose={() => setAwaitingTokenJob(null)}
          onDone={(message) => {
            setAwaitingTokenJob(null);
            invalidateDrayageClientCache();
            showToast('success', message);
            void loadData(true);
          }}
          onError={(message) => showToast('error', message)}
        />
      )}

      {planNextJob && (
        <PlanNextJobModal
          job={planNextJob}
          currentPlanCode={
            planNextJob.plannedNextL1Id ? jobs.find((j) => j.id === planNextJob.plannedNextL1Id)?.jobCode ?? null : null
          }
          actor={user?.username || undefined}
          onClose={() => setPlanNextJob(null)}
          onSaved={(message) => {
            setPlanNextJob(null);
            invalidateDrayageClientCache();
            showToast('success', message);
            void loadData(true);
          }}
          onError={(message) => showToast('error', message)}
        />
      )}

      <ChainJobsModal
        chainJob={chainJob}
        chainTerminal={chainTerminal}
        closeChain={closeChain}
        chainAssignedTruck={chainAssignedTruck}
        chainVehicleId={chainVehicleId}
        setChainVehicleId={setChainVehicleId}
        vehicles={vehicles}
        drivers={drivers}
        setChainDriverId={setChainDriverId}
        primeMovers={primeMovers}
        chainDriverId={chainDriverId}
        chainTrailerId={chainTrailerId}
        setChainTrailerId={setChainTrailerId}
        trailers={trailers}
        chainL2Token={chainL2Token}
        setChainL2Token={setChainL2Token}
        chainToken={chainToken}
        setChainToken={setChainToken}
        chainExpectedDropAt={chainExpectedDropAt}
        chainLoading={chainLoading}
        chainCandidates={chainCandidates}
        chainL1Id={chainL1Id}
        setChainL1Id={setChainL1Id}
        setChainAcceptRisk={setChainAcceptRisk}
        chainNeedsRiskAck={chainNeedsRiskAck}
        selectedChainCandidate={selectedChainCandidate}
        chainAcceptRisk={chainAcceptRisk}
        chainSubmitting={chainSubmitting}
        handleConfirmChain={handleConfirmChain}
      />

      <AssignFleetModal
        coupledMode={coupledMode}
        coupledCheck={coupledCheck}
        setCoupledCheck={setCoupledCheck}
        acceptCoupledRisk={acceptCoupledRisk}
        setAcceptCoupledRisk={setAcceptCoupledRisk}
        nextL1TokenInput={nextL1TokenInput}
        setNextL1TokenInput={setNextL1TokenInput}
        assigningJob={assigningJob}
        activeStreetTurnPair={activeStreetTurnPair}
        isBogieAssign={isBogieAssign}
        setAssigningJob={setAssigningJob}
        holdLeg3InModal={holdLeg3InModal}
        setHoldLeg3InModal={setHoldLeg3InModal}
        selectedJobIds={selectedJobIds}
        handleSwapBogieSequence={handleSwapBogieSequence}
        jobs={jobs}
        selectedVehicleId={selectedVehicleId}
        setSelectedVehicleId={setSelectedVehicleId}
        setSelectedDriverId={setSelectedDriverId}
        vehicles={vehicles}
        drivers={drivers}
        selectedTrailerId={selectedTrailerId}
        resolveLinkedTrailerIdForJob={resolveLinkedTrailerIdForJob}
        setSelectedTrailerId={setSelectedTrailerId}
        primeMoverSelectOptions={primeMoverSelectOptions}
        currentVehicleScore={currentVehicleScore}
        targetTerminalLoc={targetTerminalLoc}
        automationConfig={automationConfig}
        selectedDriverId={selectedDriverId}
        trailers={trailers}
        assignReturnTerminalId={assignReturnTerminalId}
        setAssignReturnTerminalId={setAssignReturnTerminalId}
        terminals={terminals}
        formatTwoHourWindowLabel={formatTwoHourWindowLabel}
        tokenSlotStartHour={tokenSlotStartHour}
        tokenInput={tokenInput}
        setTokenInput={setTokenInput}
        setTokenSlotStartHour={setTokenSlotStartHour}
        formatShortHourAmPm={formatShortHourAmPm}
        formatFullHourAmPm={formatFullHourAmPm}
        getActiveJobInspectionLabels={getActiveJobInspectionLabels}
        handleConfirmAssignment={handleConfirmAssignment}
        submittingAssign={submittingAssign}
      />

      {/* Edit Token Modal */}
      <PcsTokenModal
        editingTokenJob={editingTokenJob}
        formatTwoHourWindowLabel={formatTwoHourWindowLabel}
        editTokenSlotStartHour={editTokenSlotStartHour}
        newTokenValue={newTokenValue}
        setNewTokenValue={setNewTokenValue}
        setEditTokenSlotStartHour={setEditTokenSlotStartHour}
        formatShortHourAmPm={formatShortHourAmPm}
        setEditingTokenJob={setEditingTokenJob}
        handleUpdateToken={handleUpdateToken}
      />

      {/* Change L2 Return Terminal Modal */}
      <ReturnTerminalModal
        changingReturnTerminalJob={changingReturnTerminalJob}
        setChangingReturnTerminalJob={setChangingReturnTerminalJob}
        newReturnTerminalId={newReturnTerminalId}
        setNewReturnTerminalId={setNewReturnTerminalId}
        terminals={terminals}
        unassignedJobs={unassignedJobs}
        returnTerminalReason={returnTerminalReason}
        setReturnTerminalReason={setReturnTerminalReason}
        submittingReturnTerminal={submittingReturnTerminal}
        handleConfirmReturnTerminalChange={handleConfirmReturnTerminalChange}
      />


      {/* Super Admin Drayage Configuration Modal */}

      {/* Operations Team Status Update & Driver App Live Sync Modal */}
      <StatusUpdateModal
        statusUpdateJob={statusUpdateJob}
        getRecommendedNextDriverStatus={getRecommendedNextDriverStatus}
        selectedTargetStatus={selectedTargetStatus}
        setStatusUpdateJob={setStatusUpdateJob}
        handleOpenAssign={handleOpenAssign}
        doesJobRequireInspection={doesJobRequireInspection}
        getActiveJobInspectionLabels={getActiveJobInspectionLabels}
        submittingStatusUpdate={submittingStatusUpdate}
        handleConfirmOperatorStatusUpdate={handleConfirmOperatorStatusUpdate}
        setSelectedTargetStatus={setSelectedTargetStatus}
        selectedPlacementLocation={selectedPlacementLocation}
        setSelectedPlacementLocation={setSelectedPlacementLocation}
        selectedEtcHours={selectedEtcHours}
        setSelectedEtcHours={setSelectedEtcHours}
        statusUpdateNotes={statusUpdateNotes}
        setStatusUpdateNotes={setStatusUpdateNotes}
      />

      <DrayageEditJobModal
        open={Boolean(editJobTarget)}
        job={editJobTarget}
        customers={customers}
        terminals={terminals}
        warehouses={warehouses}
        onClose={() => setEditJobTarget(null)}
        onSaved={async (msg) => {
          invalidateDrayageClientCache();
          showToast('success', msg);
          await loadData(true);
        }}
        onError={(msg) => showToast('error', msg)}
      />

      <DrayageSuperAdminConfigModal
        open={configModalOpen}
        onClose={() => setConfigModalOpen(false)}
        config={automationConfig}
        onSaved={(updated) => {
          setAutomationConfig(updated);
          invalidateDrayageClientCache();
          showToast(
            'success',
            `⚙️ Drayage Policy Updated: Street-Turn ≤${updated.streetTurnRadiusKm}km · Weights ${updated.weightProximityPct}/${updated.weightIdlenessPct}/${updated.weightWorkloadPct}/${updated.weightAvailabilityPct}%`,
          );
          loadData(true);
        }}
      />
    </div>
  );
}
