import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AssignFleetModal, type AssignFleetModalProps } from '@/components/logistics/drayage/assignment/AssignFleetModal';
import type { CoupledDispatchMode } from '@/lib/logistics/drayage-domain';

vi.stubGlobal('React', React);

// The dispatch window shows a coupled L1's own truck, locked, instead of the truck / driver / chassis pickers

const inbound = {
  id: 'src', jobCode: 'DRY-L1-8001', jobPhase: 'L1', shipmentType: 'IMPORT', status: 'UNLOAD_LOAD_COMPLETE', remainCoupled: true,
  containerNumber: 'MAEU1234567', assignedVehicleId: 'veh-1', assignedVehiclePlate: 'DXB-1001', assignedDriverId: 'drv-1',
  assignedDriverName: 'Driver One', assignedTrailerId: 'tr-1', assignedTrailerPlate: 'TR-1',
};
const outbound = { id: 'next', jobCode: 'DRY-L1-9001', jobPhase: 'L1', status: 'PENDING', containerNumber: 'MSCU7654321' };

function render(coupledMode: CoupledDispatchMode | null, check = { loading: false, blockers: [] as string[], warnings: [] as string[] }) {
  const noop = () => undefined;
  const props = {
    coupledMode, coupledCheck: check, setCoupledCheck: noop, acceptCoupledRisk: false, setAcceptCoupledRisk: noop,
    nextL1TokenInput: '', setNextL1TokenInput: noop, assigningJob: inbound,
    activeStreetTurnPair: { matchMode: 'PORT_TERMINAL_RELOAD', inboundJob: inbound, outboundJob: outbound, terminalName: 'T1' },
    isBogieAssign: false, jobs: [], vehicles: [], drivers: [], trailers: [], terminals: [], selectedJobIds: [],
    primeMoverSelectOptions: [], currentVehicleScore: null, targetTerminalLoc: { lat: 0, lng: 0, name: 'T1' }, automationConfig: {},
    selectedVehicleId: '', selectedDriverId: '', selectedTrailerId: '', resolveLinkedTrailerIdForJob: () => '', setAssigningJob: noop,
    tokenInput: '', tokenSlotStartHour: 8, formatTwoHourWindowLabel: String, formatShortHourAmPm: String, formatFullHourAmPm: String,
    getActiveJobInspectionLabels: () => [], handleConfirmAssignment: noop, submittingAssign: false,
  } as unknown as AssignFleetModalProps;
  return renderToStaticMarkup(createElement(AssignFleetModal, props));
}

describe('Dispatch window for a coupled L1', () => {
  it('shows the locked truck, driver and chassis, and asks for both tokens', () => {
    const html = render('RETURN_TO_PORT');
    for (const text of ['Coupled on L1', 'DXB-1001', 'Driver One', 'TR-1', 'L2 Drop Token', 'Next L1 Pickup Token']) expect(html).toContain(text);
    expect(html).not.toContain('Fleet360 Tractor / Prime Mover');
  });
  it('plans the next job without tokens while still unloading', () => {
    const html = render('PLAN_NEXT');
    expect(html).toContain('Plan Next Job');
    expect(html).not.toContain('Slot Start Time');
  });
  it('holds Confirm until a timing risk is accepted', () => {
    const html = render('RETURN_TO_PORT', { loading: false, blockers: [], warnings: ['DO expires soon'] });
    expect(html).toContain('Accept the timing risk');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirm</);
  });
  it('keeps the normal pickers for other jobs', () => {
    const html = render(null);
    expect(html).toContain('Fleet360 Tractor / Prime Mover');
    expect(html).not.toContain('Coupled on L1');
  });
});
