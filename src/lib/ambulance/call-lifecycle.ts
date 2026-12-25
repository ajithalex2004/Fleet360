/**
 * Emergency call lifecycle (ambulance_calls.status). Pure.
 *
 *   CALL_RECEIVED → DISPATCHED → [EN_ROUTE →] ON_SCENE → TRANSPORTING
 *     → AT_HOSPITAL → CLEARED
 *
 * EN_ROUTE is optional: a dispatched ambulance may go straight to ON_SCENE.
 *
 * Response time  = DISPATCHED → ON_SCENE
 * Scene time     = ON_SCENE → TRANSPORTING
 * Transport time = TRANSPORTING → AT_HOSPITAL
 */
import type { IncidentNotificationEvent } from '@/lib/incidents/notification-events';

export const CALL_STATUSES = [
  'CALL_RECEIVED', 'DISPATCHED', 'EN_ROUTE', 'ON_SCENE', 'TRANSPORTING', 'AT_HOSPITAL', 'CLEARED',
] as const;
export type CallStatus = typeof CALL_STATUSES[number];

/** The first is the default next step. */
const NEXT: Record<CallStatus, readonly CallStatus[]> = {
  CALL_RECEIVED: ['DISPATCHED'],
  DISPATCHED:    ['ON_SCENE', 'EN_ROUTE'],
  EN_ROUTE:      ['ON_SCENE'],
  ON_SCENE:      ['TRANSPORTING'],
  TRANSPORTING:  ['AT_HOSPITAL'],
  AT_HOSPITAL:   ['CLEARED'],
  CLEARED:       [],
};

/** The status a call moves to: `to` when it is allowed from here, or the default next step. Null when not allowed. */
export function nextCallStatus(from: string, to?: string | null): CallStatus | null {
  const allowed: readonly CallStatus[] = NEXT[from as CallStatus] ?? [];
  if (!to) return allowed[0] ?? null;
  return allowed.find((s) => s === to) ?? null;
}

/** Column stamped when a call enters the status. EN_ROUTE has none. */
export const CALL_STATUS_TIMESTAMP: Partial<Record<CallStatus, string>> = {
  DISPATCHED:   'dispatched_at',
  ON_SCENE:     'on_scene_at',
  TRANSPORTING: 'transport_start_at',
  AT_HOSPITAL:  'at_hospital_at',
  CLEARED:      'cleared_at',
};

/** Admin → Settings → Notifications row for a status; the others send nothing. */
export const CALL_STATUS_EVENT: Partial<Record<CallStatus, IncidentNotificationEvent>> = {
  DISPATCHED:   'incident.dispatched',
  EN_ROUTE:     'incident.enroute',
  TRANSPORTING: 'incident.patient_pickup',
  AT_HOSPITAL:  'incident.hospital',
};

export const CALL_STATUS_LABEL: Record<CallStatus, string> = {
  CALL_RECEIVED: 'call received', DISPATCHED: 'dispatched', EN_ROUTE: 'en route', ON_SCENE: 'on scene',
  TRANSPORTING: 'has picked up the patient', AT_HOSPITAL: 'has arrived at hospital', CLEARED: 'cleared',
};

/** Whole minutes from one moment to another; null when either is missing or they are out of order. */
export function minutesBetween(from: Date | string | null | undefined, to: Date | string | null | undefined): number | null {
  if (!from || !to) return null;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 60_000) : null;
}
