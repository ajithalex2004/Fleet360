'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  X,
  Search,
  UserCheck,
  Users,
  Mail,
  AlertTriangle,
  CheckCircle2,
  MapPin,
  ShieldAlert,
  Loader2,
  ExternalLink,
  Sparkles,
  Navigation,
  Briefcase,
  Wrench,
  Plus,
} from 'lucide-react';
import {
  COMMON_FSM_SKILLS,
  buildDeterministicAssignmentRationale,
  getCertificationStatus,
  scoreTechnicianForAssignment,
  type FsmTeam,
  type FsmTechnician,
  type FsmTechnicianShift,
  type InferredSkillMatch,
  type TechnicianMatchRecommendation,
} from '@/lib/service-tickets/workforce';

export interface AssignSelection {
  assignedTo: string;
  primaryTechnicianId: string | null;
  assignedTeamId: string | null;
  territoryId: string | null;
  displayLabel: string;
}

interface AssignTechnicianModalProps {
  isOpen: boolean;
  mode: 'Assigned' | 'Escalated';
  ticketLabel: string;
  ticketId?: string | null;
  ticketTitle?: string | null;
  ticketType?: string | null;
  ticketDescription?: string | null;
  priority?: string | null;
  territoryId?: string | null;
  department?: string | null;
  currentAssignee?: string | null;
  onClose: () => void;
  onConfirm: (selection: AssignSelection) => Promise<void> | void;
}

interface RankedTechEntry {
  tech: FsmTechnician;
  shifts: FsmTechnicianShift[];
  rec: TechnicianMatchRecommendation;
  rationale: string;
}

interface MatchedTerritoryInfo {
  id: string;
  name: string;
  code: string;
  distanceKm: number | null;
  withinRadius: boolean;
  source: 'EXPLICIT' | 'GPS_MATCH';
}

interface RecommendContext {
  siteName: string | null;
  siteAddress: string | null;
  siteLat: number | null;
  siteLng: number | null;
  matchedTerritory: MatchedTerritoryInfo | null;
  inferredSkills: InferredSkillMatch[];
  activeRequiredSkills: string[];
  department: string | null;
}

interface AiRecommendationState {
  method: 'GEMINI' | 'SCORING_ENGINE';
  recommendedTechnicianId: string | null;
  recommendedTechnicianName: string | null;
  score: number | null;
  rationale: string;
  dispatchTip: string | null;
  aiAvailable: boolean;
}

const AVAIL_BADGE: Record<string, string> = {
  AVAILABLE: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  ON_JOB: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  EN_ROUTE: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
  ON_BREAK: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  OFF_SHIFT: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  ON_LEAVE: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
};

const SKILL_NAME_BY_CODE = new Map<string, string>(
  COMMON_FSM_SKILLS.map((s) => [s.code.toUpperCase(), s.name]),
);

export function AssignTechnicianModal({
  isOpen,
  mode,
  ticketLabel,
  ticketId,
  ticketTitle,
  ticketType,
  ticketDescription,
  priority,
  territoryId,
  department,
  currentAssignee,
  onClose,
  onConfirm,
}: AssignTechnicianModalProps) {
  const [tab, setTab] = useState<'technicians' | 'teams' | 'email'>('technicians');
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [entries, setEntries] = useState<RankedTechEntry[]>([]);
  const [teams, setTeams] = useState<FsmTeam[]>([]);
  const [context, setContext] = useState<RecommendContext | null>(null);
  const [requiredSkills, setRequiredSkills] = useState<string[]>([]);
  const [skillsCustomized, setSkillsCustomized] = useState(false);
  const [addingSkill, setAddingSkill] = useState('');
  const [aiRec, setAiRec] = useState<AiRecommendationState | null>(null);
  const [search, setSearch] = useState('');
  const [customEmail, setCustomEmail] = useState(currentAssignee ?? '');
  const [error, setError] = useState<string | null>(null);

  const fetchRecommendations = useCallback(
    async (opts?: { useAi?: boolean; skillOverride?: string[] | null }) => {
      const payload: Record<string, unknown> = {
        ticketId: ticketId ?? undefined,
        title: ticketTitle ?? undefined,
        ticketType: ticketType ?? undefined,
        description: ticketDescription ?? undefined,
        priority: priority ?? undefined,
        territoryId: territoryId ?? undefined,
        department: department ?? undefined,
        useAi: opts?.useAi === true,
      };
      if (opts?.skillOverride) {
        payload.requiredSkills = opts.skillOverride;
      }

      const res = await fetch('/api/service-tickets/recommend-technicians', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Could not load smart recommendations.');
      return (await res.json()) as {
        context: RecommendContext;
        technicians: RankedTechEntry[];
        teams: FsmTeam[];
        aiRecommendation: AiRecommendationState;
      };
    },
    [ticketId, ticketTitle, ticketType, ticketDescription, priority, territoryId, department],
  );

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setCustomEmail(currentAssignee ?? '');
    setSearch('');
    setSkillsCustomized(false);
    setAddingSkill('');
    let cancelled = false;
    setLoading(true);

    void fetchRecommendations({ useAi: false })
      .then((data) => {
        if (cancelled) return;
        const tList = Array.isArray(data.technicians) ? data.technicians : [];
        const tmList = Array.isArray(data.teams) ? data.teams : [];
        setEntries(tList);
        setTeams(tmList);
        setContext(data.context ?? null);
        setRequiredSkills(data.context?.activeRequiredSkills ?? []);
        setAiRec(data.aiRecommendation ?? null);
        if (tList.length === 0 && tmList.length > 0) setTab('teams');
        else if (tList.length === 0 && tmList.length === 0) setTab('email');
        else setTab('technicians');
      })
      .catch(() => {
        if (!cancelled) setTab('email');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentAssignee, fetchRecommendations]);

  // Instant client-side re-ranking whenever the dispatcher adds/removes required skills or searches
  const rankedTechs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const skillNames = requiredSkills.map((c) => SKILL_NAME_BY_CODE.get(c) ?? c);

    return entries
      .filter(({ tech }) => {
        if (!q) return true;
        return (
          tech.fullName.toLowerCase().includes(q) ||
          tech.email.toLowerCase().includes(q) ||
          tech.employeeCode.toLowerCase().includes(q) ||
          tech.primaryDepartment.toLowerCase().includes(q) ||
          tech.territories.some((tr) => tr.territoryName.toLowerCase().includes(q)) ||
          tech.skills.some((s) => s.skillName.toLowerCase().includes(q) || s.skillCode.toLowerCase().includes(q))
        );
      })
      .map((entry) => {
        if (!skillsCustomized) return entry;
        const rec = scoreTechnicianForAssignment({
          tech: entry.tech,
          department: context?.department ?? department,
          territoryId: context?.matchedTerritory?.id ?? territoryId,
          requiredSkills,
          siteLat: context?.siteLat,
          siteLng: context?.siteLng,
          shifts: entry.shifts,
          todayJobCount: entry.rec.todayJobCount,
        });
        const rationale = buildDeterministicAssignmentRationale(entry.tech, rec, {
          siteName: context?.siteName,
          territoryName: context?.matchedTerritory?.name,
          requiredSkillNames: skillNames,
        });
        return { ...entry, rec, rationale };
      })
      .sort((a, b) => Number(b.rec.eligible) - Number(a.rec.eligible) || b.rec.score - a.rec.score);
  }, [entries, search, skillsCustomized, requiredSkills, context, department, territoryId]);

  const activeBestMatch = useMemo(() => {
    if (rankedTechs.length === 0) return null;
    if (aiRec?.method === 'GEMINI' && aiRec.recommendedTechnicianId && !skillsCustomized) {
      const picked = rankedTechs.find((e) => e.tech.id === aiRec.recommendedTechnicianId);
      if (picked) {
        return {
          entry: picked,
          method: 'GEMINI' as const,
          rationale: aiRec.rationale,
          dispatchTip: aiRec.dispatchTip,
        };
      }
    }
    const top = rankedTechs[0];
    return {
      entry: top,
      method: 'SCORING_ENGINE' as const,
      rationale: top.rationale,
      dispatchTip: null as string | null,
    };
  }, [rankedTechs, aiRec, skillsCustomized]);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return teams;
    return teams.filter(
      (tm) =>
        tm.name.toLowerCase().includes(q) ||
        tm.code.toLowerCase().includes(q) ||
        tm.departmentKey.toLowerCase().includes(q) ||
        (tm.territoryName ?? '').toLowerCase().includes(q),
    );
  }, [teams, search]);

  if (!isOpen) return null;

  const handleAskGemini = async () => {
    setAiLoading(true);
    setError(null);
    try {
      const data = await fetchRecommendations({
        useAi: true,
        skillOverride: skillsCustomized ? requiredSkills : null,
      });
      setEntries(Array.isArray(data.technicians) ? data.technicians : []);
      setAiRec(data.aiRecommendation ?? null);
      setSkillsCustomized(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI analysis failed.');
    } finally {
      setAiLoading(false);
    }
  };

  const toggleRemoveSkill = (code: string) => {
    setRequiredSkills((prev) => prev.filter((c) => c !== code));
    setSkillsCustomized(true);
  };

  const handleAddSkill = (code: string) => {
    if (!code) return;
    setRequiredSkills((prev) => (prev.includes(code) ? prev : [...prev, code]));
    setSkillsCustomized(true);
    setAddingSkill('');
  };

  const submitSelection = async (sel: AssignSelection) => {
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(sel);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Assignment failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const selectTechnician = (tech: FsmTechnician) => {
    const primaryTerr = tech.territories.find((x) => x.isPrimary) ?? tech.territories[0];
    return submitSelection({
      assignedTo: tech.email,
      primaryTechnicianId: tech.id,
      assignedTeamId: null,
      territoryId: context?.matchedTerritory?.id ?? primaryTerr?.territoryId ?? null,
      displayLabel: `${tech.fullName} (${tech.email})`,
    });
  };

  const handleCustomEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Please enter a valid email address.');
      return;
    }
    await submitSelection({
      assignedTo: trimmed,
      primaryTechnicianId: null,
      assignedTeamId: null,
      territoryId: context?.matchedTerritory?.id ?? null,
      displayLabel: trimmed,
    });
  };

  const availableSkillsToAdd = COMMON_FSM_SKILLS.filter((s) => !requiredSkills.includes(s.code));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[var(--text-main)] flex items-center gap-2">
              {mode === 'Escalated' ? (
                <ShieldAlert className="w-4 h-4 text-rose-500" />
              ) : (
                <UserCheck className="w-4 h-4 text-violet-500" />
              )}
              {mode === 'Escalated' ? 'Escalate' : 'Smart Assign'} · {ticketLabel}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Ranked by skills &amp; certs, live GPS proximity, zone match, shift availability, and today&apos;s workload.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-5 pt-3 flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3 flex-wrap">
          <button
            type="button"
            onClick={() => setTab('technicians')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'technicians'
                ? 'bg-violet-600 text-white'
                : 'bg-[var(--bg-main)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)]'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" /> Technicians ({entries.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('teams')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'teams'
                ? 'bg-violet-600 text-white'
                : 'bg-[var(--bg-main)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Teams / Squads ({teams.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('email')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === 'email'
                ? 'bg-violet-600 text-white'
                : 'bg-[var(--bg-main)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)]'
            }`}
          >
            <Mail className="w-3.5 h-3.5" /> Direct Email
          </button>
          <Link
            href="/service-tickets/technicians"
            className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-violet-300 hover:underline"
          >
            Manage roster <ExternalLink className="w-3 h-3" />
          </Link>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-3">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
            </div>
          )}

          {/* Smart Context Strip (Site + Auto-Matched Zone + Detected/Editable Skills) */}
          {!loading && tab !== 'email' && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 py-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                  {context?.siteName && (
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--text-main)]">
                      <MapPin className="w-3.5 h-3.5 text-blue-500" />
                      {context.siteName}
                    </span>
                  )}
                  {context?.matchedTerritory && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25 font-semibold">
                      <Navigation className="w-3 h-3" />
                      Zone: {context.matchedTerritory.name}
                      {context.matchedTerritory.source === 'GPS_MATCH' && context.matchedTerritory.distanceKm !== null
                        ? context.matchedTerritory.withinRadius
                          ? ' (inside zone boundary)'
                          : ` (nearest · ${context.matchedTerritory.distanceKm} km)`
                        : ''}
                    </span>
                  )}
                  {!context?.siteName && !context?.matchedTerritory && (
                    <span className="text-[var(--text-faint)]">
                      Tip: Pin site coordinates &amp; zones on Google Maps for automatic distance and zone matching.
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mr-1">
                  <Wrench className="w-3 h-3" /> Required Skills:
                </span>
                {requiredSkills.length === 0 ? (
                  <span className="text-[11px] text-[var(--text-faint)]">Auto-none (general trade)</span>
                ) : (
                  requiredSkills.map((code) => (
                    <span
                      key={code}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/30 text-[11px] font-semibold"
                    >
                      {SKILL_NAME_BY_CODE.get(code) ?? code}
                      <button
                        type="button"
                        onClick={() => toggleRemoveSkill(code)}
                        aria-label={`Remove ${code}`}
                        className="hover:text-rose-500"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))
                )}
                {availableSkillsToAdd.length > 0 && (
                  <div className="inline-flex items-center">
                    <select
                      value={addingSkill}
                      onChange={(e) => handleAddSkill(e.target.value)}
                      aria-label="Add required skill filter"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] focus:outline-none focus:ring-1 focus:ring-violet-500"
                    >
                      <option value="">+ Add skill…</option>
                      {availableSkillsToAdd.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Smart Best-Fit / Gemini AI Recommendation Banner */}
          {!loading && tab === 'technicians' && activeBestMatch && (
            <div className="rounded-xl border border-violet-500/35 bg-gradient-to-r from-violet-500/10 via-blue-500/5 to-emerald-500/10 p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-violet-600 text-white">
                      <Sparkles className="w-3 h-3" />
                      {activeBestMatch.method === 'GEMINI' ? 'Gemini AI Best Match' : 'Smart Best-Fit Pick'}
                    </span>
                    <span className="text-sm font-bold text-[var(--text-main)]">
                      {activeBestMatch.entry.tech.fullName}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                      {activeBestMatch.entry.rec.score}% Match
                    </span>
                    {activeBestMatch.entry.rec.distanceKm !== null && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <Navigation className="w-3 h-3 text-blue-500" />
                        {activeBestMatch.entry.rec.distanceKm} km
                      </span>
                    )}
                    {typeof activeBestMatch.entry.rec.todayJobCount === 'number' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <Briefcase className="w-3 h-3 text-amber-500" />
                        {activeBestMatch.entry.rec.todayJobCount}/{activeBestMatch.entry.rec.maxDailyJobs} jobs today
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-main)] leading-relaxed">
                    {activeBestMatch.rationale}
                  </p>
                  {activeBestMatch.dispatchTip && (
                    <p className="text-[11px] text-violet-700 dark:text-violet-300 font-medium">
                      Dispatch tip: {activeBestMatch.dispatchTip}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {aiRec?.aiAvailable && (
                    <button
                      type="button"
                      disabled={aiLoading || submitting}
                      onClick={() => void handleAskGemini()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-violet-500/40 bg-[var(--bg-surface)] hover:bg-violet-500/10 text-violet-700 dark:text-violet-300 text-xs font-semibold disabled:opacity-50"
                    >
                      {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      {aiLoading ? 'Analyzing…' : activeBestMatch.method === 'GEMINI' ? 'Re-analyze AI' : 'Ask Gemini AI'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void selectTechnician(activeBestMatch.entry.tech)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Assign Best Match
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab !== 'email' && (
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tab === 'technicians' ? 'Search by name, code, skill, zone, or department…' : 'Search teams or zones…'}
                className="w-full bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-lg pl-9 pr-3 py-2 text-xs text-[var(--text-main)] focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" /> Analyzing technicians, skills, GPS proximity &amp; daily workload…
            </div>
          ) : tab === 'technicians' ? (
            rankedTechs.length === 0 ? (
              <div className="py-10 text-center space-y-2 text-xs text-[var(--text-muted)]">
                <p>No active technicians match your search yet.</p>
                <div className="flex items-center justify-center gap-3">
                  <Link
                    href="/service-tickets/technicians"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 text-white font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Technicians
                  </Link>
                  <button
                    type="button"
                    onClick={() => setTab('email')}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold"
                  >
                    Assign by email instead
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {rankedTechs.map(({ tech, rec }) => {
                  const primaryTerr = tech.territories.find((x) => x.isPrimary) ?? tech.territories[0];
                  const isRecommended = activeBestMatch?.entry.tech.id === tech.id;
                  const loadTone =
                    typeof rec.todayJobCount === 'number' && typeof rec.maxDailyJobs === 'number'
                      ? rec.todayJobCount >= rec.maxDailyJobs
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                        : rec.todayJobCount / rec.maxDailyJobs >= 0.75
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                          : 'bg-slate-500/10 text-[var(--text-muted)] border-[var(--border-subtle)]'
                      : '';
                  return (
                    <div
                      key={tech.id}
                      className={`rounded-xl border bg-[var(--bg-main)] p-3 flex items-start justify-between gap-3 transition-colors ${
                        isRecommended
                          ? 'border-violet-500/50 ring-1 ring-violet-500/20'
                          : 'border-[var(--border-subtle)] hover:border-violet-500/40'
                      }`}
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-[var(--text-main)]">{tech.fullName}</span>
                          <span className="text-[10px] font-mono text-[var(--text-faint)]">{tech.employeeCode}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${AVAIL_BADGE[tech.availabilityStatus] ?? ''}`}>
                            {tech.availabilityStatus.replace('_', ' ')}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/30">
                            Match {rec.score}%
                          </span>
                          {rec.distanceKm !== null && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25">
                              <Navigation className="w-2.5 h-2.5" /> {rec.distanceKm} km
                            </span>
                          )}
                          {typeof rec.todayJobCount === 'number' && typeof rec.maxDailyJobs === 'number' && (
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${loadTone}`}>
                              <Briefcase className="w-2.5 h-2.5" /> {rec.todayJobCount}/{rec.maxDailyJobs} today
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] flex items-center gap-3 flex-wrap">
                          <span>{tech.email}</span>
                          <span>· {tech.primaryDepartment}</span>
                          {primaryTerr && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3 h-3" /> {primaryTerr.territoryName}
                            </span>
                          )}
                        </div>
                        {tech.skills.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {tech.skills.slice(0, 6).map((s) => {
                              const cert = getCertificationStatus(s);
                              const matchesReq = requiredSkills.includes(s.skillCode.toUpperCase());
                              const tone =
                                s.isCertification && cert.status === 'EXPIRED'
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                  : s.isCertification && cert.status === 'EXPIRING_SOON'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                    : matchesReq
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 font-semibold'
                                      : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border-subtle)]';
                              return (
                                <span key={s.id} className={`px-2 py-0.5 rounded text-[10px] border ${tone}`}>
                                  {s.skillName} (L{s.proficiencyLevel})
                                  {s.isCertification && cert.status === 'EXPIRED' ? ' · Expired' : ''}
                                </span>
                              );
                            })}
                          </div>
                        )}
                        {rec.warnings.length > 0 && (
                          <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{rec.warnings.join(' · ')}</span>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void selectTechnician(tech)}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Select
                      </button>
                    </div>
                  );
                })}
              </div>
            )
          ) : tab === 'teams' ? (
            filteredTeams.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)] space-y-2">
                <p>No active teams/squads configured yet.</p>
                <Link
                  href="/service-tickets/technicians"
                  className="inline-flex px-3 py-1.5 rounded-lg bg-violet-600 text-white font-semibold"
                >
                  + Create Team
                </Link>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredTeams.map((tm) => (
                  <div
                    key={tm.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 flex items-start justify-between gap-3 hover:border-violet-500/40"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[var(--text-main)]">{tm.name}</span>
                        <span className="text-[10px] font-mono text-[var(--text-faint)]">{tm.code}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30 font-semibold">
                          {tm.members.length} member(s)
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-muted)]">
                        Dept: {tm.departmentKey}
                        {tm.territoryName ? ` · Zone: ${tm.territoryName}` : ''}
                        {tm.leadTechnicianName ? ` · Lead: ${tm.leadTechnicianName}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() =>
                        void submitSelection({
                          assignedTo: tm.leadTechnicianEmail || tm.members[0]?.email || `${tm.code.toLowerCase()}@team.local`,
                          primaryTechnicianId: tm.leadTechnicianId ?? tm.members[0]?.technicianId ?? null,
                          assignedTeamId: tm.id,
                          territoryId: tm.territoryId ?? context?.matchedTerritory?.id ?? null,
                          displayLabel: `Team ${tm.name}${tm.leadTechnicianName ? ` (Lead: ${tm.leadTechnicianName})` : ''}`,
                        })
                      }
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      <Users className="w-3.5 h-3.5" /> Assign Team
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : (
            <form onSubmit={(e) => void handleCustomEmailSubmit(e)} className="space-y-3 pt-1">
              <div className="space-y-1">
                <label className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  Assignee Email Address
                </label>
                <input
                  type="email"
                  required
                  value={customEmail}
                  onChange={(e) => setCustomEmail(e.target.value)}
                  placeholder="technician@company.ae"
                  className="w-full bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                <p className="text-[11px] text-[var(--text-faint)]">
                  Use this for ad-hoc escalations or contacts not yet in the Technician Roster.
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {submitting ? 'Saving…' : mode === 'Escalated' ? 'Escalate Request' : 'Assign Request'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
