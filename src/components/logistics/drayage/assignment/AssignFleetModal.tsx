'use client';

import type React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Clock,
  Key,
  MapPin,
  Scale,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  X,
} from 'lucide-react';
import { canChangeDrayageReturnTerminal, evaluateDispatcherJobReassignState } from '@/lib/logistics/drayage-domain';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import type {
  DrayageJob,
  DrayageTerminal,
  DrayageTrailer,
  MappedDriver,
  MappedVehicle,
  StreetTurnRecommendation,
  Vehicle4FactorScore,
} from './types';
import type { CoupledDispatchMode, DrayageAutomationConfig } from '@/lib/logistics/drayage-domain';
import { CoupledTruckSection, type CoupledNextCheck } from './CoupledTruckSection';

export interface AssignFleetModalProps {
  /** Set when the pair starts from a coupled L1: the truck, driver and chassis are locked to that job's own. */
  coupledMode: CoupledDispatchMode | null;
  coupledCheck: CoupledNextCheck;
  setCoupledCheck: (check: CoupledNextCheck) => void;
  acceptCoupledRisk: boolean;
  setAcceptCoupledRisk: (accept: boolean) => void;
  nextL1TokenInput: string;
  setNextL1TokenInput: (token: string) => void;
  assigningJob: DrayageJob | null;
  activeStreetTurnPair: StreetTurnRecommendation | null;
  isBogieAssign: boolean;
  setAssigningJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  holdLeg3InModal: boolean;
  setHoldLeg3InModal: React.Dispatch<React.SetStateAction<boolean>>;
  selectedJobIds: string[];
  handleSwapBogieSequence: () => void;
  jobs: DrayageJob[];
  selectedVehicleId: string;
  setSelectedVehicleId: React.Dispatch<React.SetStateAction<string>>;
  setSelectedDriverId: React.Dispatch<React.SetStateAction<string>>;
  vehicles: MappedVehicle[];
  drivers: MappedDriver[];
  selectedTrailerId: string;
  resolveLinkedTrailerIdForJob: (job: DrayageJob | null | undefined) => string;
  setSelectedTrailerId: React.Dispatch<React.SetStateAction<string>>;
  primeMoverSelectOptions: { value: string; label: string; sublabel: string; badge: string }[];
  currentVehicleScore: Vehicle4FactorScore | null;
  targetTerminalLoc: { lat: number; lng: number; name: string };
  automationConfig: DrayageAutomationConfig;
  selectedDriverId: string;
  trailers: DrayageTrailer[];
  assignReturnTerminalId: string;
  setAssignReturnTerminalId: React.Dispatch<React.SetStateAction<string>>;
  terminals: DrayageTerminal[];
  formatTwoHourWindowLabel: (startHour: number) => string;
  tokenSlotStartHour: number;
  tokenInput: string;
  setTokenInput: React.Dispatch<React.SetStateAction<string>>;
  setTokenSlotStartHour: React.Dispatch<React.SetStateAction<number>>;
  formatShortHourAmPm: (hour24: number) => string;
  formatFullHourAmPm: (hour24: number) => string;
  getActiveJobInspectionLabels: (job: DrayageJob) => string[];
  handleConfirmAssignment: () => Promise<void>;
  submittingAssign: boolean;
}

export function AssignFleetModal({
  coupledMode,
  coupledCheck,
  setCoupledCheck,
  acceptCoupledRisk,
  setAcceptCoupledRisk,
  nextL1TokenInput,
  setNextL1TokenInput,
  assigningJob,
  activeStreetTurnPair,
  isBogieAssign,
  setAssigningJob,
  holdLeg3InModal,
  setHoldLeg3InModal,
  selectedJobIds,
  handleSwapBogieSequence,
  jobs,
  selectedVehicleId,
  setSelectedVehicleId,
  setSelectedDriverId,
  vehicles,
  drivers,
  selectedTrailerId,
  resolveLinkedTrailerIdForJob,
  setSelectedTrailerId,
  primeMoverSelectOptions,
  currentVehicleScore,
  targetTerminalLoc,
  automationConfig,
  selectedDriverId,
  trailers,
  assignReturnTerminalId,
  setAssignReturnTerminalId,
  terminals,
  formatTwoHourWindowLabel,
  tokenSlotStartHour,
  tokenInput,
  setTokenInput,
  setTokenSlotStartHour,
  formatShortHourAmPm,
  formatFullHourAmPm,
  getActiveJobInspectionLabels,
  handleConfirmAssignment,
  submittingAssign,
}: AssignFleetModalProps) {
  if (!assigningJob) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-6 space-y-5">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-blue-400" />
              {activeStreetTurnPair
                ? activeStreetTurnPair.matchMode === 'DAISY_CHAIN_3LEG'
                  ? '⚡ Confirm 3-Leg Daisy-Chain Triangulation'
                  : activeStreetTurnPair.matchMode === 'PORT_TERMINAL_RELOAD'
                    ? '⚡ Confirm Port Terminal Reload (Dual TAS Gate Pass)'
                    : '⚡ Confirm Inland Street-Turn Triangulation'
                : isBogieAssign
                ? '⚡ Dual-20FT Bogie Dispatch (Single Prime Mover)'
                : evaluateDispatcherJobReassignState(assigningJob).reassignLabel
                ? `${evaluateDispatcherJobReassignState(assigningJob).reassignLabel}: ${assigningJob.jobCode}`
                : `Assign Assets: ${assigningJob.jobCode}`}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              {activeStreetTurnPair
                ? activeStreetTurnPair.matchMode === 'INLAND_STREET_TURN'
                  ? `Direct interchange: Reallocating empty container ${activeStreetTurnPair.containerNumber} from ${activeStreetTurnPair.originWarehouse} to ${activeStreetTurnPair.exportJob.jobCode}`
                  : `Port Reload: Drop ${activeStreetTurnPair.inboundJob.jobCode} (${activeStreetTurnPair.originWarehouse} ➜ ${activeStreetTurnPair.terminalName}) + Pick ${activeStreetTurnPair.outboundJob.jobCode} (${activeStreetTurnPair.terminalName} ➜ ${activeStreetTurnPair.destWarehouse})`
                : isBogieAssign
                ? `Coupling two 20FT containers onto a 40FT/45FT skeletal/bogie trailer`
                : `Container ${assigningJob.containerNumber} (${assigningJob.containerSize}) · ${assigningJob.shipmentType || 'IMPORT'}`}
            </p>
          </div>
          <button
            onClick={() => setAssigningJob(null)}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4 text-xs">
          {/* Special Triangulation Street-Turn Banner */}
          {activeStreetTurnPair && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  {activeStreetTurnPair.matchMode === 'DAISY_CHAIN_3LEG'
                    ? `3-Leg Chain: ${activeStreetTurnPair.originWarehouse} ➜ ${activeStreetTurnPair.terminalName} ➜ ${activeStreetTurnPair.destWarehouse}`
                    : activeStreetTurnPair.matchMode === 'PORT_TERMINAL_RELOAD'
                      ? `Port Terminal Reload @ ${activeStreetTurnPair.terminalName} (0.0 km Handoff)`
                      : `Triangulation Match: ${activeStreetTurnPair.shippingLine} Line Verified`}
                </span>
                <span className="font-mono text-[10px] text-emerald-300 bg-emerald-500/20 px-2 py-0.5 rounded">
                  {activeStreetTurnPair.containerSize} {activeStreetTurnPair.containerType}
                </span>
              </div>
              {activeStreetTurnPair.leg3Job && (
                <div className="p-2 rounded-lg bg-[var(--bg-main)] border border-amber-500/30 flex items-center justify-between gap-2 text-[11px]">
                  <div>
                    <span className="font-bold text-amber-300 block">
                      Leg 3 ({activeStreetTurnPair.leg3Job.jobCode}): {activeStreetTurnPair.leg3Job.warehouseName} ➜ {activeStreetTurnPair.leg3Job.terminalName}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {holdLeg3InModal
                        ? `⏸️ Placed on Smart Backhaul Hold (avoids 34 km empty return from ${activeStreetTurnPair.leg3Job.terminalName})`
                        : `🔄 Included in Full 3-Leg Loop onto this Prime Mover`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHoldLeg3InModal((prev) => !prev)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold shrink-0 transition-colors ${
                      holdLeg3InModal
                        ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                        : 'bg-indigo-600 text-white hover:bg-indigo-500'
                    }`}
                  >
                    {holdLeg3InModal ? 'Switch to Full 3-Leg' : 'Switch to Hold Leg 3'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Special Dual-20FT Bogie Weight Compliance & Sequence Swap Banner */}
          {isBogieAssign && selectedJobIds.length === 2 && (
            <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-indigo-300 flex items-center gap-1.5 text-xs">
                  <Scale className="w-4 h-4 text-indigo-400" />
                  Dual-20FT Gross Payload Compliance Check
                </span>
                <button
                  type="button"
                  onClick={handleSwapBogieSequence}
                  className="px-2 py-0.5 rounded bg-blue-600/30 text-blue-300 border border-blue-500/40 hover:bg-blue-600/50 text-[10px] font-bold flex items-center gap-1"
                >
                  <ArrowUpDown className="w-3 h-3" />
                  Swap Drop 1 ⇄ Drop 2
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                  <div className="text-[10px] text-indigo-300 font-bold">Drop #1 (Lead):</div>
                  <div className="font-mono font-bold text-[var(--text-main)] truncate">
                    {jobs.find((j) => j.id === selectedJobIds[0])?.containerNumber || 'Box 1'}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {jobs.find((j) => j.id === selectedJobIds[0])?.customerName}
                  </div>
                  <div className="text-[10px] text-emerald-400 font-semibold">
                    Payload: {((jobs.find((j) => j.id === selectedJobIds[0])?.cargoWeightKg || 14500) / 1000).toFixed(1)}T
                  </div>
                </div>

                <div className="p-2 rounded bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                  <div className="text-[10px] text-indigo-300 font-bold">Drop #2 (Trailing):</div>
                  <div className="font-mono font-bold text-[var(--text-main)] truncate">
                    {jobs.find((j) => j.id === selectedJobIds[1])?.containerNumber || 'Box 2'}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {jobs.find((j) => j.id === selectedJobIds[1])?.customerName}
                  </div>
                  <div className="text-[10px] text-emerald-400 font-semibold">
                    Payload: {((jobs.find((j) => j.id === selectedJobIds[1])?.cargoWeightKg || 16200) / 1000).toFixed(1)}T
                  </div>
                </div>
              </div>

              {(() => {
                const w1 = jobs.find((j) => j.id === selectedJobIds[0])?.cargoWeightKg || 14500;
                const w2 = jobs.find((j) => j.id === selectedJobIds[1])?.cargoWeightKg || 16200;
                const tot = w1 + w2;
                const compliant = tot <= 36000;
                return (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-[var(--text-muted)]">Combined Payload:</span>
                      <span className={`font-mono font-bold ${compliant ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {(tot / 1000).toFixed(1)}T / 36.0T ({(tot / 360).toFixed(0)}% Legal Limit)
                      </span>
                    </div>
                    <div className="w-full bg-neutral-800 h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${compliant ? 'bg-emerald-500' : 'bg-rose-500'}`}
                        style={{ width: `${Math.min(100, Math.round((tot / 36000) * 100))}%` }}
                      />
                    </div>
                    <div className="text-[10px]">
                      {compliant ? (
                        <span className="text-emerald-400 font-semibold">✓ Compliant with UAE RTA / FTA Road Safety Regulations</span>
                      ) : (
                        <span className="text-rose-400 font-bold">⚠️ Overweight Alert: Payload exceeds UAE RTA 36-Tonne limit!</span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {coupledMode && activeStreetTurnPair && (
            <CoupledTruckSection
              job={activeStreetTurnPair.inboundJob}
              nextJob={activeStreetTurnPair.outboundJob}
              mode={coupledMode}
              hasMoreLegs={Boolean(activeStreetTurnPair.leg3Job)}
              check={coupledCheck}
              onCheck={setCoupledCheck}
              acceptRisk={acceptCoupledRisk}
              setAcceptRisk={setAcceptCoupledRisk}
            />
          )}

          {!coupledMode && (
          <>
          {/* Select Prime Mover */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-[var(--text-muted)]">Fleet360 Tractor / Prime Mover *</label>
              <span className="text-[10px] text-blue-400 font-semibold">Usage: LOGISTICS • Type: PRIME_MOVER</span>
            </div>
            <SearchableSelect
              value={selectedVehicleId}
              onChange={(val) => {
                setSelectedVehicleId(val);
                if (!val) {
                  setSelectedDriverId('');
                  return;
                }
                const veh = vehicles.find((v) => v.id === val);
                const loggedInDrv =
                  (veh?.assignedDriverId
                    ? drivers.find((d) => d.id === veh.assignedDriverId)
                    : null) || drivers.find((d) => d.assignedVehicleId === val);
                if (loggedInDrv) {
                  setSelectedDriverId(loggedInDrv.id);
                }
                if (assigningJob && !selectedTrailerId) {
                  const linkedTrId = resolveLinkedTrailerIdForJob(assigningJob);
                  if (linkedTrId) setSelectedTrailerId(linkedTrId);
                }
              }}
              options={primeMoverSelectOptions}
              placeholder="-- Search & Choose Prime Mover --"
              searchPlaceholder="Type plate number, make, model..."
              isClearable
            />

            {/* 4-Factor Telematics Match Score Breakdown Card */}
            {currentVehicleScore && (
              <div className="p-3 rounded-xl bg-[var(--bg-main)] border border-blue-500/30 space-y-2 mt-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-base">{currentVehicleScore.rankBadge}</span>
                    <span className="font-bold text-[var(--text-main)] text-xs">
                      4-Factor Telematics Match Score:
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        currentVehicleScore.totalScore >= 85
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : currentVehicleScore.totalScore >= 70
                          ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                          : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                      }`}
                    >
                      {currentVehicleScore.totalScore}% Match
                    </span>
                  </div>
                  <span className="text-[10px] text-[var(--text-muted)] font-mono">
                    Pickup: {targetTerminalLoc.name}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                  <div className="p-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-0.5">
                    <div className="text-[var(--text-muted)] flex items-center gap-1">
                      <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
                      <span>Proximity ({automationConfig.weightProximityPct ?? 60}%)</span>
                    </div>
                    <div className="font-bold text-xs text-[var(--text-main)]">
                      {currentVehicleScore.hasLiveGps ? `${currentVehicleScore.distanceKm} km` : 'Switched Off'}
                    </div>
                    <div className="text-[9px] text-emerald-400">Score: {currentVehicleScore.proximityScore}/100</div>
                  </div>

                  <div className="p-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-0.5">
                    <div className="text-[var(--text-muted)] flex items-center gap-1">
                      <Clock className="w-3 h-3 text-cyan-400 shrink-0" />
                      <span>Status ({automationConfig.weightIdlenessPct ?? 25}%)</span>
                    </div>
                    <div className="font-bold text-xs text-[var(--text-main)]">
                      {currentVehicleScore.vehicle.isDriverLoggedIn || currentVehicleScore.hasLiveGps
                        ? `${currentVehicleScore.idleHours}h idle`
                        : 'Switched Off'}
                    </div>
                    <div className="text-[9px] text-cyan-400">Score: {currentVehicleScore.idlenessScore}/100</div>
                  </div>

                  <div className="p-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-0.5">
                    <div className="text-[var(--text-muted)] flex items-center gap-1">
                      <TrendingUp className="w-3 h-3 text-indigo-400 shrink-0" />
                      <span>Workload ({automationConfig.weightWorkloadPct ?? 10}%)</span>
                    </div>
                    <div className="font-bold text-xs text-[var(--text-main)]">
                      {currentVehicleScore.tripsToday} trip(s) today
                    </div>
                    <div className="text-[9px] text-indigo-400">Score: {currentVehicleScore.workloadScore}/100</div>
                  </div>

                  <div className="p-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-0.5">
                    <div className="text-[var(--text-muted)] flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-purple-400 shrink-0" />
                      <span>Availability ({automationConfig.weightAvailabilityPct ?? 5}%)</span>
                    </div>
                    <div className="font-bold text-xs text-[var(--text-main)]">
                      {currentVehicleScore.fuelPct}% fuel
                    </div>
                    <div className="text-[9px] text-purple-400">Score: {currentVehicleScore.availabilityScore}/100</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Select Driver */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-[var(--text-muted)]">Fleet360 Heavy Duty Driver *</label>
              <span className="text-[10px] text-emerald-400 font-semibold">FIFO Queue & Workload Balanced</span>
            </div>
            <SearchableSelect
              value={selectedDriverId}
              onChange={(val) => {
                setSelectedDriverId(val);
                if (val && !selectedVehicleId) {
                  const drv = drivers.find((d) => d.id === val);
                  const loggedInVeh =
                    (drv?.assignedVehicleId
                      ? vehicles.find((v) => v.id === drv.assignedVehicleId)
                      : null) || vehicles.find((v) => v.assignedDriverId === val);
                  if (loggedInVeh) {
                    setSelectedVehicleId(loggedInVeh.id);
                  }
                }
              }}
              options={drivers.map((d) => {
                const loggedInVeh =
                  (d.assignedVehicleId
                    ? vehicles.find((v) => v.id === d.assignedVehicleId)
                    : null) || vehicles.find((v) => v.assignedDriverId === d.id);
                return {
                  value: d.id,
                  label: loggedInVeh ? `${d.fullName} (${loggedInVeh.plateNumber})` : d.fullName,
                  sublabel: `${loggedInVeh ? `🚛 Logged into: ${loggedInVeh.plateNumber} • ` : ''}Trips Today: ${d.completedTripsToday ?? 0} • ${d.phone ? `Phone: ${d.phone} • ` : ''}Status: ${d.status}`,
                  badge: loggedInVeh
                    ? `🚛 ${loggedInVeh.plateNumber}`
                    : (d.completedTripsToday ?? 0) === 0
                    ? 'Fresh Driver'
                    : `${d.completedTripsToday} Trips`,
                };
              })}
              placeholder="-- Search & Choose Driver --"
              searchPlaceholder="Type driver name, mobile number..."
              isClearable
            />
          </div>

          {/* Select Chassis / Trailer */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-[var(--text-muted)]">Skeletal / Flatbed Chassis *</label>
              {isBogieAssign ? (
                <span className="text-[10px] text-indigo-400 font-semibold">✨ Mandatory: 40FT/45FT Flatbed or Bogie Chassis (2x20FT)</span>
              ) : assigningJob?.containerType === 'REEFER' ? (
                <span className="text-[10px] text-cyan-400 font-semibold">✨ Recommended: Reefer Chassis with Genset</span>
              ) : assigningJob?.containerSize === '20FT' ? (
                <span className="text-[10px] text-emerald-400 font-semibold">✨ Recommended: 20FT Skeletal Chassis</span>
              ) : (
                <span className="text-[10px] text-blue-400 font-semibold">✨ Recommended: 40FT/45FT Skeletal Chassis</span>
              )}
            </div>
            {/* 20FT Trailer Error for Bogie */}
            {isBogieAssign && selectedTrailerId && (() => {
              const selTr = trailers.find((t) => t.id === selectedTrailerId);
              if (selTr && selTr.trailerType.includes('20FT') && !selTr.trailerType.includes('40FT')) {
                return (
                  <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>Invalid Chassis: Trailer {selTr.plateNumber} is a 20FT chassis. A Bogie trip requires a 40FT or 45FT chassis.</span>
                  </div>
                );
              }
              return null;
            })()}
            <SearchableSelect
              value={selectedTrailerId || resolveLinkedTrailerIdForJob(assigningJob)}
              onChange={(val) => setSelectedTrailerId(val)}
              options={(() => {
                const baseOptions = trailers.map((t) => ({
                  value: t.id,
                  label: `${t.plateNumber} · ${t.trailerType}`,
                  sublabel: `Capacity: ${t.capacityTons}T • Loc: ${t.currentLocation || 'Depot'} • Master: ${t.masterStatus}`,
                  badge: t.operationalStatus,
                }));
                if (
                  assigningJob?.assignedTrailerId &&
                  !baseOptions.some((o) => o.value === assigningJob.assignedTrailerId)
                ) {
                  baseOptions.unshift({
                    value: assigningJob.assignedTrailerId,
                    label: `${assigningJob.assignedTrailerPlate || assigningJob.assignedTrailerId} · 40FT_SKELETAL`,
                    sublabel: `Linked Chassis for ${assigningJob.containerNumber} (${assigningJob.jobCode})`,
                    badge: assigningJob.trailerDetached ? 'DETACHED' : 'LINKED',
                  });
                }
                return baseOptions;
              })()}
              placeholder="-- Search & Choose Chassis --"
              searchPlaceholder="Type chassis plate, skeletal, flatbed..."
              accent="emerald"
              isClearable
            />
          </div>

          </>
          )}

          {/* L2 Empty Return Terminal Selector (Unlocked from EN_ROUTE_WAREHOUSE through L2 - PENDING) */}
          {assigningJob && !isBogieAssign && !activeStreetTurnPair && canChangeDrayageReturnTerminal(assigningJob) && (
            <div className="space-y-2 p-3.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-cyan-300 flex items-center gap-1.5">
                  <ArrowUpDown className="w-3.5 h-3.5 text-cyan-400" />
                  <span>L2 Empty Return Terminal (Drop-Off Destination)</span>
                </label>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-300">
                  Unlocked · {assigningJob.jobPhase} - {assigningJob.status}
                </span>
              </div>
              <select
                value={assignReturnTerminalId}
                onChange={(e) => setAssignReturnTerminalId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-cyan-500/40 text-[var(--text-main)] font-semibold outline-none focus:border-cyan-400 text-xs cursor-pointer"
              >
                {terminals.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.code} · {t.emirate})
                  </option>
                ))}
              </select>
              <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                <span>
                  Origin Pickup Terminal:{' '}
                  <strong className="text-[var(--text-main)]">
                    {assigningJob.originTerminalName || assigningJob.terminalName}
                  </strong>
                </span>
                <span className="text-cyan-300 font-semibold">
                  Locks automatically once L2 reaches ASSIGNED
                </span>
              </div>
            </div>
          )}

          {/* Port Gate Token & PCS Pre-Dispatch Interlock + 2-Hour Slot Time Window */}
          {coupledMode !== 'PLAN_NEXT' && (
          <div className="space-y-3 p-3.5 rounded-xl bg-[var(--bg-main)]/60 border border-[var(--border-subtle)]">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-[var(--text-main)] flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5 text-emerald-400" />
                <span>Gate / Port Token & Appointment Time Window</span>
              </label>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[10px] font-bold text-blue-300">
                <Clock className="w-2.5 h-2.5 text-blue-400" />
                <span>{formatTwoHourWindowLabel(tokenSlotStartHour)} (2 Hrs Gap)</span>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <div className="sm:col-span-5 space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] block">
                  {coupledMode === 'RETURN_TO_PORT' ? 'L2 Drop Token *' : 'Token / Appointment Code'}
                </span>
                <input
                  type="text"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value.toUpperCase())}
                  placeholder="e.g. DPW-T1-884120"
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono font-bold uppercase outline-none focus:border-blue-500 text-xs"
                />
              </div>

              <div className="sm:col-span-4 space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] block">
                  Slot Start Time
                </span>
                <select
                  value={tokenSlotStartHour}
                  onChange={(e) => setTokenSlotStartHour(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold outline-none focus:border-blue-500 text-xs cursor-pointer"
                >
                  {Array.from({ length: 24 }, (_, hr) => (
                    <option key={hr} value={hr}>
                      {formatShortHourAmPm(hr)} ({formatTwoHourWindowLabel(hr)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3 space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] block">
                  End Time (+2 Hrs)
                </span>
                <div
                  className="w-full px-2.5 py-2 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-300 font-bold text-xs flex items-center justify-between select-none"
                  title="Automatically calculated as Start Time + 2 Hours"
                >
                  <span>{formatShortHourAmPm((tokenSlotStartHour + 2) % 24)}</span>
                  <span className="text-[10px] font-mono text-blue-400/90">+2h</span>
                </div>
              </div>
            </div>

            {coupledMode === 'RETURN_TO_PORT' && activeStreetTurnPair && (
              <label className="block space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] block">
                  Next L1 Pickup Token ({activeStreetTurnPair.outboundJob.jobCode}) *
                </span>
                <input
                  type="text"
                  value={nextL1TokenInput}
                  onChange={(e) => setNextL1TokenInput(e.target.value.toUpperCase())}
                  placeholder="e.g. DPW-T1-884121"
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono font-bold uppercase outline-none focus:border-blue-500 text-xs"
                />
              </label>
            )}

            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] pt-0.5">
              <span>
                Selected Port Gate Window:{' '}
                <strong className="text-[var(--text-main)]">
                  {formatFullHourAmPm(tokenSlotStartHour)} – {formatFullHourAmPm((tokenSlotStartHour + 2) % 24)}
                </strong>{' '}
                ({formatTwoHourWindowLabel(tokenSlotStartHour)})
              </span>
              <span className="text-emerald-400 font-medium">Auto 2-Hr Slot</span>
            </div>

            {assigningJob && (assigningJob.inspectionStatus === 'HOLD_PENDING' || assigningJob.doStatus === 'EXPIRED') && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px] space-y-1">
                <div className="font-bold flex items-center gap-1.5 text-amber-300">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>PCS Pre-Dispatch Advisory:</span>
                </div>
                <div>
                  {assigningJob.inspectionStatus === 'HOLD_PENDING' && (
                    <span>
                      <strong>
                        Inspection Hold
                        {getActiveJobInspectionLabels(assigningJob).length > 0
                          ? ` (${getActiveJobInspectionLabels(assigningJob).join(' + ')})`
                          : ''}
                        :
                      </strong>{' '}
                      you can assign. The container goes for inspection after it&apos;s picked up from the terminal.{' '}
                    </span>
                  )}
                  {assigningJob.doStatus === 'EXPIRED' && (
                    <span>Electronic DO is expired. Revalidate eDO in Containers desk to ensure gate clearance.</span>
                  )}
                </div>
              </div>
            )}
          </div>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setAssigningJob(null)}
            className="px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmAssignment}
            disabled={
              submittingAssign ||
              (coupledMode !== null &&
                (coupledCheck.loading ||
                  coupledCheck.blockers.length > 0 ||
                  (coupledCheck.warnings.length > 0 && !acceptCoupledRisk)))
            }
            className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-500 transition-colors shadow-sm disabled:opacity-50"
          >
            {submittingAssign
    ? 'Assigning Assets...'
    : coupledMode === 'PLAN_NEXT'
    ? 'Plan Next Job'
    : activeStreetTurnPair
    ? 'Confirm'
    : isBogieAssign
    ? 'Confirm Dual-20FT Bogie Dispatch'
    : 'Confirm Assignment & Token'}
          </button>
        </div>
      </div>
    </div>
  );
}
