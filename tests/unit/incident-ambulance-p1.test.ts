/**
 * Unit tests for Incident & Ambulance Management Phase P1 Operational Parity
 * --------------------------------------------------------------------------
 * Validates:
 *  - Server-side SLA breach evaluator (4-tier escalation ladder & incident SLA targets)
 *  - Traffic-aware emergency road routing helpers & road-detour ETA fallback
 *  - Non-linear EMS dispositions & canonical status mapping
 *  - Healthcare spatial.places types (HOSPITAL, AMBULANCE_STATION)
 *  - Realtime SSE/WebSocket hub channel registry (incidents:live, ambulance:cad, emergency:sla)
 */
import { describe, it, expect } from 'vitest';
import {
  evaluateSlaBreach,
  incidentSlaTargetMinutes,
} from '@/lib/incidents/sla-escalation-engine';
import {
  applyEmergencySpeedFactor,
  computeEmergencyRoadEtaMatrix,
} from '@/lib/dispatch/road-routing';
import {
  VALID_DISPOSITIONS,
  dispositionToCallStatus,
} from '@/lib/dispatch/ambulance-sync';
import {
  PLACE_TYPES,
  PLACE_TYPE_LABELS,
  isPlaceType,
} from '@/lib/places/types';
import { RT_CHANNELS } from '@/lib/realtime/hub';
import { MODULE_BY_KEY, PREFIX_TO_MODULE, LEGACY_MODULE_ALIASES } from '@/lib/modules';
import { AREAS } from '@/lib/authz/policy-matrix';
import { moduleFromPath } from '@/lib/access-control';

describe('Phase P1 — Server-Side SLA Escalation Engine', () => {
  it('assigns deterministic SLA targets by incident severity', () => {
    expect(incidentSlaTargetMinutes('CRITICAL')).toBe(15);
    expect(incidentSlaTargetMinutes('HIGH')).toBe(60);
    expect(incidentSlaTargetMinutes('MEDIUM')).toBe(240);
    expect(incidentSlaTargetMinutes('LOW')).toBe(1440);
    expect(incidentSlaTargetMinutes(undefined)).toBe(1440);
  });

  it('classifies Tier 0 (OK) when elapsed < 75% of SLA target', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const startedAt = new Date(now.getTime() - 4 * 60_000); // 4m of 8m (50%)
    const res = evaluateSlaBreach({ startedAt, slaTargetMin: 8, now });
    expect(res.tier).toBe(0);
    expect(res.label).toBe('OK');
    expect(res.channels).toEqual([]);
  });

  it('classifies Tier 1 (AT_RISK) at >= 75% and < 100% of SLA target', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const startedAt = new Date(now.getTime() - 6 * 60_000); // 6m of 8m (75%)
    const res = evaluateSlaBreach({ startedAt, slaTargetMin: 8, now });
    expect(res.tier).toBe(1);
    expect(res.label).toBe('AT_RISK');
    expect(res.channels).toContain('SSE');
    expect(res.channels).toContain('ALERT_OUTBOX');
  });

  it('classifies Tier 2 (BREACHED) at >= 100% and < 150% of SLA target', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const startedAt = new Date(now.getTime() - 9 * 60_000); // 9m of 8m (112.5%)
    const res = evaluateSlaBreach({ startedAt, slaTargetMin: 8, now });
    expect(res.tier).toBe(2);
    expect(res.label).toBe('BREACHED');
    expect(res.channels).toContain('PUSH');
    expect(res.channels).toContain('WHATSAPP');
  });

  it('classifies Tier 3 (CRITICAL_OVERDUE) at >= 150% of SLA target', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const startedAt = new Date(now.getTime() - 12 * 60_000); // 12m of 8m (150%)
    const res = evaluateSlaBreach({ startedAt, slaTargetMin: 8, now });
    expect(res.tier).toBe(3);
    expect(res.label).toBe('CRITICAL_OVERDUE');
    expect(res.channels).toContain('COMMAND_DIRECTOR');
  });
});

describe('Phase P1 — Traffic-Aware Emergency Road Routing', () => {
  it('applies lights-and-sirens 15% speed factor with a 1-minute floor', () => {
    expect(applyEmergencySpeedFactor(20, true)).toBe(17);
    expect(applyEmergencySpeedFactor(20, false)).toBe(20);
    expect(applyEmergencySpeedFactor(0.4, true)).toBe(1);
  });

  it('computes road-detour distance > straight-line Haversine and realistic ETA', async () => {
    const prevKey = process.env.GOOGLE_CLOUD_SA_KEY;
    delete process.env.GOOGLE_CLOUD_SA_KEY;
    try {
      // Dubai Downtown (25.2048, 55.2708) -> Dubai Marina (~20km straight line)
      const estimates = await computeEmergencyRoadEtaMatrix(
        [{ lat: 25.2048, lng: 55.2708 }],
        { lat: 25.0805, lng: 55.1403 },
        { emergencyPriority: true },
      );
      expect(estimates).toHaveLength(1);
      // Straight line is ~19.1 km; road detour factor (1.3x) must yield > 22 km
      expect(estimates[0].distanceKm).toBeGreaterThan(22);
      expect(estimates[0].etaMinutes).toBeGreaterThanOrEqual(15);
      expect(['routing_matrix_cache', 'road_detour_fallback']).toContain(estimates[0].provider);
    } finally {
      if (prevKey !== undefined) process.env.GOOGLE_CLOUD_SA_KEY = prevKey;
    }
  });
});

describe('Phase P1 — Non-Linear EMS Dispositions', () => {
  it('includes all required EMS non-linear dispositions', () => {
    expect(VALID_DISPOSITIONS).toContain('TRANSPORTED');
    expect(VALID_DISPOSITIONS).toContain('TREATED_AND_RELEASED');
    expect(VALID_DISPOSITIONS).toContain('AMA_REFUSAL');
    expect(VALID_DISPOSITIONS).toContain('GOA_NO_PATIENT');
    expect(VALID_DISPOSITIONS).toContain('STOOD_DOWN');
    expect(VALID_DISPOSITIONS).toContain('CANCELLED');
    expect(VALID_DISPOSITIONS).toContain('DEAD_ON_SCENE');
    expect(VALID_DISPOSITIONS).toContain('TRANSFERRED_CARE');
  });

  it('maps dispositions deterministically to terminal CallStatus', () => {
    expect(dispositionToCallStatus('TRANSPORTED')).toBe('CLEARED');
    expect(dispositionToCallStatus('TREATED_AND_RELEASED')).toBe('CLEARED');
    expect(dispositionToCallStatus('AMA_REFUSAL')).toBe('CLEARED');
    expect(dispositionToCallStatus('GOA_NO_PATIENT')).toBe('CLEARED');
    expect(dispositionToCallStatus('DEAD_ON_SCENE')).toBe('CLEARED');
    expect(dispositionToCallStatus('TRANSFERRED_CARE')).toBe('CLEARED');
    expect(dispositionToCallStatus('STOOD_DOWN')).toBe('CANCELLED');
    expect(dispositionToCallStatus('CANCELLED')).toBe('CANCELLED');
  });
});

describe('Phase P1 — Healthcare spatial.places & Live Realtime Channels', () => {
  it('registers HOSPITAL and AMBULANCE_STATION as valid PlaceTypes', () => {
    expect(PLACE_TYPES).toContain('HOSPITAL');
    expect(PLACE_TYPES).toContain('AMBULANCE_STATION');
    expect(isPlaceType('HOSPITAL')).toBe(true);
    expect(isPlaceType('AMBULANCE_STATION')).toBe(true);
    expect(PLACE_TYPE_LABELS.HOSPITAL).toBeTruthy();
    expect(PLACE_TYPE_LABELS.AMBULANCE_STATION).toBeTruthy();
  });

  it('registers live SSE/WebSocket channels for IMS, CAD, and SLA escalations', () => {
    expect(RT_CHANNELS.incidentsLive).toBe('incidents:live');
    expect(RT_CHANNELS.ambulanceCad).toBe('ambulance:cad');
    expect(RT_CHANNELS.emergencySla).toBe('emergency:sla');
  });

  it('exposes Ambulance Management and Incident & ERS as two separate first-class modules', () => {
    expect(MODULE_BY_KEY.incidents.href).toBe('/incidents');
    expect(MODULE_BY_KEY.incidents.apiPathPrefixes).toEqual(['/api/incidents']);
    expect(MODULE_BY_KEY.ambulance.href).toBe('/ambulance');
    expect(MODULE_BY_KEY.ambulance.apiPathPrefixes).toEqual(['/api/ambulance']);
    expect(LEGACY_MODULE_ALIASES.ambulance).toBeUndefined();
    expect(PREFIX_TO_MODULE['4600']).toBe('ambulance');
    expect(PREFIX_TO_MODULE['5160']).toBe('ambulance');
    expect(moduleFromPath('/api/incidents/analytics')).toBe('incidents');
    expect(moduleFromPath('/api/ambulance/calls')).toBe('ambulance');
    expect(AREAS.incidents).toEqual({ kind: 'module', module: 'incidents' });
    expect(AREAS.ambulance).toEqual({ kind: 'module', module: 'ambulance' });
    expect(AREAS['dispatch/ambulance-calls']).toEqual({ kind: 'module', module: 'ambulance' });
  });
});
