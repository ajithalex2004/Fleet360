/**
 * TRIPEXL Ambulance Dispatch — Priority Override + Preemption Layer
 *
 * P1 (cardiac arrest / life-threatening): full preemption from low-priority jobs
 * P2 (trauma / urgent):                  limited preemption (P3 / SCHEDULED only)
 * P3 (scheduled transfer):               normal pipeline, no preemption
 */

import { prisma } from '@/lib/prisma';
import type { TxClient } from '@/lib/rls';
import { logAuditInTx } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import type { DispatchJob, DispatchPriority, Candidate } from './types';
import { haversineKm } from './eligibility';

type DispatchDb = TxClient | typeof prisma;

/* ─────────────────────────────────────────────────────────────
   Priority definitions
───────────────────────────────────────────────────────────── */

export const AMBULANCE_PRIORITY_LABELS: Record<string, string> = {
  EMERGENCY: 'EMERGENCY — Multi-Agency Critical (5m SLA · Full Override)',
  P1:        'P1 — Life-Threatening (8m SLA · Full Preemption)',
  P2:        'P2 — Urgent / Trauma (15m SLA · Limited Preemption)',
  P3:        'P3 — Scheduled Transfer (45m SLA · Normal Pipeline)',
};

/** Which dispatch priorities can be preempted by each ambulance priority */
export function preemptiblePriorities(priority: DispatchPriority): DispatchPriority[] {
  switch (priority) {
    case 'EMERGENCY': return ['P1', 'P2', 'P3', 'SCHEDULED', 'NORMAL']; // top-tier override
    case 'P1':        return ['P2', 'P3', 'SCHEDULED', 'NORMAL'];       // full preemption
    case 'P2':        return ['P3', 'SCHEDULED'];                       // limited
    case 'P3':        return [];                                        // no preemption
    default:          return [];
  }
}

/* ─────────────────────────────────────────────────────────────
   Preemption engine
───────────────────────────────────────────────────────────── */

export interface PreemptionResult {
  preempted:       boolean;
  vehicleId?:      string;
  driverId?:       string;
  driverPhone?:    string;
  displacedJobId?: string;
  reason?:         string;
}

/**
 * Attempt to reclaim the nearest ambulance from a lower-priority job.
 * Returns the preempted vehicle+driver if successful, keeping the driver
 * atomically locked as BUSY for the new emergency job.
 */
export async function attemptPreemption(
  job: DispatchJob,
  db: DispatchDb = prisma,
): Promise<PreemptionResult> {
  // Only ambulance jobs can preempt
  if (job.serviceType !== 'AMBULANCE') return { preempted: false };

  const targets = preemptiblePriorities(job.priority as DispatchPriority);
  if (targets.length === 0) return { preempted: false };

  type TargetRow = {
    id: string;
    assigned_vehicle_id: string;
    assigned_driver_id: string;
    driver_phone: string | null;
    priority: string;
    lat: string | number;
    lng: string | number;
  };

  // Find nearest OFFERED or ACCEPTED ambulance job with lower priority in the same tenant
  const rows = (await bestEffortInTx(db, 'ambulance.preemption.findTargets', () =>
    db.$queryRawUnsafe<TargetRow[]>(`
      SELECT
        dj.id,
        COALESCE(dj.assigned_vehicle_id, dj.vehicle_id) AS assigned_vehicle_id,
        COALESCE(dj.assigned_driver_id,  dj.driver_id)  AS assigned_driver_id,
        d.contact_number AS driver_phone,
        dj.priority,
        COALESCE(vl.lat, dj.pickup_lat, dj.origin_lat, 0) AS lat,
        COALESCE(vl.lng, dj.pickup_lng, dj.origin_lng, 0) AS lng
      FROM dispatch_jobs dj
      LEFT JOIN vehicle_locations vl ON vl.vehicle_id = COALESCE(dj.assigned_vehicle_id, dj.vehicle_id)
                                    AND (vl.tenant_id IS NULL OR vl.tenant_id = $1)
      LEFT JOIN drivers d            ON d.id::text = COALESCE(dj.assigned_driver_id, dj.driver_id)
                                    AND d.tenant_id::text = $1
      WHERE dj.status       IN ('OFFERED', 'ACCEPTED')
        AND dj.service_type = 'AMBULANCE'
        AND dj.priority     = ANY($2::text[])
        AND dj.tenant_id    = $1
        AND dj.id           != $3::uuid
        AND COALESCE(dj.assigned_vehicle_id, dj.vehicle_id) IS NOT NULL
        AND COALESCE(dj.assigned_driver_id,  dj.driver_id)  IS NOT NULL
      ORDER BY
        CASE dj.status WHEN 'OFFERED' THEN 0 ELSE 1 END,
        dj.created_at ASC
    `, job.tenantId, targets, job.id),
  )) ?? [];

  if (!rows.length) return { preempted: false, reason: 'No preemptible ambulance job found' };

  // Pick closest to the new emergency pickup
  let best = rows[0];
  if (job.pickupLat != null && job.pickupLng != null) {
    const pickup = { lat: job.pickupLat, lng: job.pickupLng };
    best = rows.reduce((prev, cur) => {
      const dPrev = haversineKm({ lat: Number(prev.lat), lng: Number(prev.lng) }, pickup);
      const dCur  = haversineKm({ lat: Number(cur.lat),  lng: Number(cur.lng)  }, pickup);
      return dCur < dPrev ? cur : prev;
    }, rows[0]);
  }

  // Cancel any pending offer on the displaced job (tenant-scoped via parent dispatch_jobs)
  await bestEffortInTx(db, 'ambulance.preemption.cancelAttempt', () =>
    db.$executeRawUnsafe(`
      UPDATE dispatch_attempts da
      SET response = 'FAILED', rejection_reason = 'PREEMPTED_BY_EMERGENCY', responded_at = NOW()
      FROM dispatch_jobs dj
      WHERE da.dispatch_job_id = dj.id
        AND da.dispatch_job_id = $1::uuid
        AND dj.tenant_id = $2
        AND (da.response IS NULL OR da.response = 'PENDING')
    `, best.id, job.tenantId),
  );

  // Displace the lower-priority job → RETRYING so it re-enters the dispatch pipeline
  await bestEffortInTx(db, 'ambulance.preemption.displaceJob', () =>
    db.$executeRawUnsafe(`
      UPDATE dispatch_jobs
      SET
        status              = 'RETRYING',
        assigned_vehicle_id = NULL,
        assigned_driver_id  = NULL,
        vehicle_id          = NULL,
        driver_id           = NULL,
        updated_at          = NOW()
      WHERE id = $1::uuid AND tenant_id = $2
    `, best.id, job.tenantId),
  );

  // Keep driver locked as BUSY and reassign their current_job_id to the new emergency job (tenant-scoped)
  await bestEffortInTx(db, 'ambulance.preemption.lockDriver', () =>
    db.$executeRawUnsafe(`
      UPDATE driver_availability
      SET status = 'BUSY', current_job_id = $2::uuid, updated_at = NOW()
      WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $3)
    `, best.assigned_driver_id, job.id, job.tenantId),
  );

  // Record preempted_from_job on the emergency job (tenant-scoped)
  await bestEffortInTx(db, 'ambulance.preemption.linkEmergency', () =>
    db.$executeRawUnsafe(`
      UPDATE dispatch_jobs
      SET preempted_from_job = $2::uuid, updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $3
    `, job.id, best.id, job.tenantId),
  );

  // Tenant-scoped audit row
  await logAuditInTx({
    tenantId:   job.tenantId,
    entityType: 'DispatchJob',
    entityId:   best.id,
    action:     'PREEMPTED',
    details:    `Preempted by ${job.priority} ambulance job ${job.id} — displaced to RETRYING`,
  }, db);

  return {
    preempted:       true,
    vehicleId:       String(best.assigned_vehicle_id),
    driverId:        String(best.assigned_driver_id),
    driverPhone:     best.driver_phone ? String(best.driver_phone) : undefined,
    displacedJobId:  String(best.id),
  };
}

/* ─────────────────────────────────────────────────────────────
   Ambulance fallback
   If no ideal ambulance found after full preemption attempt:
   1. Assign closest partially-compliant unit (BLS if ALS required)
   2. Simultaneously alert command center
───────────────────────────────────────────────────────────── */

export async function ambulanceFallback(
  job: DispatchJob,
  partialCandidates: Candidate[],
  db: DispatchDb = prisma,
): Promise<{ assigned: boolean; candidate?: Candidate }> {
  // Escalate regardless (tenant-scoped)
  await bestEffortInTx(db, 'ambulance.fallback.escalate', () =>
    db.$executeRawUnsafe(`
      UPDATE dispatch_jobs
      SET status = 'ESCALATED', escalated_at = NOW(), updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2
    `, job.id, job.tenantId),
  );

  await logAuditInTx({
    tenantId:   job.tenantId,
    entityType: 'DispatchJob',
    entityId:   job.id,
    action:     'ESCALATED',
    details:    'No fully compliant ambulance found — command center alerted',
  }, db);

  // If partially-compliant candidate exists, assign and lock it as emergency backup
  if (partialCandidates.length > 0) {
    const backup = [...partialCandidates].sort((a, b) => a.etaMinutes - b.etaMinutes)[0];
    await bestEffortInTx(db, 'ambulance.fallback.assignJob', () =>
      db.$executeRawUnsafe(`
        UPDATE dispatch_jobs
        SET assigned_driver_id  = $2,
            assigned_vehicle_id = $3,
            driver_id           = $2,
            vehicle_id          = $3,
            updated_at          = NOW()
        WHERE id = $1::uuid AND tenant_id = $4
      `, job.id, backup.driverId, backup.vehicleId, job.tenantId),
    );

    await bestEffortInTx(db, 'ambulance.fallback.lockDriver', () =>
      db.$executeRawUnsafe(`
        UPDATE driver_availability
        SET status = 'BUSY', current_job_id = $2::uuid, updated_at = NOW()
        WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $3)
      `, backup.driverId, job.id, job.tenantId),
    );

    await bestEffortInTx(db, 'ambulance.fallback.lockVehicle', () =>
      db.$executeRawUnsafe(`
        UPDATE vehicles SET status = 'IN_USE', updated_at = NOW()
        WHERE id::text = $1 AND tenant_id::text = $2
      `, backup.vehicleId, job.tenantId),
    );

    await logAuditInTx({
      tenantId:   job.tenantId,
      entityType: 'DispatchJob',
      entityId:   job.id,
      action:     'FALLBACK_ASSIGNED',
      details:    `Fallback unit ${backup.vehicleId} (${backup.ambulanceLevel ?? 'UNKNOWN'}) assigned — ETA ${backup.etaMinutes} min`,
    }, db);

    return { assigned: true, candidate: backup };
  }

  return { assigned: false };
}

/* ─────────────────────────────────────────────────────────────
   Dynamic priority tier info for UI / API
───────────────────────────────────────────────────────────── */

export const AMBULANCE_TIERS = [
  {
    priority:    'EMERGENCY' as const,
    label:       'EMERGENCY — Multi-Agency Critical (5m SLA)',
    examples:    'Mass casualty, cardiac arrest with multi-agency escalation',
    preemption:  'Maximum — reclaims P1 / P2 / P3 / SCHEDULED / NORMAL ambulances',
    etaWeight:   '75%',
    crossZone:   true,
    color:       'red',
  },
  {
    priority:    'P1' as const,
    label:       'P1 — Life-Threatening',
    examples:    'Cardiac arrest, respiratory failure, severe trauma',
    preemption:  'Full — reclaims P2 / P3 / SCHEDULED / NORMAL ambulances',
    etaWeight:   '70%',
    crossZone:   true,
    color:       'rose',
  },
  {
    priority:    'P2' as const,
    label:       'P2 — Urgent',
    examples:    'Trauma, stroke symptoms, severe allergic reaction',
    preemption:  'Limited — reclaims P3 / SCHEDULED ambulances only',
    etaWeight:   '60%',
    crossZone:   true,
    color:       'amber',
  },
  {
    priority:    'P3' as const,
    label:       'P3 — Scheduled Transfer',
    examples:    'Non-emergency hospital transfer, outpatient pickup',
    preemption:  'None — runs through normal dispatch pipeline',
    etaWeight:   '40%',
    crossZone:   false,
    color:       'blue',
  },
];
