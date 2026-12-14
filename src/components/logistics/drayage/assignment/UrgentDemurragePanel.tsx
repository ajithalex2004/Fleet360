'use client';

import type React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Truck,
} from 'lucide-react';
import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';
import { formatAbuDhabiDate } from '@/lib/time/abu-dhabi';
import type { DemurrageRisk, DrayageJob } from './types';

export interface UrgentDemurragePanelProps {
  showUrgentDemurrageAlert: boolean;
  urgentDemurrageJobs: DrayageJob[];
  setShowUrgentDemurrageAlert: React.Dispatch<React.SetStateAction<boolean>>;
  getDemurrageRisk: (job: DrayageJob) => DemurrageRisk;
  handleRebookJobPcsSlot: (jobId: string) => Promise<void>;
  handleSwapJobRescueTractor: (jobId: string) => Promise<void>;
  handleOpenAssign: (job: DrayageJob) => void;
}

export function UrgentDemurragePanel({
  showUrgentDemurrageAlert,
  urgentDemurrageJobs,
  setShowUrgentDemurrageAlert,
  getDemurrageRisk,
  handleRebookJobPcsSlot,
  handleSwapJobRescueTractor,
  handleOpenAssign,
}: UrgentDemurragePanelProps) {
  if (!showUrgentDemurrageAlert) return null;

  return (
    <div className="rounded-2xl bg-gradient-to-br from-rose-950/30 via-[var(--bg-surface)] to-[var(--bg-surface)] border border-rose-500/40 p-5 space-y-4 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-rose-500/20 pb-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-rose-500/20 text-rose-400 flex items-center justify-center shrink-0 border border-rose-500/30">
            <AlertTriangle className="w-5 h-5 text-rose-400" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-sm font-bold text-[var(--text-main)] whitespace-nowrap">
                Urgent Demurrage &amp; Port Slot Risk Alerts
              </h3>
              <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-600 text-white whitespace-nowrap shadow-sm">
                {urgentDemurrageJobs.length} Critical Container{urgentDemurrageJobs.length === 1 ? '' : 's'}
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              Containers approaching port free-time expiry, shipping line detention, DO expiry, or TAS slot miss risk.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowUrgentDemurrageAlert(false)}
          className="px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors self-end sm:self-auto"
        >
          Close Alerts
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {urgentDemurrageJobs.map((job) => {
          const risk = getDemurrageRisk(job);
          const radar = job.riskRadar;
          const slotPred = job.portSlotPrediction;
          return (
            <div
              key={`RISK-${job.id}`}
              className="rounded-xl bg-[var(--bg-surface)] border border-rose-500/40 p-4 space-y-3 flex flex-col justify-between shadow-sm"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 animate-pulse">
                    {radar?.within24hPenaltyWindow
                      ? '🚨 CRITICAL <24H FREE-TIME RADAR'
                      : slotPred?.willMissSlot
                      ? `⏱️ PORT SLOT MISS (${Math.abs(slotPred.slotBufferMinutes)}M LATE)`
                      : risk.badgeText}
                  </span>
                  <span className="font-mono text-xs font-bold text-rose-400">{job.jobCode}</span>
                </div>

                <div className="text-xs space-y-0.5">
                  <div className="font-bold font-mono text-[var(--text-main)] text-sm flex items-center justify-between">
                    <span><ContainerNo value={job.containerNumber} /> ({job.containerSize} · {job.containerType})</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-600 text-white font-sans font-bold">
                      PRIORITY: CRITICAL
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {job.customerName} · {job.terminalName} ➔ {job.warehouseName}
                  </div>
                </div>

                {/* Demurrage & Free-Time Countdown Radar (3 Columns) */}
                {radar && (
                  <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                    <div className="p-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                      <span className="text-[9px] text-[var(--text-muted)] block">Port Demurrage</span>
                      <strong className={`font-mono ${radar.portDemurrageHoursRemaining <= 24 ? 'text-rose-400' : 'text-emerald-400'}`}>
                        {radar.portDemurrageHoursRemaining <= 0
                          ? `Overdue`
                          : `${radar.portDemurrageHoursRemaining}h left`}
                      </strong>
                      <span className="block text-[9px] text-[var(--text-muted)]">
                        AED {radar.portDailyDemurrageAed}/d
                      </span>
                    </div>
                    <div className="p-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                      <span className="text-[9px] text-[var(--text-muted)] block">Line Detention</span>
                      <strong className={`font-mono ${radar.lineDetentionHoursRemaining <= 24 ? 'text-rose-400' : 'text-amber-400'}`}>
                        {radar.lineDetentionHoursRemaining <= 0
                          ? `Overdue`
                          : `${radar.lineDetentionHoursRemaining}h left`}
                      </strong>
                      <span className="block text-[9px] text-[var(--text-muted)]">
                        AED {radar.lineDailyDetentionAed}/d
                      </span>
                    </div>
                    <div className="p-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                      <span className="text-[9px] text-[var(--text-muted)] block">DO Expiry</span>
                      <strong className={`font-mono ${radar.doHoursRemaining <= 24 ? 'text-rose-400' : 'text-blue-400'}`}>
                        {radar.doHoursRemaining <= 0 ? 'Expired' : `${radar.doHoursRemaining}h left`}
                      </strong>
                      <span className="block text-[9px] text-[var(--text-muted)]">
                        {formatAbuDhabiDate(radar.doExpiryDate)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Port Appointment Window & Gate Queue Predictor */}
                {slotPred && (
                  <div
                    className={`p-2 rounded-lg border text-[10px] space-y-1 ${
                      slotPred.willMissSlot
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                        : 'bg-[var(--bg-main)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    <div className="flex items-center justify-between font-bold">
                      <span>Gate Slot: {slotPred.slotWindowLabel}</span>
                      <span className={slotPred.willMissSlot ? 'text-rose-400' : 'text-emerald-400'}>
                        ETA: {slotPred.predictedGateArrivalLabel} ({slotPred.willMissSlot ? `${Math.abs(slotPred.slotBufferMinutes)}m Late` : `+${slotPred.slotBufferMinutes}m Buffer`})
                      </span>
                    </div>
                    <div className="text-[9px] opacity-90">
                      {slotPred.corridorName} · {slotPred.distanceToPortKm}km @ {slotPred.avgCorridorSpeedKmh}km/h + {slotPred.gateQueueWaitMinutes}m Gate Queue
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleRebookJobPcsSlot(job.id)}
                    className="inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-amber-500 text-slate-950 text-[10px] font-bold hover:bg-amber-400 transition-colors shadow-sm"
                    title="Auto-rebook DP World / AD Ports PCS token to next 2-hour window matching live E11/E311 ETA"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Auto-Rebook Token
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwapJobRescueTractor(job.id)}
                    className="inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-blue-600 text-white text-[10px] font-bold hover:bg-blue-500 transition-colors shadow-sm"
                    title="Swap to nearest available tractor via 4-Factor Telematics to rescue port slot"
                  >
                    <Truck className="w-3 h-3" />
                    Swap Tractor (4-Factor)
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenAssign(job)}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-500 transition-colors shadow-sm"
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                  Prioritize &amp; Custom Assign
                </button>
              </div>
            </div>
          );
        })}

        {urgentDemurrageJobs.length === 0 && (
          <div className="col-span-full py-8 text-center text-[var(--text-muted)] space-y-1">
            <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto opacity-70" />
            <h4 className="text-xs font-bold text-[var(--text-main)]">No Urgent Demurrage Alerts</h4>
            <p className="text-xs text-[var(--text-muted)]">
              No urgent demurrage or port slot risk alerts in current queue.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
