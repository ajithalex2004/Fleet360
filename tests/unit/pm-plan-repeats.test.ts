/** A PM plan comes due again after each service, instead of once per vehicle. */
import { describe, it, expect } from 'vitest';
import { buildPmSchedule, pmRequestBody, type ScheduleItemRow, type ScheduleRequest } from '@/lib/pm/schedule';
import { PMItemStatus as S } from '@/types/maintenance';

const plan = {
  id: 'p1', name: 'Oil service', maintenanceType: 'PREVENTIVE', applicability: { allVehicles: true },
  gracePeriodDays: 0, earlyWindowDays: 7, earlyWindowKm: 500,
  triggers: [
    { id: 't1', triggerType: 'CALENDAR', intervalValue: 180, intervalUnit: 'DAYS' },
    { id: 't2', triggerType: 'ODOMETER', intervalValue: 10_000, intervalUnit: 'KM' },
  ],
};
// Serviced in January; the plan generated a request from this row in July.
const row: ScheduleItemRow = {
  planId: 'p1', vehicleId: 'v1', lastServiceDate: new Date('2026-01-01'), lastOdometerKm: 10_000,
  nextDueDateCalc: new Date('2026-06-30'), nextDueOdometerKm: 20_000, status: 'COMPLETED', generatedRequestId: 'mr1',
};
const request = (o: Partial<ScheduleRequest> = {}): ScheduleRequest => ({
  id: 'mr1', vehicleId: 'v1', maintenanceJobs: [], completionDate: null,
  requestDate: new Date('2026-07-01'), createdAt: null, odometer: 19_800, status: 'Requested', ...o,
});
const at = (now: string, r: ScheduleRequest, odometerKm = 20_000) => buildPmSchedule({
  plans: [plan], requests: [r], items: [row], now: new Date(now),
  vehicles: [{ id: 'v1', licensePlate: 'DXB 1', make: null, model: null, type: null, odometerKm }],
})[0];

describe('a repeating PM plan', () => {
  it('waits while the generated request is open, up to its completion', () => {
    for (const status of ['Requested', 'Under Maintenance', 'Quality Inspection', 'Ready For Service']) {
      expect(at('2026-07-05', request({ status })).openRequestId).toBe('mr1');
    }
  });

  it('counts the next service from the completed one, not the older saved row', () => {
    const done = request({ status: 'Maintenance Completed', completionDate: new Date('2026-07-10') });
    const after = at('2026-07-11', done);
    expect(after).toMatchObject({ status: S.UPCOMING, lastOdometerKm: 19_800 });
    expect(after.openRequestId).toBeUndefined();
    // and it comes due again: by date, or by distance
    expect(at('2027-01-20', done)).toMatchObject({ status: S.OVERDUE, triggeringFactor: 'CALENDAR' });
    expect(at('2026-09-01', done, 29_500)).toMatchObject({ status: S.DUE, triggeringFactor: 'ODOMETER' });
  });

  it('counts a finished request with no completion date from its request date', () => {
    expect(at('2026-07-11', request({ status: 'Closed' })).lastServiceDate).toBe('2026-07-01T00:00:00.000Z');
  });

  it('does not count a rejected request as a service, or as open', () => {
    const e = at('2026-07-11', request({ status: 'Rejected' }));
    expect(e).toMatchObject({ status: S.OVERDUE, lastOdometerKm: 10_000 });
    expect(e.openRequestId).toBeUndefined();
  });

  it('records the reading with the request, so the next distance is counted from it', () => {
    expect(pmRequestBody(at('2026-07-05', request({ status: 'Rejected' }))).odometer).toBe(20_000);
  });
});
