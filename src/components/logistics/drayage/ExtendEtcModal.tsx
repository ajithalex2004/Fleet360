'use client';

import { ContainerNo } from '@/components/logistics/drayage/ContainerNo';

import React, { useMemo, useState } from 'react';
import { Clock, X } from 'lucide-react';

/** Dubai is UTC+4 all year (no daylight saving). */
const DUBAI_OFFSET_MS = 4 * 3_600_000;

export function formatEtcDubai(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Dubai',
  });
}

/** "in 2h 15m" / "expired 40m ago" for an ETC, from now. */
export function describeEtcCountdown(iso: string | null | undefined, nowMs: number = Date.now()) {
  if (!iso) return { minutesLeft: null as number | null, text: '' };
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return { minutesLeft: null as number | null, text: '' };
  const minutesLeft = Math.ceil((ms - nowMs) / 60000);
  const abs = Math.abs(minutesLeft);
  const span = abs >= 60 ? `${Math.floor(abs / 60)}h ${abs % 60}m` : `${abs}m`;
  return { minutesLeft, text: minutesLeft > 0 ? `in ${span}` : `expired ${span} ago` };
}

/** Value for <input type="datetime-local"> in Dubai time. */
function toDubaiLocalInput(ms: number): string {
  return new Date(ms + DUBAI_OFFSET_MS).toISOString().slice(0, 16);
}

/** <input type="datetime-local"> value (Dubai time) → ISO. */
function fromDubaiLocalInput(value: string): string | null {
  if (!value) return null;
  const ms = new Date(`${value}:00Z`).getTime() - DUBAI_OFFSET_MS;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export interface ExtendEtcModalProps {
  job: {
    id: string;
    jobCode: string;
    containerNumber: string;
    status: string;
    warehouseName?: string | null;
    etcTime?: string | null;
  };
  actor?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}

const QUICK_MINUTES = [30, 60, 120, 240];

/**
 * Dispatcher: see the offloading ETC of a job at the customer and extend it (+30m … +4h), or set an exact
 * new time. An ETC that already passed is extended from now.
 */
export function ExtendEtcModal({ job, actor, onClose, onSaved, onError }: ExtendEtcModalProps) {
  const nowMs = Date.now();
  const currentMs = job.etcTime ? new Date(job.etcTime).getTime() : NaN;
  const baseMs = Number.isFinite(currentMs) && currentMs > nowMs ? currentMs : nowMs;
  const [mode, setMode] = useState<'add' | 'exact'>('add');
  const [minutes, setMinutes] = useState<number>(60);
  const [exactValue, setExactValue] = useState<string>(toDubaiLocalInput(baseMs + 60 * 60000));
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const countdown = describeEtcCountdown(job.etcTime, nowMs);

  const previewIso = useMemo(() => {
    if (mode === 'exact') return fromDubaiLocalInput(exactValue);
    return Number.isFinite(minutes) && minutes > 0 ? new Date(baseMs + minutes * 60000).toISOString() : null;
  }, [mode, exactValue, minutes, baseMs]);

  const handleSave = async () => {
    if (!previewIso) {
      onError('Choose how long to extend the ETC, or a valid new time');
      return;
    }
    try {
      setSubmitting(true);
      const res = await fetch('/api/logistics/drayage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'extend_etc',
          jobId: job.id,
          ...(mode === 'exact' ? { newEtcTime: previewIso } : { minutesToAdd: minutes }),
          reason: reason.trim() || undefined,
          actor,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not change the ETC');
      onSaved(
        `${job.jobCode}: ETC now ${formatEtcDubai(data.etcTime)}` +
          (data.revertedTo ? ` (back to ${String(data.revertedTo).replace(/_/g, ' ')} at the ramp)` : '') +
          (data.releasedShunt ? `; shunt truck ${data.releasedShunt.plate} released` : '') +
          (data.restoredTruck
            ? `; truck ${data.restoredTruck.vehiclePlate || data.restoredTruck.vehicleId} put back on the job`
            : ''),
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not change the ETC');
    } finally {
      setSubmitting(false);
    }
  };

  const expired = countdown.minutesLeft !== null && countdown.minutesLeft <= 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Extend ETC"
    >
      <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-400" />
              Offloading ETC: {job.jobCode}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              <span className="font-mono"><ContainerNo value={job.containerNumber} /></span>
              {job.warehouseName ? ` at ${job.warehouseName}` : ''} · {job.status.replace(/_/g, ' ')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1 rounded-lg hover:bg-[var(--bg-main)] text-[var(--text-muted)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className={`p-3 rounded-lg border text-xs ${
            expired ? 'border-rose-500/40 bg-rose-500/10 text-rose-200' : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
          }`}
          data-testid="etc-current"
        >
          <div className="font-bold">Current ETC: {formatEtcDubai(job.etcTime)} (Dubai)</div>
          {countdown.text && <div className="mt-0.5">{countdown.text}</div>}
          {expired && <div className="mt-0.5">An expired ETC is extended from now.</div>}
        </div>

        <div className="flex gap-2 text-[11px] font-bold">
          <button
            type="button"
            onClick={() => setMode('add')}
            className={`flex-1 py-1.5 rounded-lg border ${
              mode === 'add' ? 'bg-amber-500/20 border-amber-500/50 text-amber-200' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
            }`}
          >
            Extend by
          </button>
          <button
            type="button"
            onClick={() => setMode('exact')}
            className={`flex-1 py-1.5 rounded-lg border ${
              mode === 'exact' ? 'bg-amber-500/20 border-amber-500/50 text-amber-200' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
            }`}
          >
            Set new time
          </button>
        </div>

        {mode === 'add' ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMinutes(m)}
                  data-testid={`etc-quick-${m}`}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${
                    minutes === m
                      ? 'bg-amber-500/25 border-amber-500/60 text-amber-200'
                      : 'border-[var(--border-subtle)] text-[var(--text-main)] hover:border-amber-500/40'
                  }`}
                >
                  +{m >= 60 ? `${m / 60}h` : `${m}m`}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              Or minutes:
              <input
                type="number"
                min={1}
                max={1440}
                value={minutes}
                onChange={(e) => setMinutes(Math.max(1, Math.min(1440, Math.round(Number(e.target.value) || 0))))}
                className="w-24 px-2 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-main)]"
              />
            </label>
          </div>
        ) : (
          <label className="block text-[11px] text-[var(--text-muted)] space-y-1">
            <span>New ETC (Dubai time)</span>
            <input
              type="datetime-local"
              value={exactValue}
              min={toDubaiLocalInput(nowMs)}
              onChange={(e) => setExactValue(e.target.value)}
              data-testid="etc-exact-input"
              className="w-full px-2 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-main)]"
            />
          </label>
        )}

        <label className="block text-[11px] text-[var(--text-muted)] space-y-1">
          <span>Reason (optional)</span>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. customer short of labour"
            className="w-full px-2 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-main)]"
          />
        </label>

        <div className="text-[11px] text-[var(--text-main)]">
          New ETC: <b>{previewIso ? formatEtcDubai(previewIso) : '—'}</b>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={submitting || !previewIso}
            data-testid="etc-save"
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {submitting ? 'Saving…' : 'Save ETC'}
          </button>
        </div>
      </div>
    </div>
  );
}
