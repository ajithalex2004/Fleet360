import { describe, expect, it } from 'vitest';
import { evaluateDispatcherJobReassignState } from '@/lib/logistics/drayage-domain';

// Job Assignment status label: the ETC itself decides when a Placed @ Ramp job shows MT/FCL Reassign to Yard.
// An old T15_WARNING / EXPIRED flag left behind after the ETC was extended must not (e.g. DRY-L1-6222).

const NOW = new Date('2026-12-16T14:00:00.000Z').getTime();
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const ramp = { status: 'PLACED_AT_RAMP', shipmentType: 'IMPORT', placementLocation: 'RAMP' };

describe('Reassign to Yard label follows the ETC', () => {
  it('stays Placed @ Ramp when the ETC is far ahead, even with an old alert flag', () => {
    for (const flag of ['T15_WARNING', 'EXPIRED']) {
      const res = evaluateDispatcherJobReassignState({ ...ramp, etcTime: at(16 * 60), etcAlertStatus: flag }, NOW);
      expect(res.displayStatus).toBe('PLACED_AT_RAMP');
      expect(res.canReassign).toBe(false);
    }
  });

  it('shows MT_Reassign to Yard from 15 minutes before the ETC', () => {
    expect(evaluateDispatcherJobReassignState({ ...ramp, etcTime: at(15), etcAlertStatus: 'NEW' }, NOW).displayStatus).toBe(
      'MT_Reassign to Yard',
    );
    expect(evaluateDispatcherJobReassignState({ ...ramp, etcTime: at(16), etcAlertStatus: 'NEW' }, NOW).displayStatus).toBe(
      'PLACED_AT_RAMP',
    );
    expect(
      evaluateDispatcherJobReassignState({ ...ramp, shipmentType: 'EXPORT', etcTime: at(-5) }, NOW).displayStatus,
    ).toBe('FCL_Reassign to Yard');
  });

  it('falls back to the alert flag only when there is no ETC', () => {
    expect(evaluateDispatcherJobReassignState({ ...ramp, etcTime: null, etcAlertStatus: 'EXPIRED' }, NOW).displayStatus).toBe(
      'MT_Reassign to Yard',
    );
    expect(evaluateDispatcherJobReassignState({ ...ramp, etcTime: null, etcAlertStatus: 'NEW' }, NOW).displayStatus).toBe(
      'PLACED_AT_RAMP',
    );
  });

  it('never shows an L2 job as Reassign, even at a ramp placement with the ETC due (e.g. DRY-L2-8370)', () => {
    for (const l2 of [{ jobPhase: 'L2' }, { jobCode: 'DRY-L2-8370' }]) {
      const res = evaluateDispatcherJobReassignState({ ...ramp, ...l2, etcTime: at(-5), etcAlertStatus: 'EXPIRED' }, NOW);
      expect(res.displayStatus).toBe('PLACED_AT_RAMP');
      expect(res.canReassign).toBe(false);
      expect(res.reassignLabel).toBeNull();
    }
    // the same job as an L1 is due for MT Reassign to Yard
    expect(
      evaluateDispatcherJobReassignState({ ...ramp, jobPhase: 'L1', jobCode: 'DRY-L1-5095', etcTime: at(-5) }, NOW).displayStatus,
    ).toBe('MT_Reassign to Yard');
  });
});
