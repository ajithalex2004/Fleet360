'use client';

import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Layers, Sparkles } from 'lucide-react';
import {
  EDITION_C_EXPANSION_PACKS,
  isExpansionPackEnabled,
  toggleExpansionPackModules,
  type EditionCExpansionPackId,
} from '@/lib/editions';
import { MODULE_BY_KEY, type ModuleKey } from '@/lib/modules';
import {
  ONBOARDING_EDITION_BY_ID,
  ONBOARDING_EDITION_TEMPLATES,
  type OnboardingEditionId,
} from '@/lib/onboarding/templates';

interface EditionSelectionStepProps {
  editionId: OnboardingEditionId;
  selectedModules: string[];
  onSelectEdition: (id: OnboardingEditionId) => void;
  onChangeModules: (next: string[]) => void;
}

const ACCENT_RING: Record<'blue' | 'violet' | 'emerald' | 'amber', { active: string; badge: string }> = {
  blue: {
    active: 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/40',
    badge: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
  },
  violet: {
    active: 'border-violet-500 bg-violet-500/10 ring-1 ring-violet-500/40',
    badge: 'bg-violet-500/20 text-violet-300 border-violet-500/30',
  },
  emerald: {
    active: 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/40',
    badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  },
  amber: {
    active: 'border-amber-500 bg-amber-500/10 ring-1 ring-amber-500/40',
    badge: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
  },
};

const CUSTOMIZABLE_MODULE_KEYS: readonly ModuleKey[] = [
  'drayage',
  'logistics',
  'service-tickets',
  'fleet',
  'driver-mgmt',
  'maintenance',
  'vendors',
  'rental',
  'leasing',
  'compliance',
  'bus-ops',
  'school-bus',
  'incidents',
  'ambulance-mgmt',
  'finance',
  'reports',
];

export default function EditionSelectionStep({
  editionId,
  selectedModules,
  onSelectEdition,
  onChangeModules,
}: EditionSelectionStepProps) {
  const [showCustomModules, setShowCustomModules] = useState(false);
  const selectedSet = new Set(selectedModules);
  const activeTemplate = ONBOARDING_EDITION_BY_ID[editionId];

  const handleTogglePack = (packId: EditionCExpansionPackId) => {
    const currentlyOn = isExpansionPackEnabled(packId, selectedSet);
    onChangeModules(toggleExpansionPackModules(selectedModules, packId, !currentlyOn));
  };

  const handleToggleSingleModule = (key: ModuleKey) => {
    const next = new Set(selectedModules);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChangeModules([...next]);
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-blue-400" />
          <h2 className="text-2xl font-bold text-white">Choose Your Edition Template</h2>
        </div>
        <p className="text-slate-400 mt-1 text-sm">
          Pick a ready-to-launch vertical edition (A, B, C, or All-in-One). Modules, starter departments, and sample sites pre-configure automatically.
        </p>
      </div>

      {/* 4 Edition Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {ONBOARDING_EDITION_TEMPLATES.map((tpl) => {
          const active = editionId === tpl.id;
          const style = ACCENT_RING[tpl.accent];
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() => onSelectEdition(tpl.id)}
              className={`relative text-left p-5 rounded-2xl border transition-all flex flex-col justify-between gap-3 ${
                active
                  ? style.active
                  : 'border-white/10 bg-slate-800/70 hover:border-white/25'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${style.badge}`}>
                    {tpl.badge}
                  </span>
                  <span
                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition ${
                      active ? 'bg-blue-600 border-blue-500 text-white' : 'border-slate-600'
                    }`}
                  >
                    {active && <Check className="w-3 h-3" />}
                  </span>
                </div>
                <div className="text-base font-bold text-white">{tpl.name}</div>
                <p className="text-xs text-slate-300 leading-relaxed">{tpl.tagline}</p>
              </div>

              <div className="pt-2 border-t border-white/10 space-y-1">
                <div className="text-[11px] text-slate-400">
                  <strong className="text-slate-200">Ideal for:</strong> {tpl.idealFor}
                </div>
                <div className="text-[11px] text-slate-400 flex flex-wrap gap-2">
                  <span>• {tpl.defaultModules.length} core modules</span>
                  <span>• {tpl.starterDepartments.length} starter depts</span>
                  <span>• {tpl.starterSites.length} sample sites</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Edition C Self-Contained Expansion Packs Selector */}
      {(editionId === 'edition-c-mobility' || editionId === 'enterprise-all') && (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" />
                Edition C Self-Contained Expansion Packs
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Toggle individual mobility packs on or off — each pack activates only its own modules, portals, and ledger codes.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {EDITION_C_EXPANSION_PACKS.map((pack) => {
              const enabled = isExpansionPackEnabled(pack.id, selectedSet);
              return (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => handleTogglePack(pack.id)}
                  className={`p-3 rounded-xl border text-left transition ${
                    enabled
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-white'
                      : 'border-white/10 bg-slate-900/70 text-slate-400 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{pack.shortName}</span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${enabled ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
                      {enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{pack.tagline}</p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Fine-grained module customization drawer */}
      <div className="rounded-xl border border-white/10 bg-slate-800/50 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowCustomModules((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white transition"
        >
          <span>
            Customize Individual Modules ({selectedModules.length} selected for {activeTemplate.shortName})
          </span>
          {showCustomModules ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>

        {showCustomModules && (
          <div className="p-4 pt-0 grid grid-cols-2 sm:grid-cols-3 gap-2 border-t border-white/10">
            {CUSTOMIZABLE_MODULE_KEYS.map((key) => {
              const def = MODULE_BY_KEY[key];
              if (!def) return null;
              const on = selectedSet.has(key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleToggleSingleModule(key)}
                  className={`mt-2 px-3 py-2 rounded-lg border text-left text-xs transition flex items-center justify-between gap-2 ${
                    on
                      ? 'border-blue-500/60 bg-blue-500/15 text-white'
                      : 'border-white/10 bg-slate-900/60 text-slate-400 hover:border-white/20'
                  }`}
                >
                  <span className="truncate font-medium">{def.shortName ?? def.name}</span>
                  <span className={`w-4 h-4 rounded flex items-center justify-center shrink-0 ${on ? 'bg-blue-600 text-white' : 'bg-slate-800'}`}>
                    {on && <Check className="w-2.5 h-2.5" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
