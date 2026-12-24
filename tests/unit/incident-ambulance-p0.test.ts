/**
 * P0 Architectural Stabilization Tests — Incident & Ambulance Management
 * Covers:
 *  - Canonical priority/SLA/status mapping between ambulance_calls & dispatch_jobs
 *  - EMERGENCY priority preemption targets & scoring weights
 *  - Fatigue-adjusted ambulance crewReadiness scoring
 *  - Negation-aware clinical signal detection in Incident Auto-Triage Agent
 *  - Unified active status coverage across Fleet Ops & Bus Ops
 */
import { describe, it, expect } from 'vitest';
import {
  ambulanceStatusToDispatchStatus,
  ambulanceStatusToUnitStatus,
  callPriorityToDispatchPriority,
  dispatchPriorityToCallPriority,
  isEmergencyAmbulancePriority,
  slaMinutesForAmbulancePriority,
  VALID_UNIT_ROLES,
  VALID_UNIT_STATUSES,
} from '@/lib/dispatch/ambulance-sync';
import { preemptiblePriorities } from '@/lib/dispatch/ambulance';
import { DEFAULT_WEIGHTS } from '@/lib/dispatch/schema';
import { scoreCandidate } from '@/lib/dispatch/scoring';
import { detectTextSignal } from '@/lib/agents/incident-triage/agent';
import { classifyIncident } from '@/lib/agents/incident-triage/classifier';
import { ACTIVE_INCIDENT_STATUSES } from '@/lib/incidents/constants';
import type { Candidate, DispatchJob } from '@/lib/dispatch/types';

describe('Ambulance <-> Dispatch Priority, SLA & Status Unification', () => {
  it('maps clinical priorities to dispatch priorities deterministically', () => {
    expect(callPriorityToDispatchPriority('EMERGENCY')).toBe('EMERGENCY');
    expect(callPriorityToDispatchPriority('CRITICAL')).toBe('P1');
    expect(callPriorityToDispatchPriority('P1')).toBe('P1');
    expect(callPriorityToDispatchPriority('HIGH')).toBe('P2');
    expect(callPriorityToDispatchPriority('MEDIUM')).toBe('P3');
    expect(callPriorityToDispatchPriority('LOW')).toBe('P3');
  });

  it('maps dispatch priorities back to clinical priorities deterministically', () => {
    expect(dispatchPriorityToCallPriority('EMERGENCY')).toBe('CRITICAL');
    expect(dispatchPriorityToCallPriority('P1')).toBe('CRITICAL');
    expect(dispatchPriorityToCallPriority('P2')).toBe('HIGH');
    expect(dispatchPriorityToCallPriority('P3')).toBe('MEDIUM');
    expect(dispatchPriorityToCallPriority('SCHEDULED')).toBe('LOW');
  });

  it('computes expected emergency response SLAs in minutes', () => {
    expect(slaMinutesForAmbulancePriority('EMERGENCY')).toBe(5);
    expect(slaMinutesForAmbulancePriority('P1')).toBe(8);
    expect(slaMinutesForAmbulancePriority('CRITICAL')).toBe(8);
    expect(slaMinutesForAmbulancePriority('P2')).toBe(15);
    expect(slaMinutesForAmbulancePriority('P3')).toBe(45);
  });

  it('treats EMERGENCY, P1, and P2 as preemption-eligible emergency priorities', () => {
    expect(isEmergencyAmbulancePriority('EMERGENCY')).toBe(true);
    expect(isEmergencyAmbulancePriority('P1')).toBe(true);
    expect(isEmergencyAmbulancePriority('P2')).toBe(true);
    expect(isEmergencyAmbulancePriority('P3')).toBe(false);

    expect(preemptiblePriorities('EMERGENCY')).toEqual(['P1', 'P2', 'P3', 'SCHEDULED', 'NORMAL']);
    expect(preemptiblePriorities('P1')).toEqual(['P2', 'P3', 'SCHEDULED', 'NORMAL']);
    expect(preemptiblePriorities('P2')).toEqual(['P3', 'SCHEDULED']);
    expect(preemptiblePriorities('P3')).toEqual([]);
  });

  it('defines dedicated 75% ETA weights for AMBULANCE EMERGENCY tier', () => {
    expect(DEFAULT_WEIGHTS.AMBULANCE.EMERGENCY).toBeDefined();
    expect(DEFAULT_WEIGHTS.AMBULANCE.EMERGENCY.eta).toBe(0.75);
    expect(DEFAULT_WEIGHTS.AMBULANCE.EMERGENCY.cost).toBe(0);
  });

  it('maps ambulance clinical lifecycle stages cleanly to dispatch_jobs statuses', () => {
    expect(ambulanceStatusToDispatchStatus('CALL_RECEIVED')).toBe('PENDING');
    expect(ambulanceStatusToDispatchStatus('DISPATCHED')).toBe('ACCEPTED');
    expect(ambulanceStatusToDispatchStatus('ON_SCENE')).toBe('IN_PROGRESS');
    expect(ambulanceStatusToDispatchStatus('TRANSPORTING')).toBe('IN_PROGRESS');
    expect(ambulanceStatusToDispatchStatus('AT_HOSPITAL')).toBe('IN_PROGRESS');
    expect(ambulanceStatusToDispatchStatus('CLEARED')).toBe('COMPLETED');
    expect(ambulanceStatusToDispatchStatus('CANCELLED')).toBe('CANCELLED');
  });

  it('maps ambulance lifecycle stages to 1-to-many unit assignment statuses and defines multi-unit roles', () => {
    expect(VALID_UNIT_ROLES).toEqual(['PRIMARY', 'BACKUP', 'ALS_INTERCEPT', 'SUPERVISOR', 'RAPID_RESPONSE']);
    expect(VALID_UNIT_STATUSES).toContain('RELEASED');
    expect(VALID_UNIT_STATUSES).toContain('STOOD_DOWN');
    expect(ambulanceStatusToUnitStatus('DISPATCHED')).toBe('EN_ROUTE');
    expect(ambulanceStatusToUnitStatus('ON_SCENE')).toBe('ON_SCENE');
    expect(ambulanceStatusToUnitStatus('TRANSPORTING')).toBe('TRANSPORTING');
    expect(ambulanceStatusToUnitStatus('AT_HOSPITAL')).toBe('AT_HOSPITAL');
    expect(ambulanceStatusToUnitStatus('CLEARED')).toBe('RELEASED');
    expect(ambulanceStatusToUnitStatus('CANCELLED')).toBe('STOOD_DOWN');
  });
});

describe('Fatigue-Adjusted Ambulance Crew Readiness Scoring', () => {
  const baseJob: DispatchJob = {
    id: 'job-amb-1',
    tenantId: 'tenant-1',
    serviceType: 'AMBULANCE',
    priority: 'P1',
    status: 'SEARCHING',
    currentAttempt: 0,
    maxAttempts: 3,
    metadata: { requiredAmbulanceLevel: 'ALS', requiredEquipment: ['defibrillator'] },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('prefers fresher crew over fatigued crew when ETA and equipment are equal', () => {
    const fresh: Candidate = {
      driverId: 'drv-fresh',
      vehicleId: 'veh-1',
      distanceKm: 4,
      etaMinutes: 5,
      driverRating: 4.5,
      vehicleCapacity: 1,
      utilizationScore: 0.1,
      costPerKm: 0,
      equipmentTags: ['defibrillator'],
      ambulanceLevel: 'ALS',
    };
    const fatigued: Candidate = {
      ...fresh,
      driverId: 'drv-tired',
      vehicleId: 'veh-2',
      utilizationScore: 0.9,
    };

    const pool = [fresh, fatigued];
    const freshScore = scoreCandidate(fresh, baseJob, DEFAULT_WEIGHTS.AMBULANCE.P1, pool);
    const tiredScore = scoreCandidate(fatigued, baseJob, DEFAULT_WEIGHTS.AMBULANCE.P1, pool);

    expect(freshScore.breakdown.crewReadiness).toBeGreaterThan(tiredScore.breakdown.crewReadiness);
    expect(freshScore.score).toBeGreaterThan(tiredScore.score);
  });
});

describe('Incident Auto-Triage Negation-Aware NLP & Unified Active Statuses', () => {
  it('avoids false-positive escalation when description explicitly states no injuries/fatalities/hazmat', () => {
    expect(detectTextSignal('Minor fender bender, no injuries reported at scene.', 'injury')).toBe(false);
    expect(detectTextSignal('Zero fatalities confirmed by traffic patrol.', 'fatality')).toBe(false);
    expect(detectTextSignal('Checked tank: no chemical leak observed.', 'hazmat')).toBe(false);
  });

  it('detects genuine injury, fatality, and hazmat signals accurately', () => {
    expect(detectTextSignal('Driver injured with leg fracture and bleeding.', 'injury')).toBe(true);
    expect(detectTextSignal('Fatal highway collision involving 2 vehicles.', 'fatality')).toBe(true);
    expect(detectTextSignal('Active chemical spill near port gate.', 'hazmat')).toBe(true);
  });

  it('does not falsely escalate a breakdown with "no injuries" in description', () => {
    const desc = 'Engine overheated on E311, no injuries reported.';
    const res = classifyIncident({
      incidentType: 'BREAKDOWN',
      reportedSeverity: 'LOW',
      description: desc,
      injuriesReported: detectTextSignal(desc, 'injury'),
      fatalitiesReported: detectTextSignal(desc, 'fatality'),
      hazmatInvolved: detectTextSignal(desc, 'hazmat'),
      timeOfDay: 14,
    });
    expect(res.aiSeverity).toBe('LOW');
    expect(res.severityChanged).toBe(false);
    expect(res.ambulanceRequired).toBe(false);
  });

  it('unifies Bus Ops INVESTIGATING and Fleet Ops UNDER_INVESTIGATION in active statuses', () => {
    expect(ACTIVE_INCIDENT_STATUSES).toContain('UNDER_INVESTIGATION');
    expect(ACTIVE_INCIDENT_STATUSES).toContain('INVESTIGATING');
    expect(ACTIVE_INCIDENT_STATUSES).toContain('ESCALATED');
    expect(ACTIVE_INCIDENT_STATUSES).toContain('REPORTED');
    expect(ACTIVE_INCIDENT_STATUSES).toContain('OPEN');
  });
});
