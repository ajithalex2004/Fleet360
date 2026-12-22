/**
 * tests/unit/incident-dispatch-lifecycle.test.ts
 *
 * Incident dispatch lifecycle rules (IMS Operator User Guide, section 1):
 * dispatch stages and transitions, reject / reassign / cancel windows, the
 * incident status derived from its vehicles, legacy-status mapping,
 * response and clearance times, the operator actions per status, and the
 * driver-app actions per stage.
 */
import { describe, it, expect } from 'vitest';
import {
  ACTIVE_STATUS_VALUES, canCancelIncident, canReassign, canReject, defaultNextStage, deriveIncidentStatus,
  dispatchTimes, incidentActions, nextDispatchStages, normalizeIncidentStatus, storedStatusesFor,
} from '@/lib/incidents/dispatch-lifecycle';
import { driverActionsFor } from '@/lib/incidents/driver-actions';

describe('dispatch stages', () => {
  it('follows the guide: dispatched → received → accepted → moving → reached → (external) → completed', () => {
    expect(nextDispatchStages('DISPATCHED')).toEqual(['JOB_RECEIVED', 'ACCEPTED']);
    expect(nextDispatchStages('JOB_RECEIVED')).toEqual(['ACCEPTED']);
    expect(nextDispatchStages('ACCEPTED')).toEqual(['MOVING']);
    expect(nextDispatchStages('MOVING')).toEqual(['REACHED_LOCATION']);
    expect(nextDispatchStages('REACHED_LOCATION')).toEqual(['COMPLETED', 'EXTERNAL_SERVICE_REQUESTED']);
    expect(nextDispatchStages('EXTERNAL_SERVICE_REQUESTED')).toEqual(['EXTERNAL_SERVICE_REACHED']);
    expect(nextDispatchStages('EXTERNAL_SERVICE_REACHED')).toEqual(['COMPLETED']);
    for (const end of ['COMPLETED', 'REJECTED', 'REASSIGNED', 'CANCELLED']) expect(nextDispatchStages(end)).toEqual([]);
  });

  it('preselects the next status in line for an operator update', () => {
    expect(defaultNextStage('ACCEPTED')).toBe('MOVING');
    expect(defaultNextStage('REACHED_LOCATION')).toBe('COMPLETED');
    expect(defaultNextStage('COMPLETED')).toBeNull();
  });

  it('allows rejecting before acceptance and reassigning before reaching the site', () => {
    expect(['DISPATCHED', 'JOB_RECEIVED'].every(canReject)).toBe(true);
    expect(canReject('ACCEPTED')).toBe(false);
    expect(['DISPATCHED', 'JOB_RECEIVED', 'ACCEPTED', 'MOVING'].every(canReassign)).toBe(true);
    expect(canReassign('REACHED_LOCATION')).toBe(false);
  });
});

describe('incident status', () => {
  it('is NEW with no live dispatch, the furthest open stage, then COMPLETED', () => {
    expect(deriveIncidentStatus([])).toBe('NEW');
    expect(deriveIncidentStatus(['REJECTED', 'REASSIGNED'])).toBe('NEW');
    expect(deriveIncidentStatus(['DISPATCHED'])).toBe('DISPATCHED');
    expect(deriveIncidentStatus(['MOVING', 'ACCEPTED', 'REJECTED'])).toBe('MOVING');
    expect(deriveIncidentStatus(['COMPLETED', 'DISPATCHED'])).toBe('DISPATCHED');
    expect(deriveIncidentStatus(['COMPLETED', 'COMPLETED', 'REJECTED'])).toBe('COMPLETED');
  });

  it('reads legacy and Bus Ops statuses as the closest lifecycle status', () => {
    for (const s of ['OPEN', 'REPORTED', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED', null, '']) {
      expect(normalizeIncidentStatus(s)).toBe('NEW');
    }
    expect(normalizeIncidentStatus('RESOLVED')).toBe('COMPLETED');
    expect(normalizeIncidentStatus('CLOSED')).toBe('COMPLETED');
    expect(normalizeIncidentStatus('reached_location')).toBe('REACHED_LOCATION');
    expect(storedStatusesFor('COMPLETED')).toEqual(['COMPLETED', 'RESOLVED', 'CLOSED']);
    expect(storedStatusesFor('NEW')).toEqual(expect.arrayContaining(['NEW', 'OPEN', 'INVESTIGATING']));
    expect(ACTIVE_STATUS_VALUES).not.toContain('COMPLETED');
    expect(ACTIVE_STATUS_VALUES).not.toContain('CANCELLED');
  });

  it('can be cancelled only until a vehicle reaches the site', () => {
    expect(canCancelIncident('NEW', [])).toBe(true);
    expect(canCancelIncident('MOVING', ['MOVING'])).toBe(true);
    expect(canCancelIncident('REACHED_LOCATION', ['REACHED_LOCATION'])).toBe(false);
    expect(canCancelIncident('MOVING', ['MOVING', 'REACHED_LOCATION'])).toBe(false);
    expect(canCancelIncident('COMPLETED', [])).toBe(false);
    expect(canCancelIncident('CANCELLED', [])).toBe(false);
  });

  it('offers the guide’s actions per status', () => {
    expect(incidentActions('NEW', [])).toEqual({ modify: true, dispatch: true, additionalDispatch: false, cancel: true });
    expect(incidentActions('DISPATCHED', ['DISPATCHED'])).toEqual({ modify: false, dispatch: false, additionalDispatch: true, cancel: true });
    expect(incidentActions('EXTERNAL_SERVICE_REQUESTED', ['EXTERNAL_SERVICE_REQUESTED']))
      .toEqual({ modify: false, dispatch: false, additionalDispatch: true, cancel: false });
    // All vehicles rejected: back to NEW, dispatch again.
    expect(incidentActions('NEW', ['REJECTED'])).toMatchObject({ dispatch: true, additionalDispatch: false });
    expect(incidentActions('COMPLETED', ['COMPLETED'])).toEqual({ modify: false, dispatch: false, additionalDispatch: false, cancel: false });
  });
});

describe('times', () => {
  it('measures response (moving → reached) and clearance (reached → completed) in minutes', () => {
    expect(dispatchTimes({
      moving_at: '2026-07-01T17:40:00Z', reached_at: '2026-07-01T17:52:00Z', completed_at: '2026-07-01T18:15:00Z',
    })).toEqual({ responseMin: 12, clearanceMin: 23 });
    expect(dispatchTimes({ moving_at: '2026-07-01T17:40:00Z', reached_at: null })).toEqual({ responseMin: null, clearanceMin: null });
  });
});

describe('driver actions', () => {
  it('offers accept or reject first, then one step at a time', () => {
    expect(driverActionsFor('DISPATCHED')).toEqual(['accept', 'reject']);
    expect(driverActionsFor('JOB_RECEIVED')).toEqual(['accept', 'reject']);
    expect(driverActionsFor('ACCEPTED')).toEqual(['start']);
    expect(driverActionsFor('MOVING')).toEqual(['reached']);
    expect(driverActionsFor('REACHED_LOCATION')).toEqual(['request_external', 'complete']);
    expect(driverActionsFor('EXTERNAL_SERVICE_REQUESTED')).toEqual(['external_reached']);
    expect(driverActionsFor('EXTERNAL_SERVICE_REACHED')).toEqual(['complete']);
    expect(driverActionsFor('COMPLETED')).toEqual([]);
  });
});
