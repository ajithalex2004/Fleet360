export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import {
  dispositionToCallStatus,
  recordUnitAssignment,
  syncDispatchJobFromAmbulanceCall,
  syncUnitAssignmentsStatus,
  VALID_DISPOSITIONS,
  type AmbulanceDisposition,
} from '@/lib/dispatch/ambulance-sync';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

/**
 * PATCH /api/ambulance/calls/[id] — advance status, assign/reassign unit, update clinical fields, or cancel/stand-down
 *
 * P0 Fixes:
 *  - Parameterized SQL for all timestamp metrics (zero SQL string interpolation)
 *  - Correct `scene_time_min` (computed from `on_scene_at`, NOT `call_received_at`)
 *  - Computes `transport_time_min` on arrival `AT_HOSPITAL` (from `transport_start_at`)
 *  - Atomic `FOR UPDATE` locking on manual assignment (prevents concurrent double-booking)
 *  - Unified `IN_USE` / `AVAILABLE` vehicle status & `driver_availability` release on `CLEARED` / `CANCELLED`
 *  - Explicit `tenant_id` defense-in-depth on every statement + bidirectional `dispatch_jobs` sync
 */

const NEXT_STATUS: Record<string, string> = {
  CALL_RECEIVED: 'DISPATCHED',
  DISPATCHED:    'ON_SCENE',
  ON_SCENE:      'TRANSPORTING',
  TRANSPORTING:  'AT_HOSPITAL',
  AT_HOSPITAL:   'CLEARED',
};

const STATUS_TIMESTAMP: Record<string, string> = {
  DISPATCHED:   'dispatched_at',
  ON_SCENE:     'on_scene_at',
  TRANSPORTING: 'transport_start_at',
  AT_HOSPITAL:  'at_hospital_at',
  CLEARED:      'cleared_at',
};

function elapsedMinutes(fromIso: string | Date | null | undefined): number | null {
  if (!fromIso) return null;
  const t = new Date(fromIso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60_000));
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  type SseEmit = { eventType: string; payload: Record<string, unknown> } | null;

  const { response, sseEmit } = await withTenantRls(prisma, tenantId, async (tx): Promise<{ response: NextResponse; sseEmit: SseEmit }> => {
    try {
      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const { action } = body;

      if (action === 'advance') {
        type StatusRow = {
          status: string;
          call_received_at: string;
          dispatched_at: string | null;
          on_scene_at: string | null;
          transport_start_at: string | null;
          vehicle_id: string | null;
          driver_id: string | null;
          dispatch_job_id?: string | null;
        };

        const rows =
          (await bestEffortInTx(tx, 'ambulance.advance.loadFull', () =>
            tx.$queryRawUnsafe<StatusRow[]>(
              `SELECT status, call_received_at, dispatched_at, on_scene_at, transport_start_at,
                      vehicle_id, driver_id::text, dispatch_job_id::text
                 FROM ambulance_calls
                WHERE id = $1::uuid AND tenant_id = $2
                FOR UPDATE`,
              params.id,
              tenantId,
            ),
          )) ??
          (await tx.$queryRawUnsafe<StatusRow[]>(
            `SELECT status, call_received_at, dispatched_at, on_scene_at, transport_start_at,
                    vehicle_id, driver_id::text
               FROM ambulance_calls
              WHERE id = $1::uuid AND tenant_id = $2
              FOR UPDATE`,
            params.id,
            tenantId,
          ));

        const call = rows[0];
        if (!call) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };

        const nextStatus = NEXT_STATUS[call.status];
        if (!nextStatus) return { response: NextResponse.json({ error: 'No next status available' }, { status: 400 }), sseEmit: null };

        const tsField = STATUS_TIMESTAMP[nextStatus];
        const setParts: string[] = ['status = $1', 'updated_at = NOW()'];
        const vals: unknown[] = [nextStatus];

        if (tsField) {
          setParts.push(`${tsField} = NOW()`);
        }

        // Response time: dispatched_at (or call_received_at) -> ON_SCENE
        if (nextStatus === 'ON_SCENE') {
          const respMin = elapsedMinutes(call.dispatched_at ?? call.call_received_at);
          if (respMin !== null) {
            vals.push(respMin);
            setParts.push(`response_time_min = $${vals.length}`);
          }
        }
        // Scene time: on_scene_at -> TRANSPORTING (fixes bug that used call_received_at)
        if (nextStatus === 'TRANSPORTING') {
          const sceneMin = elapsedMinutes(call.on_scene_at ?? call.dispatched_at);
          if (sceneMin !== null) {
            vals.push(sceneMin);
            setParts.push(`scene_time_min = $${vals.length}`);
          }
        }
        // Transport time: transport_start_at -> AT_HOSPITAL (previously never computed)
        if (nextStatus === 'AT_HOSPITAL') {
          const transportMin = elapsedMinutes(call.transport_start_at);
          if (transportMin !== null) {
            vals.push(transportMin);
            setParts.push(`transport_time_min = $${vals.length}`);
          }
        }

        vals.push(params.id, tenantId);
        const idIdx = vals.length - 1;
        const tenantIdx = vals.length;

        await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls SET ${setParts.join(', ')} WHERE id = $${idIdx}::uuid AND tenant_id = $${tenantIdx}`,
          ...vals,
        );

        // When clearing via normal hospital handover, default disposition to TRANSPORTED if unset
        if (nextStatus === 'CLEARED') {
          await bestEffortInTx(tx, 'ambulance.advance.defaultDisposition', () =>
            tx.$executeRawUnsafe(
              `UPDATE ambulance_calls
                  SET disposition = COALESCE(disposition, 'TRANSPORTED'), updated_at = NOW()
                WHERE id = $1::uuid AND tenant_id = $2`,
              params.id,
              tenantId,
            ),
          );
        }

        // Sync back to dispatch_jobs & all 1-to-many assigned units (releases ALL units on CLEARED)
        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: call.dispatch_job_id,
          ambulanceStatus: nextStatus,
          vehicleId: call.vehicle_id,
          driverId: call.driver_id,
        });
        await syncUnitAssignmentsStatus(tx, {
          tenantId,
          callId: params.id,
          ambulanceStatus: nextStatus,
        });

        // When cleared: release both vehicle and driver_availability
        if (nextStatus === 'CLEARED') {
          if (call.vehicle_id) {
            await bestEffortInTx(tx, 'ambulance.advance.releaseVehicle', () =>
              tx.$executeRawUnsafe(
                `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
                  WHERE id::text = $1 AND tenant_id::text = $2`,
                call.vehicle_id,
                tenantId,
              ),
            );
          }
          if (call.driver_id) {
            await bestEffortInTx(tx, 'ambulance.advance.releaseDriver', () =>
              tx.$executeRawUnsafe(
                `UPDATE driver_availability
                    SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                  WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
                call.driver_id,
                tenantId,
              ),
            );
          }
        }

        return {
          response: NextResponse.json({ ok: true, newStatus: nextStatus }),
          sseEmit: { eventType: 'ambulance.call.status', payload: { callId: params.id, status: nextStatus } },
        };
      }

      if (action === 'disposition') {
        const rawDisposition = typeof body.disposition === 'string' ? body.disposition.trim().toUpperCase() : '';
        const dispositionNotes = typeof body.dispositionNotes === 'string' && body.dispositionNotes.trim()
          ? body.dispositionNotes.trim()
          : null;
        const refusalSignedBy = typeof body.refusalSignedBy === 'string' && body.refusalSignedBy.trim()
          ? body.refusalSignedBy.trim()
          : null;

        if (!(VALID_DISPOSITIONS as readonly string[]).includes(rawDisposition)) {
          return {
            response: NextResponse.json(
              { error: `Invalid disposition. Allowed: ${VALID_DISPOSITIONS.join(', ')}` },
              { status: 400 },
            ),
            sseEmit: null,
          };
        }
        const disposition = rawDisposition as AmbulanceDisposition;
        if (disposition === 'AMA_REFUSAL' && !refusalSignedBy) {
          return {
            response: NextResponse.json(
              { error: 'AMA Refusal requires refusalSignedBy (patient or witness name)' },
              { status: 400 },
            ),
            sseEmit: null,
          };
        }

        type DispRow = {
          status: string;
          vehicle_id: string | null;
          driver_id: string | null;
          dispatch_job_id?: string | null;
        };
        const rows =
          (await bestEffortInTx(tx, 'ambulance.disposition.loadFull', () =>
            tx.$queryRawUnsafe<DispRow[]>(
              `SELECT status, vehicle_id, driver_id::text, dispatch_job_id::text
                 FROM ambulance_calls
                WHERE id = $1::uuid AND tenant_id = $2
                FOR UPDATE`,
              params.id,
              tenantId,
            ),
          )) ??
          (await tx.$queryRawUnsafe<DispRow[]>(
            `SELECT status, vehicle_id, driver_id::text
               FROM ambulance_calls
              WHERE id = $1::uuid AND tenant_id = $2
              FOR UPDATE`,
            params.id,
            tenantId,
          ));

        const call = rows[0];
        if (!call) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };
        if (call.status === 'CLEARED' || call.status === 'CANCELLED') {
          return {
            response: NextResponse.json({ error: `Call is already ${call.status}` }, { status: 400 }),
            sseEmit: null,
          };
        }

        const targetStatus = dispositionToCallStatus(disposition);
        const updatedFull = await bestEffortInTx(tx, 'ambulance.disposition.updateFull', () =>
          tx.$executeRawUnsafe(
            `UPDATE ambulance_calls
                SET status              = $1,
                    disposition         = $2,
                    disposition_notes   = $3,
                    refusal_signed_by   = $4,
                    cleared_at          = CASE WHEN $1 = 'CLEARED' THEN COALESCE(cleared_at, NOW()) ELSE cleared_at END,
                    cancelled_at        = CASE WHEN $1 = 'CANCELLED' THEN COALESCE(cancelled_at, NOW()) ELSE cancelled_at END,
                    cancellation_reason = CASE WHEN $1 = 'CANCELLED' THEN COALESCE($3, $2) ELSE cancellation_reason END,
                    updated_at          = NOW()
              WHERE id = $5::uuid AND tenant_id = $6`,
            targetStatus,
            disposition,
            dispositionNotes,
            refusalSignedBy,
            params.id,
            tenantId,
          ),
        );
        if (updatedFull == null) {
          await tx.$executeRawUnsafe(
            `UPDATE ambulance_calls
                SET status = $1,
                    cleared_at = CASE WHEN $1 = 'CLEARED' THEN COALESCE(cleared_at, NOW()) ELSE cleared_at END,
                    notes = CONCAT(COALESCE(notes || E'\\n', ''), '[DISPOSITION: ', $2, '] ', COALESCE($3, '')),
                    updated_at = NOW()
              WHERE id = $4::uuid AND tenant_id = $5`,
            targetStatus,
            disposition,
            dispositionNotes ?? refusalSignedBy ?? '',
            params.id,
            tenantId,
          );
        }

        // Release primary vehicle & driver + ALL multi-unit assignments
        if (call.vehicle_id) {
          await bestEffortInTx(tx, 'ambulance.disposition.releaseVehicle', () =>
            tx.$executeRawUnsafe(
              `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
              call.vehicle_id,
              tenantId,
            ),
          );
        }
        if (call.driver_id) {
          await bestEffortInTx(tx, 'ambulance.disposition.releaseDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              call.driver_id,
              tenantId,
            ),
          );
        }

        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: call.dispatch_job_id,
          ambulanceStatus: targetStatus,
          vehicleId: call.vehicle_id,
          driverId: call.driver_id,
        });
        await syncUnitAssignmentsStatus(tx, {
          tenantId,
          callId: params.id,
          ambulanceStatus: targetStatus,
        });

        await logAuditInTx({
          tenantId,
          entityType: 'AmbulanceCall',
          entityId:   params.id,
          action:     'DISPOSITION',
          userId:     req.headers.get('x-user-id') ?? 'system',
          details:    `Closed call with non-linear disposition=${disposition} -> ${targetStatus}${refusalSignedBy ? ` (signed by ${refusalSignedBy})` : ''}${dispositionNotes ? `: ${dispositionNotes}` : ''}`,
        }, tx);

        return {
          response: NextResponse.json({ ok: true, newStatus: targetStatus, disposition }),
          sseEmit: {
            eventType: 'ambulance.call.disposition',
            payload: { callId: params.id, status: targetStatus, disposition },
          },
        };
      }

      if (action === 'swap_unit') {
        const {
          newVehicleId,
          newDriverId,
          paramedicName,
          oldVehicleId,
          reason,
        } = body as {
          newVehicleId?: string;
          newDriverId?: string | null;
          paramedicName?: string | null;
          oldVehicleId?: string | null;
          reason?: string | null;
        };

        if (!newVehicleId || typeof newVehicleId !== 'string') {
          return {
            response: NextResponse.json({ error: 'newVehicleId is required for unit swap' }, { status: 400 }),
            sseEmit: null,
          };
        }

        type SwapRow = {
          status: string;
          vehicle_id: string | null;
          driver_id: string | null;
          dispatch_job_id?: string | null;
        };
        const rows =
          (await bestEffortInTx(tx, 'ambulance.swap.loadFull', () =>
            tx.$queryRawUnsafe<SwapRow[]>(
              `SELECT status, vehicle_id, driver_id::text, dispatch_job_id::text
                 FROM ambulance_calls
                WHERE id = $1::uuid AND tenant_id = $2
                FOR UPDATE`,
              params.id,
              tenantId,
            ),
          )) ??
          (await tx.$queryRawUnsafe<SwapRow[]>(
            `SELECT status, vehicle_id, driver_id::text
               FROM ambulance_calls
              WHERE id = $1::uuid AND tenant_id = $2
              FOR UPDATE`,
            params.id,
            tenantId,
          ));

        const call = rows[0];
        if (!call) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };
        if (call.status === 'CLEARED' || call.status === 'CANCELLED') {
          return {
            response: NextResponse.json({ error: `Cannot swap unit on a ${call.status} call` }, { status: 400 }),
            sseEmit: null,
          };
        }

        const prevVehicleId = oldVehicleId || call.vehicle_id;
        if (prevVehicleId === newVehicleId) {
          return {
            response: NextResponse.json({ error: 'Replacement unit must be different from current unit' }, { status: 400 }),
            sseEmit: null,
          };
        }

        // Lock replacement ambulance atomically
        const [newVeh] = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
          `SELECT id::text, status FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL FOR UPDATE`,
          newVehicleId,
          tenantId,
        );
        if (!newVeh) {
          return { response: NextResponse.json({ error: 'Replacement ambulance not found in this tenant' }, { status: 404 }), sseEmit: null };
        }
        if (newVeh.status === 'IN_USE' || newVeh.status === 'DISPATCHED') {
          return { response: NextResponse.json({ error: 'Replacement ambulance is already assigned to another active call' }, { status: 409 }), sseEmit: null };
        }

        const swapReason = reason?.trim() || 'Operational Unit Swap';

        // Stand down & release previous unit
        if (prevVehicleId) {
          await bestEffortInTx(tx, 'ambulance.swap.standDownOld', () =>
            tx.$executeRawUnsafe(
              `UPDATE ambulance_unit_assignments
                  SET status = 'STOOD_DOWN',
                      released_at = NOW(),
                      notes = CONCAT(COALESCE(notes || ' | ', ''), 'Swapped out: ', $1),
                      updated_at = NOW()
                WHERE call_id = $2::uuid AND vehicle_id = $3 AND tenant_id = $4
                  AND status NOT IN ('RELEASED', 'STOOD_DOWN')`,
              swapReason,
              params.id,
              prevVehicleId,
              tenantId,
            ),
          );
          await bestEffortInTx(tx, 'ambulance.swap.releaseOldVehicle', () =>
            tx.$executeRawUnsafe(
              `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
                WHERE id::text = $1 AND tenant_id::text = $2`,
              prevVehicleId,
              tenantId,
            ),
          );
        }
        if (call.driver_id && call.driver_id !== newDriverId) {
          await bestEffortInTx(tx, 'ambulance.swap.releaseOldDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              call.driver_id,
              tenantId,
            ),
          );
        }

        // Lock replacement vehicle + driver
        await tx.$executeRawUnsafe(
          `UPDATE vehicles SET status = 'IN_USE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
          newVehicleId,
          tenantId,
        );
        if (newDriverId) {
          await bestEffortInTx(tx, 'ambulance.swap.lockNewDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'BUSY', updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              newDriverId,
              tenantId,
            ),
          );
        }

        const nextStatus = call.status === 'CALL_RECEIVED' ? 'DISPATCHED' : call.status;
        await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET vehicle_id     = $1,
                  driver_id      = CASE WHEN $2 ~* '^[0-9a-f-]{36}$' THEN $2::uuid ELSE NULL END,
                  paramedic_name = COALESCE($3, paramedic_name),
                  status         = $4,
                  dispatched_at  = COALESCE(dispatched_at, NOW()),
                  updated_at     = NOW()
            WHERE id = $5::uuid AND tenant_id = $6`,
          newVehicleId,
          newDriverId || '',
          paramedicName || null,
          nextStatus,
          params.id,
          tenantId,
        );

        await recordUnitAssignment(tx, {
          tenantId,
          callId: params.id,
          dispatchJobId: call.dispatch_job_id ?? null,
          vehicleId: newVehicleId,
          driverId: newDriverId || null,
          paramedicName: paramedicName || null,
          unitRole: 'PRIMARY',
          status: 'EN_ROUTE',
          notes: `Swapped in (${swapReason})`,
        });

        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: call.dispatch_job_id,
          ambulanceStatus: nextStatus,
          vehicleId: newVehicleId,
          driverId: newDriverId || null,
        });

        await logAuditInTx({
          tenantId,
          entityType: 'AmbulanceCall',
          entityId:   params.id,
          action:     'SWAP_UNIT',
          userId:     req.headers.get('x-user-id') ?? 'system',
          details:    `Swapped ambulance unit ${prevVehicleId ?? 'none'} -> ${newVehicleId} (${swapReason})`,
        }, tx);

        return {
          response: NextResponse.json({
            ok: true,
            newStatus: nextStatus,
            previousVehicleId: prevVehicleId,
            newVehicleId,
          }),
          sseEmit: {
            eventType: 'ambulance.call.unit_swapped',
            payload: { callId: params.id, previousVehicleId: prevVehicleId, newVehicleId, reason: swapReason },
          },
        };
      }

      if (action === 'assign') {
        const { vehicleId, driverId, paramedicName } = body as {
          vehicleId?: string | null;
          driverId?: string | null;
          paramedicName?: string | null;
        };

        type ExistingCall = {
          id: string;
          status: string;
          vehicle_id: string | null;
          driver_id: string | null;
          dispatch_job_id?: string | null;
        };

        const existingRows =
          (await bestEffortInTx(tx, 'ambulance.assign.loadFull', () =>
            tx.$queryRawUnsafe<ExistingCall[]>(
              `SELECT id::text, status, vehicle_id, driver_id::text, dispatch_job_id::text
                 FROM ambulance_calls
                WHERE id = $1::uuid AND tenant_id = $2
                FOR UPDATE`,
              params.id,
              tenantId,
            ),
          )) ??
          (await tx.$queryRawUnsafe<ExistingCall[]>(
            `SELECT id::text, status, vehicle_id, driver_id::text
               FROM ambulance_calls
              WHERE id = $1::uuid AND tenant_id = $2
              FOR UPDATE`,
            params.id,
            tenantId,
          ));

        const existing = existingRows[0];
        if (!existing) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };

        // Lock target vehicle to prevent concurrent double-booking
        if (vehicleId && vehicleId !== existing.vehicle_id) {
          const [veh] = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
            `SELECT id::text, status FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL FOR UPDATE`,
            vehicleId,
            tenantId,
          );
          if (!veh) {
            return { response: NextResponse.json({ error: 'Selected ambulance not found in this tenant' }, { status: 404 }), sseEmit: null };
          }
          if (veh.status === 'IN_USE' || veh.status === 'DISPATCHED') {
            return { response: NextResponse.json({ error: 'Ambulance is already assigned to another active call' }, { status: 409 }), sseEmit: null };
          }
        }

        // Release previously assigned unit if swapping
        if (existing.vehicle_id && existing.vehicle_id !== vehicleId) {
          await bestEffortInTx(tx, 'ambulance.assign.releaseOldVehicle', () =>
            tx.$executeRawUnsafe(
              `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
              existing.vehicle_id,
              tenantId,
            ),
          );
        }
        if (existing.driver_id && existing.driver_id !== driverId) {
          await bestEffortInTx(tx, 'ambulance.assign.releaseOldDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              existing.driver_id,
              tenantId,
            ),
          );
        }

        const nextStatus = existing.status === 'CALL_RECEIVED' ? 'DISPATCHED' : existing.status;

        await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET vehicle_id     = $1,
                  driver_id      = CASE WHEN $2 ~* '^[0-9a-f-]{36}$' THEN $2::uuid ELSE NULL END,
                  paramedic_name = COALESCE($3, paramedic_name),
                  status         = $4,
                  dispatched_at  = COALESCE(dispatched_at, NOW()),
                  updated_at     = NOW()
            WHERE id = $5::uuid AND tenant_id = $6`,
          vehicleId || null,
          driverId || '',
          paramedicName || null,
          nextStatus,
          params.id,
          tenantId,
        );

        if (vehicleId) {
          await bestEffortInTx(tx, 'ambulance.assign.lockVehicle', () =>
            tx.$executeRawUnsafe(
              `UPDATE vehicles SET status = 'IN_USE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
              vehicleId,
              tenantId,
            ),
          );
        }
        if (driverId) {
          await bestEffortInTx(tx, 'ambulance.assign.lockDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'BUSY', updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              driverId,
              tenantId,
            ),
          );
        }

        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: existing.dispatch_job_id,
          ambulanceStatus: nextStatus,
          vehicleId: vehicleId || null,
          driverId: driverId || null,
        });

        // Stand down superseded PRIMARY assignment if swapping vehicles, then record new PRIMARY assignment
        if (existing.vehicle_id && existing.vehicle_id !== vehicleId) {
          await bestEffortInTx(tx, 'ambulance.assign.standDownOldPrimary', () =>
            tx.$executeRawUnsafe(
              `UPDATE ambulance_unit_assignments
                  SET status = 'STOOD_DOWN', released_at = NOW(), updated_at = NOW()
                WHERE call_id = $1::uuid AND vehicle_id = $2 AND tenant_id = $3
                  AND status NOT IN ('RELEASED', 'STOOD_DOWN')`,
              params.id,
              existing.vehicle_id,
              tenantId,
            ),
          );
        }
        if (vehicleId) {
          await recordUnitAssignment(tx, {
            tenantId,
            callId: params.id,
            dispatchJobId: existing.dispatch_job_id ?? null,
            vehicleId,
            driverId: driverId || null,
            paramedicName: paramedicName || null,
            unitRole: 'PRIMARY',
            status: 'EN_ROUTE',
          });
        }

        await logAuditInTx({
          tenantId,
          entityType: 'AmbulanceCall',
          entityId:   params.id,
          action:     'ASSIGN',
          userId:     req.headers.get('x-user-id') ?? 'system',
          details:    `Assigned vehicle=${vehicleId || 'none'}, driver=${driverId || 'none'}, paramedic=${paramedicName || 'none'}`,
        }, tx);

        return {
          response: NextResponse.json({ ok: true, newStatus: nextStatus }),
          sseEmit: { eventType: 'ambulance.call.assigned', payload: { callId: params.id, vehicleId: vehicleId || null, status: nextStatus } },
        };
      }

      if (action === 'update') {
        const {
          notes,
          destination,
          destinationPlaceId,
          patientName,
          patientAge,
          patientGender,
          chiefComplaint,
          paramedicName,
          priority,
          pickupLocation,
        } = body as Record<string, unknown>;

        const parsedAge = patientAge !== '' && patientAge != null ? Number(patientAge) : null;

        const updated = await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET notes           = COALESCE($1, notes),
                  destination     = COALESCE($2, destination),
                  patient_name    = COALESCE($3, patient_name),
                  patient_age     = COALESCE($4, patient_age),
                  patient_gender  = COALESCE($5, patient_gender),
                  chief_complaint = COALESCE($6, chief_complaint),
                  paramedic_name  = COALESCE($7, paramedic_name),
                  priority        = COALESCE($8, priority),
                  pickup_location = COALESCE($9, pickup_location),
                  updated_at      = NOW()
            WHERE id = $10::uuid AND tenant_id = $11`,
          notes ?? null,
          destination ?? null,
          patientName ?? null,
          Number.isFinite(parsedAge) ? parsedAge : null,
          patientGender ?? null,
          chiefComplaint ?? null,
          paramedicName ?? null,
          priority ?? null,
          pickupLocation ?? null,
          params.id,
          tenantId,
        );
        if (updated === 0) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };

        if (destinationPlaceId != null) {
          await bestEffortInTx(tx, 'ambulance.update.destinationPlaceId', () =>
            tx.$executeRawUnsafe(
              `UPDATE ambulance_calls SET destination_place_id = $1, updated_at = NOW()
                WHERE id = $2::uuid AND tenant_id = $3`,
              String(destinationPlaceId) || null,
              params.id,
              tenantId,
            ),
          );
        }

        return {
          response: NextResponse.json({ ok: true }),
          sseEmit: { eventType: 'ambulance.call.updated', payload: { callId: params.id } },
        };
      }

      if (action === 'cancel' || action === 'stand_down') {
        const reason = typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : 'Cancelled / Stood Down by Dispatch';
        const disp = action === 'stand_down' ? 'STOOD_DOWN' : 'CANCELLED';

        type CancelRow = {
          status: string;
          vehicle_id: string | null;
          driver_id: string | null;
          dispatch_job_id?: string | null;
        };
        const rows =
          (await bestEffortInTx(tx, 'ambulance.cancel.loadFull', () =>
            tx.$queryRawUnsafe<CancelRow[]>(
              `SELECT status, vehicle_id, driver_id::text, dispatch_job_id::text
                 FROM ambulance_calls
                WHERE id = $1::uuid AND tenant_id = $2
                FOR UPDATE`,
              params.id,
              tenantId,
            ),
          )) ??
          (await tx.$queryRawUnsafe<CancelRow[]>(
            `SELECT status, vehicle_id, driver_id::text
               FROM ambulance_calls
              WHERE id = $1::uuid AND tenant_id = $2
              FOR UPDATE`,
            params.id,
            tenantId,
          ));

        const call = rows[0];
        if (!call) return { response: NextResponse.json({ error: 'Call not found' }, { status: 404 }), sseEmit: null };
        if (call.status === 'CLEARED' || call.status === 'CANCELLED') {
          return { response: NextResponse.json({ error: `Call is already ${call.status}` }, { status: 400 }), sseEmit: null };
        }

        const cancelledFull = await bestEffortInTx(tx, 'ambulance.cancel.updateFull', () =>
          tx.$executeRawUnsafe(
            `UPDATE ambulance_calls
                SET status = 'CANCELLED',
                    disposition = $1,
                    disposition_notes = $2,
                    cancelled_at = NOW(),
                    cancellation_reason = $2,
                    updated_at = NOW()
              WHERE id = $3::uuid AND tenant_id = $4`,
            disp,
            reason,
            params.id,
            tenantId,
          ),
        );
        if (cancelledFull == null) {
          await tx.$executeRawUnsafe(
            `UPDATE ambulance_calls
                SET status = 'CANCELLED',
                    notes = CONCAT(COALESCE(notes || E'\\n', ''), '[CANCELLED] ', $1),
                    updated_at = NOW()
              WHERE id = $2::uuid AND tenant_id = $3`,
            reason,
            params.id,
            tenantId,
          );
        }

        if (call.vehicle_id) {
          await bestEffortInTx(tx, 'ambulance.cancel.releaseVehicle', () =>
            tx.$executeRawUnsafe(
              `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
              call.vehicle_id,
              tenantId,
            ),
          );
        }
        if (call.driver_id) {
          await bestEffortInTx(tx, 'ambulance.cancel.releaseDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              call.driver_id,
              tenantId,
            ),
          );
        }

        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: call.dispatch_job_id,
          ambulanceStatus: 'CANCELLED',
          vehicleId: call.vehicle_id,
          driverId: call.driver_id,
        });
        await syncUnitAssignmentsStatus(tx, {
          tenantId,
          callId: params.id,
          ambulanceStatus: 'CANCELLED',
        });

        await logAuditInTx({
          tenantId,
          entityType: 'AmbulanceCall',
          entityId:   params.id,
          action:     'CANCEL',
          userId:     req.headers.get('x-user-id') ?? 'system',
          details:    `Ambulance call stood down / cancelled (${disp}): ${reason}`,
        }, tx);

        return {
          response: NextResponse.json({ ok: true, newStatus: 'CANCELLED', disposition: disp }),
          sseEmit: { eventType: 'ambulance.call.cancelled', payload: { callId: params.id, disposition: disp } },
        };
      }

      return { response: NextResponse.json({ error: 'Unknown action' }, { status: 400 }), sseEmit: null };
    } catch (err) {
      console.error('[ambulance/calls/:id PATCH]', err);
      return { response: NextResponse.json({ error: 'Failed to update call' }, { status: 500 }), sseEmit: null };
    }
  });

  if (sseEmit) {
    notifyAmbulanceCadChanged(tenantId, sseEmit.eventType, sseEmit.payload);
  }

  return response;
}
