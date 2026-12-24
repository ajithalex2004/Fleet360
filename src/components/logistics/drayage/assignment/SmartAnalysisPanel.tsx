'use client';

import type React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Layers,
  Scale,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Truck,
} from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import type {
  BogieComboRecommendation,
  DrayageJob,
  DrayageTrailer,
  MappedVehicle,
  SmartBackhaulHoldItem,
  StreetTurnRecommendation,
  Vehicle4FactorScore,
} from './types';
import { resolveCoupledDispatchMode, type DrayageAutomationConfig } from '@/lib/logistics/drayage-domain';

export interface SmartAnalysisPanelProps {
  showSmartAnalysis: boolean;
  setSmartAnalysisFilter: React.Dispatch<React.SetStateAction<'ALL' | 'BOGIE' | 'STREET_TURN' | 'BACKHAUL_HOLD'>>;
  handleToggleSmartAnalysis: (nextVal?: boolean) => void;
  smartAnalysisFilter: 'ALL' | 'BOGIE' | 'STREET_TURN' | 'BACKHAUL_HOLD';
  bogieCombos: BogieComboRecommendation[];
  streetTurnPairs: StreetTurnRecommendation[];
  smartBackhaulHoldJobs: SmartBackhaulHoldItem[];
  getSmartRecommendedAssets: (job: DrayageJob | null, isBogie?: boolean) => { vehicleId: string; trailerId: string; driverId: string; topScore: Vehicle4FactorScore; rankedList: Vehicle4FactorScore[] };
  vehicles: MappedVehicle[];
  trailers: DrayageTrailer[];
  handleUseBogiePair: (combo: BogieComboRecommendation) => void;
  automationConfig: DrayageAutomationConfig;
  handleUseStreetTurnPair: (pair: StreetTurnRecommendation, holdLeg3Override?: boolean) => void;
  handleToggleBackhaulHold: (job: DrayageJob, hold: boolean) => Promise<void>;
  handleOpenAssign: (job: DrayageJob) => void;
}

export function SmartAnalysisPanel({
  showSmartAnalysis,
  setSmartAnalysisFilter,
  handleToggleSmartAnalysis,
  smartAnalysisFilter,
  bogieCombos,
  streetTurnPairs,
  smartBackhaulHoldJobs,
  getSmartRecommendedAssets,
  vehicles,
  trailers,
  handleUseBogiePair,
  automationConfig,
  handleUseStreetTurnPair,
  handleToggleBackhaulHold,
  handleOpenAssign,
}: SmartAnalysisPanelProps) {
  return (
    <div className="rounded-xl bg-gradient-to-br from-blue-950/30 via-[var(--bg-surface)] to-[var(--bg-surface)] border border-blue-500/30 p-3 space-y-2.5 shadow-xl">
      <div
        className={`flex flex-col 2xl:flex-row 2xl:items-center justify-between gap-2 ${
          showSmartAnalysis ? 'border-b border-blue-500/20 pb-2.5' : ''
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-blue-500/20 text-blue-400 flex items-center justify-center shrink-0 border border-blue-500/30">
            <Sparkles className="w-4 h-4 text-blue-300" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-[var(--text-main)] whitespace-nowrap">
                Smart Drayage Analysis & Optimizer
              </h3>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-600 text-white whitespace-nowrap shadow-sm">
                Dual-20FT · Street Turn · 3-Leg Chain
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-tight mt-0.5">
              AI corridor pairing eliminates empty gate runs, bundles 2x20FT containers, holds deadhead L2s, and prioritizes expiring DOs.
            </p>
          </div>
        </div>

        {/* Filter Pills + Show/Hide Widgets Toggle Button */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-[var(--bg-main)] p-1 rounded-lg border border-[var(--border-subtle)] overflow-x-auto w-fit max-w-full shrink-0">
            <button
              type="button"
              onClick={() => {
                setSmartAnalysisFilter('ALL');
                if (!showSmartAnalysis) handleToggleSmartAnalysis(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                smartAnalysisFilter === 'ALL'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              All Matches ({bogieCombos.length + streetTurnPairs.length + smartBackhaulHoldJobs.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSmartAnalysisFilter('BOGIE');
                if (!showSmartAnalysis) handleToggleSmartAnalysis(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                smartAnalysisFilter === 'BOGIE'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              Dual-20FT Bogie ({bogieCombos.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSmartAnalysisFilter('STREET_TURN');
                if (!showSmartAnalysis) handleToggleSmartAnalysis(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                smartAnalysisFilter === 'STREET_TURN'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              Street Turns & Chains ({streetTurnPairs.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSmartAnalysisFilter('BACKHAUL_HOLD');
                if (!showSmartAnalysis) handleToggleSmartAnalysis(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                smartAnalysisFilter === 'BACKHAUL_HOLD'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-amber-500 hover:text-amber-400'
              }`}
            >
              Smart Backhaul Hold ({smartBackhaulHoldJobs.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleToggleSmartAnalysis()}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all shadow-sm shrink-0 cursor-pointer ${
              showSmartAnalysis
                ? 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-600'
                : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-500/25'
            }`}
            title={showSmartAnalysis ? 'Hide Smart Analysis Widgets' : 'Show Smart Analysis Widgets'}
          >
            {showSmartAnalysis ? (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                <span>Hide Widgets</span>
                <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                <Eye className="w-3.5 h-3.5" />
                <span>
                  Show Widgets ({bogieCombos.length + streetTurnPairs.length + smartBackhaulHoldJobs.length})
                </span>
                <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Cards Grid (Collapsible via Show / Hide Widgets toggle) */}
      {showSmartAnalysis && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
          {/* 1. Dual-20FT Bogie Combos */}
          {(smartAnalysisFilter === 'ALL' || smartAnalysisFilter === 'BOGIE') &&
            bogieCombos.map((combo, idx) => (
              <div
                key={combo.id}
                className={`rounded-xl bg-[var(--bg-surface)] smart-widget-running-border smart-border-${idx % 6} p-2.5 space-y-1.5 transition-all flex flex-col justify-between`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center gap-1 whitespace-nowrap">
                      <Layers className="w-3 h-3 shrink-0" />
                      Dual-20FT Bogie Combo
                    </span>
                    <span className="text-[11px] font-mono font-bold text-blue-400 whitespace-nowrap shrink-0">
                      Score: {combo.score}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-cyan-400 bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-md">
                    <span className="flex items-center gap-1 truncate">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{combo.tasSlot} TAS Slot</span>
                    </span>
                    <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-[10px] font-bold text-cyan-300 shrink-0">
                      2h Window (Δ {combo.windowDiffHours}h)
                    </span>
                  </div>

                  {/* Weight & Road Legal Safety Gauge */}
                  <div className="px-2 py-1 rounded-md bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-[var(--text-muted)] flex items-center gap-1">
                        <Scale className="w-3 h-3 text-indigo-400" />
                        <span>Payload: {(combo.totalPayloadKg / 1000).toFixed(1)}T / {(combo.weightLimitKg / 1000).toFixed(1)}T</span>
                      </span>
                      <span className={`font-semibold ${combo.isWeightCompliant ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {combo.isWeightCompliant ? '✓ RTA 36T Legal' : '⚠️ Overweight'} ({combo.weightUtilizationPct}%)
                      </span>
                    </div>
                    <div className="w-full bg-neutral-800 h-1 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          combo.isWeightCompliant ? 'bg-emerald-500' : 'bg-rose-500'
                        }`}
                        style={{ width: `${Math.min(100, combo.weightUtilizationPct)}%` }}
                      />
                    </div>
                  </div>

                  {/* Recommended 40FT_FLATBED / BOGIE Tractor & Chassis Pill */}
                  {(() => {
                    const rec = getSmartRecommendedAssets(combo.job1, true);
                    const recVeh = vehicles.find((v) => v.id === rec.vehicleId);
                    const recTr = trailers.find((t) => t.id === rec.trailerId);
                    return (
                      <div className="px-2 py-1 rounded-md bg-blue-500/10 border border-blue-500/20 text-[10px] text-blue-300 flex items-center justify-between gap-1">
                        <span className="flex items-center gap-1 font-bold truncate">
                          <Truck className="w-3 h-3 text-blue-400 shrink-0" />
                          <span className="truncate">Rec: {recVeh?.plateNumber || 'PRIME_MOVER'} + {recTr?.plateNumber || '40FT_FLATBED'}</span>
                        </span>
                        {rec.topScore && (
                          <span className="text-emerald-400 font-bold shrink-0">{rec.topScore.totalScore}%</span>
                        )}
                      </div>
                    );
                  })()}

                  {/* Drops Sequence */}
                  <div className="space-y-1 w-full">
                    <div className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5 text-xs font-mono font-bold text-[var(--text-main)]">
                        <span className="truncate">1. <ContainerNo value={combo.job1.containerNumber} /> (20FT)</span>
                        <span className="text-[11px] text-emerald-400 font-normal shrink-0">{(combo.box1WeightKg / 1000).toFixed(1)}T</span>
                      </div>
                      <div className="w-full text-[13px] font-semibold text-[var(--text-main)] leading-tight truncate">
                        {combo.job1.customerName} → {combo.job1.warehouseName} ({combo.zone1})
                      </div>
                    </div>

                    <div className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5 text-xs font-mono font-bold text-[var(--text-main)]">
                        <span className="truncate">2. <ContainerNo value={combo.job2.containerNumber} /> (20FT)</span>
                        <span className="text-[11px] text-emerald-400 font-normal shrink-0">{(combo.box2WeightKg / 1000).toFixed(1)}T</span>
                      </div>
                      <div className="w-full text-[13px] font-semibold text-[var(--text-main)] leading-tight truncate">
                        {combo.job2.customerName} → {combo.job2.warehouseName} ({combo.zone2})
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-1 space-y-1.5">
                  <button
                    onClick={() => handleUseBogiePair(combo)}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-500 transition-colors shadow-sm"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    ⚡ Dispatch Job
                  </button>
                </div>
              </div>
            ))}

          {/* 2. Zone-Based Street Turn, Port Terminal Reload & 3-Leg Daisy-Chain Triangulation Matches */}
          {(smartAnalysisFilter === 'ALL' || smartAnalysisFilter === 'STREET_TURN') &&
            streetTurnPairs.map((pair, idx) => {
              const coupledMode = resolveCoupledDispatchMode(pair.inboundJob, pair.matchMode === 'INLAND_STREET_TURN');
              const dispatchLabel = coupledMode === 'PLAN_NEXT' ? '📅 Plan Next Job' : '⚡ Dispatch Job';
              return (
              <div
                key={pair.id}
                className={`rounded-xl bg-[var(--bg-surface)] smart-widget-running-border smart-border-${(bogieCombos.length + idx) % 6} p-2.5 space-y-1.5 transition-all flex flex-col justify-between`}
              >
                <div className="space-y-1.5 w-full">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1 truncate">
                      <TrendingUp className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {pair.matchMode === 'MULTI_LEG_CHAIN'
                          ? `${3 + (pair.extraLegs?.length ?? 0)}-Leg Chain (one truck)`
                          : pair.matchMode === 'DAISY_CHAIN_3LEG'
                          ? pair.holdLeg3Recommended
                            ? 'Port Reload + Held L2 (Leg 3 on hold)'
                            : '3-Leg Daisy-Chain'
                          : pair.matchMode === 'PORT_TERMINAL_RELOAD'
                            ? 'Port Terminal Reload (0 km Handoff)'
                            : 'Street-Turn (Import ➔ Export)'}
                      </span>
                    </span>
                    <span className="text-[11px] font-mono font-bold text-emerald-400 whitespace-nowrap shrink-0">
                      Score: {pair.score}
                    </span>
                  </div>

                  {coupledMode && (
                    <div
                      data-testid="smart-coupled-truck"
                      className="w-full px-2.5 py-1 rounded-lg bg-teal-500/10 border border-teal-500/30 text-[11px] font-bold text-teal-300 truncate"
                    >
                      🔗 Coupled on L1: {pair.inboundJob.assignedVehiclePlate || 'own truck'}
                      {pair.inboundJob.assignedDriverName ? ` (${pair.inboundJob.assignedDriverName})` : ''}
                    </div>
                  )}

                  {/* Carrier Line, Size & Grade Match Badge (Single Compact Row) */}
                  <div className="w-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg flex items-center justify-between gap-2 text-xs">
                    <span className="text-emerald-400 font-bold flex items-center gap-1 truncate">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="truncate">{pair.shippingLine} Line ({pair.carrierPrefix})</span>
                      <span className="text-[10px] text-emerald-300/90 font-medium truncate">· ✓ Grade A</span>
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[var(--text-main)] whitespace-nowrap shrink-0">
                      {pair.containerSize} · {pair.containerType || 'DRY'}
                    </span>
                  </div>

                  <div className="space-y-1 w-full">
                    {/* Leg 1: L1 Placed at Ramp / Detached or L2 Inbound Empty Box */}
                    <div className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5 text-xs">
                        <span className="font-bold text-amber-400 truncate">
                          {pair.sourcePhase === 'L1_RAMP'
                            ? pair.inboundJob.trailerDetached ||
                              ['TRAILER_DETACHED', 'REASSIGN_TRAILER_DETACHED', 'READY_FOR_PICKUP'].includes(
                                pair.inboundJob.status,
                              )
                              ? `1. L1 Detached (${pair.inboundJob.jobCode})`
                              : `1. L1 Placed at Ramp (${pair.inboundJob.jobCode})`
                            : `1. L2 Empty Return (${pair.inboundJob.jobCode})`}
                        </span>
                        <span className="font-mono font-bold text-xs text-[var(--text-main)] shrink-0"><ContainerNo value={pair.inboundJob.containerNumber} /></span>
                      </div>
                      <div className="w-full text-[13px] font-semibold text-[var(--text-main)] leading-tight truncate">
                        {pair.originWarehouse} ➔ {pair.inboundJob.terminalName}
                      </div>
                    </div>

                    {/* Handoff Connector: Port Terminal Reload vs Direct Inland Repositioning */}
                    <div className="w-full px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-300 flex items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1 font-medium truncate">
                        <ArrowRight className="w-3 h-3 text-emerald-400 shrink-0" />
                        <span className="truncate">
                          {pair.matchMode === 'INLAND_STREET_TURN'
                            ? `Direct Match (${pair.interWarehouseDistanceKm} km · ≤ ${automationConfig.streetTurnRadiusKm || 15} km)`
                            : `Reload @ ${pair.terminalName} (0.0 km · ${pair.tasSlot})`}
                        </span>
                      </span>
                      <span className="font-bold text-emerald-400 whitespace-nowrap shrink-0 text-[10px]">
                        {pair.matchMode === 'INLAND_STREET_TURN' ? 'Zero Port Return' : 'Dual TAS Pass'}
                      </span>
                    </div>

                    {/* Leg 2: Outbound L1 Import Full or Export Loading */}
                    <div className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5 text-xs">
                        <span className="font-bold text-blue-400 truncate">
                          {pair.matchMode === 'INLAND_STREET_TURN'
                            ? '2. Outbound Export Loading'
                            : `2. L1 Import Full (${pair.exportJob.jobCode})`}
                        </span>
                        <span className="font-mono font-bold text-xs text-[var(--text-main)] shrink-0"><ContainerNo value={pair.exportJob.containerNumber} /></span>
                      </div>
                      <div className="w-full text-[13px] font-semibold text-[var(--text-main)] leading-tight truncate">
                        {pair.matchMode === 'INLAND_STREET_TURN'
                          ? `${pair.destWarehouse} ➔ ${pair.terminalName}`
                          : `${pair.terminalName} ➔ ${pair.destWarehouse}`}
                      </div>
                    </div>

                    {/* Leg 3: Optional 3-Leg Daisy-Chain Empty Return (e.g. JAFZA South -> T2) */}
                    {pair.leg3Job && (
                      <div
                        className={`w-full px-2.5 py-1 rounded-lg border space-y-0.5 ${
                          pair.holdLeg3Recommended
                            ? 'bg-amber-500/10 border-amber-500/30'
                            : 'bg-indigo-500/10 border-indigo-500/30'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 text-xs">
                          <span className={`font-bold whitespace-nowrap ${pair.holdLeg3Recommended ? 'text-amber-300' : 'text-indigo-300'}`}>
                            3. L2 Empty Return ({pair.leg3Job.jobCode})
                          </span>
                          <span className="font-mono text-xs font-bold text-[var(--text-main)] shrink-0">
                            <ContainerNo value={pair.leg3Job.containerNumber} />
                          </span>
                        </div>
                        <div className="w-full text-[12px] font-semibold text-[var(--text-main)] leading-tight truncate">
                          {pair.leg3Job.warehouseName} ➔ {pair.leg3Job.returnTerminalName || pair.leg3Job.terminalName}
                        </div>
                        <div className="w-full text-[11px] text-[var(--text-muted)] leading-tight truncate">
                          {pair.holdLeg3Recommended
                            ? `⏸️ Hold Leg 3 (${pair.leg3Risk ? `${Math.floor(pair.leg3Risk.hoursRemaining / 24)}d free` : 'Safe DO'} · 0 backhaul @ ${pair.leg3Job.returnTerminalName || pair.leg3Job.terminalName})`
                            : (pair.extraLegs?.length ?? 0) > 0
                              ? `✓ Next leg loads at ${pair.leg3Job.returnTerminalName || pair.leg3Job.terminalName}`
                              : `✓ Ready for 3-Leg Chain (${pair.leg3Job.containerNumber} ➔ ${pair.leg3Job.returnTerminalName || pair.leg3Job.terminalName})`}
                        </div>
                      </div>
                    )}

                    {/* Legs 4..N (company setting): tentative, alternating L1 import / L2 empty return */}
                    {(pair.extraLegs ?? []).map((leg, i) => {
                      const legNo = 4 + i;
                      const isL1 = leg.jobPhase === 'L1';
                      return (
                        <div
                          key={leg.id}
                          data-testid="chain-extra-leg"
                          className="w-full px-2.5 py-1 rounded-lg border border-dashed border-indigo-500/40 bg-indigo-500/5 space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-1.5 text-xs">
                            <span className={`font-bold whitespace-nowrap ${isL1 ? 'text-blue-400' : 'text-indigo-300'}`}>
                              {legNo}. {isL1 ? 'L1 Import Full' : 'L2 Empty Return'} ({leg.jobCode})
                            </span>
                            <span className="font-mono text-xs font-bold text-[var(--text-main)] shrink-0"><ContainerNo value={leg.containerNumber} /></span>
                          </div>
                          <div className="w-full text-[12px] font-semibold text-[var(--text-main)] leading-tight truncate">
                            {isL1
                              ? `${leg.terminalName} ➔ ${leg.warehouseName}`
                              : `${leg.warehouseName} ➔ ${leg.returnTerminalName || leg.terminalName}`}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)]">Tentative: timing depends on the earlier legs</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Dispatch Action Footer */}
                <div className="pt-1">
                  {pair.leg3Job && coupledMode !== 'PLAN_NEXT' ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => handleUseStreetTurnPair(pair, true)}
                        className="w-full inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500 transition-colors shadow-sm"
                      >
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{dispatchLabel}</span>
                      </button>
                      <button
                        onClick={() => handleUseStreetTurnPair(pair, false)}
                        className="w-full inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-indigo-600/20 border border-indigo-500/40 text-indigo-300 text-xs font-bold hover:bg-indigo-600/30 transition-colors"
                      >
                        <Truck className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">🔄 {3 + (pair.extraLegs?.length ?? 0)}-Leg Loop</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => handleUseStreetTurnPair(pair, false)}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-500 transition-colors shadow-sm"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {dispatchLabel}
                    </button>
                  )}
                </div>
              </div>
              );
            })}

          {/* 2B. Smart Backhaul Hold Advisor Cards (Non-Urgent L2 Empties to Deadhead Terminals like T2) */}
          {(smartAnalysisFilter === 'ALL' || smartAnalysisFilter === 'BACKHAUL_HOLD') &&
            smartBackhaulHoldJobs.map((item, idx) => (
              <div
                key={`HOLD-${item.job.id}`}
                className={`rounded-xl bg-[var(--bg-surface)] smart-widget-running-border smart-border-${(bogieCombos.length + streetTurnPairs.length + idx) % 6} p-2.5 space-y-1.5 transition-all flex flex-col justify-between`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center gap-1 truncate">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="truncate">{item.isCurrentlyHeld ? '⏸️ On Smart Backhaul Hold' : 'Smart Backhaul Hold Advisor'}</span>
                    </span>
                    <span className="font-mono text-xs font-bold text-amber-400 shrink-0">{item.job.jobCode}</span>
                  </div>

                  <div className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-0.5 text-xs">
                    <div className="flex items-center justify-between font-mono font-bold text-[var(--text-main)]">
                      <span><ContainerNo value={item.job.containerNumber} /> ({item.job.containerSize})</span>
                      <span className="text-[10px] text-emerald-400 font-sans">
                        {Math.floor(item.risk.hoursRemaining / 24)}d {item.risk.hoursRemaining % 24}h DO Free Time
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-[var(--text-main)] leading-tight truncate">
                      {item.job.warehouseName} ({item.zone}) ➔ {item.terminalName}
                    </div>
                  </div>

                  <div className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-200/90 leading-snug line-clamp-2">
                    {item.recommendationText}
                  </div>
                </div>

                <div className="pt-1">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleBackhaulHold(item.job, !item.isCurrentlyHeld)}
                      className={`inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-colors shadow-sm ${
                        item.isCurrentlyHeld
                          ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                          : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      {item.isCurrentlyHeld ? 'Release Hold' : 'Hold for Backhaul'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenAssign(item.job)}
                      className="inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] text-xs font-semibold hover:bg-[var(--bg-surface-hover)] transition-colors"
                    >
                      <Truck className="w-3.5 h-3.5 text-blue-400" />
                      Dispatch Anyway
                    </button>
                  </div>
                </div>
              </div>
            ))}

          {/* Empty state when no matches found */}
          {((smartAnalysisFilter === 'BACKHAUL_HOLD' && smartBackhaulHoldJobs.length === 0) ||
            (smartAnalysisFilter === 'BOGIE' && bogieCombos.length === 0) ||
            (smartAnalysisFilter === 'STREET_TURN' && streetTurnPairs.length === 0) ||
            (smartAnalysisFilter === 'ALL' &&
              bogieCombos.length === 0 &&
              streetTurnPairs.length === 0 &&
              smartBackhaulHoldJobs.length === 0)) && (
            <div className="col-span-full py-8 text-center text-[var(--text-muted)] space-y-1">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto opacity-70" />
              <h4 className="text-xs font-bold text-[var(--text-main)]">Queue Optimized</h4>
              <p className="text-xs text-[var(--text-muted)]">
                {smartAnalysisFilter === 'BACKHAUL_HOLD'
                  ? 'No non-urgent L2 empty return deadhead risks detected.'
                  : 'No pending pairing conflicts found in current queue.'}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
