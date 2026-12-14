'use client';

import type React from 'react';
import { Clock, Key } from 'lucide-react';
import type { DrayageJob } from './types';

export interface PcsTokenModalProps {
  editingTokenJob: DrayageJob | null;
  formatTwoHourWindowLabel: (startHour: number) => string;
  editTokenSlotStartHour: number;
  newTokenValue: string;
  setNewTokenValue: React.Dispatch<React.SetStateAction<string>>;
  setEditTokenSlotStartHour: React.Dispatch<React.SetStateAction<number>>;
  formatShortHourAmPm: (hour24: number) => string;
  setEditingTokenJob: React.Dispatch<React.SetStateAction<DrayageJob | null>>;
  handleUpdateToken: () => Promise<void>;
}

export function PcsTokenModal({
  editingTokenJob,
  formatTwoHourWindowLabel,
  editTokenSlotStartHour,
  newTokenValue,
  setNewTokenValue,
  setEditTokenSlotStartHour,
  formatShortHourAmPm,
  setEditingTokenJob,
  handleUpdateToken,
}: PcsTokenModalProps) {
  if (!editingTokenJob) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold text-[var(--text-main)] flex items-center gap-2">
            <Key className="w-4 h-4 text-emerald-400" />
            Update Gate Token & 2-Hr Slot for {editingTokenJob.jobCode}
          </h4>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[10px] font-bold text-blue-300">
            <Clock className="w-2.5 h-2.5 text-blue-400" />
            <span>{formatTwoHourWindowLabel(editTokenSlotStartHour)}</span>
          </span>
        </div>

        <div className="space-y-3 text-xs">
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
              Gate / Port Token Number
            </label>
            <input
              type="text"
              value={newTokenValue}
              onChange={(e) => setNewTokenValue(e.target.value.toUpperCase())}
              placeholder="e.g. DPW-TKN-9021"
              className="w-full text-xs font-mono font-bold p-2.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] outline-none focus:border-blue-500 uppercase"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
                Slot Start Time
              </label>
              <select
                value={editTokenSlotStartHour}
                onChange={(e) => setEditTokenSlotStartHour(Number(e.target.value))}
                className="w-full p-2.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold outline-none focus:border-blue-500 text-xs cursor-pointer"
              >
                {Array.from({ length: 24 }, (_, hr) => (
                  <option key={hr} value={hr}>
                    {formatShortHourAmPm(hr)} ({formatTwoHourWindowLabel(hr)})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[var(--text-muted)] block">
                End Time (Auto +2 Hrs)
              </label>
              <div className="w-full p-2.5 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-300 font-bold text-xs flex items-center justify-between select-none">
                <span>{formatShortHourAmPm((editTokenSlotStartHour + 2) % 24)}</span>
                <span className="text-[10px] font-mono text-blue-400">+2 Hrs Gap</span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => setEditingTokenJob(null)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-muted)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleUpdateToken}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors"
          >
            Save Token & Slot
          </button>
        </div>
      </div>
    </div>
  );
}
