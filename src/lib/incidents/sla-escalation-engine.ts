/**
 * Server-Side Emergency & Incident SLA Escalation Engine (P1 Parity)
 * ------------------------------------------------------------------
 * Evaluates active Ambulance Calls & Incidents against response/resolution SLAs
 * and fires idempotent, multi-tier escalation ladders:
 *   Tier 1 (≥  75% SLA elapsed): AT_RISK Warning        → SSE + Alert Outbox
 *   Tier 2 (≥ 100% SLA elapsed): SLA BREACHED           → SSE + Alert Outbox (HIGH/CRITICAL) + Push/WhatsApp rules
 *   Tier 3 (≥ 150% SLA elapsed): COMMAND ESCALATION     → SSE + CRITICAL Alert Outbox + Command Director escalation
 *
 * Strictly multi-tenant via `withTenantRls` + idempotent unique index
 * `(tenant_id, entity_type, entity_id, escalation_tier)` so alerts never spam.
 */
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { raiseAlert } from '@/lib/alerts/raise';
import { notifyEmergencySlaEscalated } from '@/lib/realtime/publish';
import { slaMinutesForAmbulancePriority } from '@/lib/dispatch/ambulance-sync';

export type SlaEntityType = 'AMBULANCE_CALL' | 'INCIDENT' | 'DISPATCH_JOB';
export type SlaEscalationTier = 0 | 1 | 2 | 3;

export interface SlaEvaluation {
  slaTargetMin: number;
  elapsedMin: number;
  ratio: number;
  tier: SlaEscalationTier;
  label: 'OK' | 'AT_RISK' | 'BREACHED' | 'CRITICAL_OVERDUE';
  channels: string[];
}

/** Incident acknowledgement/resolution SLA targets (minutes) by severity */
export function incidentSlaTargetMinutes(severity: string | null | undefined): number {
  switch ((severity ?? '').toUpperCase()) {
    case 'CRITICAL': return 15;
    case 'HIGH':     return 60;
    case 'MEDIUM':   return 240;
    case 'LOW':
    default:         return 1440;
  }
}

/** Pure deterministic SLA evaluator (unit-testable without DB) */
export function evaluateSlaBreach(params: {
  startedAt: Date | string;
  slaTargetMin: number;
  now?: Date;
}): SlaEvaluation {
  const now = params.now ?? new Date();
  const startMs = new Date(params.startedAt).getTime();
  const target = Math.max(1, params.slaTargetMin);
  const elapsedMin = Number.isNaN(startMs)
    ? 0
    : Math.max(0, Math.round((now.getTime() - startMs) / 60_000));
  const ratio = elapsedMin / target;

  if (ratio >= 1.5) {
    return {
      slaTargetMin: target,
      elapsedMin,
      ratio,
      tier: 3,
      label: 'CRITICAL_OVERDUE',
      channels: ['SSE', 'ALERT_OUTBOX', 'PUSH', 'WHATSAPP', 'COMMAND_DIRECTOR'],
    };
  }
  if (ratio >= 1.0) {
    return {
      slaTargetMin: target,
      elapsedMin,
      ratio,
      tier: 2,
      label: 'BREACHED',
      channels: ['SSE', 'ALERT_OUTBOX', 'PUSH', 'WHATSAPP'],
    };
  }
  if (ratio >= 0.75) {
    return {
      slaTargetMin: target,
      elapsedMin,
      ratio,
      tier: 1,
      label: 'AT_RISK',
      channels: ['SSE', 'ALERT_OUTBOX'],
    };
  }
  return {
    slaTargetMin: target,
    elapsedMin,
    ratio,
    tier: 0,
    label: 'OK',
    channels: [],
  };
}

export interface SlaSweepSummary {
  tenantId: string;
  scannedCalls: number;
  scannedIncidents: number;
  newEscalations: number;
  breachesDetected: number;
  atRiskDetected: number;
  escalations: Array<{
    id: string;
    entityType: SlaEntityType;
    entityId: string;
    entityRef: string;
    priority: string;
    tier: SlaEscalationTier;
    elapsedMin: number;
    slaTargetMin: number;
  }>;
}

/**
 * Run a tenant-scoped SLA sweep over active ambulance calls (pre-scene) and
 * open fleet incidents. Records idempotent escalation rows and triggers live SSE + Alert Outbox.
 */
export async function runEmergencySlaSweepForTenant(
  tenantId: string,
  now: Date = new Date(),
): Promise<SlaSweepSummary> {
  const createdEscalations: SlaSweepSummary['escalations'] = [];
  let scannedCalls = 0;
  let scannedIncidents = 0;
  let breachesDetected = 0;
  let atRiskDetected = 0;

  await withTenantRls(
    prisma,
    tenantId,
    async (tx) => {
      // 1. Scan active ambulance calls that have NOT yet reached ON_SCENE
      type AmbRow = {
        id: string;
        call_no: string;
        priority: string;
        status: string;
        call_received_at: Date | string;
        pickup_location: string;
      };
      const calls =
        (await bestEffortInTx(tx, 'slaSweep.loadActiveCalls', () =>
          tx.$queryRawUnsafe<AmbRow[]>(
            `SELECT id::text, call_no, priority, status, call_received_at, pickup_location
               FROM ambulance_calls
              WHERE tenant_id = $1
                AND status IN ('CALL_RECEIVED', 'DISPATCHED')
              ORDER BY call_received_at ASC
              LIMIT 100`,
            tenantId,
          ),
        )) ?? [];
      scannedCalls = calls.length;

      for (const c of calls) {
        const targetMin = slaMinutesForAmbulancePriority(c.priority);
        const ev = evaluateSlaBreach({ startedAt: c.call_received_at, slaTargetMin: targetMin, now });
        if (ev.tier === 0) continue;
        if (ev.tier >= 2) breachesDetected++;
        else atRiskDetected++;

        const inserted = await bestEffortInTx(tx, 'slaSweep.insertCallEsc', () =>
          tx.$queryRawUnsafe<Array<{ id: string }>>(
            `INSERT INTO emergency_sla_escalations (
               tenant_id, entity_type, entity_id, entity_ref, priority,
               sla_target_min, elapsed_min, escalation_tier, channels_notified, status
             ) VALUES ($1, 'AMBULANCE_CALL', $2, $3, $4, $5, $6, $7, $8::jsonb, 'OPEN')
             ON CONFLICT (tenant_id, entity_type, entity_id, escalation_tier) DO NOTHING
             RETURNING id::text`,
            tenantId,
            c.id,
            c.call_no,
            c.priority,
            ev.slaTargetMin,
            ev.elapsedMin,
            ev.tier,
            JSON.stringify(ev.channels),
          ),
        );

        if (ev.tier >= 2) {
          await bestEffortInTx(tx, 'slaSweep.markCallBreached', () =>
            tx.$executeRawUnsafe(
              `UPDATE ambulance_calls
                  SET sla_breached_at = COALESCE(sla_breached_at, NOW()), updated_at = NOW()
                WHERE id = $1::uuid AND tenant_id = $2`,
              c.id,
              tenantId,
            ),
          );
        }

        if (inserted?.[0]?.id) {
          createdEscalations.push({
            id: inserted[0].id,
            entityType: 'AMBULANCE_CALL',
            entityId: c.id,
            entityRef: c.call_no,
            priority: c.priority,
            tier: ev.tier,
            elapsedMin: ev.elapsedMin,
            slaTargetMin: ev.slaTargetMin,
          });
        }
      }

      // 2. Scan active unresolved incidents
      type IncRow = {
        id: string;
        incident_no: string | null;
        severity: string | null;
        status: string | null;
        incident_type: string;
        created_at: Date | string;
        location: string | null;
      };
      const incidents =
        (await bestEffortInTx(tx, 'slaSweep.loadActiveIncidents', () =>
          tx.$queryRawUnsafe<IncRow[]>(
            `SELECT id::text, incident_no, COALESCE(severity, 'MEDIUM') AS severity,
                    status, incident_type, created_at, location
               FROM operations.incidents
              WHERE tenant_id::text = $1
                AND status IN ('REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'INVESTIGATING', 'IN_PROGRESS', 'ESCALATED')
              ORDER BY created_at ASC
              LIMIT 100`,
            tenantId,
          ),
        )) ?? [];
      scannedIncidents = incidents.length;

      for (const inc of incidents) {
        const sev = (inc.severity ?? 'MEDIUM').toUpperCase();
        const targetMin = incidentSlaTargetMinutes(sev);
        const ev = evaluateSlaBreach({ startedAt: inc.created_at, slaTargetMin: targetMin, now });
        if (ev.tier === 0) continue;
        if (ev.tier >= 2) breachesDetected++;
        else atRiskDetected++;

        const ref = inc.incident_no ?? inc.id.slice(0, 8);
        const inserted = await bestEffortInTx(tx, 'slaSweep.insertIncEsc', () =>
          tx.$queryRawUnsafe<Array<{ id: string }>>(
            `INSERT INTO emergency_sla_escalations (
               tenant_id, entity_type, entity_id, entity_ref, priority,
               sla_target_min, elapsed_min, escalation_tier, channels_notified, status
             ) VALUES ($1, 'INCIDENT', $2, $3, $4, $5, $6, $7, $8::jsonb, 'OPEN')
             ON CONFLICT (tenant_id, entity_type, entity_id, escalation_tier) DO NOTHING
             RETURNING id::text`,
            tenantId,
            inc.id,
            ref,
            sev,
            ev.slaTargetMin,
            ev.elapsedMin,
            ev.tier,
            JSON.stringify(ev.channels),
          ),
        );

        if (ev.tier >= 2) {
          await bestEffortInTx(tx, 'slaSweep.markIncBreached', () =>
            tx.$executeRawUnsafe(
              `UPDATE operations.incidents
                  SET sla_breached_at = COALESCE(sla_breached_at, NOW()), updated_at = NOW()
                WHERE id::text = $1 AND tenant_id::text = $2`,
              inc.id,
              tenantId,
            ),
          );
        }

        if (inserted?.[0]?.id) {
          createdEscalations.push({
            id: inserted[0].id,
            entityType: 'INCIDENT',
            entityId: inc.id,
            entityRef: ref,
            priority: sev,
            tier: ev.tier,
            elapsedMin: ev.elapsedMin,
            slaTargetMin: ev.slaTargetMin,
          });
        }
      }
    },
    { skipSessionRevocationGuard: true },
  );

  // Post-commit: fire multi-channel Alert Outbox + live SSE push for each newly recorded escalation
  for (const esc of createdEscalations) {
    const alertSeverity = esc.tier >= 3 || esc.priority === 'CRITICAL' || esc.priority === 'EMERGENCY'
      ? 'CRITICAL'
      : esc.tier === 2
        ? 'HIGH'
        : 'MEDIUM';
    const tierLabel = esc.tier === 3 ? 'TIER-3 COMMAND OVERDUE' : esc.tier === 2 ? 'TIER-2 SLA BREACHED' : 'TIER-1 SLA WARNING';

    await raiseAlert({
      tenantId,
      code: esc.entityType === 'AMBULANCE_CALL' ? 'AMBULANCE_SLA_BREACH' : 'INCIDENT_SLA_BREACH',
      sourceModule: 'incidents',
      subjectType: 'Other',
      subjectId: esc.entityId,
      title: `🚨 ${tierLabel}: ${esc.entityRef} (${esc.priority})`,
      description: `${esc.entityType.replace('_', ' ')} ${esc.entityRef} elapsed ${esc.elapsedMin}m vs ${esc.slaTargetMin}m SLA target.`,
      severity: alertSeverity,
      dedupeKey: `SLA:${esc.entityType}:${esc.entityId}:T${esc.tier}`,
      context: {
        escalationId: esc.id,
        entityType: esc.entityType,
        entityId: esc.entityId,
        entityRef: esc.entityRef,
        tier: esc.tier,
        elapsedMin: esc.elapsedMin,
        slaTargetMin: esc.slaTargetMin,
      },
    }).catch(() => {});

    notifyEmergencySlaEscalated(tenantId, {
      escalationId: esc.id,
      entityType: esc.entityType,
      entityId: esc.entityId,
      entityRef: esc.entityRef,
      priority: esc.priority,
      tier: esc.tier,
      elapsedMin: esc.elapsedMin,
      slaTargetMin: esc.slaTargetMin,
    });
  }

  return {
    tenantId,
    scannedCalls,
    scannedIncidents,
    newEscalations: createdEscalations.length,
    breachesDetected,
    atRiskDetected,
    escalations: createdEscalations,
  };
}
