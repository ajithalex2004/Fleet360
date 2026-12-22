/**
 * What a driver can do with an incident job on the driver app, by the
 * dispatch's current stage (IMS guide 1, steps 4-9). Pure.
 */
import { canReject, nextDispatchStages, type DispatchStatus } from '@/lib/incidents/dispatch-lifecycle';

export const DRIVER_ACTIONS = {
  accept:           { to: 'ACCEPTED',                   label: 'Accept job' },
  reject:           { to: 'REJECTED',                   label: 'Reject job' },
  start:            { to: 'MOVING',                     label: 'Start moving' },
  reached:          { to: 'REACHED_LOCATION',           label: 'Reached location' },
  request_external: { to: 'EXTERNAL_SERVICE_REQUESTED', label: 'Request external help' },
  external_reached: { to: 'EXTERNAL_SERVICE_REACHED',   label: 'External help arrived' },
  complete:         { to: 'COMPLETED',                  label: 'Complete job' },
} as const satisfies Record<string, { to: DispatchStatus; label: string }>;

export type DriverAction = keyof typeof DRIVER_ACTIONS;

/** Actions available to the driver for a dispatch in `status`, in button order. */
export function driverActionsFor(status: string): DriverAction[] {
  const next = nextDispatchStages(status) as string[];
  const out = (Object.keys(DRIVER_ACTIONS) as DriverAction[]).filter((a) => {
    if (a === 'reject') return canReject(status);
    return next.includes(DRIVER_ACTIONS[a].to);
  });
  // A driver accepts a job; "job received" is recorded by the app itself.
  return out;
}

export function isDriverAction(v: unknown): v is DriverAction {
  return typeof v === 'string' && v in DRIVER_ACTIONS;
}
