/**
 * Canonical Ambulance <-> Dispatch <-> Incident Synchronization Layer (P0 Stabilization)
 * ------------------------------------------------------------------------------------
 * Eliminates the split-brain gap between `public.ambulance_calls` and
 * `public.dispatch_jobs` (service_type = 'AMBULANCE') by providing:
 *   - Deterministic priority & SLA mapping across both surfaces
 *   - Collision-free sequence-backed INC/AMB reference number generators
 *   - Bidirectional transaction-scoped sync helpers (strictly inside `withTenantRls`)
 */
import crypto from 'crypto';
import type { TxClient } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import type { AmbulanceLevel, DispatchPriority } from './types';

export type CallPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type CallStatus =
  | 'CALL_RECEIVED'
  | 'DISPATCHED'
  | 'ON_SCENE'
  | 'TRANSPORTING'
  | 'AT_HOSPITAL'
  | 'CLEARED'
  | 'CANCELLED';

export type AmbulanceDisposition =
  | 'TRANSPORTED'
  | 'TREATED_AND_RELEASED'
  | 'AMA_REFUSAL'
  | 'GOA_NO_PATIENT'
  | 'STOOD_DOWN'
  | 'CANCELLED'
  | 'DEAD_ON_SCENE'
  | 'TRANSFERRED_CARE';

export const VALID_DISPOSITIONS: readonly AmbulanceDisposition[] = [
  'TRANSPORTED',
  'TREATED_AND_RELEASED',
  'AMA_REFUSAL',
  'GOA_NO_PATIENT',
  'STOOD_DOWN',
  'CANCELLED',
  'DEAD_ON_SCENE',
  'TRANSFERRED_CARE',
];

/** Map a non-linear EMS clinical/operational disposition to canonical terminal CallStatus */
export function dispositionToCallStatus(disposition: string): 'CLEARED' | 'CANCELLED' {
  switch (disposition.toUpperCase()) {
    case 'STOOD_DOWN':
    case 'CANCELLED':
      return 'CANCELLED';
    case 'TRANSPORTED':
    case 'TREATED_AND_RELEASED':
    case 'AMA_REFUSAL':
    case 'GOA_NO_PATIENT':
    case 'DEAD_ON_SCENE':
    case 'TRANSFERRED_CARE':
    default:
      return 'CLEARED';
  }
}

export type UnitRole = 'PRIMARY' | 'BACKUP' | 'ALS_INTERCEPT' | 'SUPERVISOR' | 'RAPID_RESPONSE';
export type UnitAssignmentStatus =
  | 'ASSIGNED'
  | 'EN_ROUTE'
  | 'ON_SCENE'
  | 'TRANSPORTING'
  | 'AT_HOSPITAL'
  | 'RELEASED'
  | 'STOOD_DOWN';

export const VALID_UNIT_ROLES: readonly UnitRole[] = [
  'PRIMARY',
  'BACKUP',
  'ALS_INTERCEPT',
  'SUPERVISOR',
  'RAPID_RESPONSE',
];

export const VALID_UNIT_STATUSES: readonly UnitAssignmentStatus[] = [
  'ASSIGNED',
  'EN_ROUTE',
  'ON_SCENE',
  'TRANSPORTING',
  'AT_HOSPITAL',
  'RELEASED',
  'STOOD_DOWN',
];

export function ambulanceStatusToUnitStatus(status: string): UnitAssignmentStatus | null {
  switch (status.toUpperCase()) {
    case 'DISPATCHED':   return 'EN_ROUTE';
    case 'ON_SCENE':     return 'ON_SCENE';
    case 'TRANSPORTING': return 'TRANSPORTING';
    case 'AT_HOSPITAL':  return 'AT_HOSPITAL';
    case 'CLEARED':      return 'RELEASED';
    case 'CANCELLED':    return 'STOOD_DOWN';
    default:             return null;
  }
}

/** Map clinical call priority -> dispatch_jobs priority */
export function callPriorityToDispatchPriority(priority: string | null | undefined): DispatchPriority {
  switch ((priority ?? '').toUpperCase()) {
    case 'EMERGENCY': return 'EMERGENCY';
    case 'CRITICAL':
    case 'P1':        return 'P1';
    case 'HIGH':
    case 'P2':        return 'P2';
    case 'MEDIUM':
    case 'LOW':
    case 'P3':
    default:          return 'P3';
  }
}

/** Map dispatch_jobs priority -> clinical ambulance_calls priority */
export function dispatchPriorityToCallPriority(priority: string | null | undefined): CallPriority {
  switch ((priority ?? '').toUpperCase()) {
    case 'EMERGENCY':
    case 'P1':
    case 'CRITICAL':  return 'CRITICAL';
    case 'P2':
    case 'URGENT':
    case 'HIGH':      return 'HIGH';
    case 'SCHEDULED':
    case 'LOW':       return 'LOW';
    case 'P3':
    case 'NORMAL':
    case 'MEDIUM':
    default:          return 'MEDIUM';
  }
}

/** Target response SLA in minutes for an ambulance priority */
export function slaMinutesForAmbulancePriority(priority: string | null | undefined): number {
  switch ((priority ?? '').toUpperCase()) {
    case 'EMERGENCY': return 5;
    case 'P1':
    case 'CRITICAL':  return 8;
    case 'P2':
    case 'HIGH':
    case 'URGENT':    return 15;
    case 'P3':
    case 'MEDIUM':
    case 'LOW':
    default:          return 45;
  }
}

/** True if an ambulance priority is eligible for preemption & emergency weighting */
export function isEmergencyAmbulancePriority(priority: string | null | undefined): boolean {
  return ['EMERGENCY', 'P1', 'P2'].includes((priority ?? '').toUpperCase());
}

/** Map ambulance_calls status -> dispatch_jobs status */
export function ambulanceStatusToDispatchStatus(status: string): string | null {
  switch (status.toUpperCase()) {
    case 'CALL_RECEIVED': return 'PENDING';
    case 'DISPATCHED':    return 'ACCEPTED';
    case 'ON_SCENE':
    case 'TRANSPORTING':
    case 'AT_HOSPITAL':   return 'IN_PROGRESS';
    case 'CLEARED':       return 'COMPLETED';
    case 'CANCELLED':     return 'CANCELLED';
    default:              return null;
  }
}

/** Collision-free INC-YYYYMMDD-NNNNN generator backed by PostgreSQL sequence */
export async function nextIncidentNumber(tx: TxClient): Promise<string> {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const seqRow = await bestEffortInTx(tx, 'nextIncidentNumber.seq', () =>
    tx.$queryRawUnsafe<Array<{ seq: bigint | number | string }>>(
      `SELECT nextval('public.incident_no_seq') AS seq`,
    ),
  );
  const seqNum = seqRow?.[0]?.seq != null ? Number(seqRow[0].seq) : null;
  if (seqNum != null && Number.isFinite(seqNum)) {
    return `INC-${dateStr}-${String(seqNum).padStart(5, '0')}`;
  }
  return `INC-${dateStr}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** Collision-free AMB-YYYYMMDD-NNNNN generator backed by PostgreSQL sequence */
export async function nextAmbulanceCallNumber(tx: TxClient): Promise<string> {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const seqRow = await bestEffortInTx(tx, 'nextAmbulanceCallNumber.seq', () =>
    tx.$queryRawUnsafe<Array<{ seq: bigint | number | string }>>(
      `SELECT nextval('public.ambulance_call_no_seq') AS seq`,
    ),
  );
  const seqNum = seqRow?.[0]?.seq != null ? Number(seqRow[0].seq) : null;
  if (seqNum != null && Number.isFinite(seqNum)) {
    return `AMB-${dateStr}-${String(seqNum).padStart(5, '0')}`;
  }
  return `AMB-${dateStr}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export interface CreateLinkedDispatchJobInput {
  tenantId: string;
  callId: string;
  callNo: string;
  incidentId?: string | null;
  priority: string;
  pickupLocation: string;
  destination?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  dropoffLat?: number | null;
  dropoffLng?: number | null;
  requiredLevel?: AmbulanceLevel;
  requiredEquipment?: string[];
  chiefComplaint?: string | null;
  vehicleId?: string | null;
  driverId?: string | null;
}

/**
 * Create a paired `dispatch_jobs` row for a newly logged `ambulance_calls` row
 * and bind `ambulance_calls.dispatch_job_id` inside the caller's tenant RLS tx.
 */
export async function createDispatchJobForAmbulanceCall(
  tx: TxClient,
  input: CreateLinkedDispatchJobInput,
): Promise<string | null> {
  const dispatchPriority = callPriorityToDispatchPriority(input.priority);
  const slaMin = slaMinutesForAmbulancePriority(dispatchPriority);
  const slaDeadline = new Date(Date.now() + slaMin * 60_000).toISOString();
  const alreadyAssigned = Boolean(input.vehicleId);
  const initialStatus = alreadyAssigned ? 'ACCEPTED' : 'PENDING';
  const metadata = {
    requiredAmbulanceLevel: input.requiredLevel ?? (dispatchPriority === 'P1' || dispatchPriority === 'EMERGENCY' ? 'ALS' : 'BLS'),
    requiredEquipment: input.requiredEquipment ?? [],
    patientCondition: input.chiefComplaint ?? undefined,
    destinationFacility: input.destination ?? undefined,
    ambulanceCallId: input.callId,
    ambulanceCallNo: input.callNo,
    incidentId: input.incidentId ?? undefined,
  };
  const metaJson = JSON.stringify(metadata);

  const created = await bestEffortInTx(tx, 'ambulanceSync.createDispatchJob', () =>
    tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO dispatch_jobs (
         tenant_id, service_type, priority, status,
         pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
         origin_lat, origin_lng, dest_lat, dest_lng,
         origin_address, destination_address, passenger_count,
         sla_deadline, assigned_vehicle_id, assigned_driver_id,
         vehicle_id, driver_id, ambulance_call_id, incident_id,
         metadata, meta
       ) VALUES (
         $1, 'AMBULANCE', $2, $3,
         $4, $5, $6, $7,
         $4, $5, $6, $7,
         $8, $9, 1,
         $10::timestamptz, $11, $12,
         $11, $12, $13::uuid, $14,
         $15::jsonb, $15::jsonb
       )
       RETURNING id::text`,
      input.tenantId,
      dispatchPriority,
      initialStatus,
      input.pickupLat ?? null,
      input.pickupLng ?? null,
      input.dropoffLat ?? null,
      input.dropoffLng ?? null,
      input.pickupLocation,
      input.destination ?? null,
      slaDeadline,
      input.vehicleId ?? null,
      input.driverId ?? null,
      input.callId,
      input.incidentId ?? null,
      metaJson,
    ),
  );

  let jobId = created?.[0]?.id ?? null;

  // Fallback for environments where P0 migration columns (ambulance_call_id / incident_id) are not yet applied
  if (!jobId) {
    const fallback = await bestEffortInTx(tx, 'ambulanceSync.createDispatchJobFallback', () =>
      tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO dispatch_jobs (
           tenant_id, service_type, priority, status,
           pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
           origin_lat, origin_lng, dest_lat, dest_lng,
           origin_address, destination_address, passenger_count,
           sla_deadline, assigned_vehicle_id, assigned_driver_id,
           vehicle_id, driver_id, metadata, meta
         ) VALUES (
           $1, 'AMBULANCE', $2, $3,
           $4, $5, $6, $7,
           $4, $5, $6, $7,
           $8, $9, 1,
           $10::timestamptz, $11, $12,
           $11, $12, $13::jsonb, $13::jsonb
         )
         RETURNING id::text`,
        input.tenantId,
        dispatchPriority,
        initialStatus,
        input.pickupLat ?? null,
        input.pickupLng ?? null,
        input.dropoffLat ?? null,
        input.dropoffLng ?? null,
        input.pickupLocation,
        input.destination ?? null,
        slaDeadline,
        input.vehicleId ?? null,
        input.driverId ?? null,
        metaJson,
      ),
    );
    jobId = fallback?.[0]?.id ?? null;
  }

  if (jobId) {
    await bestEffortInTx(tx, 'ambulanceSync.linkCallToDispatchJob', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_calls
            SET dispatch_job_id = $1::uuid, updated_at = NOW()
          WHERE id = $2::uuid AND tenant_id = $3`,
        jobId,
        input.callId,
        input.tenantId,
      ),
    );
  }

  return jobId;
}

export interface SyncCallFromDispatchInput {
  tenantId: string;
  jobId: string;
  dispatchStatus: string;
  priority: string;
  vehicleId?: string | null;
  driverId?: string | null;
  pickupLocation?: string | null;
  destination?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  chiefComplaint?: string | null;
  incidentId?: string | null;
  requiredLevel?: string | null;
  etaMinutes?: number | null;
  etaDistanceKm?: number | null;
  etaProvider?: string | null;
}

/**
 * Keep `ambulance_calls` synchronized whenever the Auto-Dispatch Engine
 * creates, offers, accepts, retries, completes, or cancels an AMBULANCE job.
 */
export async function syncAmbulanceCallFromDispatch(
  tx: TxClient,
  input: SyncCallFromDispatchInput,
): Promise<string | null> {
  const existing = await bestEffortInTx(tx, 'ambulanceSync.findCallByDispatchJob', () =>
    tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
      `SELECT id::text, status
         FROM ambulance_calls
        WHERE dispatch_job_id = $1::uuid
          AND tenant_id = $2
        LIMIT 1`,
      input.jobId,
      input.tenantId,
    ),
  );

  const row = existing?.[0];
  const st = input.dispatchStatus.toUpperCase();

  if (!row) {
    // Only auto-create a clinical call row when a dispatch job starts directly via /api/dispatch/trigger
    if (!['PENDING', 'SEARCHING', 'OFFERED', 'ACCEPTED'].includes(st)) {
      return null;
    }
    const callNo = await nextAmbulanceCallNumber(tx);
    const callPriority = dispatchPriorityToCallPriority(input.priority);
    const hasUnit = Boolean(input.vehicleId) && ['OFFERED', 'ACCEPTED'].includes(st);
    const callStatus: CallStatus = hasUnit ? 'DISPATCHED' : 'CALL_RECEIVED';

    const inserted = await bestEffortInTx(tx, 'ambulanceSync.createCallFromDispatch', () =>
      tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO ambulance_calls (
           tenant_id, call_no, status, priority,
           chief_complaint, pickup_location, destination,
           vehicle_id, driver_id, dispatched_at,
           dispatch_job_id, incident_id, required_level,
           pickup_lat, pickup_lng
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6, $7,
           $8, CASE WHEN $9 ~* '^[0-9a-f-]{36}$' THEN $9::uuid ELSE NULL END,
           CASE WHEN $3 = 'DISPATCHED' THEN NOW() ELSE NULL END,
           $10::uuid, $11, $12,
           $13, $14
         )
         ON CONFLICT (dispatch_job_id) WHERE dispatch_job_id IS NOT NULL DO NOTHING
         RETURNING id::text`,
        input.tenantId,
        callNo,
        callStatus,
        callPriority,
        input.chiefComplaint ?? null,
        input.pickupLocation?.trim() || 'Emergency Dispatch Scene',
        input.destination ?? null,
        input.vehicleId ?? null,
        input.driverId ?? '',
        input.jobId,
        input.incidentId ?? null,
        input.requiredLevel ?? 'BLS',
        input.pickupLat ?? null,
        input.pickupLng ?? null,
      ),
    );
    const callId = inserted?.[0]?.id ?? null;
    if (callId) {
      const slaMin = slaMinutesForAmbulancePriority(callPriority);
      const slaDeadline = new Date(Date.now() + slaMin * 60_000).toISOString();
      await bestEffortInTx(tx, 'ambulanceSync.setCreateP1Meta', () =>
        tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET sla_deadline    = COALESCE(sla_deadline, $1::timestamptz),
                  eta_minutes     = COALESCE($2, eta_minutes),
                  eta_distance_km = COALESCE($3, eta_distance_km),
                  eta_provider    = COALESCE($4, eta_provider),
                  updated_at      = NOW()
            WHERE id = $5::uuid AND tenant_id = $6`,
          slaDeadline,
          input.etaMinutes ?? null,
          input.etaDistanceKm ?? null,
          input.etaProvider ?? null,
          callId,
          input.tenantId,
        ),
      );
      await bestEffortInTx(tx, 'ambulanceSync.backlinkDispatchJob', () =>
        tx.$executeRawUnsafe(
          `UPDATE dispatch_jobs
              SET ambulance_call_id = $1::uuid, updated_at = NOW()
            WHERE id = $2::uuid AND tenant_id = $3`,
          callId,
          input.jobId,
          input.tenantId,
        ),
      );
      if (hasUnit && input.vehicleId) {
        await recordUnitAssignment(tx, {
          tenantId:      input.tenantId,
          callId,
          dispatchJobId: input.jobId,
          vehicleId:     input.vehicleId,
          driverId:      input.driverId ?? null,
          unitRole:      'PRIMARY',
          status:        st === 'ACCEPTED' ? 'EN_ROUTE' : 'ASSIGNED',
        });
      }
    }
    return callId;
  }

  // Update existing clinical call row to match dispatch state
  if ((st === 'OFFERED' || st === 'ACCEPTED') && input.vehicleId) {
    await bestEffortInTx(tx, 'ambulanceSync.updateCallDispatched', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_calls
            SET vehicle_id = $1,
                driver_id  = CASE WHEN $2 ~* '^[0-9a-f-]{36}$' THEN $2::uuid ELSE driver_id END,
                status     = CASE WHEN status = 'CALL_RECEIVED' THEN 'DISPATCHED' ELSE status END,
                dispatched_at = COALESCE(dispatched_at, NOW()),
                updated_at = NOW()
          WHERE id = $3::uuid AND tenant_id = $4`,
        input.vehicleId,
        input.driverId ?? '',
        row.id,
        input.tenantId,
      ),
    );
    if (input.etaMinutes != null || input.etaDistanceKm != null || input.etaProvider) {
      await bestEffortInTx(tx, 'ambulanceSync.updateRoadEta', () =>
        tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET eta_minutes     = COALESCE($1, eta_minutes),
                  eta_distance_km = COALESCE($2, eta_distance_km),
                  eta_provider    = COALESCE($3, eta_provider),
                  updated_at      = NOW()
            WHERE id = $4::uuid AND tenant_id = $5`,
          input.etaMinutes ?? null,
          input.etaDistanceKm ?? null,
          input.etaProvider ?? null,
          row.id,
          input.tenantId,
        ),
      );
    }
    await recordUnitAssignment(tx, {
      tenantId:      input.tenantId,
      callId:        row.id,
      dispatchJobId: input.jobId,
      vehicleId:     input.vehicleId,
      driverId:      input.driverId ?? null,
      unitRole:      'PRIMARY',
      status:        st === 'ACCEPTED' ? 'EN_ROUTE' : 'ASSIGNED',
    });
  } else if (st === 'RETRYING') {
    // Displaced by preemption or rejected before reaching scene: revert to CALL_RECEIVED
    await bestEffortInTx(tx, 'ambulanceSync.revertCallRetrying', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_calls
            SET vehicle_id = NULL,
                driver_id  = NULL,
                status     = CASE WHEN status = 'DISPATCHED' THEN 'CALL_RECEIVED' ELSE status END,
                updated_at = NOW()
          WHERE id = $1::uuid AND tenant_id = $2`,
        row.id,
        input.tenantId,
      ),
    );
    await bestEffortInTx(tx, 'ambulanceSync.standDownPrimaryOnRetry', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_unit_assignments
            SET status = 'STOOD_DOWN', released_at = NOW(), updated_at = NOW()
          WHERE call_id = $1::uuid AND tenant_id = $2
            AND unit_role = 'PRIMARY' AND status NOT IN ('RELEASED', 'STOOD_DOWN')`,
        row.id,
        input.tenantId,
      ),
    );
  } else if (st === 'COMPLETED') {
    await bestEffortInTx(tx, 'ambulanceSync.completeCall', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_calls
            SET status     = 'CLEARED',
                cleared_at = COALESCE(cleared_at, NOW()),
                updated_at = NOW()
          WHERE id = $1::uuid AND tenant_id = $2`,
        row.id,
        input.tenantId,
      ),
    );
    await syncUnitAssignmentsStatus(tx, {
      tenantId: input.tenantId,
      callId: row.id,
      ambulanceStatus: 'CLEARED',
    });
  } else if (st === 'CANCELLED') {
    await bestEffortInTx(tx, 'ambulanceSync.cancelCall', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_calls
            SET status       = 'CANCELLED',
                cancelled_at = COALESCE(cancelled_at, NOW()),
                updated_at   = NOW()
          WHERE id = $1::uuid AND tenant_id = $2`,
        row.id,
        input.tenantId,
      ),
    );
    await syncUnitAssignmentsStatus(tx, {
      tenantId: input.tenantId,
      callId: row.id,
      ambulanceStatus: 'CANCELLED',
    });
  }

  return row.id;
}

/**
 * Record or refresh a unit assignment in `public.ambulance_unit_assignments`
 * (1-to-many child table for Emergency Call aggregate).
 */
export async function recordUnitAssignment(
  tx: TxClient,
  params: {
    tenantId: string;
    callId: string;
    dispatchJobId?: string | null;
    vehicleId: string;
    driverId?: string | null;
    paramedicName?: string | null;
    unitRole?: UnitRole;
    status?: UnitAssignmentStatus;
    notes?: string | null;
  },
): Promise<string | null> {
  const role: UnitRole = params.unitRole ?? 'PRIMARY';
  const status: UnitAssignmentStatus = params.status ?? 'ASSIGNED';

  const existing = await bestEffortInTx(tx, 'ambulanceSync.findUnitAssignment', () =>
    tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id::text
         FROM ambulance_unit_assignments
        WHERE call_id = $1::uuid
          AND vehicle_id = $2
          AND tenant_id = $3
          AND status NOT IN ('RELEASED', 'STOOD_DOWN')
        LIMIT 1`,
      params.callId,
      params.vehicleId,
      params.tenantId,
    ),
  );

  if (existing?.[0]?.id) {
    await bestEffortInTx(tx, 'ambulanceSync.updateUnitAssignment', () =>
      tx.$executeRawUnsafe(
        `UPDATE ambulance_unit_assignments
            SET driver_id       = COALESCE($1, driver_id),
                paramedic_name  = COALESCE($2, paramedic_name),
                dispatch_job_id = COALESCE($3::uuid, dispatch_job_id),
                unit_role       = $4,
                status          = $5,
                notes           = COALESCE($6, notes),
                updated_at      = NOW()
          WHERE id = $7::uuid AND tenant_id = $8`,
        params.driverId ?? null,
        params.paramedicName ?? null,
        params.dispatchJobId ?? null,
        role,
        status,
        params.notes ?? null,
        existing[0].id,
        params.tenantId,
      ),
    );
    return existing[0].id;
  }

  const inserted = await bestEffortInTx(tx, 'ambulanceSync.insertUnitAssignment', () =>
    tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO ambulance_unit_assignments (
         tenant_id, call_id, dispatch_job_id, vehicle_id, driver_id,
         paramedic_name, unit_role, status, notes
       ) VALUES (
         $1, $2::uuid, $3::uuid, $4, $5,
         $6, $7, $8, $9
       )
       RETURNING id::text`,
      params.tenantId,
      params.callId,
      params.dispatchJobId ?? null,
      params.vehicleId,
      params.driverId ?? null,
      params.paramedicName ?? null,
      role,
      status,
      params.notes ?? null,
    ),
  );
  return inserted?.[0]?.id ?? null;
}

/**
 * Propagate call-level status changes to all active unit assignments and, on
 * CLEARED / CANCELLED, release every assigned vehicle & driver in the tenant.
 */
export async function syncUnitAssignmentsStatus(
  tx: TxClient,
  params: {
    tenantId: string;
    callId: string;
    ambulanceStatus: string;
  },
): Promise<Array<{ vehicle_id: string; driver_id: string | null }>> {
  const targetUnitStatus = ambulanceStatusToUnitStatus(params.ambulanceStatus);
  if (!targetUnitStatus) return [];

  const isTerminal = targetUnitStatus === 'RELEASED' || targetUnitStatus === 'STOOD_DOWN';

  const affected =
    (await bestEffortInTx(tx, 'ambulanceSync.updateAllUnits', () =>
      tx.$queryRawUnsafe<Array<{ vehicle_id: string; driver_id: string | null }>>(
        `UPDATE ambulance_unit_assignments
            SET status      = $1,
                on_scene_at = CASE WHEN $1 = 'ON_SCENE' THEN COALESCE(on_scene_at, NOW()) ELSE on_scene_at END,
                released_at = CASE WHEN $2 THEN COALESCE(released_at, NOW()) ELSE released_at END,
                updated_at  = NOW()
          WHERE call_id = $3::uuid
            AND tenant_id = $4
            AND status NOT IN ('RELEASED', 'STOOD_DOWN')
          RETURNING vehicle_id, driver_id`,
        targetUnitStatus,
        isTerminal,
        params.callId,
        params.tenantId,
      ),
    )) ?? [];

  if (isTerminal) {
    for (const u of affected) {
      if (u.vehicle_id) {
        await bestEffortInTx(tx, 'ambulanceSync.releaseMultiVehicle', () =>
          tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
              WHERE id::text = $1 AND tenant_id::text = $2`,
            u.vehicle_id,
            params.tenantId,
          ),
        );
      }
      if (u.driver_id) {
        await bestEffortInTx(tx, 'ambulanceSync.releaseMultiDriver', () =>
          tx.$executeRawUnsafe(
            `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
              WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
            u.driver_id,
            params.tenantId,
          ),
        );
      }
    }
  }

  return affected;
}

/**
 * Push status/assignment changes made on `/ambulance/calls` back into `dispatch_jobs`.
 */
export async function syncDispatchJobFromAmbulanceCall(
  tx: TxClient,
  params: {
    tenantId: string;
    dispatchJobId?: string | null;
    ambulanceStatus: string;
    vehicleId?: string | null;
    driverId?: string | null;
  },
): Promise<void> {
  if (!params.dispatchJobId) return;
  const targetStatus = ambulanceStatusToDispatchStatus(params.ambulanceStatus);
  if (!targetStatus) return;

  await bestEffortInTx(tx, 'ambulanceSync.syncDispatchJob', () =>
    tx.$executeRawUnsafe(
      `UPDATE dispatch_jobs
          SET status              = $1,
              assigned_vehicle_id = COALESCE($2, assigned_vehicle_id),
              vehicle_id          = COALESCE($2, vehicle_id),
              assigned_driver_id  = COALESCE($3, assigned_driver_id),
              driver_id           = COALESCE($3, driver_id),
              completed_at        = CASE WHEN $1 = 'COMPLETED' THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
              updated_at          = NOW()
        WHERE id = $4::uuid AND tenant_id = $5`,
      targetStatus,
      params.vehicleId ?? null,
      params.driverId ?? null,
      params.dispatchJobId,
      params.tenantId,
    ),
  );
}
