/**
 * Carries an ambulance call's progress to the incident it was created from
 * (ambulance_calls.incident_id): a timeline line for every step, and the
 * incident's status, which the ambulance shares with its response vehicles.
 */
import { CALL_STATUS_LABEL, type CallStatus } from '@/lib/ambulance/call-lifecycle';
import { addIncidentNote, dispatchAvailable, getIncidentState, syncIncidentStatus } from '@/lib/incidents/dispatch-db';
import { INCIDENT_STATUSES } from '@/lib/incidents/dispatch-lifecycle';

type Tx = Parameters<typeof syncIncidentStatus>[0];

/**
 * Call after the call's own status has been saved, in the same transaction.
 * Returns the incident's id when this step completed it.
 *
 * Only the timeline is written when the incident is already completed or
 * cancelled (a late ambulance step must not reopen it), or follows Bus Ops'
 * own OPEN / INVESTIGATING / RESOLVED / CLOSED workflow.
 */
export async function recordAmbulanceStep(tx: Tx, a: {
  tenantId: string; incidentId: string; callNo: string; vehicle: string | null; status: CallStatus; by: string;
}): Promise<string | null> {
  const inc = await getIncidentState(tx, a.tenantId, a.incidentId, { lock: true });
  if (!inc) return null;
  await addIncidentNote(tx, {
    tenantId: a.tenantId, incidentId: a.incidentId, author: a.by,
    content: `Ambulance ${a.vehicle ? `${a.vehicle} ` : ''}${CALL_STATUS_LABEL[a.status]} (call ${a.callNo})`,
  });
  const status = inc.status ?? '';
  const followsLifecycle = (INCIDENT_STATUSES as readonly string[]).includes(status);
  if (!followsLifecycle || status === 'COMPLETED' || status === 'CANCELLED' || !(await dispatchAvailable(tx))) return null;
  return (await syncIncidentStatus(tx, a.tenantId, a.incidentId)) === 'COMPLETED' ? a.incidentId : null;
}

/** An ambulance named after the call was already under way: a timeline line only, as no step was taken. */
export async function recordAmbulanceAssigned(tx: Tx, a: {
  tenantId: string; incidentId: string; callNo: string; vehicle: string; by: string;
}): Promise<void> {
  if (!(await getIncidentState(tx, a.tenantId, a.incidentId))) return;
  await addIncidentNote(tx, {
    tenantId: a.tenantId, incidentId: a.incidentId, author: a.by,
    content: `Ambulance ${a.vehicle} assigned (call ${a.callNo})`,
  });
}
