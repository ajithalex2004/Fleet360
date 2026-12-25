export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { PartnerServiceDomain } from '@prisma/client';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { OutsourceEngine } from '@/lib/exchange/outsource-engine';
import { MarketplaceService } from '@/lib/exchange/marketplace-service';
import { toTriageView, jsonStringField, type TriageDbRow } from '@/lib/incidents/triage-view';
import {
  addIncidentNote, dispatchAvailable, dispatchJson, listAmbulanceCalls, listAmbulanceStages, listDispatches, moveDispatch, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import { updateIncidentDetails } from '@/lib/incidents/update';
import { MEDICAL_INCIDENT, createAmbulanceCallForIncident } from '@/lib/incidents/create';
import { vehicleTypeName } from '@/lib/incidents/contact';
import { tenantHasModule } from '@/lib/module-policies';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { afterIncidentClosed } from '@/lib/incidents/follow-up';
import {
  ambulanceCallStage, canCancelIncident, incidentActions, isOpenDispatch, normalizeIncidentStatus,
} from '@/lib/incidents/dispatch-lifecycle';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
/**
 * One incident. Its status follows the dispatch lifecycle
 * (src/lib/incidents/dispatch-lifecycle.ts): NEW until a vehicle is
 * dispatched, then the furthest stage its vehicles have reached, COMPLETED
 * when they all finish, or CANCELLED. Dispatching and per-vehicle updates
 * live in ./dispatches.
 *
 * PATCH /api/incidents/:id
 *   { action: 'update_details', ...fields of the report form }           — Modify (NEW incidents only)
 *   { action: 'cancel', reason, note? }                                  — Cancel (until a vehicle reaches the site)
 *   { action: 'outsource_recovery', recoveryType?, destinationWorkshop? } — external recovery via the Exchange
 * GET   /api/incidents/:id  — detail with notes, triage, dispatches and the actions that apply
 */

async function loadStatus(
  tx: { $queryRawUnsafe: <T>(sql: string, ...v: unknown[]) => Promise<T> },
  id: string, tenantId: string,
): Promise<string | null | undefined> {
  const rows = await tx.$queryRawUnsafe<Array<{ status: string | null }>>(
    `SELECT status FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`, id, tenantId,
  );
  return rows.length ? rows[0].status : undefined;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  let closed = false;
  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const { action } = body;

      if (action === 'outsource_recovery') {
        type IncidentLookupRow = {
          id: string;
          incident_no: string | null;
          incident_type: string | null;
          severity: string | null;
          description: string | null;
          location: string | null;
        };
        const [inc] = await tx.$queryRawUnsafe<IncidentLookupRow[]>(
          `SELECT id, incident_no, incident_type, severity, description, location
             FROM operations.incidents
            WHERE id = $1 AND tenant_id::text = $2
            LIMIT 1`,
          params.id,
          tenantId,
        );
        if (!inc) {
          return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
        }

        const recoveryType = typeof body.recoveryType === 'string' && body.recoveryType.trim()
          ? body.recoveryType.trim()
          : 'FLATBED';
        const destinationWorkshop = typeof body.destinationWorkshop === 'string' && body.destinationWorkshop.trim()
          ? body.destinationWorkshop.trim()
          : 'Central Fleet Workshop';
        const pickupLocation = inc.location || 'Roadside Incident Location';

        const actorUserId = req.headers.get('x-user-id') || 'system';
        const rfq = await OutsourceEngine.createOutsourceRequest({
          tenantId,
          domain: PartnerServiceDomain.RECOVERY,
          sourceReferenceType: 'RECOVERY_INCIDENT',
          sourceReferenceId: params.id,
          serviceDate: new Date().toISOString().slice(0, 10),
          pickupTime: inc.severity === 'CRITICAL' ? 'Immediate Dispatch' : new Date().toTimeString().slice(0, 5),
          pickupLocation,
          dropoffLocation: destinationWorkshop,
          requiredCapacity: 1,
          vehicleTypeRequired: recoveryType,
          specialInstructions: inc.description || `Incident ${inc.incident_no || params.id} (${inc.incident_type})`,
          invitedPartnerIds: Array.isArray(body.partnerIds) ? (body.partnerIds as string[]) : [],
          createdByUserId: actorUserId,
        });

        const opportunity = await MarketplaceService.publishOpportunity({
          outsourceRequestId: rfq.id,
          tenantId,
          createdByUserId: actorUserId,
          requirementsPayload: {
            recoveryType,
            urgency: inc.severity === 'CRITICAL' ? 'EMERGENCY_HIGHWAY' : 'URGENT',
            destinationWorkshop,
          },
        });

        // The vehicle on site now waits for the external recovery service.
        let status = normalizeIncidentStatus(await loadStatus(tx, params.id, tenantId));
        if (await dispatchAvailable(tx)) {
          const onSite = (await listDispatches(tx, tenantId, params.id)).find((d) => d.status === 'REACHED_LOCATION');
          if (onSite) {
            await moveDispatch(tx, {
              tenantId, dispatch: onSite, to: 'EXTERNAL_SERVICE_REQUESTED',
              by: req.headers.get('x-user-id') || 'Dispatch Desk',
              externalResource: `Recovery via Exchange (RFQ ${rfq.requestNumber}, ${recoveryType})`,
            });
            status = normalizeIncidentStatus(await syncIncidentStatus(tx, tenantId, params.id));
          }
        }

        await tx.$executeRawUnsafe(
          `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id)
           VALUES ($1, 'UPDATE', $2, $3, $4)`,
          params.id,
          `Outsourced roadside recovery to Private Partner Exchange Network (RFQ ${rfq.requestNumber} · ${recoveryType} → ${destinationWorkshop})`,
          req.headers.get('x-user-id') || 'Dispatch Desk',
          tenantId,
        );

        return NextResponse.json({
          success: true,
          id: params.id,
          status,
          exchangeRequest: {
            id: rfq.id,
            requestNumber: rfq.requestNumber,
            opportunityId: opportunity.id,
          },
        });
      }

      if (action === 'cancel') {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        if (!reason) return NextResponse.json({ error: 'A reason is required to cancel the incident' }, { status: 400 });
        const current = await loadStatus(tx, params.id, tenantId);
        if (current === undefined) return NextResponse.json({ error: 'Incident not found' }, { status: 404 });

        const withDispatch = await dispatchAvailable(tx);
        const dispatches = withDispatch ? await listDispatches(tx, tenantId, params.id) : [];
        const calls = await listAmbulanceCalls(tx, tenantId, params.id);
        const ambulances = calls.map((c) => ambulanceCallStage(c.status)).filter((s) => s !== null);
        if (!canCancelIncident(current ?? '', [...dispatches.map((d) => d.status), ...ambulances])) {
          return NextResponse.json({
            error: 'Only an incident no vehicle has reached yet can be cancelled',
          }, { status: 409 });
        }
        const by = req.headers.get('x-user-name') || req.headers.get('x-user-id') || 'Dispatcher';
        for (const d of dispatches.filter((x) => isOpenDispatch(x.status))) {
          await moveDispatch(tx, { tenantId, dispatch: d, to: 'CANCELLED', by, reason });
        }
        const fullReason = note ? `${reason} — ${note}` : reason;
        await tx.$executeRawUnsafe(
          withDispatch
            ? `UPDATE operations.incidents SET status = 'CANCELLED', cancelled_at = NOW(), cancel_reason = $3, updated_at = NOW()
                WHERE id::text = $1 AND tenant_id::text = $2`
            : `UPDATE operations.incidents SET status = 'CANCELLED', updated_at = NOW()
                WHERE id::text = $1 AND tenant_id::text = $2`,
          ...(withDispatch ? [params.id, tenantId, fullReason] : [params.id, tenantId]),
        );
        await addIncidentNote(tx, {
          tenantId, incidentId: params.id, author: by, type: 'UPDATE',
          content: `Incident cancelled: ${fullReason}${dispatches.some((d) => isOpenDispatch(d.status))
            ? ` (dispatch cancelled for ${dispatches.filter((d) => isOpenDispatch(d.status)).map(vehicleLabel).join(', ')})` : ''}`,
        });
        // Cancelling the incident does not stop an ambulance: its desk decides.
        const openCalls = calls.filter((c) => c.status !== 'CLEARED').map((c) => c.call_no);
        if (openCalls.length > 0) {
          await addIncidentNote(tx, {
            tenantId, incidentId: params.id, author: 'System',
            content: `Ambulance call ${openCalls.join(', ')} is still open. Clear it in Ambulance Management if it is not needed.`,
          });
        }
        closed = true;
        return NextResponse.json({ success: true, id: params.id, status: 'CANCELLED' });
      }

      if (action === 'update_details') {
        const by = req.headers.get('x-user-name') || req.headers.get('x-user-id') || 'Dispatcher';
        const r = await updateIncidentDetails(tx, { tenantId, incidentId: params.id, by, body });
        if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
        // Now a medical emergency: request the ambulance the report did not.
        const inc = r.incident;
        if (inc.incidentType === MEDICAL_INCIDENT && inc.previousType !== MEDICAL_INCIDENT
          && await tenantHasModule(tenantId, 'ambulance-mgmt')
          && (await listAmbulanceCalls(tx, tenantId, params.id)).length === 0) {
          await bestEffortInTx(tx, 'incidents.ambulance-call', () => createAmbulanceCallForIncident(tx, {
            tenantId, incidentId: params.id, incidentNo: inc.incidentNo, severity: inc.severity, description: inc.description,
            location: inc.location, point: inc.point, callerMobile: inc.callerMobile,
          }));
        }
        return NextResponse.json({ success: true });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    } catch (err) {
      console.error('[incidents PATCH]', err);
      return NextResponse.json({ error: 'Failed to update incident' }, { status: 500 });
    }
  });
  if (closed) afterIncidentClosed(tenantId, params.id);
  return res;
}

export async function GET(_: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      type IncidentRow = Record<string, unknown>;
      const [incident] = await tx.$queryRawUnsafe<IncidentRow[]>(
        `SELECT i.*,
                v.plate_number AS vehicle_plate,
                NULLIF(TRIM(CONCAT(d.first_name, ' ', d.last_name)), '') AS driver_name
           FROM operations.incidents i
           LEFT JOIN vehicles v ON v.id = i.vehicle_id
           LEFT JOIN drivers d  ON d.id = i.driver_id
          WHERE i.id::text = $1 AND i.tenant_id::text = $2 LIMIT 1`,
        params.id, tenantId,
      );
      if (!incident) return NextResponse.json({ error: 'Not found' }, { status: 404 });

      type NoteRow = { id: string; note_type: string; content: string; author: string | null; created_at: string };
      const notes = await tx.$queryRawUnsafe<NoteRow[]>(
        `SELECT id, note_type, content, author, created_at
           FROM incident_notes WHERE incident_id::text = $1 ORDER BY created_at ASC`,
        params.id
      ).catch(() => [] as NoteRow[]);

      // Latest assessment written by the incident-triage agent
      // (src/lib/agents/incident-triage/agent.ts), one row per incident.
      const [triage] = await tx.$queryRawUnsafe<TriageDbRow[]>(
        `SELECT ai_severity, reported_severity, severity_changed, dispatch_priority,
                nearest_unit_code, nearest_unit_eta_min, ai_recommendation,
                risk_factors, actions_suggested, assessed_at, updated_at
           FROM incident_triage_assessments
          WHERE incident_id = $1
          LIMIT 1`,
        params.id,
      );

      // A severity escalation the agent proposed that is still waiting in
      // the governance approval queue (gated-actions.ts).
      type ApprovalRow = { id: string; payload: unknown; created_at: Date | null };
      const [pendingEscalation] = await tx.$queryRawUnsafe<ApprovalRow[]>(
        `SELECT id::text AS id, proposed_payload AS payload, created_at
           FROM agent_approvals
          WHERE tenant_id = $1 AND agent_id = 'incident-triage'
            AND entity_type = 'INCIDENT' AND entity_id = $2
            AND action_type = 'ESCALATE_INCIDENT_SEVERITY' AND status = 'PENDING'
          ORDER BY created_at DESC
          LIMIT 1`,
        tenantId,
        params.id,
      );

      // Names for the zone and the vehicle type it needs; ids alone say nothing to an operator.
      const zoneId = incident.zone_place_id as string | null | undefined;
      const typeId = incident.requested_vehicle_type_id as string | null | undefined;
      const names = !zoneId && !typeId ? null : await bestEffortInTx(tx, 'incidents.detail-names', async () => {
        const zone = zoneId ? await tx.$queryRawUnsafe<Array<{ name: string }>>(
          `SELECT name FROM spatial.places WHERE id::text = $1 AND tenant_id::text = $2`, zoneId, tenantId,
        ) : [];
        return { zone: zone[0]?.name ?? null, type: typeId ? await vehicleTypeName(tx, typeId) : null };
      });

      const withDispatch = await dispatchAvailable(tx);
      const dispatches = withDispatch ? await listDispatches(tx, tenantId, params.id) : [];
      const ambulances = await listAmbulanceStages(tx, tenantId, params.id);

      return NextResponse.json({
        ...incident,
        incident_date: (incident.incident_date as Date)?.toISOString?.() ?? incident.incident_date,
        created_at:    (incident.created_at    as Date)?.toISOString?.() ?? incident.created_at,
        updated_at:    (incident.updated_at    as Date)?.toISOString?.() ?? incident.updated_at,
        notes,
        zone_name: names?.zone ?? null,
        requested_vehicle_type: names?.type ?? null,
        status: normalizeIncidentStatus(incident.status as string | null),
        dispatch_available: withDispatch,
        dispatches: dispatches.map(dispatchJson),
        actions: incidentActions(String(incident.status ?? ''), dispatches.map((d) => d.status), ambulances),
        triage: triage ? toTriageView(triage) : null,
        pending_escalation: pendingEscalation ? {
          id: pendingEscalation.id,
          to_severity: jsonStringField(pendingEscalation.payload, 'toSeverity'),
          requested_at: pendingEscalation.created_at?.toISOString?.() ?? null,
        } : null,
      });
    } catch (err) {
      console.error('[incidents GET/:id]', err);
      return NextResponse.json({ error: 'Failed to fetch incident' }, { status: 500 });
    }
  });
}
