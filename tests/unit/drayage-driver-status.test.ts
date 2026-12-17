import { describe, expect, it } from 'vitest';
import {
  formatDrayageStatusLabel,
  getDrayageDispatcherStatus,
  getDrayageDriverStatus,
  isDrayageDriverJobCoupled,
} from '@/lib/logistics/drayage-driver-status';

const label = (job: Parameters<typeof getDrayageDriverStatus>[0]) => getDrayageDriverStatus(job).label;

describe('getDrayageDriverStatus (Driver App status line, shown on the web too)', () => {
  it('shows the driver wording for the L1 journey', () => {
    expect(label({ status: 'ASSIGNED', jobPhase: 'L1' })).toBe('Assigned');
    expect(label({ status: 'ACCEPTED', jobPhase: 'L1' })).toBe('Accepted & Moving to Container Location');
    expect(label({ status: 'AWAITING_CONTAINER', jobPhase: 'L1' })).toBe('Reached Terminal & Waiting for Container');
    expect(label({ status: 'CONTAINER_PICKED', jobPhase: 'L1' })).toBe('Container Picked');
    expect(label({ status: 'EN_ROUTE_WAREHOUSE', jobPhase: 'L1' })).toBe('Container Picked & En Route to Warehouse');
    expect(label({ status: 'UNDER_INSPECTION', jobPhase: 'L1' })).toBe('Waiting for Inspection');
    expect(label({ status: 'PLACED_AT_RAMP', jobPhase: 'L1' })).toBe('Reached Location & Placed @ Ramp');
    expect(label({ status: 'PLACED_AT_YARD', jobPhase: 'L1' })).toBe('Reached Customer Loc, Placed @ Yard');
  });

  it('marks L2 legs and their return to the terminal', () => {
    expect(label({ status: 'CONTAINER_PICKED', jobCode: 'DRY-L2-8370' })).toBe('Container Picked (L2)');
    expect(label({ status: 'IN_TRANSIT', jobPhase: 'L2' })).toBe('En Route to Terminal');
    expect(label({ status: 'IN_TRANSIT', jobPhase: 'L1' })).toBe('Container Picked & En Route to Warehouse');
    expect(label({ status: 'COMPLETED', jobPhase: 'L2' })).toBe('Job Completed');
  });

  it('describes Remain Coupled and detach states by shipment type', () => {
    const coupledRamp = { status: 'PLACED_AT_RAMP', remainCoupled: true, trailerDetached: false };
    expect(isDrayageDriverJobCoupled(coupledRamp)).toBe(true);
    expect(label(coupledRamp)).toBe('Coupled, Unloading in Progress');
    expect(label({ ...coupledRamp, shipmentType: 'EXPORT' })).toBe('Coupled, Loading in Progress');
    expect(label({ ...coupledRamp, trailerDetached: true })).toBe('Reached Location & Placed @ Ramp');
    expect(label({ status: 'UNLOAD_LOAD_COMPLETE' })).toBe('Unloading Completed, Awaiting Return');
    expect(label({ status: 'UNLOAD_LOAD_COMPLETE', shipmentType: 'EXPORT' })).toBe('Loading Completed, Awaiting Return');
    expect(label({ status: 'TRAILER_DETACHED', placementLocation: 'YARD' })).toBe('Trailer Detached @ Yard');
    expect(label({ status: 'TRAILER_DETACHED', placementLocation: 'RAMP', shipmentType: 'EXPORT' })).toBe(
      'Trailer Detached, Loading in Progress',
    );
  });

  it('shows reassign states and falls back to a readable status', () => {
    expect(label({ status: 'FCL_Reassign to Ramp' })).toBe('FCL Reassign to Ramp');
    expect(label({ status: 'MT_REASSIGN_TO_YARD' })).toBe('MT Reassign to Yard');
    expect(label({ status: 'REASSIGN_PLACED_AT_RAMP' })).toBe('Placed @ Ramp (shunted)');
    expect(label({ status: 'SOMETHING_NEW' })).toBe('SOMETHING NEW');
    expect(getDrayageDriverStatus({ status: 'SOMETHING_NEW' }).tone).toBe('slate');
  });
});

describe('formatDrayageStatusLabel (status shown to dispatchers)', () => {
  it('names Unload/Load Complete by shipment type and leaves other statuses alone', () => {
    expect(formatDrayageStatusLabel('UNLOAD_LOAD_COMPLETE', 'IMPORT')).toBe('UNLOADING COMPLETED');
    expect(formatDrayageStatusLabel('UNLOAD_LOAD_COMPLETE', 'EXPORT')).toBe('LOADING COMPLETED');
    expect(formatDrayageStatusLabel('unload_load_complete', null)).toBe('UNLOADING COMPLETED');
    expect(formatDrayageStatusLabel('PLACED_AT_RAMP', 'EXPORT')).toBe('PLACED_AT_RAMP');
    expect(formatDrayageStatusLabel('MT_Reassign to Yard')).toBe('MT_Reassign to Yard');
    expect(formatDrayageStatusLabel(null)).toBe('');
  });
});

describe('getDrayageDispatcherStatus (Job Assignment status chip)', () => {
  it('shows PENDING as Pending Assignment, not the driver-side "Assigned"', () => {
    expect(getDrayageDriverStatus({ status: 'PENDING' }).label).toBe('Assigned');
    expect(getDrayageDispatcherStatus({ status: 'PENDING', jobPhase: 'L1' }).label).toBe('Pending Assignment');
    expect(getDrayageDispatcherStatus({ status: 'pending', jobPhase: 'L2' }).label).toBe('Pending Assignment');
  });

  it('uses the Driver App wording for every other status', () => {
    expect(getDrayageDispatcherStatus({ status: 'ASSIGNED' }).label).toBe('Assigned');
    expect(getDrayageDispatcherStatus({ status: 'MT_Reassign to Yard' }).label).toBe('MT Reassign to Yard');
    expect(getDrayageDispatcherStatus({ status: 'PLACED_AT_RAMP', jobPhase: 'L2' }).label).toBe(
      'Reached Location & Placed @ Ramp',
    );
  });
});
