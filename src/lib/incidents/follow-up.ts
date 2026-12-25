/**
 * Work an incident change starts once it is saved: staff messages, the
 * driver's alert and the AI triage. It runs after the response has gone out,
 * so reporting or dispatching is never slowed down or failed by it.
 *
 * Call these after the transaction has returned, never inside it: a change
 * that rolls back must not announce itself.
 */
import { after } from 'next/server';
import { runOutsideRlsScope, runWithTenantContext } from '@/lib/rls-scope';
import { CALL_STATUS_EVENT, type CallStatus } from '@/lib/ambulance/call-lifecycle';
import { tenantHasModule } from '@/lib/module-policies';

function runAfterResponse(tenantId: string, label: string, work: () => Promise<unknown>): void {
  const run = async () => {
    try {
      await runOutsideRlsScope(() => runWithTenantContext(tenantId, work));
    } catch (err) {
      console.error(`[incident-follow-up] ${label} failed:`, err);
    }
  };
  try {
    after(run);
  } catch {
    // Not inside a request (a background job): just run it.
    void run();
  }
}

/** Assesses this one incident, under the usual AI budget and policy checks. */
async function triageIncident(tenantId: string, incidentId: string): Promise<void> {
  const { startRun } = await import('@/lib/agents/orchestrator');
  const run = await startRun({
    tenant_id: tenantId, agent_id: 'incident-triage', event_type: 'incident.created', entity_id: incidentId,
  });
  if (run.kind === 'rejected') console.warn(`[incident-follow-up] triage not started: ${run.result.error}`);
  else await run.settled;
}

/** A new incident: tell operations staff and start its triage. */
export function afterIncidentReported(tenantId: string, incidentId: string): void {
  runAfterResponse(tenantId, 'incident reported', async () => {
    if (!(await tenantHasModule(tenantId, 'incidents'))) return;
    const { notifyIncident } = await import('@/lib/incidents/notify');
    await Promise.allSettled([
      notifyIncident(tenantId, incidentId, 'incident.reported'),
      triageIncident(tenantId, incidentId).catch((err) => console.error('[incident-follow-up] triage failed:', err)),
    ]);
  });
}

/** An incident was completed, resolved or cancelled. */
export function afterIncidentClosed(tenantId: string, incidentId: string): void {
  runAfterResponse(tenantId, 'incident closed', async () => {
    if (!(await tenantHasModule(tenantId, 'incidents'))) return;
    const { notifyIncident } = await import('@/lib/incidents/notify');
    await notifyIncident(tenantId, incidentId, 'incident.closed');
  });
}

/** A response vehicle was sent to an incident. */
export function afterVehicleDispatched(tenantId: string, dispatchId: string): void {
  runAfterResponse(tenantId, 'driver alert', async () => {
    const { notifyDispatchedDriver } = await import('@/lib/incidents/notify');
    await notifyDispatchedDriver(tenantId, dispatchId);
  });
}

/** An emergency call reached `status`. */
export function afterAmbulanceStep(tenantId: string, callId: string, status: CallStatus): void {
  const event = CALL_STATUS_EVENT[status];
  if (!event) return;
  runAfterResponse(tenantId, `ambulance ${status}`, async () => {
    const { notifyAmbulanceStep } = await import('@/lib/incidents/notify');
    await notifyAmbulanceStep(tenantId, callId, event);
  });
}
