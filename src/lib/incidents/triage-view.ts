/**
 * Shapes an incident_triage_assessments row (written by the incident-triage
 * agent, src/lib/agents/incident-triage/agent.ts) for the incident UI.
 */
import { RESPONSE_TIME_TARGETS, type DispatchPriority } from '@/lib/agents/incident-triage/classifier';

export interface TriageDbRow {
  ai_severity: string;
  reported_severity: string;
  severity_changed: boolean;
  dispatch_priority: string | null;
  nearest_unit_code: string | null;
  nearest_unit_eta_min: number | null;
  ai_recommendation: string | null;
  risk_factors: unknown;
  actions_suggested: unknown;
  assessed_at: Date | null;
  updated_at: Date | null;
}

export interface TriageView {
  ai_severity: string;
  reported_severity: string;
  severity_changed: boolean;
  /** The agent asks the AI model only for HIGH / CRITICAL; lower tiers use its rules. */
  method: 'AI_ADVISORY' | 'RULES';
  dispatch_priority: string | null;
  response_target_min: number | null;
  nearest_unit_code: string | null;
  nearest_unit_eta_min: number | null;
  recommendation: string | null;
  risk_factors: string[];
  actions_suggested: string[];
  assessed_at: string | null;
}

function stringList(value: unknown): string[] {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return []; }
  }
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

export function toTriageView(row: TriageDbRow): TriageView {
  const priority = row.dispatch_priority;
  const target = priority && priority in RESPONSE_TIME_TARGETS
    ? RESPONSE_TIME_TARGETS[priority as DispatchPriority]
    : null;
  const eta = row.nearest_unit_eta_min == null ? null : Number(row.nearest_unit_eta_min);
  return {
    ai_severity: row.ai_severity,
    reported_severity: row.reported_severity,
    severity_changed: !!row.severity_changed,
    method: row.ai_severity === 'CRITICAL' || row.ai_severity === 'HIGH' ? 'AI_ADVISORY' : 'RULES',
    dispatch_priority: priority,
    response_target_min: target,
    nearest_unit_code: row.nearest_unit_code,
    nearest_unit_eta_min: Number.isFinite(eta) ? eta : null,
    recommendation: row.ai_recommendation?.trim() || null,
    risk_factors: stringList(row.risk_factors),
    actions_suggested: stringList(row.actions_suggested),
    assessed_at: (row.updated_at ?? row.assessed_at)?.toISOString?.() ?? null,
  };
}

/** Reads one string field from a JSONB payload that may arrive as text. */
export function jsonStringField(payload: unknown, key: string): string | null {
  let p = payload;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { return null; }
  }
  const v = p && typeof p === 'object' ? (p as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' ? v : null;
}
