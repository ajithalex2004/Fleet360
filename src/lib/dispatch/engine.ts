/**
 * TRIPEXL Dispatch Orchestrator (P0 RLS-Hardened & Ambulance-Synced)
 * Core brain — runs the full dispatch pipeline for a given dispatch_job.
 *
 * Flow:
 *   1. Resolve tenantId & enter tenant-scoped `withTenantRls` transaction
 *   2. Load job + config
 *   3. Ambulance EMERGENCY / P1 / P2: attempt preemption first
 *   4. Build eligible candidate pool (with strict tenant isolation)
 *   5. Score + rank candidates
 *   6. Try each in order: lock (`SELECT FOR UPDATE SKIP LOCKED`) → offer → sync `ambulance_calls`
 *   7. Post-commit: send WhatsApp + Push notifications & re-dispatch displaced jobs outside caller RLS scope
 *   8. On exhaustion: escalate to manual / ambulance fallback
 */

import { prisma } from '@/lib/prisma';
import { withTenantRls, withPlatformAdmin, type TxClient } from '@/lib/rls';
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { logAuditInTx } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { randomUUID } from 'crypto';
import { ensureDispatchSchema, loadDispatchConfig } from './schema';
import { getEligibleCandidates, getAmbulanceEligibleCandidates } from './eligibility';
import { rankCandidates } from './scoring';
import { attemptPreemption, ambulanceFallback } from './ambulance';
import { notifyDriver, notifyPreemption } from './notifications';
import { syncAmbulanceCallFromDispatch } from './ambulance-sync';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import type { DispatchJob, Candidate, ServiceType, DispatchPriority, DispatchStatus } from './types';

type Row = Record<string, unknown>;
type DispatchDb = TxClient | typeof prisma;

const n = (v: unknown) => parseFloat(String(v ?? 0)) || 0;
const s = (v: unknown) => String(v ?? '');
const j = <T>(v: unknown, fb: T): T => {
  if (!v) return fb;
  try { return (typeof v === 'string' ? JSON.parse(v) : v) as T; }
  catch { return fb; }
};

/* ─────────────────────────────────────────────────────────────
   Resolve tenantId for a jobId or acceptToken (platform lookup)
───────────────────────────────────────────────────────────── */
async function resolveTenantForJob(jobId: string): Promise<string | null> {
  const rows = await withPlatformAdmin(
    prisma,
    (tx) =>
      tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(
        `SELECT tenant_id FROM dispatch_jobs WHERE id = $1::uuid LIMIT 1`,
        jobId,
      ),
    { skipSessionRevocationGuard: true },
  ).catch(() => [] as Array<{ tenant_id: string }>);
  return rows[0]?.tenant_id ? String(rows[0].tenant_id) : null;
}

async function resolveTenantForToken(acceptToken: string): Promise<string | null> {
  const rows = await withPlatformAdmin(
    prisma,
    (tx) =>
      tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(
        `SELECT dj.tenant_id
           FROM dispatch_attempts da
           JOIN dispatch_jobs dj ON dj.id = da.dispatch_job_id
          WHERE da.accept_token = $1
          LIMIT 1`,
        acceptToken,
      ),
    { skipSessionRevocationGuard: true },
  ).catch(() => [] as Array<{ tenant_id: string }>);
  return rows[0]?.tenant_id ? String(rows[0].tenant_id) : null;
}

/* ─────────────────────────────────────────────────────────────
   Load dispatch job from DB (supports both pickup_* and origin_* columns)
───────────────────────────────────────────────────────────── */
async function loadJob(jobId: string, tenantId: string, db: DispatchDb): Promise<DispatchJob | null> {
  const rows = await bestEffortInTx(db, 'dispatch.loadJob', () =>
    db.$queryRawUnsafe<Row[]>(
      `SELECT * FROM dispatch_jobs WHERE id = $1::uuid AND tenant_id = $2 LIMIT 1`,
      jobId,
      tenantId,
    ),
  );
  const r = rows?.[0];
  if (!r) return null;

  const rawPickupLat  = r.pickup_lat  ?? r.origin_lat;
  const rawPickupLng  = r.pickup_lng  ?? r.origin_lng;
  const rawDropoffLat = r.dropoff_lat ?? r.dest_lat;
  const rawDropoffLng = r.dropoff_lng ?? r.dest_lng;
  const rawMeta       = r.metadata    ?? r.meta;

  return {
    id:                 s(r.id),
    tenantId:           s(r.tenant_id),
    bookingId:          r.booking_id ? s(r.booking_id) : undefined,
    serviceType:        s(r.service_type) as ServiceType,
    priority:           s(r.priority)     as DispatchPriority,
    status:             s(r.status)       as DispatchStatus,
    currentAttempt:     n(r.current_attempt),
    maxAttempts:        n(r.max_attempts) || 3,
    pickupLat:          rawPickupLat  != null ? n(rawPickupLat)  : undefined,
    pickupLng:          rawPickupLng  != null ? n(rawPickupLng)  : undefined,
    dropoffLat:         rawDropoffLat != null ? n(rawDropoffLat) : undefined,
    dropoffLng:         rawDropoffLng != null ? n(rawDropoffLng) : undefined,
    originAddress:      r.origin_address ? s(r.origin_address) : undefined,
    destinationAddress: r.destination_address ? s(r.destination_address) : undefined,
    scheduledPickup:    r.scheduled_pickup ? new Date(s(r.scheduled_pickup)) : undefined,
    passengerCount:     r.passenger_count != null ? n(r.passenger_count) : undefined,
    zoneId:             r.zone_id ? s(r.zone_id) : undefined,
    slaDeadline:        r.sla_deadline ? new Date(s(r.sla_deadline)) : undefined,
    assignedDriverId:   (r.assigned_driver_id ?? r.driver_id) ? s(r.assigned_driver_id ?? r.driver_id) : undefined,
    assignedVehicleId:  (r.assigned_vehicle_id ?? r.vehicle_id) ? s(r.assigned_vehicle_id ?? r.vehicle_id) : undefined,
    metadata:           j<Record<string, unknown>>(rawMeta, {}),
    createdAt:          new Date(s(r.created_at)),
    updatedAt:          new Date(s(r.updated_at)),
  };
}

/* ─────────────────────────────────────────────────────────────
   Atomic lock inside caller's RLS transaction (SELECT FOR UPDATE SKIP LOCKED)
───────────────────────────────────────────────────────────── */
async function lockCandidate(
  candidate: Candidate,
  jobId: string,
  tenantId: string,
  tx: TxClient,
): Promise<boolean> {
  const locked = await bestEffortInTx(tx, 'dispatch.lockCandidate', async () => {
    const [row] = await tx.$queryRawUnsafe<{ driver_id: string }[]>(`
      SELECT driver_id FROM driver_availability
      WHERE driver_id = $1
        AND status = 'AVAILABLE'
        AND (tenant_id IS NULL OR tenant_id = $2)
      FOR UPDATE SKIP LOCKED
    `, candidate.driverId, tenantId);
    if (!row) return false;

    const vUpdated = await tx.$executeRawUnsafe(`
      UPDATE vehicles SET status = 'IN_USE', updated_at = NOW()
      WHERE id::text = $1 AND tenant_id::text = $2 AND status = 'AVAILABLE'
    `, candidate.vehicleId, tenantId);
    if (!vUpdated) return false;

    await tx.$executeRawUnsafe(`
      UPDATE driver_availability
      SET status = 'BUSY', current_job_id = $2::uuid, updated_at = NOW()
      WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $3)
    `, candidate.driverId, jobId, tenantId);

    return true;
  });
  return locked === true;
}

async function releaseLock(
  candidate: { driverId: string; vehicleId: string },
  tenantId: string,
  tx: TxClient,
  jobId?: string,
): Promise<void> {
  if (candidate.driverId) {
    if (jobId) {
      await bestEffortInTx(tx, 'dispatch.releaseDriverLockByJob', () =>
        tx.$executeRawUnsafe(`
          UPDATE driver_availability
          SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
          WHERE driver_id = $1
            AND (tenant_id IS NULL OR tenant_id = $3)
            AND (current_job_id IS NULL OR current_job_id = $2::uuid)
        `, candidate.driverId, jobId, tenantId),
      );
    } else {
      await bestEffortInTx(tx, 'dispatch.releaseDriverLock', () =>
        tx.$executeRawUnsafe(`
          UPDATE driver_availability
          SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
          WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)
        `, candidate.driverId, tenantId),
      );
    }
  }

  if (candidate.vehicleId) {
    await bestEffortInTx(tx, 'dispatch.releaseVehicleLock', () =>
      tx.$executeRawUnsafe(`
        UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
        WHERE id::text = $1 AND tenant_id::text = $2
      `, candidate.vehicleId, tenantId),
    );
  }
}

/* ─────────────────────────────────────────────────────────────
   Sync dispatch assignment to linked Booking record (if any)
───────────────────────────────────────────────────────────── */
async function syncBookingAssignment(
  bookingId: string | undefined,
  tenantId: string,
  driverId: string,
  vehicleId: string,
  tx: TxClient,
  status: 'CONFIRMED' | 'ACTIVE' = 'CONFIRMED',
): Promise<void> {
  if (!bookingId) return;
  await bestEffortInTx(tx, 'dispatch.syncBookingAssignment', () =>
    tx.$executeRawUnsafe(`
      UPDATE bookings
      SET status     = $3,
          driver_id  = CASE WHEN $4 ~* '^[0-9a-f-]{36}$' THEN $4::uuid ELSE driver_id END,
          vehicle_id = CASE WHEN $5 ~* '^[0-9a-f-]{36}$' THEN $5::uuid ELSE vehicle_id END,
          updated_at = NOW()
      WHERE (id::text = $1 OR booking_ref = $1)
        AND tenant_id::text = $2
    `, bookingId, tenantId, status, driverId, vehicleId),
  );
}

/* ─────────────────────────────────────────────────────────────
   Create dispatch attempt + generate accept token
───────────────────────────────────────────────────────────── */
async function createAttempt(
  jobId:         string,
  attemptNumber: number,
  candidate:     Candidate,
  tx:            TxClient,
): Promise<string> {
  const token = randomUUID();
  await bestEffortInTx(tx, 'dispatch.createAttempt', () =>
    tx.$executeRawUnsafe(`
      INSERT INTO dispatch_attempts
        (id, dispatch_job_id, attempt_number, driver_id, vehicle_id,
         score, distance_km, eta_minutes, offered_at, score_breakdown, accept_token)
      VALUES
        (gen_random_uuid(), $1::uuid, $2, $3, $4, $5, $6, $7, NOW(), $8::jsonb, $9)
    `,
      jobId,
      attemptNumber,
      candidate.driverId,
      candidate.vehicleId,
      candidate.score    ?? 0,
      candidate.distanceKm,
      candidate.etaMinutes,
      JSON.stringify(candidate.scoreBreakdown ?? {}),
      token,
    ),
  );
  return token;
}

/**
 * Safely spawn `runDispatch` in the background from inside an HTTP request's
 * `withTenantRls` callback without inheriting its closing AsyncLocalStorage tx.
 */
export function scheduleDispatchInBackground(
  jobId: string,
  baseUrl: string,
  tenantId: string,
): void {
  void runOutsideRlsScope(() => runDispatch(jobId, baseUrl, tenantId)).catch((err) => {
    console.error('[dispatch/background] Engine error:', err);
  });
}

/* ─────────────────────────────────────────────────────────────
   Main orchestrator
───────────────────────────────────────────────────────────── */
export async function runDispatch(
  jobId:    string,
  baseUrl:  string = '',
  tenantId?: string,
): Promise<{ status: string; jobId: string; candidatesFound: number }> {
  await ensureDispatchSchema();

  const effectiveTenantId = tenantId ?? (await resolveTenantForJob(jobId));
  if (!effectiveTenantId) {
    return { status: 'JOB_NOT_FOUND', jobId, candidatesFound: 0 };
  }

  // Defer network side-effects (Twilio / FCM / recursive re-dispatch) until after DB commit
  const postCommitTasks: Array<() => Promise<void>> = [];

  const outcome = await withTenantRls(
    prisma,
    effectiveTenantId,
    async (tx) => {
      const job = await loadJob(jobId, effectiveTenantId, tx);
      if (!job) return { status: 'JOB_NOT_FOUND', jobId, candidatesFound: 0 };

      // Guard: only process jobs in PENDING or RETRYING state
      if (!['PENDING', 'RETRYING'].includes(job.status)) {
        return { status: 'ALREADY_PROCESSED', jobId, candidatesFound: 0 };
      }

      const config = await loadDispatchConfig(job.tenantId, job.serviceType, job.priority, tx);

      // ── Update status → SEARCHING ──────────────────────────────
      await bestEffortInTx(tx, 'dispatch.markSearching', () =>
        tx.$executeRawUnsafe(
          `UPDATE dispatch_jobs SET status = 'SEARCHING', updated_at = NOW() WHERE id = $1::uuid AND tenant_id = $2`,
          jobId,
          job.tenantId,
        ),
      );

      // ── AMBULANCE EMERGENCY / P1 / P2: try preemption first ────
      if (
        job.serviceType === 'AMBULANCE' &&
        ['EMERGENCY', 'P1', 'P2'].includes(job.priority) &&
        config.allowPreemption
      ) {
        const preempt = await attemptPreemption(job, tx);
        if (preempt.preempted && preempt.vehicleId && preempt.driverId) {
          const preemptCandidate: Candidate = {
            driverId:         preempt.driverId,
            vehicleId:        preempt.vehicleId,
            driverPhone:      preempt.driverPhone,
            distanceKm:       0,
            etaMinutes:       0,
            driverRating:     4.5,
            vehicleCapacity:  1,
            utilizationScore: 0,
            costPerKm:        0,
          };
          const token = await createAttempt(jobId, 1, preemptCandidate, tx);

          await bestEffortInTx(tx, 'dispatch.offerPreempted', () =>
            tx.$executeRawUnsafe(`
              UPDATE dispatch_jobs
              SET status              = 'OFFERED',
                  assigned_driver_id  = $2,
                  assigned_vehicle_id = $3,
                  driver_id           = $2,
                  vehicle_id          = $3,
                  current_attempt     = 1,
                  updated_at          = NOW()
              WHERE id = $1::uuid AND tenant_id = $4
            `, jobId, preempt.driverId, preempt.vehicleId, job.tenantId),
          );

          // Sync clinical call log for BOTH the emergency call and displaced call
          await syncAmbulanceCallFromDispatch(tx, {
            tenantId:       job.tenantId,
            jobId,
            dispatchStatus: 'OFFERED',
            priority:       job.priority,
            vehicleId:      preempt.vehicleId,
            driverId:       preempt.driverId,
            pickupLocation: job.originAddress,
            destination:    job.destinationAddress,
            pickupLat:      job.pickupLat,
            pickupLng:      job.pickupLng,
          });
          if (preempt.displacedJobId) {
            await syncAmbulanceCallFromDispatch(tx, {
              tenantId:       job.tenantId,
              jobId:          preempt.displacedJobId,
              dispatchStatus: 'RETRYING',
              priority:       'P3',
            });
          }

          postCommitTasks.push(async () => {
            notifyAmbulanceCadChanged(job.tenantId, 'ambulance.dispatch.preempted', {
              jobId,
              priority: job.priority,
              vehicleId: preempt.vehicleId,
              displacedJobId: preempt.displacedJobId ?? null,
            });
            await notifyPreemption(
              preempt.driverId!,
              preempt.driverPhone,
              job,
              token,
              baseUrl,
            );
            if (preempt.displacedJobId) {
              scheduleDispatchInBackground(preempt.displacedJobId, baseUrl, job.tenantId);
            }
          });

          return { status: 'PREEMPTION_OFFERED', jobId, candidatesFound: 1 };
        }
      }

      // ── Build candidate pool ───────────────────────────────────
      let candidates: Candidate[];
      if (job.serviceType === 'AMBULANCE') {
        candidates = await getAmbulanceEligibleCandidates(
          job,
          config.dispatchRadiusKm,
          config.crossZoneAllowed,
          tx,
        );
      } else {
        candidates = await getEligibleCandidates(
          job,
          config.dispatchRadiusKm,
          config.preferSameZone,
          tx,
        );
      }

      if (candidates.length === 0) {
        if (job.serviceType === 'AMBULANCE') {
          await ambulanceFallback(job, [], tx);
        } else {
          await bestEffortInTx(tx, 'dispatch.escalateNoCandidates', () =>
            tx.$executeRawUnsafe(`
              UPDATE dispatch_jobs
              SET status = 'ESCALATED', escalated_at = NOW(), updated_at = NOW()
              WHERE id = $1::uuid AND tenant_id = $2
            `, jobId, job.tenantId),
          );
        }
        return { status: 'NO_CANDIDATES', jobId, candidatesFound: 0 };
      }

      // ── Score + rank ───────────────────────────────────────────
      const ranked: Candidate[] = rankCandidates(candidates, job, config.weights);

      // ── Try each candidate ─────────────────────────────────────
      let attempt = job.currentAttempt;
      const maxAttempts = Math.max(config.maxAttempts, job.maxAttempts || 3);
      for (const candidate of ranked) {
        if (attempt >= maxAttempts) break;
        attempt++;

        await bestEffortInTx(tx, 'dispatch.incAttempt', () =>
          tx.$executeRawUnsafe(
            `UPDATE dispatch_jobs SET current_attempt = $2, updated_at = NOW() WHERE id = $1::uuid AND tenant_id = $3`,
            jobId,
            attempt,
            job.tenantId,
          ),
        );

        const locked = await lockCandidate(candidate, jobId, job.tenantId, tx);
        if (!locked) continue;

        const token = await createAttempt(jobId, attempt, candidate, tx);

        await bestEffortInTx(tx, 'dispatch.markOffered', () =>
          tx.$executeRawUnsafe(`
            UPDATE dispatch_jobs
            SET status              = 'OFFERED',
                assigned_driver_id  = $2,
                assigned_vehicle_id = $3,
                driver_id           = $2,
                vehicle_id          = $3,
                dispatch_score      = $4,
                updated_at          = NOW()
            WHERE id = $1::uuid AND tenant_id = $5
          `, jobId, candidate.driverId, candidate.vehicleId, candidate.score ?? 0, job.tenantId),
        );

        if (job.serviceType === 'AMBULANCE') {
          await syncAmbulanceCallFromDispatch(tx, {
            tenantId:       job.tenantId,
            jobId,
            dispatchStatus: 'OFFERED',
            priority:       job.priority,
            vehicleId:      candidate.vehicleId,
            driverId:       candidate.driverId,
            pickupLocation: job.originAddress,
            destination:    job.destinationAddress,
            pickupLat:      job.pickupLat,
            pickupLng:      job.pickupLng,
            etaMinutes:     candidate.etaMinutes,
            etaDistanceKm:  candidate.distanceKm,
            etaProvider:    candidate.etaProvider ?? 'road_detour_fallback',
          });
          postCommitTasks.push(async () => {
            notifyAmbulanceCadChanged(job.tenantId, 'ambulance.dispatch.offered', {
              jobId,
              priority: job.priority,
              vehicleId: candidate.vehicleId,
              etaMinutes: candidate.etaMinutes,
              distanceKm: candidate.distanceKm,
            });
          });
        }

        postCommitTasks.push(() =>
          notifyDriver(candidate, job, token, baseUrl, candidate.driverPhone),
        );

        return { status: 'OFFERED', jobId, candidatesFound: candidates.length };
      }

      // ── All candidates exhausted → escalate ───────────────────
      if (job.serviceType === 'AMBULANCE') {
        const fb = await ambulanceFallback(job, candidates, tx);
        if (fb.assigned && fb.candidate) {
          await syncAmbulanceCallFromDispatch(tx, {
            tenantId:       job.tenantId,
            jobId,
            dispatchStatus: 'OFFERED',
            priority:       job.priority,
            vehicleId:      fb.candidate.vehicleId,
            driverId:       fb.candidate.driverId,
            pickupLocation: job.originAddress,
            destination:    job.destinationAddress,
            pickupLat:      job.pickupLat,
            pickupLng:      job.pickupLng,
            etaMinutes:     fb.candidate.etaMinutes,
            etaDistanceKm:  fb.candidate.distanceKm,
            etaProvider:    fb.candidate.etaProvider ?? 'road_detour_fallback',
          });
        }
        postCommitTasks.push(async () => {
          notifyAmbulanceCadChanged(job.tenantId, 'ambulance.dispatch.escalated', {
            jobId,
            priority: job.priority,
            fallbackAssigned: Boolean(fb.assigned),
          });
        });
      } else {
        await bestEffortInTx(tx, 'dispatch.escalateExhausted', () =>
          tx.$executeRawUnsafe(`
            UPDATE dispatch_jobs
            SET status = 'ESCALATED', escalated_at = NOW(), updated_at = NOW()
            WHERE id = $1::uuid AND tenant_id = $2
          `, jobId, job.tenantId),
        );
      }

      return { status: 'ESCALATED', jobId, candidatesFound: candidates.length };
    },
    { skipSessionRevocationGuard: true },
  );

  for (const task of postCommitTasks) {
    await task().catch((e) => console.error('[dispatch] Post-commit task failed:', e));
  }

  return outcome;
}

/* ─────────────────────────────────────────────────────────────
   Handle driver response (accept / reject / timeout)
───────────────────────────────────────────────────────────── */
export async function handleDriverResponse(
  acceptToken: string,
  action:      'accept' | 'reject' | 'timeout',
  reason?:     string,
  baseUrl?:    string,
  tenantId?:   string,
): Promise<{ ok: boolean; jobId?: string; message: string }> {
  await ensureDispatchSchema();

  const effectiveTenantId = tenantId ?? (await resolveTenantForToken(acceptToken));
  if (!effectiveTenantId) {
    return { ok: false, message: 'Invalid or expired token' };
  }

  const { outcome, redispatchJobId, cadEvent } = await withTenantRls(
    prisma,
    effectiveTenantId,
    async (tx) => {
      type AttemptRow = Row & {
        id: string;
        dispatch_job_id: string;
        driver_id: string;
        vehicle_id: string;
        response?: string | null;
      };

      const attemptRows = await bestEffortInTx(tx, 'dispatch.loadAttempt', () =>
        tx.$queryRawUnsafe<AttemptRow[]>(
          `SELECT da.*
             FROM dispatch_attempts da
             JOIN dispatch_jobs dj ON dj.id = da.dispatch_job_id
            WHERE da.accept_token = $1
              AND dj.tenant_id = $2
            LIMIT 1`,
          acceptToken,
          effectiveTenantId,
        ),
      );
      const attempt = attemptRows?.[0];
      if (!attempt) {
        return {
          outcome: { ok: false, message: 'Invalid or expired token' },
          redispatchJobId: null as string | null,
          cadEvent: null as { type: string; payload: Record<string, unknown> } | null,
        };
      }

      const jobId     = s(attempt.dispatch_job_id);
      const driverId  = s(attempt.driver_id);
      const vehicleId = s(attempt.vehicle_id);

      if (attempt.response && attempt.response !== 'PENDING') {
        return {
          outcome: {
            ok: false,
            jobId,
            message: `Dispatch offer was already ${String(attempt.response).toLowerCase()}`,
          },
          redispatchJobId: null as string | null,
          cadEvent: null as { type: string; payload: Record<string, unknown> } | null,
        };
      }

      const job = await loadJob(jobId, effectiveTenantId, tx);
      if (!job) {
        return {
          outcome: { ok: false, message: 'Dispatch job not found' },
          redispatchJobId: null as string | null,
          cadEvent: null as { type: string; payload: Record<string, unknown> } | null,
        };
      }

      const response = action === 'accept' ? 'ACCEPTED' : action === 'reject' ? 'REJECTED' : 'TIMEOUT';
      await bestEffortInTx(tx, 'dispatch.recordAttemptResponse', () =>
        tx.$executeRawUnsafe(`
          UPDATE dispatch_attempts
          SET response = $2, rejection_reason = $3, responded_at = NOW()
          WHERE accept_token = $1 AND (response IS NULL OR response = 'PENDING')
        `, acceptToken, response, reason ?? null),
      );

      if (action === 'accept') {
        if (!['OFFERED', 'SEARCHING', 'RETRYING'].includes(job.status)) {
          return {
            outcome: { ok: false, jobId, message: `Job is no longer available (current status: ${job.status})` },
            redispatchJobId: null as string | null,
            cadEvent: null as { type: string; payload: Record<string, unknown> } | null,
          };
        }

        await bestEffortInTx(tx, 'dispatch.acceptJob', () =>
          tx.$executeRawUnsafe(`
            UPDATE dispatch_jobs
            SET status              = 'ACCEPTED',
                assigned_driver_id  = $2,
                assigned_vehicle_id = $3,
                driver_id           = $2,
                vehicle_id          = $3,
                updated_at          = NOW()
            WHERE id = $1::uuid AND tenant_id = $4
          `, jobId, driverId, vehicleId, effectiveTenantId),
        );

        await bestEffortInTx(tx, 'dispatch.markDriverBusy', () =>
          tx.$executeRawUnsafe(`
            UPDATE driver_availability
            SET status = 'BUSY', current_job_id = $2::uuid, updated_at = NOW()
            WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $3)
          `, driverId, jobId, effectiveTenantId),
        );

        await syncBookingAssignment(job.bookingId, job.tenantId, driverId, vehicleId, tx, 'CONFIRMED');

        let localCadEvent: { type: string; payload: Record<string, unknown> } | null = null;
        if (job.serviceType === 'AMBULANCE') {
          await syncAmbulanceCallFromDispatch(tx, {
            tenantId:       job.tenantId,
            jobId,
            dispatchStatus: 'ACCEPTED',
            priority:       job.priority,
            vehicleId,
            driverId,
            pickupLocation: job.originAddress,
            destination:    job.destinationAddress,
            pickupLat:      job.pickupLat,
            pickupLng:      job.pickupLng,
          });
          localCadEvent = { type: 'ambulance.dispatch.accepted', payload: { jobId, vehicleId, driverId } };
        }

        return {
          outcome: { ok: true, jobId, message: 'Dispatch accepted' },
          redispatchJobId: null as string | null,
          cadEvent: localCadEvent,
        };
      }

      let localRedispatchJobId: string | null = null;
      let localCadEvent: { type: string; payload: Record<string, unknown> } | null = null;

      if (job.status === 'OFFERED' && (!job.assignedDriverId || job.assignedDriverId === driverId)) {
        await releaseLock({ driverId, vehicleId }, effectiveTenantId, tx, jobId);

        await bestEffortInTx(tx, 'dispatch.requeueRetrying', () =>
          tx.$executeRawUnsafe(`
            UPDATE dispatch_jobs
            SET status              = 'RETRYING',
                assigned_driver_id  = NULL,
                assigned_vehicle_id = NULL,
                driver_id           = NULL,
                vehicle_id          = NULL,
                updated_at          = NOW()
            WHERE id = $1::uuid AND tenant_id = $2 AND status = 'OFFERED'
          `, jobId, effectiveTenantId),
        );

        if (job.serviceType === 'AMBULANCE') {
          await syncAmbulanceCallFromDispatch(tx, {
            tenantId:       job.tenantId,
            jobId,
            dispatchStatus: 'RETRYING',
            priority:       job.priority,
          });
          localCadEvent = { type: 'ambulance.dispatch.retrying', payload: { jobId, action } };
        }

        localRedispatchJobId = jobId;
      }

      return {
        outcome: { ok: true, jobId, message: `Dispatch ${action}ed — re-dispatching` },
        redispatchJobId: localRedispatchJobId,
        cadEvent: localCadEvent,
      };
    },
    { skipSessionRevocationGuard: true },
  );

  if (cadEvent) {
    notifyAmbulanceCadChanged(effectiveTenantId, cadEvent.type, cadEvent.payload);
  }

  if (redispatchJobId) {
    await runOutsideRlsScope(() => runDispatch(redispatchJobId, baseUrl ?? '', effectiveTenantId)).catch(
      (e) => console.error('[dispatch/respond] Re-dispatch failed:', e),
    );
  }

  return outcome;
}

/* ─────────────────────────────────────────────────────────────
   Manual override (admin)
───────────────────────────────────────────────────────────── */
export async function manualOverride(
  jobId:     string,
  driverId:  string,
  vehicleId: string,
  adminId?:  string,
  tenantId?: string,
): Promise<boolean> {
  await ensureDispatchSchema();

  const effectiveTenantId = tenantId ?? (await resolveTenantForJob(jobId));
  if (!effectiveTenantId) return false;

  const { ok: overridden, isAmbulance } = await withTenantRls(
    prisma,
    effectiveTenantId,
    async (tx) => {
      const job = await loadJob(jobId, effectiveTenantId, tx);
      if (!job) return { ok: false, isAmbulance: false };
      if (tenantId && job.tenantId !== tenantId) return { ok: false, isAmbulance: false };

      if (job.assignedDriverId && job.assignedDriverId !== driverId) {
        await releaseLock(
          {
            driverId: job.assignedDriverId,
            vehicleId: job.assignedVehicleId ?? '',
          },
          effectiveTenantId,
          tx,
          jobId,
        );
      }

      await bestEffortInTx(tx, 'dispatch.manualOverride.job', () =>
        tx.$executeRawUnsafe(`
          UPDATE dispatch_jobs
          SET status              = 'ACCEPTED',
              assigned_driver_id  = $2,
              assigned_vehicle_id = $3,
              driver_id           = $2,
              vehicle_id          = $3,
              updated_at          = NOW()
          WHERE id = $1::uuid AND tenant_id = $4
        `, jobId, driverId, vehicleId, job.tenantId),
      );

      await bestEffortInTx(tx, 'dispatch.manualOverride.driver', () =>
        tx.$executeRawUnsafe(`
          UPDATE driver_availability
          SET status = 'BUSY', current_job_id = $2::uuid, updated_at = NOW()
          WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $3)
        `, driverId, jobId, job.tenantId),
      );

      await bestEffortInTx(tx, 'dispatch.manualOverride.vehicle', () =>
        tx.$executeRawUnsafe(
          `UPDATE vehicles SET status = 'IN_USE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
          vehicleId,
          job.tenantId,
        ),
      );

      await syncBookingAssignment(job.bookingId, job.tenantId, driverId, vehicleId, tx, 'CONFIRMED');

      if (job.serviceType === 'AMBULANCE') {
        await syncAmbulanceCallFromDispatch(tx, {
          tenantId:       job.tenantId,
          jobId,
          dispatchStatus: 'ACCEPTED',
          priority:       job.priority,
          vehicleId,
          driverId,
          pickupLocation: job.originAddress,
          destination:    job.destinationAddress,
          pickupLat:      job.pickupLat,
          pickupLng:      job.pickupLng,
        });
      }

      await logAuditInTx({
        tenantId:   job.tenantId,
        entityType: 'DispatchJob',
        entityId:   jobId,
        action:     'MANUAL_OVERRIDE',
        userId:     adminId ?? 'system',
        details:    `Admin manually assigned driver ${driverId} / vehicle ${vehicleId}`,
      }, tx);

      return { ok: true, isAmbulance: job.serviceType === 'AMBULANCE' };
    },
    { skipSessionRevocationGuard: true },
  );

  if (overridden && isAmbulance) {
    notifyAmbulanceCadChanged(effectiveTenantId, 'ambulance.dispatch.override', {
      jobId,
      vehicleId,
      driverId,
    });
  }

  return overridden;
}
