/**
 * tests/unit/incident-triage-view.test.ts
 *
 * AI triage in the incident UI:
 *  - toTriageView shapes an incident_triage_assessments row: method from the
 *    agent's tiering (AI only for HIGH / CRITICAL), response target from the
 *    classifier's table, JSONB lists that may arrive as text, latest timestamp
 *  - GET /api/incidents/:id returns the assessment and a pending escalation
 *    (scoped to the tenant), or nulls when there are none
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toTriageView, jsonStringField, type TriageDbRow } from '@/lib/incidents/triage-view';

vi.mock('next/server', async () => await import('next/server.js'));

const row = (over: Partial<TriageDbRow> = {}): TriageDbRow => ({
  ai_severity: 'HIGH', reported_severity: 'MEDIUM', severity_changed: true,
  dispatch_priority: 'P2', nearest_unit_code: 'AMB-07', nearest_unit_eta_min: 12,
  ai_recommendation: '  Dispatch AMB-07.  ', risk_factors: ['Injuries confirmed — severity escalated'],
  actions_suggested: '["Notify police","Secure the scene"]',
  assessed_at: new Date('2026-12-01T08:00:00Z'), updated_at: new Date('2026-12-02T09:30:00Z'),
  ...over,
});

describe('toTriageView', () => {
  it('shapes a HIGH assessment as an AI advisory with the P2 target', () => {
    expect(toTriageView(row())).toEqual({
      ai_severity: 'HIGH', reported_severity: 'MEDIUM', severity_changed: true,
      method: 'AI_ADVISORY', dispatch_priority: 'P2', response_target_min: 15,
      nearest_unit_code: 'AMB-07', nearest_unit_eta_min: 12,
      recommendation: 'Dispatch AMB-07.',
      risk_factors: ['Injuries confirmed — severity escalated'],
      actions_suggested: ['Notify police', 'Secure the scene'],
      assessed_at: '2026-12-02T09:30:00.000Z',
    });
  });

  it('marks MEDIUM / LOW as rules-based and tolerates odd stored values', () => {
    const v = toTriageView(row({
      ai_severity: 'LOW', dispatch_priority: 'BOGUS', nearest_unit_eta_min: null,
      ai_recommendation: '   ', risk_factors: 'not json', actions_suggested: [1, '', 'Log it'],
      updated_at: null,
    }));
    expect(v.method).toBe('RULES');
    expect(v.response_target_min).toBeNull();
    expect(v.nearest_unit_eta_min).toBeNull();
    expect(v.recommendation).toBeNull();
    expect(v.risk_factors).toEqual([]);
    expect(v.actions_suggested).toEqual(['Log it']);
    expect(v.assessed_at).toBe('2026-12-01T08:00:00.000Z');
  });

  it('reads a string field from a JSONB payload object or text', () => {
    expect(jsonStringField({ toSeverity: 'CRITICAL' }, 'toSeverity')).toBe('CRITICAL');
    expect(jsonStringField('{"toSeverity":"HIGH"}', 'toSeverity')).toBe('HIGH');
    expect(jsonStringField('nope', 'toSeverity')).toBeNull();
    expect(jsonStringField({ toSeverity: 3 }, 'toSeverity')).toBeNull();
  });
});

const state = vi.hoisted(() => ({
  triage: [] as unknown[],
  approvals: [] as unknown[],
  queries: [] as Array<{ sql: string; args: unknown[] }>,
}));

const tx = vi.hoisted(() => ({
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    state.queries.push({ sql, args });
    if (/FROM operations\.incidents i/.test(sql)) {
      return [{ id: 'inc-1', incident_no: 'INC-1', severity: 'MEDIUM', incident_date: null, created_at: null, updated_at: null }];
    }
    if (/FROM incident_notes/.test(sql)) return [];
    if (/FROM incident_triage_assessments/.test(sql)) return state.triage;
    if (/FROM agent_approvals/.test(sql)) return state.approvals;
    return [];
  },
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: typeof tx) => Promise<T>) => fn(tx),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));
vi.mock('@/lib/exchange/outsource-engine', () => ({ OutsourceEngine: {} }));
vi.mock('@/lib/exchange/marketplace-service', () => ({ MarketplaceService: {} }));

describe('GET /api/incidents/:id triage fields', () => {
  beforeEach(() => { state.triage = []; state.approvals = []; state.queries = []; });

  const get = async () => {
    const { NextRequest } = await import('next/server');
    const { GET } = await import('@/app/api/incidents/[id]/route');
    const res = await GET(new NextRequest('http://x/api/incidents/inc-1'), { params: Promise.resolve({ id: 'inc-1' }) });
    return res.json();
  };

  it('returns the assessment and the pending escalation', async () => {
    state.triage = [row({ ai_severity: 'CRITICAL', dispatch_priority: 'P1' })];
    state.approvals = [{ id: 'ap-1', payload: { toSeverity: 'CRITICAL' }, created_at: new Date('2026-12-02T10:00:00Z') }];
    const body = await get();

    expect(body.triage).toMatchObject({ ai_severity: 'CRITICAL', method: 'AI_ADVISORY', response_target_min: 8 });
    expect(body.pending_escalation).toEqual({ id: 'ap-1', to_severity: 'CRITICAL', requested_at: '2026-12-02T10:00:00.000Z' });

    const approvals = state.queries.find(q => /FROM agent_approvals/.test(q.sql))!;
    expect(approvals.sql).toContain("status = 'PENDING'");
    expect(approvals.args).toEqual(['tenant-a', 'inc-1']);
  });

  it('returns nulls when the agent has not assessed the incident', async () => {
    const body = await get();
    expect(body.triage).toBeNull();
    expect(body.pending_escalation).toBeNull();
  });
});
