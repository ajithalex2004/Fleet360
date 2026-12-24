export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { scheduleDispatchInBackground } from '@/lib/dispatch/engine';
import {
  createDispatchJobForAmbulanceCall,
  nextAmbulanceCallNumber,
  recordUnitAssignment,
  slaMinutesForAmbulancePriority,
} from '@/lib/dispatch/ambulance-sync';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import type { AmbulanceLevel } from '@/lib/dispatch/types';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

/**
 * Unified Ambulance Dispatch Calls API (P0 Stabilization)
 *
 * Lifecycle: CALL_RECEIVED → DISPATCHED → ON_SCENE → TRANSPORTING → AT_HOSPITAL → CLEARED (or CANCELLED)
 * Every logged call automatically creates a synchronized `dispatch_jobs` (service_type = 'AMBULANCE')
 * record and, when unassigned, triggers the RLS-scoped Auto-Dispatch Engine (with P1/P2/EMERGENCY preemption).
 *
 * GET  /api/ambulance/calls?status=&priority=&date=&vehicleId=&limit=
 * POST /api/ambulance/calls  — log new emergency call + create linked dispatch job
 */

const VALID_LEVELS = new Set<AmbulanceLevel>(['BLS', 'ALS', 'ICU']);

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { searchParams } = new URL(req.url);
      const status    = searchParams.get('status')    ?? '';
      const priority  = searchParams.get('priority')  ?? '';
      const date      = searchParams.get('date')      ?? '';
      const vehicleId = searchParams.get('vehicleId') ?? '';
      const limit     = Math.min(200, Math.max(1, Number(searchParams.get('limit') ?? 50)));

      const conds: string[] = ['c.tenant_id = $1'];
      const params: unknown[] = [tenantId];
      let pi = 2;

      if (status)    { conds.push(`c.status = $${pi++}`);                 params.push(status); }
      if (priority)  { conds.push(`c.priority = $${pi++}`);               params.push(priority); }
      if (vehicleId) { conds.push(`c.vehicle_id = $${pi++}`);             params.push(vehicleId); }
      if (date)      { conds.push(`DATE(c.call_received_at) = $${pi++}`); params.push(date); }

      const where = `WHERE ${conds.join(' AND ')}`;

      type CallRow = {
        id: string; call_no: string; status: string; priority: string;
        caller_name: string | null; caller_phone: string | null;
        patient_name: string | null; patient_age: number | null; patient_gender: string | null;
        chief_complaint: string | null; pickup_location: string; destination: string | null;
        pickup_lat?: number | null; pickup_lng?: number | null;
        dropoff_lat?: number | null; dropoff_lng?: number | null;
        required_level?: string | null;
        dispatch_job_id?: string | null; incident_id?: string | null;
        dispatch_status?: string | null; dispatch_priority?: string | null;
        vehicle_id: string | null; vehicle_plate: string | null; vehicle_model: string | null;
        driver_id: string | null; driver_name: string | null; paramedic_name: string | null;
        call_received_at: string; dispatched_at: string | null; on_scene_at: string | null;
        transport_start_at: string | null; at_hospital_at: string | null; cleared_at: string | null;
        cancelled_at?: string | null; cancellation_reason?: string | null;
        disposition?: string | null; disposition_notes?: string | null; refusal_signed_by?: string | null;
        destination_place_id?: string | null;
        eta_minutes?: number | null; eta_distance_km?: number | null; eta_provider?: string | null;
        sla_deadline?: string | null; sla_breached_at?: string | null;
        response_time_min: number | null; scene_time_min: number | null; transport_time_min: number | null;
        notes: string | null;
      };

      const calls =
        (await bestEffortInTx(tx, 'ambulance.calls.listEnriched', () =>
          tx.$queryRawUnsafe<CallRow[]>(
            `SELECT c.*,
                    v.plate_number AS vehicle_plate,
                    v.model AS vehicle_model,
                    COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name,
                    dj.status AS dispatch_status,
                    dj.priority AS dispatch_priority
               FROM ambulance_calls c
               LEFT JOIN vehicles v ON v.id::text = c.vehicle_id AND v.tenant_id::text = $1
               LEFT JOIN drivers d  ON d.id = c.driver_id AND d.tenant_id::text = $1
               LEFT JOIN dispatch_jobs dj ON dj.id = c.dispatch_job_id AND dj.tenant_id = $1
               ${where}
               ORDER BY c.call_received_at DESC
               LIMIT $${pi}`,
            ...params,
            limit,
          ),
        )) ??
        (await bestEffortInTx(tx, 'ambulance.calls.listBasic', () =>
          tx.$queryRawUnsafe<CallRow[]>(
            `SELECT c.*,
                    v.plate_number AS vehicle_plate,
                    v.model AS vehicle_model,
                    CONCAT(d.first_name, ' ', d.last_name) AS driver_name
               FROM ambulance_calls c
               LEFT JOIN vehicles v ON v.id::text = c.vehicle_id AND v.tenant_id::text = $1
               LEFT JOIN drivers d  ON d.id = c.driver_id AND d.tenant_id::text = $1
               ${where}
               ORDER BY c.call_received_at DESC
               LIMIT $${pi}`,
            ...params,
            limit,
          ),
        )) ??
        [];

      const today = new Date().toISOString().slice(0, 10);
      type StatRow = { status: string; cnt: bigint };
      const stats =
        (await bestEffortInTx(tx, 'ambulance.calls.stats', () =>
          tx.$queryRawUnsafe<StatRow[]>(
            `SELECT status, COUNT(*) AS cnt FROM ambulance_calls WHERE tenant_id = $1 GROUP BY status`,
            tenantId,
          ),
        )) ?? [];

      type AvgRow = { avg_response: number | null };
      const avgResponse =
        (await bestEffortInTx(tx, 'ambulance.calls.avgResp', () =>
          tx.$queryRawUnsafe<AvgRow[]>(
            `SELECT AVG(response_time_min) AS avg_response
               FROM ambulance_calls
              WHERE tenant_id = $1
                AND response_time_min IS NOT NULL
                AND call_received_at >= NOW() - INTERVAL '30 days'`,
            tenantId,
          ),
        )) ?? [{ avg_response: null }];

      const statusMap = Object.fromEntries(stats.map((s) => [s.status, Number(s.cnt)]));

      // Load active 1-to-many unit assignments for returned calls
      type UnitSummaryRow = {
        id: string;
        call_id: string;
        vehicle_id: string;
        vehicle_plate: string | null;
        unit_role: string;
        status: string;
        paramedic_name: string | null;
        driver_id: string | null;
        driver_name: string | null;
        ambulance_level: string | null;
      };
      const callIds = calls.map((c) => c.id);
      const unitRows =
        callIds.length > 0
          ? (await bestEffortInTx(tx, 'ambulance.calls.loadAssignedUnits', () =>
              tx.$queryRawUnsafe<UnitSummaryRow[]>(
                `SELECT
                   u.id::text, u.call_id::text, u.vehicle_id,
                   COALESCE(v.plate_number, v.license_plate, v.registration_no) AS vehicle_plate,
                   u.unit_role, u.status, u.paramedic_name, u.driver_id,
                   COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name,
                   ac.level AS ambulance_level
                 FROM ambulance_unit_assignments u
                 LEFT JOIN vehicles v ON v.id::text = u.vehicle_id AND v.tenant_id::text = $1
                 LEFT JOIN drivers d  ON d.id::text = u.driver_id  AND d.tenant_id::text = $1
                 LEFT JOIN ambulance_capabilities ac ON ac.vehicle_id = u.vehicle_id AND (ac.tenant_id IS NULL OR ac.tenant_id = $1)
                 WHERE u.tenant_id = $1
                   AND u.call_id::text = ANY($2::text[])
                 ORDER BY CASE u.unit_role WHEN 'PRIMARY' THEN 0 ELSE 1 END, u.assigned_at ASC`,
                tenantId,
                callIds,
              ),
            )) ?? []
          : [];

      const unitsByCall = new Map<string, UnitSummaryRow[]>();
      for (const u of unitRows) {
        const list = unitsByCall.get(u.call_id) ?? [];
        list.push(u);
        unitsByCall.set(u.call_id, list);
      }

      return NextResponse.json({
        calls: calls.map((c) => {
          const assignedUnits = (unitsByCall.get(c.id) ?? []).map((u) => ({
            id: u.id,
            vehicleId: u.vehicle_id,
            vehiclePlate: u.vehicle_plate,
            unitRole: u.unit_role,
            status: u.status,
            driverId: u.driver_id,
            driverName: u.driver_name,
            paramedicName: u.paramedic_name,
            ambulanceLevel: u.ambulance_level ?? 'BLS',
          }));
          const activeUnitsCount = assignedUnits.filter(
            (u) => u.status !== 'RELEASED' && u.status !== 'STOOD_DOWN',
          ).length;
          return {
            id: c.id, callNo: c.call_no, status: c.status, priority: c.priority,
            callerName: c.caller_name, callerPhone: c.caller_phone,
            patientName: c.patient_name, patientAge: c.patient_age, patientGender: c.patient_gender,
            chiefComplaint: c.chief_complaint, pickupLocation: c.pickup_location, destination: c.destination,
            pickupLat: c.pickup_lat ?? null, pickupLng: c.pickup_lng ?? null,
            dropoffLat: c.dropoff_lat ?? null, dropoffLng: c.dropoff_lng ?? null,
            requiredLevel: c.required_level ?? 'BLS',
            dispatchJobId: c.dispatch_job_id ?? null,
            dispatchStatus: c.dispatch_status ?? null,
            dispatchPriority: c.dispatch_priority ?? null,
            incidentId: c.incident_id ?? null,
            vehicleId: c.vehicle_id, vehiclePlate: c.vehicle_plate, vehicleModel: c.vehicle_model,
            driverId: c.driver_id, driverName: c.driver_name, paramedicName: c.paramedic_name,
            assignedUnits,
            assignedUnitsCount: activeUnitsCount || (c.vehicle_id ? 1 : 0),
            callReceivedAt: c.call_received_at, dispatchedAt: c.dispatched_at,
            onSceneAt: c.on_scene_at, transportStartAt: c.transport_start_at,
            atHospitalAt: c.at_hospital_at, clearedAt: c.cleared_at,
            cancelledAt: c.cancelled_at ?? null, cancellationReason: c.cancellation_reason ?? null,
            disposition: c.disposition ?? null,
            dispositionNotes: c.disposition_notes ?? null,
            refusalSignedBy: c.refusal_signed_by ?? null,
            destinationPlaceId: c.destination_place_id ?? null,
            etaMinutes: c.eta_minutes != null ? Number(c.eta_minutes) : null,
            etaDistanceKm: c.eta_distance_km != null ? Number(c.eta_distance_km) : null,
            etaProvider: c.eta_provider ?? null,
            slaDeadline: c.sla_deadline ?? null,
            slaBreachedAt: c.sla_breached_at ?? null,
            responseTimeMin: c.response_time_min, sceneTimeMin: c.scene_time_min,
            transportTimeMin: c.transport_time_min, notes: c.notes,
          };
        }),
        stats: {
          callReceived:  statusMap['CALL_RECEIVED'] ?? 0,
          dispatched:    statusMap['DISPATCHED']    ?? 0,
          onScene:       statusMap['ON_SCENE']      ?? 0,
          transporting:  statusMap['TRANSPORTING']  ?? 0,
          atHospital:    statusMap['AT_HOSPITAL']   ?? 0,
          cleared:       statusMap['CLEARED']       ?? 0,
          cancelled:     statusMap['CANCELLED']     ?? 0,
          avgResponseMin: Math.round(Number(avgResponse[0]?.avg_response ?? 0)),
          today,
        },
      });
    } catch (err) {
      console.error('[ambulance/calls GET]', err);
      return NextResponse.json({ error: 'Failed to load calls' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const baseUrl = `${req.nextUrl.protocol}//${req.nextUrl.host}`;

  const { response, backgroundDispatchJobId, createdCallMeta } = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        priority = 'MEDIUM',
        callerName,
        callerPhone,
        patientName,
        patientAge,
        patientGender,
        chiefComplaint,
        pickupLocation,
        destination,
        destinationPlaceId,
        pickupLat,
        pickupLng,
        dropoffLat,
        dropoffLng,
        requiredLevel = 'BLS',
        requiredEquipment = [],
        incidentId,
        vehicleId,
        driverId,
        paramedicName,
        notes,
        autoDispatch = true,
      } = body as {
        priority?: string;
        callerName?: string;
        callerPhone?: string;
        patientName?: string;
        patientAge?: number | string | null;
        patientGender?: string;
        chiefComplaint?: string;
        pickupLocation?: string;
        destination?: string;
        destinationPlaceId?: string | null;
        pickupLat?: number | string | null;
        pickupLng?: number | string | null;
        dropoffLat?: number | string | null;
        dropoffLng?: number | string | null;
        requiredLevel?: string;
        requiredEquipment?: string[];
        incidentId?: string | null;
        vehicleId?: string | null;
        driverId?: string | null;
        paramedicName?: string;
        notes?: string;
        autoDispatch?: boolean;
      };

      if (!pickupLocation?.trim()) {
        return {
          response: NextResponse.json({ error: 'Pickup location is required' }, { status: 400 }),
          backgroundDispatchJobId: null as string | null,
          createdCallMeta: null as { id: string; callNo: string; priority: string; requiredLevel: string } | null,
        };
      }

      const normLevel = String(requiredLevel ?? 'BLS').toUpperCase() as AmbulanceLevel;
      const effLevel: AmbulanceLevel = VALID_LEVELS.has(normLevel) ? normLevel : 'BLS';
      const parsedAge = patientAge !== '' && patientAge != null ? Number(patientAge) : null;
      const parsedPickupLat = pickupLat !== '' && pickupLat != null ? Number(pickupLat) : null;
      const parsedPickupLng = pickupLng !== '' && pickupLng != null ? Number(pickupLng) : null;
      const parsedDropoffLat = dropoffLat !== '' && dropoffLat != null ? Number(dropoffLat) : null;
      const parsedDropoffLng = dropoffLng !== '' && dropoffLng != null ? Number(dropoffLng) : null;

      // If vehicle is manually pre-assigned, lock it atomically to prevent double-booking
      if (vehicleId) {
        const [veh] = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
          `SELECT id::text, status FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL FOR UPDATE`,
          vehicleId,
          tenantId,
        );
        if (!veh) {
          return {
            response: NextResponse.json({ error: 'Selected ambulance not found in this tenant' }, { status: 404 }),
            backgroundDispatchJobId: null as string | null,
            createdCallMeta: null as { id: string; callNo: string; priority: string; requiredLevel: string } | null,
          };
        }
        if (veh.status === 'IN_USE' || veh.status === 'DISPATCHED') {
          return {
            response: NextResponse.json({ error: 'Selected ambulance is already assigned to an active call' }, { status: 409 }),
            backgroundDispatchJobId: null as string | null,
            createdCallMeta: null as { id: string; callNo: string; priority: string; requiredLevel: string } | null,
          };
        }
      }

      const callNo = await nextAmbulanceCallNumber(tx);
      const initialStatus = vehicleId ? 'DISPATCHED' : 'CALL_RECEIVED';

      type NewCall = { id: string; call_no: string };
      let createdRows = await bestEffortInTx(tx, 'ambulance.calls.insertFull', () =>
        tx.$queryRawUnsafe<NewCall[]>(
          `INSERT INTO ambulance_calls (
             tenant_id, call_no, status, priority,
             caller_name, caller_phone, patient_name, patient_age, patient_gender,
             chief_complaint, pickup_location, destination,
             pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
             required_level, incident_id,
             vehicle_id, driver_id, paramedic_name,
             dispatched_at, notes
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8, $9,
             $10, $11, $12,
             $13, $14, $15, $16,
             $17, $18,
             $19, CASE WHEN $20 ~* '^[0-9a-f-]{36}$' THEN $20::uuid ELSE NULL END, $21,
             CASE WHEN $3 = 'DISPATCHED' THEN NOW() ELSE NULL END, $22
           )
           RETURNING id::text, call_no`,
          tenantId, callNo, initialStatus, priority,
          callerName || null, callerPhone || null,
          patientName || null, Number.isFinite(parsedAge) ? parsedAge : null, patientGender || null,
          chiefComplaint || null, pickupLocation.trim(), destination || null,
          Number.isFinite(parsedPickupLat) ? parsedPickupLat : null,
          Number.isFinite(parsedPickupLng) ? parsedPickupLng : null,
          Number.isFinite(parsedDropoffLat) ? parsedDropoffLat : null,
          Number.isFinite(parsedDropoffLng) ? parsedDropoffLng : null,
          effLevel, incidentId || null,
          vehicleId || null, driverId || '', paramedicName || null,
          notes || null,
        ),
      );

      // Compatibility fallback if P0 migration hasn't run yet on target DB
      if (!createdRows?.[0]) {
        createdRows = await tx.$queryRawUnsafe<NewCall[]>(
          `INSERT INTO ambulance_calls (
             tenant_id, call_no, status, priority,
             caller_name, caller_phone, patient_name, patient_age, patient_gender,
             chief_complaint, pickup_location, destination,
             vehicle_id, driver_id, paramedic_name,
             dispatched_at, notes
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8, $9,
             $10, $11, $12,
             $13, CASE WHEN $14 ~* '^[0-9a-f-]{36}$' THEN $14::uuid ELSE NULL END, $15,
             CASE WHEN $3 = 'DISPATCHED' THEN NOW() ELSE NULL END, $16
           )
           RETURNING id::text, call_no`,
          tenantId, callNo, initialStatus, priority,
          callerName || null, callerPhone || null,
          patientName || null, Number.isFinite(parsedAge) ? parsedAge : null, patientGender || null,
          chiefComplaint || null, pickupLocation.trim(), destination || null,
          vehicleId || null, driverId || '', paramedicName || null,
          notes || null,
        );
      }

      const call = createdRows[0];

      // Persist P1 SLA deadline + optional spatial.places destination link
      const slaMin = slaMinutesForAmbulancePriority(priority);
      const slaDeadlineIso = new Date(Date.now() + slaMin * 60_000).toISOString();
      await bestEffortInTx(tx, 'ambulance.calls.setP1Meta', () =>
        tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET sla_deadline         = $1::timestamptz,
                  destination_place_id = COALESCE($2, destination_place_id),
                  updated_at           = NOW()
            WHERE id = $3::uuid AND tenant_id = $4`,
          slaDeadlineIso,
          destinationPlaceId || null,
          call.id,
          tenantId,
        ),
      );

      // Mark manually assigned ambulance as IN_USE + driver BUSY (consistent with dispatch engine)
      if (vehicleId) {
        await bestEffortInTx(tx, 'ambulance.calls.lockVehicle', () =>
          tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'IN_USE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
            vehicleId,
            tenantId,
          ),
        );
      }
      if (driverId) {
        await bestEffortInTx(tx, 'ambulance.calls.lockDriver', () =>
          tx.$executeRawUnsafe(
            `UPDATE driver_availability SET status = 'BUSY', updated_at = NOW()
              WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
            driverId,
            tenantId,
          ),
        );
      }

      // Create unified dispatch_jobs record so it immediately appears on /incidents/ambulance/dispatch
      const dispatchJobId = await createDispatchJobForAmbulanceCall(tx, {
        tenantId,
        callId: call.id,
        callNo: call.call_no,
        incidentId: incidentId ?? null,
        priority,
        pickupLocation: pickupLocation.trim(),
        destination: destination ?? null,
        pickupLat: Number.isFinite(parsedPickupLat) ? parsedPickupLat : null,
        pickupLng: Number.isFinite(parsedPickupLng) ? parsedPickupLng : null,
        dropoffLat: Number.isFinite(parsedDropoffLat) ? parsedDropoffLat : null,
        dropoffLng: Number.isFinite(parsedDropoffLng) ? parsedDropoffLng : null,
        requiredLevel: effLevel,
        requiredEquipment: Array.isArray(requiredEquipment) ? requiredEquipment : [],
        chiefComplaint: chiefComplaint ?? null,
        vehicleId: vehicleId ?? null,
        driverId: driverId ?? null,
      });

      // Back-link incident -> ambulance_call_id if spawned from an incident
      if (incidentId) {
        await bestEffortInTx(tx, 'ambulance.calls.linkIncident', () =>
          tx.$executeRawUnsafe(
            `UPDATE operations.incidents
                SET ambulance_call_id = $1::uuid, updated_at = NOW()
              WHERE id::text = $2 AND tenant_id::text = $3`,
            call.id,
            incidentId,
            tenantId,
          ),
        );
      }

      // Record PRIMARY row in 1-to-many ambulance_unit_assignments when pre-assigned
      if (vehicleId) {
        await recordUnitAssignment(tx, {
          tenantId,
          callId: call.id,
          dispatchJobId,
          vehicleId,
          driverId: driverId ?? null,
          paramedicName: paramedicName ?? null,
          unitRole: 'PRIMARY',
          status: 'EN_ROUTE',
        });
      }

      await logAuditInTx({
        tenantId,
        entityType: 'AmbulanceCall',
        entityId:   call.id,
        action:     'CREATE',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Logged ${priority} ambulance call ${call.call_no} (${effLevel}) at ${pickupLocation.trim()}${dispatchJobId ? ` · dispatchJob=${dispatchJobId}` : ''}`,
      }, tx);

      const bgJobId = !vehicleId && autoDispatch !== false && dispatchJobId ? dispatchJobId : null;

      return {
        response: NextResponse.json(
          {
            id: call.id,
            callNo: call.call_no,
            status: initialStatus,
            dispatchJobId,
            slaDeadline: slaDeadlineIso,
            autoDispatchTriggered: Boolean(bgJobId),
          },
          { status: 201 },
        ),
        backgroundDispatchJobId: bgJobId,
        createdCallMeta: { id: call.id, callNo: call.call_no, priority, requiredLevel: effLevel },
      };
    } catch (err) {
      console.error('[ambulance/calls POST]', err);
      return {
        response: NextResponse.json({ error: 'Failed to create call' }, { status: 500 }),
        backgroundDispatchJobId: null as string | null,
        createdCallMeta: null as { id: string; callNo: string; priority: string; requiredLevel: string } | null,
      };
    }
  });

  if (createdCallMeta) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.call.created', {
      callId: createdCallMeta.id,
      callNo: createdCallMeta.callNo,
      priority: createdCallMeta.priority,
      requiredLevel: createdCallMeta.requiredLevel,
    });
  }

  // Trigger Auto-Dispatch Engine AFTER commit in a detached tenant RLS scope
  if (backgroundDispatchJobId) {
    scheduleDispatchInBackground(backgroundDispatchJobId, baseUrl, tenantId);
  }

  return response;
}
