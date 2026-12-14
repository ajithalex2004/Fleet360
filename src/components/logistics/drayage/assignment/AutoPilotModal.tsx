'use client';

import type React from 'react';
import {
  Layers,
  MapPin,
  Trash2,
  Truck,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import type { AutoPilotDispatchItem } from './types';

export interface AutoPilotModalProps {
  showAutoPilotModal: boolean;
  setShowAutoPilotModal: React.Dispatch<React.SetStateAction<boolean>>;
  autoPilotPlan: AutoPilotDispatchItem[];
  handleRemoveFromAutoPilot: (dispatchId: string) => void;
  handleApproveBatchDispatch: () => Promise<void>;
  submittingBatch: boolean;
}

export function AutoPilotModal({
  showAutoPilotModal,
  setShowAutoPilotModal,
  autoPilotPlan,
  handleRemoveFromAutoPilot,
  handleApproveBatchDispatch,
  submittingBatch,
}: AutoPilotModalProps) {
  if (!showAutoPilotModal) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-blue-500/40 shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[var(--border-subtle)] bg-blue-950/20 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/20 text-blue-400">
              <Zap className="w-5 h-5 fill-current" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[var(--text-main)] flex items-center gap-2">
                Auto-Pilot Batch Dispatch Plan
              </h3>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Review and confirm global optimal assignments before committing to active fleet operations
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowAutoPilotModal(false)}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] p-1 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Plan Metrics Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 bg-[var(--bg-main)] border-b border-[var(--border-subtle)] text-xs">
          <div>
            <span className="text-[var(--text-muted)] block text-[10px]">Total Dispatches</span>
            <span className="font-bold text-lg text-blue-400">{autoPilotPlan.length} Prime Movers</span>
          </div>
          <div>
            <span className="text-[var(--text-muted)] block text-[10px]">Jobs Included</span>
            <span className="font-bold text-lg text-indigo-400">
              {autoPilotPlan.reduce((acc, p) => acc + p.jobIds.length, 0)} Jobs
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)] block text-[10px]">Total Corridor Revenue</span>
            <span className="font-bold text-lg text-emerald-400">
              AED {autoPilotPlan.reduce((acc, p) => acc + p.revenueAed, 0).toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)] block text-[10px]">Total Driver Allowances</span>
            <span className="font-bold text-lg text-[var(--text-main)]">
              AED {autoPilotPlan.reduce((acc, p) => acc + p.allowanceAed, 0).toLocaleString()}
            </span>
          </div>
        </div>

        {/* Dispatches Table */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {autoPilotPlan.length === 0 ? (
            <div className="py-12 text-center text-[var(--text-muted)]">No assignments in plan</div>
          ) : (
            autoPilotPlan.map((item, idx) => (
              <div
                key={item.id}
                className="p-3.5 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-2.5 text-xs hover:border-blue-500/40 transition-colors"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-blue-400">#{idx + 1}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        item.type === 'BOGIE'
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                          : item.type === 'DAISY_CHAIN'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                            : item.type === 'PORT_RELOAD' || item.type === 'STREET_TURN'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                      }`}
                    >
                      {item.type === 'BOGIE'
                        ? 'Dual-20FT Bogie'
                        : item.type === 'DAISY_CHAIN'
                          ? item.heldLeg3JobCode
                            ? `2-Leg + Hold ${item.heldLeg3JobCode}`
                            : '3-Leg Daisy-Chain'
                          : item.type === 'PORT_RELOAD'
                            ? 'Port Terminal Reload'
                            : item.type === 'STREET_TURN'
                              ? 'Street Turn Pair'
                              : 'Single Run'}
                    </span>
                    <span className="font-mono font-semibold text-[var(--text-main)]">
                      {item.containers.join(' + ')}
                    </span>
                    {item.demurrageRescue && (
                      <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300">
                        🚨 Demurrage Rescue
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="font-mono text-emerald-400 font-bold">{item.tokenNumber}</span>
                    <button
                      onClick={() => handleRemoveFromAutoPilot(item.id)}
                      className="text-rose-400 hover:text-rose-300 p-1"
                      title="Remove from batch"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                  <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span>{item.routeDescription}</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t border-[var(--border-subtle)] text-[11px]">
                  <div className="flex flex-col gap-0.5 text-[var(--text-main)] font-medium">
                    <div className="flex items-center gap-1.5">
                      <Truck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <span>Tractor: {item.selectedVehiclePlate}</span>
                    </div>
                    {typeof item.matchScorePct === 'number' && (
                      <div className="text-[10px] text-blue-400 font-semibold pl-5 flex items-center gap-1">
                        <span>🎯 {item.matchScorePct}% Match</span>
                        <span className="text-[var(--text-muted)]">• 📍 {item.proximityKm}km</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[var(--text-main)] font-medium">
                    <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Driver: {item.selectedDriverName}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[var(--text-main)] font-medium">
                    <Layers className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                    <span>Chassis: {item.selectedTrailerPlate}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-[var(--border-subtle)] bg-[var(--bg-main)] flex items-center justify-between">
          <span className="text-xs text-[var(--text-muted)]">
            Ready to commit {autoPilotPlan.length} dispatch units
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAutoPilotModal(false)}
              className="px-4 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApproveBatchDispatch}
              disabled={submittingBatch || autoPilotPlan.length === 0}
              className="px-5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold transition-all shadow-md shadow-indigo-500/20 disabled:opacity-50 flex items-center gap-1.5"
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>{submittingBatch ? 'Dispatching Fleet...' : 'Approve & Dispatch All'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
