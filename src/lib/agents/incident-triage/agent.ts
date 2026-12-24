/**
 * Incident Auto-Triage Agent (Phase 7 Severity-Tiered Selective AI Routing)
 * --------------------------------------------------------------------------
 * 1. Fetches active (reported, open, investigating, in progress, escalated),
 *    unassessed incidents from operations.incidents
 * 2. Classifies each using the rules-engine classifier
 * 3. Locates the incident (its reported point, else its vehicle's live GPS,
 *    else its geocoded location; see ./proximity) and finds the nearest
 *    available unit
 * 4. Applies severity-tiered AI routing:
 *    - LOW / MEDIUM: Deterministic emergency protocol dispatch (0 tokens, 0ms)
 *    - CRITICAL / HIGH: aiGateway ECONOMY_TEXT emergency coordination advisory
 * 5. Upserts to incident_triage_assessments
 * 6. Escalates severity on the original incident if AI severity differs
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { hasIncidentCoordinateColumns } from '@/lib/incidents/coordinates';
import { tenantHasModule } from '@/lib/module-policies';
import { ACTIVE_STATUS_VALUES } from '@/lib/incidents/dispatch-lifecycle';
import { AgentDefinition, AgentEvent, AgentRunResult, AgentRunTelemetry } from '../types';
import { classifyIncident } from './classifier';
import { aiGateway } from '../gateway';
import { submitGatedAction } from '@/lib/agents/governance/gated-actions';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { geocode } from '@/lib/logistics/geocoder';
import { findNearestUnit, resolveIncidentPosition, type LatLng, type ResponseUnit } from './proximity';

/**
 * Statuses the agent assesses: every incident still being worked — the
 * dispatch-lifecycle statuses before COMPLETED / CANCELLED, plus the legacy
 * and Bus Ops values that mean the same (src/lib/incidents/dispatch-lifecycle.ts).
 */
export const TRIAGE_STATUSES: string[] = [...ACTIVE_STATUS_VALUES];

interface IncidentRow {
  id: string;
  incident_no: string | null;
  incident_type: string;
  severity: string;
  description: string | null;
  location: string | null;
  vehicle_id: string | null;
  incident_date: string | null;
  /** Point captured when the incident was reported (GPS / map pin), if any. */
  incident_lat: number | null;
  incident_lng: number | null;
  /** Live position of the incident's vehicle, when it has one. */
  vehicle_lat: number | null;
  vehicle_lng: number | null;
}

interface AmbulanceRow extends ResponseUnit {
  status: string;
}

export function buildDeterministicTriageRecommendation(
  responseType: string,
  location: string | null,
  actionSuggested: string,
  etaMin: number | null,
): string {
  const etaNote = etaMin ? ` (Estimated response ETA: ${etaMin} minutes)` : '';
  return `Dispatch ${responseType} to ${location ?? 'incident scene'} immediately${etaNote}. ` +
         `${actionSuggested}. Maintain communications with driver and log operational status updates.`;
}

async function runIncidentTriage(event: AgentEvent): Promise<AgentRunResult> {
  const t0 = Date.now();

  // 1. Fetch unassessed incidents. The reported point is read only once
  //    migration 20261222090000_incident_coordinates has added its columns.
  const reportedPoint = await hasIncidentCoordinateColumns(prisma)
    ? Prisma.sql`i.latitude::float8 AS incident_lat, i.longitude::float8 AS incident_lng`
    : Prisma.sql`NULL::float8 AS incident_lat, NULL::float8 AS incident_lng`;
  // incident.created names the new incident: assess that one only, not every
  // open incident again each time somebody reports one.
  const onlyNew = event.event_type === 'incident.created' && event.entity_id
    ? Prisma.sql`AND i.id::text = ${event.entity_id}`
    : Prisma.empty;
  const incidents = await prisma.$queryRaw<IncidentRow[]>`
    SELECT
      i.id::text, i.incident_no, i.incident_type, i.severity,
      i.description, i.location, i.vehicle_id::text, i.incident_date::text,
      iv.current_lat::float8 AS vehicle_lat, iv.current_lng::float8 AS vehicle_lng,
      ${reportedPoint}
    FROM operations.incidents i
    LEFT JOIN incident_triage_assessments a ON a.incident_id = i.id::text
    LEFT JOIN vehicles iv ON iv.id::text = i.vehicle_id::text AND iv.tenant_id::text = i.tenant_id::text
    WHERE i.tenant_id::text = ${event.tenant_id}
      AND i.status = ANY(${TRIAGE_STATUSES}::text[])
      AND (a.id IS NULL OR i.updated_at > NOW() - INTERVAL '24 hours')
      ${onlyNew}
    ORDER BY
      CASE i.severity
        WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 ELSE 4
      END,
      i.created_at DESC
    LIMIT 50
  `.catch(() => [] as IncidentRow[]);

  if (incidents.length === 0) {
    return {
      agentId: 'incident-triage', tenantId: event.tenant_id, eventType: event.event_type,
      status: 'COMPLETED', durationMs: Date.now() - t0,
      itemsProcessed: 0, actionsCreated: 0,
      output: { summary: 'No open incidents requiring triage.', assessments: [] },
    };
  }

  // 2. Fetch available ambulance / response units. Ambulances belong to the
  //    Ambulance Management module: a tenant without it gets triage without
  //    a nearest-unit suggestion. (Errors count as having it, as before.)
  const hasAmbulanceModule = await tenantHasModule(event.tenant_id, 'ambulance-mgmt');
  const ambulances = !hasAmbulanceModule ? [] as AmbulanceRow[] : await prisma.$queryRaw<AmbulanceRow[]>`
    SELECT v.id::text, v.vehicle_code, v.status,
           v.current_lat::float8, v.current_lng::float8
    FROM vehicles v
    WHERE v.tenant_id = ${event.tenant_id}
      AND v.vehicle_usage = 'AMBULANCE'
      AND v.status IN ('AVAILABLE', 'STANDBY')
    LIMIT 20
  `.catch(() => [] as AmbulanceRow[]);

  let assessed = 0;
  let escalated = 0;
  let escalationsProposed = 0;
  let deterministicCount = 0;
  let aiCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostAed = 0;
  let avoidedTokens = 0;

  const assessments: Record<string, unknown>[] = [];
  const geocodeCache = new Map<string, LatLng | null>();

  for (const inc of incidents) {
    try {
      // 3. Classify
      const triage = classifyIncident({
        incidentType:       inc.incident_type,
        reportedSeverity:   inc.severity,
        description:        inc.description ?? undefined,
        injuriesReported:   (inc.description ?? '').toLowerCase().includes('injur'),
        fatalitiesReported: (inc.description ?? '').toLowerCase().includes('fatal'),
        hazmatInvolved:     (inc.description ?? '').toLowerCase().includes('hazmat') ||
                            (inc.description ?? '').toLowerCase().includes('chemical'),
        timeOfDay:          inc.incident_date ? new Date(inc.incident_date).getHours() : new Date().getHours(),
      });

      // 4. Locate the incident and find the nearest unit to it. With no
      //    position there is no nearest unit or ETA (never a guess).
      const position = await resolveIncidentPosition(inc, event.tenant_id, geocode, geocodeCache);
      const nearest = findNearestUnit(position, ambulances);
      const nearestUnit = nearest?.unit ?? null;
      const etaMin = nearest?.etaMin ?? null;
      const unitNote = !hasAmbulanceModule
        ? 'Ambulance Management is not enabled for this tenant — no unit lookup'
        : !position
        ? 'Incident position unknown (no reported point, no vehicle GPS fix, and the location could not be geocoded) — nearest unit not determined'
        : !nearestUnit
          ? 'No available unit with a known position'
          : `${nearestUnit.vehicle_code}, ${nearest!.distanceKm.toFixed(1)} km away (ETA ~${etaMin} min)`;

      let recommendation = '';
      const isHighUrgency = triage.aiSeverity === 'CRITICAL' || triage.aiSeverity === 'HIGH';

      if (!isHighUrgency) {
        // Deterministic protocol recommendation (0 tokens, 0ms latency)
        recommendation = buildDeterministicTriageRecommendation(
          triage.responseTypes[0] ?? 'standard support unit',
          inc.location,
          triage.actionsSuggested[0] ?? 'Follow standard operating procedure and document damages',
          etaMin,
        );
        if (!position && hasAmbulanceModule) recommendation += ' Confirm the exact incident location to identify the nearest unit.';
        deterministicCount++;
        avoidedTokens += 200;
      } else {
        // AI Advisory for high/critical incidents
        const incidentContext = [
          `Incident Type: ${inc.incident_type}`,
          `Reported Severity: ${inc.severity}`,
          `AI-Assessed Severity: ${triage.aiSeverity}`,
          `Location: ${inc.location ?? 'Unknown'}`,
          `Description: ${inc.description ?? 'None provided'}`,
          `Risk Factors: ${triage.riskFactors.join(', ')}`,
          `Required Response: ${triage.responseTypes.join(', ')}`,
          `Nearest Unit: ${unitNote}`,
        ].join('\n');

        const aiResp = await aiGateway.chat(
          [
            {
              role: 'system',
              content:
                'You are an emergency dispatch coordinator for a fleet management company in the UAE. ' +
                'Provide a concise 2-3 sentence dispatch recommendation for this critical incident. ' +
                'Be direct and actionable. Include what unit to dispatch, any immediate safety actions, and who to notify.',
            },
            {
              role: 'user',
              content: incidentContext,
            },
          ],
          {
            capabilityAlias: 'ECONOMY_TEXT',
            tenantId: event.tenant_id,
            maxTokens: 200,
          },
        );

        recommendation = aiResp.content;
        aiCount++;
        // AgentRunTelemetry's token/cost fields are all optional —
        // default to 0 when the gateway call didn't report them.
        totalInputTokens += aiResp.telemetry.inputTokens ?? 0;
        totalOutputTokens += aiResp.telemetry.outputTokens ?? 0;
        totalCostAed += aiResp.telemetry.costAed ?? 0;
      }

      // 6. Upsert assessment
      await prisma.$executeRawUnsafe(`
        INSERT INTO incident_triage_assessments (
          incident_id, incident_no, incident_type,
          reported_severity, ai_severity, severity_changed,
          triage_score, nearest_unit_id, nearest_unit_code,
          nearest_unit_eta_min, dispatch_priority,
          ai_recommendation, risk_factors, actions_suggested, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,'ASSESSED')
        ON CONFLICT (incident_id) DO UPDATE SET
          ai_severity           = EXCLUDED.ai_severity,
          severity_changed      = EXCLUDED.severity_changed,
          triage_score          = EXCLUDED.triage_score,
          nearest_unit_id       = EXCLUDED.nearest_unit_id,
          nearest_unit_code     = EXCLUDED.nearest_unit_code,
          nearest_unit_eta_min  = EXCLUDED.nearest_unit_eta_min,
          dispatch_priority     = EXCLUDED.dispatch_priority,
          ai_recommendation     = EXCLUDED.ai_recommendation,
          risk_factors          = EXCLUDED.risk_factors,
          actions_suggested     = EXCLUDED.actions_suggested,
          status                = 'ASSESSED',
          updated_at            = NOW()
      `,
        inc.id, inc.incident_no, inc.incident_type,
        inc.severity, triage.aiSeverity, triage.severityChanged,
        triage.triageScore,
        nearestUnit?.id ?? null, nearestUnit?.vehicle_code ?? null,
        etaMin ?? null, triage.dispatchPriority,
        recommendation,
        JSON.stringify(triage.riskFactors),
        JSON.stringify(triage.actionsSuggested),
      );

      // 7. Propose escalating the live incident if severity upgraded. The
      //    change goes through the governance gate (gated-actions.ts): it is
      //    applied now only when the tenant's policy allows L4, otherwise it
      //    waits in the approval queue. It used to be written directly, with
      //    its failure swallowed.
      if (triage.severityChanged && (triage.aiSeverity === 'CRITICAL' || triage.aiSeverity === 'HIGH')) {
        const gate = await bestEffortInTx(prisma, 'incident-triage.propose-escalation', () =>
          submitGatedAction(event.tenant_id, {
            agentId:     'incident-triage',
            entityType:  'INCIDENT',
            entityId:    String(inc.id),
            actionType:  'ESCALATE_INCIDENT_SEVERITY',
            title:       `Escalate incident ${inc.incident_no ?? inc.id} to ${triage.aiSeverity}`,
            description: `Reported as ${inc.severity}; AI triage assesses ${triage.aiSeverity}. ` +
                         `Risk factors: ${triage.riskFactors.join(', ') || 'none listed'}.`,
            payload:     { incidentId: String(inc.id), fromSeverity: inc.severity, toSeverity: triage.aiSeverity },
          }));
        if (gate?.outcome === 'EXECUTED' && gate.result.ok) escalated++;
        else if (gate?.outcome === 'QUEUED') escalationsProposed++;
      }

      assessments.push({
        incidentId:       inc.id,
        incidentNo:       inc.incident_no,
        reportedSeverity: inc.severity,
        aiSeverity:       triage.aiSeverity,
        severityChanged:  triage.severityChanged,
        dispatchPriority: triage.dispatchPriority,
        nearestUnit:      nearestUnit?.vehicle_code ?? null,
        etaMin,
        positionSource:   position?.source ?? null,
        generationMode:   isHighUrgency ? 'AI_GATEWAY' : 'DETERMINISTIC',
        recommendation:   recommendation.slice(0, 100) + '…',
      });

      assessed++;
    } catch { /* skip failed incident */ }
  }

  const telemetry: AgentRunTelemetry = {
    modelAlias: aiCount > 0 ? 'ECONOMY_TEXT' : 'DETERMINISTIC_RULES',
    modelProvider: aiCount > 0 ? 'openai' : 'deterministic',
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    costAed: totalCostAed,
    estimatedSavingsAed: (avoidedTokens / 1000) * 0.005 * 3.6725,
    businessOutcome: escalated > 0 ? 'SLA_BREACH_PREVENTED' : 'NO_ACTION_REQUIRED',
  };

  return {
    agentId: 'incident-triage', tenantId: event.tenant_id, eventType: event.event_type,
    status: 'COMPLETED', durationMs: Date.now() - t0,
    itemsProcessed: incidents.length, actionsCreated: assessed,
    telemetry,
    output: {
      summary: `Assessed ${assessed} incidents (${deterministicCount} deterministic, ${aiCount} emergency AI advisories); ${escalated} escalated to critical/high; ${escalationsProposed} escalation(s) awaiting approval.`,
      assessed,
      escalated,
      escalationsProposed,
      deterministicCount,
      aiCount,
      avoidedTokens,
      assessments,
    },
  };
}

export const INCIDENT_TRIAGE_AGENT: AgentDefinition = {
  id:          'incident-triage',
  name:        'Incident Auto-Triage Agent',
  description: 'Classifies incident severity with rules engine, finds nearest ambulance, and generates severity-tiered dispatch recommendations.',
  version:     '2.0.0',
  agentType:   'BATCH',
  subscribedEvents: ['incident.created', 'manual.trigger'],
  supportsEntityScan: true,
  run: runIncidentTriage,
};
