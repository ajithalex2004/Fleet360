/**
 * Incident Auto-Triage Agent (P0 Stabilized — Live Event-Driven + Strict RLS)
 * ---------------------------------------------------------------------------
 * 1. Runs strictly inside `withTenantRls(prisma, event.tenant_id, ...)`
 * 2. Supports single-incident real-time triage (`event.entity_id` on `incident.created`)
 *    as well as batch scans (`manual.trigger`) across ALL active incident statuses
 * 3. Uses structured `injuries_reported` column + negation-aware NLP fallback
 * 4. Computes nearest ambulance ONLY from actual incident `lat`/`lng` (never fabricates
 *    hardcoded Downtown Dubai distances) and reads unified `vehicle_locations` + `vehicles`
 * 5. Keeps LLM `aiGateway` calls outside open DB transactions so Neon pool slots stay free
 * 6. Upserts `incident_triage_assessments` WITH `tenant_id` and routes escalations via governance
 */
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { AgentDefinition, AgentEvent, AgentRunResult, AgentRunTelemetry } from '../types';
import { classifyIncident } from './classifier';
import { aiGateway } from '../gateway';
import { submitGatedAction } from '@/lib/agents/governance/gated-actions';
import { bestEffortInTx } from '@/lib/db/best-effort';

interface IncidentRow {
  id: string;
  incident_no: string | null;
  incident_type: string;
  severity: string;
  description: string | null;
  location: string | null;
  vehicle_id: string | null;
  incident_date: string | null;
  injuries_reported: boolean | null;
  lat: number | null;
  lng: number | null;
}

interface AmbulanceRow {
  id: string;
  vehicle_code: string;
  status: string;
  current_lat: number | null;
  current_lng: number | null;
  ambulance_level: string | null;
}

const TRIAGEABLE_STATUSES = [
  'OPEN',
  'REPORTED',
  'UNDER_INVESTIGATION',
  'INVESTIGATING',
  'IN_PROGRESS',
  'ESCALATED',
];

// Haversine for proximity ranking
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) *
      Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Negation-aware clinical signal detector so text like "no injuries reported"
 * or "zero fatalities" does not cause false-positive severity escalations.
 */
export function detectTextSignal(
  description: string | null | undefined,
  kind: 'injury' | 'fatality' | 'hazmat',
): boolean {
  const text = (description ?? '').toLowerCase();
  if (!text) return false;

  if (kind === 'injury') {
    if (/\b(no|zero|without|none|0)\s+(reported\s+)?(injur|casualt|harm|wounded)/i.test(text)) {
      return false;
    }
    return /\b(injur\w*|wounded|bleeding|fracture|unconscious|hurt|casualt\w*)\b/i.test(text);
  }
  if (kind === 'fatality') {
    if (/\b(no|zero|without|none|0)\s+(reported\s+)?(fatal|death|deceased|killed)/i.test(text)) {
      return false;
    }
    return /\b(fatal\w*|deceased|died|killed|death)\b/i.test(text);
  }
  if (/\b(no|zero|without)\s+(hazmat|chemical|fuel|toxic)\s*(spill|leak)?/i.test(text)) {
    return false;
  }
  return /\b(hazmat|chemical\s*(spill|leak)|toxic\s*(fume|gas|spill)|flammable\s*spill)\b/i.test(text);
}

export function buildDeterministicTriageRecommendation(
  responseType: string,
  location: string | null,
  actionSuggested: string,
  etaMin: number | null,
): string {
  const etaNote = etaMin != null ? ` (Estimated response ETA: ${etaMin} minutes)` : '';
  return `Dispatch ${responseType} to ${location ?? 'incident scene'} immediately${etaNote}. ` +
         `${actionSuggested}. Maintain communications with driver and log operational status updates.`;
}

async function runIncidentTriage(event: AgentEvent): Promise<AgentRunResult> {
  const t0 = Date.now();
  const targetIncidentId = event.entity_id ? String(event.entity_id) : null;

  // 1. Read candidate incidents & available ambulances inside a short tenant-scoped RLS tx
  const { incidents, ambulances } = await withTenantRls(
    prisma,
    event.tenant_id,
    async (tx) => {
      const incRows =
        (await bestEffortInTx(tx, 'incident-triage.loadIncidentsFull', () =>
          targetIncidentId
            ? tx.$queryRawUnsafe<IncidentRow[]>(
                `SELECT
                   i.id::text, i.incident_no, i.incident_type, COALESCE(i.severity, 'MEDIUM') AS severity,
                   i.description, i.location, i.vehicle_id::text, i.incident_date::text,
                   i.injuries_reported, i.lat::float8, i.lng::float8
                 FROM operations.incidents i
                 WHERE i.tenant_id::text = $1
                   AND i.id::text = $2
                 LIMIT 1`,
                event.tenant_id,
                targetIncidentId,
              )
            : tx.$queryRawUnsafe<IncidentRow[]>(
                `SELECT
                   i.id::text, i.incident_no, i.incident_type, COALESCE(i.severity, 'MEDIUM') AS severity,
                   i.description, i.location, i.vehicle_id::text, i.incident_date::text,
                   i.injuries_reported, i.lat::float8, i.lng::float8
                 FROM operations.incidents i
                 LEFT JOIN incident_triage_assessments a
                   ON a.incident_id = i.id::text AND (a.tenant_id IS NULL OR a.tenant_id = $1)
                 WHERE i.tenant_id::text = $1
                   AND i.status = ANY($2::text[])
                   AND (a.id IS NULL OR i.updated_at > NOW() - INTERVAL '24 hours')
                 ORDER BY
                   CASE i.severity
                     WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 ELSE 4
                   END,
                   i.created_at DESC
                 LIMIT 50`,
                event.tenant_id,
                TRIAGEABLE_STATUSES,
              ),
        )) ??
        (await bestEffortInTx(tx, 'incident-triage.loadIncidentsBasic', () =>
          tx.$queryRawUnsafe<IncidentRow[]>(
            `SELECT
               i.id::text, i.incident_no, i.incident_type, COALESCE(i.severity, 'MEDIUM') AS severity,
               i.description, i.location, i.vehicle_id::text, i.incident_date::text,
               i.injuries_reported, NULL::float8 AS lat, NULL::float8 AS lng
             FROM operations.incidents i
             LEFT JOIN incident_triage_assessments a
               ON a.incident_id = i.id::text AND (a.tenant_id IS NULL OR a.tenant_id = $1)
             WHERE i.tenant_id::text = $1
               AND i.status = ANY($2::text[])
               AND ($3::text IS NULL OR i.id::text = $3)
               AND (a.id IS NULL OR i.updated_at > NOW() - INTERVAL '24 hours')
             ORDER BY i.created_at DESC
             LIMIT 50`,
            event.tenant_id,
            TRIAGEABLE_STATUSES,
            targetIncidentId,
          ),
        )) ??
        [];

      const ambRows =
        (await bestEffortInTx(tx, 'incident-triage.loadAmbulances', () =>
          tx.$queryRawUnsafe<AmbulanceRow[]>(
            `SELECT
               v.id::text,
               COALESCE(v.plate_number, v.vehicle_code, v.id::text) AS vehicle_code,
               v.status,
               COALESCE(vl.lat::float8, v.current_lat::float8) AS current_lat,
               COALESCE(vl.lng::float8, v.current_lng::float8) AS current_lng,
               ac.level AS ambulance_level
             FROM vehicles v
             LEFT JOIN vehicle_locations vl
               ON vl.vehicle_id = v.id::text AND (vl.tenant_id IS NULL OR vl.tenant_id = $1)
             LEFT JOIN ambulance_capabilities ac
               ON ac.vehicle_id = v.id::text AND (ac.tenant_id IS NULL OR ac.tenant_id = $1)
             WHERE v.tenant_id::text = $1
               AND v.deleted_at IS NULL
               AND v.vehicle_usage = 'AMBULANCE'
               AND v.status IN ('AVAILABLE', 'STANDBY')
             LIMIT 30`,
            event.tenant_id,
          ),
        )) ?? [];

      return { incidents: incRows, ambulances: ambRows };
    },
    { skipSessionRevocationGuard: true },
  );

  if (incidents.length === 0) {
    return {
      agentId: 'incident-triage', tenantId: event.tenant_id, eventType: event.event_type,
      status: 'COMPLETED', durationMs: Date.now() - t0,
      itemsProcessed: 0, actionsCreated: 0,
      output: { summary: 'No open incidents requiring triage.', assessments: [] },
    };
  }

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

  for (const inc of incidents) {
    try {
      // 2. Classify using structured injuries_reported first + negation-aware NLP fallback
      const injuriesReported = Boolean(inc.injuries_reported) || detectTextSignal(inc.description, 'injury');
      const fatalitiesReported = detectTextSignal(inc.description, 'fatality');
      const hazmatInvolved = detectTextSignal(inc.description, 'hazmat');

      const triage = classifyIncident({
        incidentType:       inc.incident_type,
        reportedSeverity:   inc.severity,
        description:        inc.description ?? undefined,
        injuriesReported,
        fatalitiesReported,
        hazmatInvolved,
        timeOfDay:          inc.incident_date ? new Date(inc.incident_date).getHours() : new Date().getHours(),
      });

      // 3. Find nearest ambulance ONLY when the incident has real GPS coordinates
      let nearestUnit: AmbulanceRow | null = null;
      let nearestDist = Infinity;
      const hasCoords = inc.lat != null && inc.lng != null && Number.isFinite(inc.lat) && Number.isFinite(inc.lng);

      if (hasCoords) {
        for (const amb of ambulances) {
          if (amb.current_lat == null || amb.current_lng == null) continue;
          const d = haversineKm(inc.lat!, inc.lng!, amb.current_lat, amb.current_lng);
          if (d < nearestDist) {
            nearestDist = d;
            nearestUnit = amb;
          }
        }
      } else {
        triage.riskFactors.push('Incident GPS coordinates missing — verify scene location before dispatch');
      }

      const etaMin = nearestUnit && Number.isFinite(nearestDist)
        ? Math.max(1, Math.round((nearestDist / 50) * 60))
        : null;

      let recommendation = '';
      const isHighUrgency = triage.aiSeverity === 'CRITICAL' || triage.aiSeverity === 'HIGH';

      if (!isHighUrgency) {
        recommendation = buildDeterministicTriageRecommendation(
          triage.responseTypes[0] ?? 'standard support unit',
          inc.location,
          triage.actionsSuggested[0] ?? 'Follow standard operating procedure and document damages',
          etaMin,
        );
        deterministicCount++;
        avoidedTokens += 200;
      } else {
        // LLM advisory runs outside any open DB transaction
        const incidentContext = [
          `Incident Type: ${inc.incident_type}`,
          `Reported Severity: ${inc.severity}`,
          `AI-Assessed Severity: ${triage.aiSeverity}`,
          `Location: ${inc.location ?? 'Unknown'}${hasCoords ? ` (${inc.lat!.toFixed(5)}, ${inc.lng!.toFixed(5)})` : ' (no GPS)'}`,
          `Description: ${inc.description ?? 'None provided'}`,
          `Risk Factors: ${triage.riskFactors.join(', ')}`,
          `Required Response: ${triage.responseTypes.join(', ')}`,
          `Nearest Unit: ${nearestUnit ? `${nearestUnit.vehicle_code} (${nearestUnit.ambulance_level ?? 'BLS'}, ETA ~${etaMin} min)` : hasCoords ? 'None available' : 'Unknown (missing scene GPS)'}`,
        ].join('\n');

        try {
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
          totalInputTokens += aiResp.telemetry.inputTokens ?? 0;
          totalOutputTokens += aiResp.telemetry.outputTokens ?? 0;
          totalCostAed += aiResp.telemetry.costAed ?? 0;
        } catch {
          // Graceful deterministic fallback if AI gateway is unavailable
          recommendation = buildDeterministicTriageRecommendation(
            triage.responseTypes[0] ?? 'AMBULANCE_ALS',
            inc.location,
            triage.actionsSuggested[0] ?? 'Escalate to emergency command immediately',
            etaMin,
          );
          deterministicCount++;
        }
      }

      // 4. Persist assessment + submit gated escalation strictly inside tenant RLS tx
      await withTenantRls(
        prisma,
        event.tenant_id,
        async (tx) => {
          await tx.$executeRawUnsafe(`
            INSERT INTO incident_triage_assessments (
              tenant_id, incident_id, incident_no, incident_type,
              reported_severity, ai_severity, severity_changed,
              triage_score, nearest_unit_id, nearest_unit_code,
              nearest_unit_eta_min, dispatch_priority,
              ai_recommendation, risk_factors, actions_suggested, status
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,'ASSESSED')
            ON CONFLICT (incident_id) DO UPDATE SET
              tenant_id             = EXCLUDED.tenant_id,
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
            event.tenant_id,
            inc.id, inc.incident_no, inc.incident_type,
            inc.severity, triage.aiSeverity, triage.severityChanged,
            triage.triageScore,
            nearestUnit?.id ?? null, nearestUnit?.vehicle_code ?? null,
            etaMin ?? null, triage.dispatchPriority,
            recommendation,
            JSON.stringify(triage.riskFactors),
            JSON.stringify(triage.actionsSuggested),
          );

          if (triage.severityChanged && (triage.aiSeverity === 'CRITICAL' || triage.aiSeverity === 'HIGH')) {
            const gate = await bestEffortInTx(tx, 'incident-triage.propose-escalation', () =>
              submitGatedAction(event.tenant_id, {
                agentId:     'incident-triage',
                entityType:  'INCIDENT',
                entityId:    String(inc.id),
                actionType:  'ESCALATE_INCIDENT_SEVERITY',
                title:       `Escalate incident ${inc.incident_no ?? inc.id} to ${triage.aiSeverity}`,
                description: `Reported as ${inc.severity}; AI triage assesses ${triage.aiSeverity}. ` +
                             `Risk factors: ${triage.riskFactors.join(', ') || 'none listed'}.`,
                payload:     { incidentId: String(inc.id), fromSeverity: inc.severity, toSeverity: triage.aiSeverity },
              }),
            );
            if (gate?.outcome === 'EXECUTED' && gate.result.ok) escalated++;
            else if (gate?.outcome === 'QUEUED') escalationsProposed++;
          }
        },
        { skipSessionRevocationGuard: true },
      );

      assessments.push({
        incidentId:       inc.id,
        incidentNo:       inc.incident_no,
        reportedSeverity: inc.severity,
        aiSeverity:       triage.aiSeverity,
        severityChanged:  triage.severityChanged,
        dispatchPriority: triage.dispatchPriority,
        nearestUnit:      nearestUnit?.vehicle_code ?? null,
        etaMin,
        hasCoords,
        generationMode:   isHighUrgency && aiCount > 0 ? 'AI_GATEWAY' : 'DETERMINISTIC',
        recommendation:   recommendation.slice(0, 120),
      });

      assessed++;
    } catch (err) {
      console.warn('[incident-triage] Failed assessing incident', inc.id, err);
    }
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
      summary: `Assessed ${assessed} incident(s) (${deterministicCount} deterministic, ${aiCount} emergency AI advisories); ${escalated} escalated; ${escalationsProposed} escalation(s) awaiting approval.`,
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
  description: 'Classifies incident severity with rules engine + negation-aware NLP, locates nearest ambulance from real GPS, and generates severity-tiered dispatch recommendations.',
  version:     '2.1.0',
  agentType:   'BATCH',
  subscribedEvents: ['incident.created', 'manual.trigger'],
  supportsEntityScan: true,
  run: runIncidentTriage,
};
