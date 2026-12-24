export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { PartnerServiceDomain } from '@prisma/client';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { OutsourceEngine } from '@/lib/exchange/outsource-engine';
import { MarketplaceService } from '@/lib/exchange/marketplace-service';

import { bestEffortInTx } from '@/lib/db/best-effort';
import { notifyIncidentLiveChanged } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
/**
 * Full incident lifecycle: REPORTED → UNDER_INVESTIGATION / INVESTIGATING → ESCALATED → RESOLVED → CLOSED
 *
 * PATCH /api/incidents/:id  — advance status, add notes, escalate, or outsource recovery to Exchange
 * GET   /api/incidents/:id  — full incident detail with notes, AI triage assessment, and linked ambulance call
 */

const VALID_STATUS = ['REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED', 'CLOSED'];

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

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

        await tx.$executeRawUnsafe(
          `UPDATE operations.incidents
              SET status = 'IN_PROGRESS', updated_at = NOW()
            WHERE id = $1 AND tenant_id::text = $2`,
          params.id,
          tenantId,
        );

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
          status: 'IN_PROGRESS',
          exchangeRequest: {
            id: rfq.id,
            requestNumber: rfq.requestNumber,
            opportunityId: opportunity.id,
          },
        });
      }

      if (action === 'transition' || (!action && body.status)) {
        const status          = body.status;
        const resolvedBy      = body.resolvedBy;
        const resolutionNotes = body.resolutionNotes;
        const escalationLevel = body.escalationLevel;
        const assignedTo      = body.assignedTo;

        if (!status || !VALID_STATUS.includes(status)) {
          return NextResponse.json({ error: `Invalid status. Allowed: ${VALID_STATUS.join(', ')}` }, { status: 400 });
        }

        const setClauses: string[] = ['status = $2', 'updated_at = NOW()'];
        const values: unknown[] = [params.id, status];

        if (status === 'RESOLVED' || status === 'CLOSED') {
          setClauses.push('resolved_at = NOW()');
        }
        if (status === 'ESCALATED') {
          setClauses.push('escalated_at = NOW()');
        }
        if (status === 'UNDER_INVESTIGATION') {
          setClauses.push('investigation_started_at = NOW()');
        }
        if (resolvedBy)      { values.push(resolvedBy);      setClauses.push(`resolved_by = $${values.length}`); }
        if (resolutionNotes) { values.push(resolutionNotes); setClauses.push(`resolution_notes = $${values.length}`); }
        if (escalationLevel) { values.push(escalationLevel); setClauses.push(`escalation_level = $${values.length}`); }
        if (assignedTo)      { values.push(assignedTo);      setClauses.push(`assigned_to = $${values.length}`); }

        values.push(tenantId);
        const updated = await tx.$executeRawUnsafe(
          `UPDATE operations.incidents SET ${setClauses.join(', ')}
            WHERE id = $1 AND tenant_id::text = $${values.length}`,
          ...values,
        );
        if (updated === 0) {
          return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
        }

        const noteContent = resolutionNotes
          ? `Status changed to ${status}. ${resolutionNotes}`
          : `Status changed to ${status}${assignedTo ? ` — Assigned to ${assignedTo}` : ''}`;

        await tx.$executeRawUnsafe(
          `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id)
           VALUES ($1, $2, $3, $4, $5)`,
          params.id,
          status === 'ESCALATED' ? 'ESCALATION' : status === 'RESOLVED' ? 'RESOLUTION' : 'UPDATE',
          noteContent,
          resolvedBy || assignedTo || 'System',
          tenantId,
        );

        return NextResponse.json({ success: true, id: params.id, status });
      }

      if (action === 'update_details') {
        const { severity, description, location } = body;
        const setClauses: string[] = ['updated_at = NOW()'];
        const values: unknown[] = [params.id];
        if (severity)    { values.push(severity);    setClauses.push(`severity = $${values.length}`); }
        if (description) { values.push(description); setClauses.push(`description = $${values.length}`); }
        if (location)    { values.push(location);    setClauses.push(`location = $${values.length}`); }
        values.push(tenantId);
        const updated = await tx.$executeRawUnsafe(
          `UPDATE operations.incidents SET ${setClauses.join(', ')}
            WHERE id = $1 AND tenant_id::text = $${values.length}`,
          ...values,
        );
        if (updated === 0) {
          return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
        }
        return NextResponse.json({ success: true });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    } catch (err) {
      console.error('[incidents PATCH]', err);
      return NextResponse.json({ error: 'Failed to update incident' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.updated', { incidentId: params.id });
  }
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
                COALESCE(v.plate_number, v.license_plate, v.registration_no) AS vehicle_plate,
                COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name
           FROM operations.incidents i
           LEFT JOIN vehicles v ON v.id::text = i.vehicle_id::text AND v.tenant_id::text = $2
           LEFT JOIN drivers d  ON d.id::text = i.driver_id::text  AND d.tenant_id::text = $2
          WHERE i.id::text = $1 AND i.tenant_id::text = $2 LIMIT 1`,
        params.id,
        tenantId,
      );
      if (!incident) return NextResponse.json({ error: 'Not found' }, { status: 404 });

      type NoteRow = { id: string; note_type: string; content: string; author: string | null; created_at: string };
      const notes =
        (await bestEffortInTx(tx, 'incidents.GET.notes', () =>
          tx.$queryRawUnsafe<NoteRow[]>(
            `SELECT id, note_type, content, author, created_at
               FROM incident_notes
              WHERE incident_id::text = $1 AND (tenant_id IS NULL OR tenant_id = $2)
              ORDER BY created_at ASC`,
            params.id,
            tenantId,
          ),
        )) ?? [];

      type TriageRow = {
        id: string;
        reported_severity: string | null;
        ai_severity: string;
        severity_changed: boolean;
        triage_score: number;
        nearest_unit_id: string | null;
        nearest_unit_code: string | null;
        nearest_unit_eta_min: number | null;
        dispatch_priority: string;
        ai_recommendation: string | null;
        risk_factors: unknown;
        actions_suggested: unknown;
        status: string;
        assessed_at: Date | string | null;
      };
      const triageRows = await bestEffortInTx(tx, 'incidents.GET.triage', () =>
        tx.$queryRawUnsafe<TriageRow[]>(
          `SELECT id::text, reported_severity, ai_severity, severity_changed,
                  triage_score::float8, nearest_unit_id, nearest_unit_code,
                  nearest_unit_eta_min, dispatch_priority, ai_recommendation,
                  risk_factors, actions_suggested, status, assessed_at
             FROM incident_triage_assessments
            WHERE incident_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)
            LIMIT 1`,
          params.id,
          tenantId,
        ),
      );
      const rawTriage = triageRows?.[0] ?? null;
      const triageAssessment = rawTriage
        ? {
            id: rawTriage.id,
            reportedSeverity: rawTriage.reported_severity,
            aiSeverity: rawTriage.ai_severity,
            severityChanged: Boolean(rawTriage.severity_changed),
            triageScore: Number(rawTriage.triage_score ?? 0),
            nearestUnitId: rawTriage.nearest_unit_id,
            nearestUnitCode: rawTriage.nearest_unit_code,
            nearestUnitEtaMin: rawTriage.nearest_unit_eta_min,
            dispatchPriority: rawTriage.dispatch_priority,
            aiRecommendation: rawTriage.ai_recommendation,
            riskFactors: Array.isArray(rawTriage.risk_factors) ? rawTriage.risk_factors : [],
            actionsSuggested: Array.isArray(rawTriage.actions_suggested) ? rawTriage.actions_suggested : [],
            status: rawTriage.status,
            assessedAt: rawTriage.assessed_at instanceof Date ? rawTriage.assessed_at.toISOString() : rawTriage.assessed_at,
          }
        : null;

      type LinkedCallRow = {
        id: string; call_no: string; status: string; priority: string;
        dispatch_job_id?: string | null; vehicle_plate?: string | null;
      };
      const linkedCallRows = await bestEffortInTx(tx, 'incidents.GET.linkedCall', () =>
        tx.$queryRawUnsafe<LinkedCallRow[]>(
          `SELECT c.id::text, c.call_no, c.status, c.priority, c.dispatch_job_id::text,
                  v.plate_number AS vehicle_plate
             FROM ambulance_calls c
             LEFT JOIN vehicles v ON v.id::text = c.vehicle_id AND v.tenant_id::text = $2
            WHERE (c.incident_id = $1 OR c.id::text = $3)
              AND c.tenant_id = $2
            ORDER BY c.call_received_at DESC
            LIMIT 1`,
          params.id,
          tenantId,
          String(incident.ambulance_call_id ?? ''),
        ),
      );
      const linkedAmbulanceCall = linkedCallRows?.[0]
        ? {
            id: linkedCallRows[0].id,
            callNo: linkedCallRows[0].call_no,
            status: linkedCallRows[0].status,
            priority: linkedCallRows[0].priority,
            dispatchJobId: linkedCallRows[0].dispatch_job_id ?? null,
            vehiclePlate: linkedCallRows[0].vehicle_plate ?? null,
          }
        : null;

      // P1 summary counts: evidence vault, RCA status, open CAPA tasks
      const [evCountRows, rcaRows, capaCountRows] = await Promise.all([
        bestEffortInTx(tx, 'incidents.GET.evidenceCount', () =>
          tx.$queryRawUnsafe<Array<{ cnt: bigint }>>(
            `SELECT COUNT(*) AS cnt FROM incident_evidence WHERE incident_id = $1 AND tenant_id = $2`,
            params.id,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'incidents.GET.rcaSummary', () =>
          tx.$queryRawUnsafe<Array<{ preventability: string; primary_cause: string | null }>>(
            `SELECT preventability, primary_cause FROM incident_rca WHERE incident_id = $1 AND tenant_id = $2 LIMIT 1`,
            params.id,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'incidents.GET.openCapaCount', () =>
          tx.$queryRawUnsafe<Array<{ open_cnt: bigint; total_cnt: bigint }>>(
            `SELECT
               COUNT(*) FILTER (WHERE status NOT IN ('VERIFIED')) AS open_cnt,
               COUNT(*) AS total_cnt
             FROM incident_capa_actions
            WHERE incident_id = $1 AND tenant_id = $2`,
            params.id,
            tenantId,
          ),
        ),
      ]);

      return NextResponse.json({
        ...incident,
        incident_date: (incident.incident_date as Date)?.toISOString?.() ?? incident.incident_date,
        created_at:    (incident.created_at    as Date)?.toISOString?.() ?? incident.created_at,
        updated_at:    (incident.updated_at    as Date)?.toISOString?.() ?? incident.updated_at,
        sla_deadline:  (incident.sla_deadline  as Date)?.toISOString?.() ?? incident.sla_deadline ?? null,
        sla_breached_at: (incident.sla_breached_at as Date)?.toISOString?.() ?? incident.sla_breached_at ?? null,
        notes,
        triageAssessment,
        linkedAmbulanceCall,
        evidenceCount: Number(evCountRows?.[0]?.cnt ?? 0),
        rcaSummary: rcaRows?.[0]
          ? { preventability: rcaRows[0].preventability, primaryCause: rcaRows[0].primary_cause }
          : null,
        openCapaCount: Number(capaCountRows?.[0]?.open_cnt ?? 0),
        totalCapaCount: Number(capaCountRows?.[0]?.total_cnt ?? 0),
      });
    } catch (err) {
      console.error('[incidents GET/:id]', err);
      return NextResponse.json({ error: 'Failed to fetch incident' }, { status: 500 });
    }
  });
}
