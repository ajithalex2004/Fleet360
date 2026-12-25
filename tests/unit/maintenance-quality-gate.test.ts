/**
 * A repair cannot be cleared or completed without a passed inspection, and
 * keeps the date its service was finished through invoicing and closing.
 */
import { describe, it, expect } from 'vitest';
import { completionDateFor, isCleared, isFinished, skipsInspection } from '@/lib/maintenance/quality-gate';
import { getNextStatuses } from '@/services/workflowStateMachine-client';
import { MaintenanceStatus as M } from '@/types/maintenance';

describe('quality gate', () => {
  it('stops every way past the inspection, however the status is written', () => {
    for (const from of [M.UNDER_MAINTENANCE, M.REPAIR_COMPLETED, M.QUALITY_INSPECTION, M.INSPECTION_FAILED, 'IN_PROGRESS', null]) {
      for (const to of [M.READY_FOR_SERVICE, M.MAINTENANCE_COMPLETED, 'INVOICE_SUBMITTED', M.PENDING_INVOICE, M.COMPLETED, M.CLOSED]) {
        expect(skipsInspection(from, to)).toBe(true);
      }
    }
  });

  it('leaves cleared repairs, and moves within the repair, alone', () => {
    expect(skipsInspection(M.READY_FOR_SERVICE, M.MAINTENANCE_COMPLETED)).toBe(false);
    expect(skipsInspection(M.PENDING_INVOICE, 'INVOICE_SUBMITTED')).toBe(false);
    expect(skipsInspection(M.READY_FOR_SERVICE, M.UNDER_MAINTENANCE)).toBe(false);
    expect(skipsInspection(M.REQUESTED, M.REJECTED)).toBe(false);
    expect([isCleared(M.READY_FOR_SERVICE), isFinished(M.READY_FOR_SERVICE)]).toEqual([true, false]);
  });

  it('is not offered in the status menus', () => {
    expect(getNextStatuses(M.QUALITY_INSPECTION)).not.toContain(M.READY_FOR_SERVICE);
  });
});

describe('completion date', () => {
  const [day1, now] = [new Date('2026-06-01'), new Date('2026-07-01')];
  it('is set on completion and kept when invoiced or closed later', () => {
    expect(completionDateFor({ status: M.READY_FOR_SERVICE, completionDate: null }, M.MAINTENANCE_COMPLETED, undefined, now)).toBe(now);
    expect(completionDateFor({ status: M.READY_FOR_SERVICE, completionDate: null }, M.MAINTENANCE_COMPLETED, day1, now)).toBe(day1);
    expect(completionDateFor({ status: M.MAINTENANCE_COMPLETED, completionDate: day1 }, 'INVOICE_SUBMITTED', now, now)).toBe(day1);
  });
  it('is cleared when a finished repair is reopened, and untouched otherwise', () => {
    expect(completionDateFor({ status: M.COMPLETED, completionDate: day1 }, M.UNDER_MAINTENANCE, undefined, now)).toBeNull();
    expect(completionDateFor({ status: M.REQUESTED, completionDate: null }, M.ACCEPTED, undefined, now)).toBeUndefined();
  });
});
