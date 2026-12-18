import { describe, expect, it } from 'vitest';
import { resolveDrayageTrailerLocation } from '@/lib/logistics/drayage-domain';

// Trailer "Current Location" comes from the jobs the trailer is used on; the typed text is only a fallback.

const trailer = { id: 'tr-1', currentLocation: 'Jebel Ali Main Yard' };
const base = {
  assignedTrailerId: 'tr-1',
  assignedVehicleId: 'veh-1',
  assignedVehiclePlate: 'DXB-66176',
  warehouseName: 'KONE Plot TPO10412',
  terminalName: 'DPW-Jebel Ali T4',
  returnTerminalName: null,
  trailerDetached: false,
  placementLocation: null,
  currentLat: null,
  currentLng: null,
};

describe('resolveDrayageTrailerLocation', () => {
  it('is on the job with its truck while coupled', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, jobCode: 'DRY-L1-1455', jobPhase: 'L1', status: 'EN_ROUTE_WAREHOUSE', updatedAt: '2026-12-12T10:00:00Z' },
    ]);
    expect(loc).toEqual({ text: 'On DRY-L1-1455 · DXB-66176', source: 'ON_JOB' });
  });

  it('adds the truck GPS place when known', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, jobCode: 'DRY-L1-1455', jobPhase: 'L1', status: 'IN_TRANSIT', currentLat: 25.0, currentLng: 55.1, updatedAt: '2026-12-12T10:00:00Z' },
    ]);
    expect(loc.source).toBe('ON_JOB');
    expect(loc.text).toMatch(/^On DRY-L1-1455 · DXB-66176 · near /);
  });

  it('is at the customer once the trailer is detached', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, jobCode: 'DRY-L1-1455', jobPhase: 'L1', status: 'TRAILER_DETACHED', trailerDetached: true, placementLocation: 'RAMP', updatedAt: '2026-12-12T10:00:00Z' },
    ]);
    expect(loc).toEqual({ text: 'KONE Plot TPO10412 (Ramp)', source: 'CUSTOMER' });
  });

  it('stays at the customer while its L2 waits for a truck', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, jobCode: 'DRY-L2-1455', jobPhase: 'L2', status: 'PENDING', assignedVehicleId: null, updatedAt: '2026-12-12T11:00:00Z' },
      { ...base, jobCode: 'DRY-L1-1455', jobPhase: 'L1', status: 'COMPLETED', trailerDetached: true, placementLocation: 'YARD', updatedAt: '2026-12-12T10:00:00Z' },
    ]);
    expect(loc).toEqual({ text: 'KONE Plot TPO10412 (awaiting L2 pickup)', source: 'CUSTOMER' });
  });

  it('is at the drop terminal after its last L2', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, jobCode: 'DRY-L2-1455', jobPhase: 'L2', status: 'COMPLETED', returnTerminalName: 'DPW-Jebel Ali T2', updatedAt: '2026-12-12T12:00:00Z' },
    ]);
    expect(loc).toEqual({ text: 'DPW-Jebel Ali T2', source: 'PORT' });
  });

  it('falls back to the typed location with no job history', () => {
    expect(resolveDrayageTrailerLocation(trailer, [])).toEqual({ text: 'Jebel Ali Main Yard', source: 'TYPED' });
    expect(resolveDrayageTrailerLocation({ id: 'tr-2', currentLocation: null }, [])).toEqual({ text: null, source: null });
  });

  it('ignores jobs on other trailers', () => {
    const loc = resolveDrayageTrailerLocation(trailer, [
      { ...base, assignedTrailerId: 'tr-9', jobCode: 'DRY-L1-1', jobPhase: 'L1', status: 'EN_ROUTE_WAREHOUSE', updatedAt: '2026-12-12T10:00:00Z' },
    ]);
    expect(loc.source).toBe('TYPED');
  });
});
