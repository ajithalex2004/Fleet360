'use client';

/**
 * TicketSlaClockCard — Live 3-Milestone SLA Clock (Response / On-Site / Resolution)
 * with audited Pause & Resume controls embedded on /service-tickets/[id].
 */

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Clock, Pause, Play, AlertTriangle, CheckCircle2, ExternalLink } from 'lucide-react';
import {
  SLA_PAUSE_REASON_CODES,
  SLA_PAUSE_REASON_LABELS,
  type FsmSlaPause,
  type MilestoneStatus,
  type SlaPauseReasonCode,
  type ThreeMilestoneEvaluation,
} from '@/lib/service-tickets/dynamic-sla';

function formatMins(mins: number): string {
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const body = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return mins < 0 ? `-${body}` : body;
}

function MilestoneBar({ ms, label }: { ms: MilestoneStatus; label: string }) {
  const pct = Math.min(100, ms.pctConsumed);
  const barColor =
    ms.state === 'MET'
      ? 'bg-emerald-500'
      : ms.state === 'PAUSED'
        ? 'bg-slate-500'
        : ms.state === 'BREACHED'
          ? 'bg-rose-500'
          : ms.state === 'WARNING_80'
            ? 'bg-amber-500'
            : 'bg-cyan-500';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-300 font-medium">{label}</span>
        <span
          className={`font-semibold tabular-nums ${
            ms.state === 'MET'
              ? 'text-emerald-400'
              : ms.state === 'BREACHED'
                ? 'text-rose-400'
                : ms.state === 'WARNING_80'
                  ? 'text-amber-400'
                  : 'text-slate-400'
          }`}
        >
          {ms.state === 'MET'
            ? `Met (${formatMins(ms.elapsedMinutes)})`
            : ms.state === 'PAUSED'
              ? `Paused · ${formatMins(ms.remainingMinutes)} left`
              : ms.remainingMinutes < 0
                ? `Overdue ${formatMins(Math.abs(ms.remainingMinutes))}`
                : `${formatMins(ms.remainingMinutes)} left`}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${ms.state === 'MET' ? 100 : pct}%` }} />
      </div>
    </div>
  );
}

export function TicketSlaClockCard({
  ticketId,
  onUpdated,
}: {
  ticketId: string;
  onUpdated?: () => void;
}) {
  const [evaluation, setEvaluation] = useState<ThreeMilestoneEvaluation | null>(null);
  const [pauses, setPauses] = useState<FsmSlaPause[]>([]);
  const [showPauseForm, setShowPauseForm] = useState(false);
  const [reasonCode, setReasonCode] = useState<SlaPauseReasonCode>('PENDING_PARTS');
  const [reasonNotes, setReasonNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/service-tickets/${ticketId}/sla-pause`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      setEvaluation(data.evaluation ?? null);
      setPauses(Array.isArray(data.pauses) ? data.pauses : []);
    }
  }, [ticketId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAction = async (action: 'PAUSE' | 'RESUME') => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/service-tickets/${ticketId}/sla-pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'PAUSE' ? { action, reasonCode, reasonNotes } : { action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'SLA clock update failed.');
        return;
      }
      setEvaluation(data.evaluation ?? null);
      setPauses(Array.isArray(data.pauses) ? data.pauses : []);
      setShowPauseForm(false);
      setReasonNotes('');
      onUpdated?.();
    } finally {
      setBusy(false);
    }
  };

  if (!evaluation) return null;

  return (
    <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-3.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-sm text-white flex items-center gap-1.5">
          <Clock className="w-4 h-4 text-cyan-400" /> Dynamic 3-Milestone SLA
        </h2>
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            evaluation.isPaused
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
              : evaluation.overallTier === 'TIER_3_BREACHED'
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : evaluation.overallTier === 'MET'
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
          }`}
        >
          {evaluation.overallTier.replace(/_/g, ' ')}
        </span>
      </div>

      <div className="text-[11px] text-slate-400 flex items-center justify-between">
        <span className="truncate">{evaluation.calendarName}</span>
        {evaluation.totalPausedMinutes > 0 && (
          <span className="text-amber-300 shrink-0 ml-2">Paused {formatMins(evaluation.totalPausedMinutes)}</span>
        )}
      </div>

      {error && (
        <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {error}
        </div>
      )}

      <div className="space-y-2.5">
        <MilestoneBar ms={evaluation.response} label="1. Response / Ack" />
        <MilestoneBar ms={evaluation.onSite} label="2. On-Site Arrival" />
        <MilestoneBar ms={evaluation.resolution} label="3. Resolution" />
      </div>

      {evaluation.isPaused && evaluation.pauseReason && (
        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px]">
          <strong>Clock Paused:</strong> {evaluation.pauseReason}
        </div>
      )}

      {showPauseForm && !evaluation.isPaused && (
        <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
          <select
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as SlaPauseReasonCode)}
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
          >
            {SLA_PAUSE_REASON_CODES.map((c) => (
              <option key={c} value={c}>
                {SLA_PAUSE_REASON_LABELS[c]}
              </option>
            ))}
          </select>
          <input
            value={reasonNotes}
            onChange={(e) => setReasonNotes(e.target.value)}
            placeholder="Optional audit notes (e.g. awaiting PO approval)…"
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPauseForm(false)}
              className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 text-[11px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAction('PAUSE')}
              className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold"
            >
              {busy ? 'Pausing…' : 'Confirm Pause'}
            </button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        {evaluation.overallTier !== 'MET' &&
          (evaluation.isPaused ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAction('RESUME')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
            >
              <Play className="w-3 h-3" /> {busy ? 'Resuming…' : 'Resume SLA Clock'}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowPauseForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white border border-amber-500/40 font-semibold transition-colors"
            >
              <Pause className="w-3 h-3" /> Pause SLA Clock
            </button>
          ))}
        {evaluation.overallTier === 'MET' && (
          <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
            <CheckCircle2 className="w-3.5 h-3.5" /> SLA Completed
          </span>
        )}
        <Link
          href="/service-tickets/sla/config"
          className="ml-auto inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline font-medium"
        >
          Calendars <ExternalLink className="w-3 h-3" />
        </Link>
      </div>

      {pauses.length > 0 && (
        <div className="pt-2 border-t border-slate-800 space-y-1 text-[10px] text-slate-400">
          <div className="font-semibold text-slate-300">Pause History ({pauses.length})</div>
          {pauses.slice(0, 3).map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{p.reasonCode}</span>
              <span className="tabular-nums shrink-0">
                {p.resumedAt ? `${p.pausedMinutes ?? 0}m` : 'Active now'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
