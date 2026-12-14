import { describe, expect, it } from 'vitest';
import { canChangeDrayageReturnTerminal } from '@/lib/logistics/drayage-domain';

// Change Return Terminal: open from the moment the L1 container is picked up at the port until the L2 is assigned.

const l1 = (status: string, extra: Record<string, unknown> = {}) =>
  canChangeDrayageReturnTerminal({ jobPhase: 'L1', jobCode: 'DRY-L1-1', status, ...extra });

describe('canChangeDrayageReturnTerminal', () => {
  it('stays locked before the container is picked up on L1', () => {
    for (const st of ['PENDING', 'ASSIGNED', 'ACCEPTED', 'AWAITING_CONTAINER']) expect(l1(st)).toBe(false);
  });

  it('opens from Container Picked on L1, through inspection and the drive to the customer', () => {
    for (const st of ['CONTAINER_PICKED', 'LOADED', 'UNDER_INSPECTION', 'EN_ROUTE_WAREHOUSE', 'IN_TRANSIT']) {
      expect(l1(st)).toBe(true);
    }
  });

  it('stays open at the customer, including the Remain Coupled steps and reassigns', () => {
    for (const st of ['PLACED_AT_RAMP', 'PLACED_AT_YARD', 'UNLOAD_LOAD_COMPLETE', 'SHUNTING_TO_YARD', 'READY_FOR_PICKUP', 'MT_Reassign to Yard']) {
      expect(l1(st)).toBe(true);
    }
  });

  it('closes once the L1 is done or its L2 is activated', () => {
    expect(l1('COMPLETED')).toBe(false);
    expect(l1('PLACED_AT_RAMP', { l2Activated: true })).toBe(false);
  });

  it('keeps the L2 rule: only while PENDING and before a truck is assigned', () => {
    expect(canChangeDrayageReturnTerminal({ jobPhase: 'L2', status: 'PENDING' })).toBe(true);
    expect(canChangeDrayageReturnTerminal({ jobPhase: 'L2', status: 'PENDING', assignedVehicleId: 'veh-1' })).toBe(false);
    expect(canChangeDrayageReturnTerminal({ jobPhase: 'L2', status: 'ASSIGNED', assignedVehicleId: 'veh-1' })).toBe(false);
  });
});
