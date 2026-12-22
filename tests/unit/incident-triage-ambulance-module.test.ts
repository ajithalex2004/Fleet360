/**
 * tests/unit/incident-triage-ambulance-module.test.ts
 *
 * The incident-triage agent looks up the nearest ambulance only for tenants
 * with Ambulance Management (split out of the Incidents module).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  executeRawUnsafe: vi.fn(),
  hasModule: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: mocks.queryRaw, $queryRawUnsafe: vi.fn(async () => [{ n: 0 }]), $executeRawUnsafe: mocks.executeRawUnsafe },
}));
vi.mock('@/lib/module-policies', () => ({ tenantHasModule: mocks.hasModule }));
vi.mock('@/lib/logistics/geocoder', () => ({ geocode: vi.fn(async () => ({ latitude: 25.08, longitude: 55.14, confidence: 0.9 })) }));
vi.mock('@/lib/agents/gateway', () => ({ aiGateway: { chat: vi.fn(async () => ({ content: 'AI advice', telemetry: {} })) } }));
vi.mock('@/lib/agents/governance/gated-actions', () => ({ submitGatedAction: vi.fn(async () => ({ outcome: 'QUEUED' })) }));
vi.mock('@/lib/db/best-effort', () => ({ bestEffortInTx: async (_p: unknown, _l: string, fn: () => unknown) => fn() }));

const incident = {
  id: 'inc-1', incident_no: 'INC-1', incident_type: 'BREAKDOWN', severity: 'LOW',
  description: 'Engine stalled', location: 'Dubai Marina', vehicle_id: null,
  incident_date: '2026-12-01T10:00:00Z', vehicle_lat: null, vehicle_lng: null, incident_lat: null, incident_lng: null,
};

const run = async () => {
  const { INCIDENT_TRIAGE_AGENT } = await import('@/lib/agents/incident-triage/agent');
  return INCIDENT_TRIAGE_AGENT.run({ agent_id: 'incident-triage', tenant_id: 'tenant-uae', event_type: 'manual.trigger' });
};
const upsert = () => mocks.executeRawUnsafe.mock.calls.find(c => String(c[0]).includes('incident_triage_assessments'))!;

beforeEach(() => {
  mocks.queryRaw.mockReset();
  mocks.executeRawUnsafe.mockReset().mockResolvedValue(1);
  mocks.hasModule.mockReset();
});

describe('triage and Ambulance Management', () => {
  it('skips the ambulance lookup for a tenant without the module', async () => {
    mocks.hasModule.mockResolvedValue(false);
    mocks.queryRaw.mockResolvedValueOnce([incident]);
    const result = await run();
    expect(mocks.hasModule).toHaveBeenCalledWith('tenant-uae', 'ambulance-mgmt');
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1); // incidents only, no vehicles query
    expect(upsert()[9]).toBeNull();
    expect(String(upsert()[12])).not.toContain('nearest unit');
    expect(result.status).toBe('COMPLETED');
  });

  it('looks up the nearest ambulance for a tenant with the module', async () => {
    mocks.hasModule.mockResolvedValue(true);
    mocks.queryRaw
      .mockResolvedValueOnce([incident])
      .mockResolvedValueOnce([{ id: 'a', vehicle_code: 'AMB-1', status: 'AVAILABLE', current_lat: 25.09, current_lng: 55.14 }]);
    await run();
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    expect(upsert()[9]).toBe('AMB-1');
  });
});
