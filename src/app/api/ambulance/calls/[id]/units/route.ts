export const dynamic = 'force-dynamic';

/**
 * Multi-Unit Ambulance Assignment API (1-to-Many Emergency Call Aggregate)
 * ------------------------------------------------------------------------
 * Manages `public.ambulance_unit_assignments` so a single emergency call can
 * coordinate multiple units (PRIMARY, BACKUP, ALS_INTERCEPT, SUPERVISOR, RAPID_RESPONSE).
 *
 * GET    /api/ambulance/calls/[id]/units               — list assigned units for a call
 * POST   /api/ambulance/calls/[id]/units               — assign an additional unit (atomic lock)
 * PATCH  /api/ambulance/calls/[id]/units               — update an individual unit's status
 * DELETE /api/ambulance/calls/[id]/units?assignmentId= — stand down & release a specific unit
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import {
  recordUnitAssignment,
  syncDispatchJobFromAmbulanceCall,
  VALID_UNIT_ROLES,
  VALID_UNIT_STATUSES,
  type UnitAssignmentStatus,
  type UnitRole,
} from '@/lib/dispatch/ambulance-sync';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

interface UnitAssignmentRow {
  id: string;
  call_id: string;
  dispatch_job_id: string | null;
  vehicle_id: string;
  vehicle_plate: string | null;
  vehicle_model: string | null;
  ambulance_level: string | null;
  driver_id: string | null;
  driver_name: string | null;
  paramedic_name: string | null;
  unit_role: string;
  status: string;
  assigned_at: Date | string;
  on_scene_at: Date | string | null;
  released_at: Date | string | null;
  notes: string | null;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: callId } = await props.params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const [call] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM ambulance_calls WHERE id = $1::uuid AND tenant_id = $2 LIMIT 1`,
        callId,
        tenantId,
      );
      if (!call) {
        return NextResponse.json({ error: 'Ambulance call not found' }, { status: 404 });
      }

      const rows =
        (await bestEffortInTx(tx, 'ambulance.units.list', () =>
          tx.$queryRawUnsafe<UnitAssignmentRow[]>(
            `SELECT
               u.id::text,
               u.call_id::text,
               u.dispatch_job_id::text,
               u.vehicle_id,
               COALESCE(v.plate_number, v.license_plate, v.registration_no) AS vehicle_plate,
               v.model AS vehicle_model,
               ac.level AS ambulance_level,
               u.driver_id,
               COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name,
               u.paramedic_name,
               u.unit_role,
               u.status,
               u.assigned_at,
               u.on_scene_at,
               u.released_at,
               u.notes
             FROM ambulance_unit_assignments u
             LEFT JOIN vehicles v ON v.id::text = u.vehicle_id AND v.tenant_id::text = $1
             LEFT JOIN ambulance_capabilities ac ON ac.vehicle_id = u.vehicle_id AND (ac.tenant_id IS NULL OR ac.tenant_id = $1)
             LEFT JOIN drivers d ON d.id::text = u.driver_id AND d.tenant_id::text = $1
             WHERE u.call_id = $2::uuid AND u.tenant_id = $1
             ORDER BY
               CASE u.unit_role WHEN 'PRIMARY' THEN 0 WHEN 'ALS_INTERCEPT' THEN 1 WHEN 'BACKUP' THEN 2 ELSE 3 END,
               u.assigned_at ASC`,
            tenantId,
            callId,
          ),
        )) ?? [];

      return NextResponse.json({
        units: rows.map((r) => ({
          id: r.id,
          callId: r.call_id,
          dispatchJobId: r.dispatch_job_id,
          vehicleId: r.vehicle_id,
          vehiclePlate: r.vehicle_plate,
          vehicleModel: r.vehicle_model,
          ambulanceLevel: r.ambulance_level ?? 'BLS',
          driverId: r.driver_id,
          driverName: r.driver_name,
          paramedicName: r.paramedic_name,
          unitRole: r.unit_role,
          status: r.status,
          assignedAt: r.assigned_at instanceof Date ? r.assigned_at.toISOString() : r.assigned_at,
          onSceneAt: r.on_scene_at instanceof Date ? r.on_scene_at.toISOString() : r.on_scene_at,
          releasedAt: r.released_at instanceof Date ? r.released_at.toISOString() : r.released_at,
          notes: r.notes,
        })),
      });
    } catch (err) {
      console.error('[ambulance/calls/:id/units GET]', err);
      return NextResponse.json({ error: 'Failed to load assigned units' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: callId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        vehicleId,
        driverId,
        paramedicName,
        unitRole = 'BACKUP',
        notes,
      } = body as {
        vehicleId?: string;
        driverId?: string | null;
        paramedicName?: string | null;
        unitRole?: string;
        notes?: string | null;
      };

      if (!vehicleId || typeof vehicleId !== 'string') {
        return NextResponse.json({ error: 'vehicleId is required' }, { status: 400 });
      }
      const normRole = String(unitRole).toUpperCase() as UnitRole;
      if (!VALID_UNIT_ROLES.includes(normRole)) {
        return NextResponse.json({ error: `unitRole must be one of: ${VALID_UNIT_ROLES.join(', ')}` }, { status: 400 });
      }

      const [call] = await tx.$queryRawUnsafe<Array<{
        id: string;
        status: string;
        vehicle_id: string | null;
        dispatch_job_id?: string | null;
      }>>(
        `SELECT id::text, status, vehicle_id, dispatch_job_id::text
           FROM ambulance_calls
          WHERE id = $1::uuid AND tenant_id = $2
          FOR UPDATE`,
        callId,
        tenantId,
      );
      if (!call) {
        return NextResponse.json({ error: 'Ambulance call not found' }, { status: 404 });
      }
      if (call.status === 'CLEARED' || call.status === 'CANCELLED') {
        return NextResponse.json({ error: `Cannot assign units to a ${call.status} call` }, { status: 400 });
      }

      // Check if unit is already actively assigned to THIS call
      const [alreadyOnCall] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM ambulance_unit_assignments
          WHERE call_id = $1::uuid AND vehicle_id = $2 AND tenant_id = $3
            AND status NOT IN ('RELEASED', 'STOOD_DOWN')
          LIMIT 1`,
        callId,
        vehicleId,
        tenantId,
      );
      if (alreadyOnCall) {
        return NextResponse.json({ error: 'Unit is already assigned to this emergency call' }, { status: 409 });
      }

      // Atomically lock vehicle so two calls cannot claim it simultaneously
      const [veh] = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
        `SELECT id::text, status FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL FOR UPDATE`,
        vehicleId,
        tenantId,
      );
      if (!veh) {
        return NextResponse.json({ error: 'Vehicle not found in this tenant' }, { status: 404 });
      }
      if (veh.status === 'IN_USE' || veh.status === 'DISPATCHED') {
        return NextResponse.json({ error: 'Selected ambulance is already deployed on another active call' }, { status: 409 });
      }

      const effRole: UnitRole = !call.vehicle_id ? 'PRIMARY' : normRole;

      const assignmentId = await recordUnitAssignment(tx, {
        tenantId,
        callId,
        dispatchJobId: call.dispatch_job_id ?? null,
        vehicleId,
        driverId: driverId ?? null,
        paramedicName: paramedicName ?? null,
        unitRole: effRole,
        status: 'EN_ROUTE',
        notes: notes ?? null,
      });

      // Mark vehicle IN_USE + driver BUSY
      await tx.$executeRawUnsafe(
        `UPDATE vehicles SET status = 'IN_USE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
        vehicleId,
        tenantId,
      );
      if (driverId) {
        await bestEffortInTx(tx, 'ambulance.units.lockDriver', () =>
          tx.$executeRawUnsafe(
            `UPDATE driver_availability SET status = 'BUSY', updated_at = NOW()
              WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
            driverId,
            tenantId,
          ),
        );
      }

      // If call had no primary unit yet, promote this unit and transition CALL_RECEIVED -> DISPATCHED
      if (!call.vehicle_id || effRole === 'PRIMARY') {
        const nextStatus = call.status === 'CALL_RECEIVED' ? 'DISPATCHED' : call.status;
        await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET vehicle_id     = COALESCE(vehicle_id, $1),
                  driver_id      = CASE WHEN driver_id IS NULL AND $2 ~* '^[0-9a-f-]{36}$' THEN $2::uuid ELSE driver_id END,
                  paramedic_name = COALESCE(paramedic_name, $3),
                  status         = $4,
                  dispatched_at  = COALESCE(dispatched_at, NOW()),
                  updated_at     = NOW()
            WHERE id = $5::uuid AND tenant_id = $6`,
          vehicleId,
          driverId ?? '',
          paramedicName ?? null,
          nextStatus,
          callId,
          tenantId,
        );
        await syncDispatchJobFromAmbulanceCall(tx, {
          tenantId,
          dispatchJobId: call.dispatch_job_id,
          ambulanceStatus: nextStatus,
          vehicleId,
          driverId: driverId ?? null,
        });
      }

      await logAuditInTx({
        tenantId,
        entityType: 'AmbulanceUnitAssignment',
        entityId:   assignmentId ?? callId,
        action:     'ASSIGN_UNIT',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Assigned ${effRole} unit ${vehicleId} to call ${callId}`,
      }, tx);

      return NextResponse.json({ ok: true, id: assignmentId, unitRole: effRole }, { status: 201 });
    } catch (err) {
      console.error('[ambulance/calls/:id/units POST]', err);
      return NextResponse.json({ error: 'Failed to assign additional unit' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.units.assigned', { callId });
  }
  return res;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: callId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const { assignmentId, status, notes } = body as {
        assignmentId?: string;
        status?: string;
        notes?: string;
      };

      if (!assignmentId || !status) {
        return NextResponse.json({ error: 'assignmentId and status are required' }, { status: 400 });
      }
      const normStatus = String(status).toUpperCase() as UnitAssignmentStatus;
      if (!VALID_UNIT_STATUSES.includes(normStatus)) {
        return NextResponse.json({ error: `status must be one of: ${VALID_UNIT_STATUSES.join(', ')}` }, { status: 400 });
      }

      const isTerminal = normStatus === 'RELEASED' || normStatus === 'STOOD_DOWN';
      const [updated] = await tx.$queryRawUnsafe<Array<{ vehicle_id: string; driver_id: string | null }>>(
        `UPDATE ambulance_unit_assignments
            SET status      = $1,
                on_scene_at = CASE WHEN $1 = 'ON_SCENE' THEN COALESCE(on_scene_at, NOW()) ELSE on_scene_at END,
                released_at = CASE WHEN $2 THEN COALESCE(released_at, NOW()) ELSE released_at END,
                notes       = COALESCE($3, notes),
                updated_at  = NOW()
          WHERE id = $4::uuid AND call_id = $5::uuid AND tenant_id = $6
          RETURNING vehicle_id, driver_id`,
        normStatus,
        isTerminal,
        notes ?? null,
        assignmentId,
        callId,
        tenantId,
      );
      if (!updated) {
        return NextResponse.json({ error: 'Unit assignment not found' }, { status: 404 });
      }

      if (isTerminal) {
        await bestEffortInTx(tx, 'ambulance.units.releaseVehicle', () =>
          tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
            updated.vehicle_id,
            tenantId,
          ),
        );
        if (updated.driver_id) {
          await bestEffortInTx(tx, 'ambulance.units.releaseDriver', () =>
            tx.$executeRawUnsafe(
              `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
                WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
              updated.driver_id,
              tenantId,
            ),
          );
        }
      }

      return NextResponse.json({ ok: true, assignmentId, status: normStatus });
    } catch (err) {
      console.error('[ambulance/calls/:id/units PATCH]', err);
      return NextResponse.json({ error: 'Failed to update unit status' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.units.updated', { callId });
  }
  return res;
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: callId } = await props.params;
  const assignmentId = new URL(req.url).searchParams.get('assignmentId') ?? '';

  if (!assignmentId) {
    return NextResponse.json({ error: 'assignmentId query parameter is required' }, { status: 400 });
  }

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const [stoodDown] = await tx.$queryRawUnsafe<Array<{ vehicle_id: string; driver_id: string | null }>>(
        `UPDATE ambulance_unit_assignments
            SET status = 'STOOD_DOWN', released_at = NOW(), updated_at = NOW()
          WHERE id = $1::uuid AND call_id = $2::uuid AND tenant_id = $3
            AND status NOT IN ('RELEASED', 'STOOD_DOWN')
          RETURNING vehicle_id, driver_id`,
        assignmentId,
        callId,
        tenantId,
      );
      if (!stoodDown) {
        return NextResponse.json({ error: 'Active unit assignment not found' }, { status: 404 });
      }

      await bestEffortInTx(tx, 'ambulance.units.deleteReleaseVehicle', () =>
        tx.$executeRawUnsafe(
          `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id::text = $1 AND tenant_id::text = $2`,
          stoodDown.vehicle_id,
          tenantId,
        ),
      );
      if (stoodDown.driver_id) {
        await bestEffortInTx(tx, 'ambulance.units.deleteReleaseDriver', () =>
          tx.$executeRawUnsafe(
            `UPDATE driver_availability SET status = 'AVAILABLE', current_job_id = NULL, updated_at = NOW()
              WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
            stoodDown.driver_id,
            tenantId,
          ),
        );
      }

      await logAuditInTx({
        tenantId,
        entityType: 'AmbulanceUnitAssignment',
        entityId:   assignmentId,
        action:     'STAND_DOWN_UNIT',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Stood down unit ${stoodDown.vehicle_id} from call ${callId}`,
      }, tx);

      return NextResponse.json({ ok: true, assignmentId, status: 'STOOD_DOWN' });
    } catch (err) {
      console.error('[ambulance/calls/:id/units DELETE]', err);
      return NextResponse.json({ error: 'Failed to stand down unit' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.units.stood_down', { callId, assignmentId });
  }
  return res;
}
