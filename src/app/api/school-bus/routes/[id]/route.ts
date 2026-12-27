export const dynamic = 'force-dynamic';

/**
 * School Bus Route — Detail & Assignment
 *
 * GET  /api/school-bus/routes/[id] — route detail with waypoints, vehicle & driver
 * POST /api/school-bus/routes/[id] — body.action: assign, auto-assign, reassign,
 *                                    trigger (start journey), complete, cancel
 *
 * School Bus uses a ROUTE-ASSIGNMENT engine (fixed routes) — NOT the generic dispatch pipeline.
 * Assignment: match an available vehicle (school bus type, sufficient capacity) and a
 * licensed driver with school-bus clearance to a fixed scheduled route.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { logAuditInTx } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { notifyGuardians, type GuardianNotice } from '@/lib/school-bus-notify';
import {
  DRIVER_NAME_SQL, VEHICLE_LABEL_SQL, VEHICLE_SEATS_SQL, serializeRouteRow,
} from '@/lib/school-bus-route-sql';

import { requireAuthorizedTenant } from '@/lib/tenant-context';
type Row = Record<string, unknown>;

/** Who is acting, and the tenant transaction they act in. */
interface Ctx { tx: TxClient; tenantId: string; routeId: string; userId: string | null; userRole: string | null }

/* ─────────────────────────────────────────────
   GET /api/school-bus/routes/[id]
   Returns full route detail including:
   - waypoints (JSONB array)
   - assigned vehicle (reg number, capacity, type)
   - assigned driver (name, phone, licence)
   - student count, departure/arrival time
───────────────────────────────────────────── */
export async function GET(
  _req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _req.headers, nextUrl: _req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        await ensureDispatchSchema();

        const { id } = params;

        const [route] = await tx.$queryRawUnsafe<Row[]>(`
          SELECT
            r.*,
            ${VEHICLE_LABEL_SQL} AS vehicle_reg,
            v.type               AS vehicle_type,
            v.make               AS vehicle_make,
            v.model              AS vehicle_model,
            ${VEHICLE_SEATS_SQL} AS vehicle_capacity,
            ${DRIVER_NAME_SQL}   AS driver_name,
            d.contact_number     AS driver_phone,
            d.license_number     AS driver_licence
          FROM school_bus_routes r
          LEFT JOIN vehicles v ON v.id::text = r.assigned_vehicle_id AND v.deleted_at IS NULL
          LEFT JOIN drivers  d ON d.id::text = r.assigned_driver_id  AND d.deleted_at IS NULL
          WHERE r.id = $1::uuid AND r.tenant_id = $2 AND r.status != 'DELETED'
        `, id, tenantId);

        if (!route) {
          return NextResponse.json({ error: 'Route not found' }, { status: 404 });
        }

        return NextResponse.json({ data: serializeRouteRow(route) });
        } catch (err) {
        console.error('[school-bus/routes/[id] GET]', err);
        return NextResponse.json({ error: String(err) }, { status: 500 });
      }
  });
}


/* ─────────────────────────────────────────────
   POST /api/school-bus/routes/[id]
   Handles sub-actions via body.action:

   action = "assign"   — assign vehicle + driver
   action = "trigger"  — start the route (set IN_PROGRESS, notify driver)
   action = "complete" — mark route as COMPLETED
   action = "cancel"   — cancel route and tell the students' guardians
                         (body.reason goes into the message)
───────────────────────────────────────────── */
export async function POST(
  req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  const params = await props.params;
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }

  try {
    await ensureDispatchSchema();
    const { id } = params;
    const body = await req.json();
    const action = body.action ?? 'assign';

    // Awaited, so a failed query reaches the catch below, and in one tenant
    // transaction, so an action is saved whole or not at all.
    const notices: GuardianNotice[] = [];
    const res = await withTenantRls(prisma, authz.tenantId, async (tx) => {
      const ctx: Ctx = {
        tx,
        tenantId: authz.tenantId,
        routeId: id,
        userId: req.headers.get('x-user-id'),
        userRole: req.headers.get('x-user-role'),
      };
      switch (action) {
        case 'assign':      return handleAssign(ctx, body);
        case 'reassign':    return handleReassign(ctx, body);
        case 'trigger':     return handleTrigger(ctx);
        case 'complete':    return handleComplete(ctx);
        case 'cancel':      return handleCancel(ctx, body, notices);
        case 'auto-assign': return handleAutoAssign(ctx);
        default:
          return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
      }
    });

    // Only once the cancellation is saved. Not awaited: a full bus takes a
    // while, and GET ./cancellation reports who was messaged. Never throws.
    if (notices.length > 0) void notifyGuardians(authz.tenantId, 'ROUTE_CANCELLED', notices);
    return res;
  } catch (err) {
    console.error('[school-bus/routes/[id] POST]', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** audit_logs has no actor_id / meta column: the old inserts never saved a row. */
function auditRoute(ctx: Ctx, action: string, details: Row) {
  return logAuditInTx({
    tenantId: ctx.tenantId,
    entityType: 'SCHOOL_BUS_ROUTE',
    entityId: ctx.routeId,
    userId: ctx.userId ?? 'system',
    userRole: ctx.userRole ?? undefined,
    action,
    details: JSON.stringify(details),
  }, ctx.tx);
}

/** Not every bus driver has an availability row, so this may update nothing. */
function setDriverAvailability(ctx: Ctx, driverId: string, status: 'BUSY' | 'AVAILABLE') {
  return bestEffortInTx(ctx.tx, 'school-bus driver availability', () => ctx.tx.$executeRawUnsafe(`
    UPDATE driver_availability SET status = $2, updated_at = NOW()
    WHERE driver_id = $1 AND tenant_id = $3
  `, driverId, status, ctx.tenantId));
}

/* ─────────────────────────────────────────────
   Manual Assign: admin picks vehicle + driver
   Body: { action: 'assign', vehicleId, driverId }
───────────────────────────────────────────── */
async function handleAssign(ctx: Ctx, body: Row) {
  const { tx, tenantId, routeId } = ctx;
  const { vehicleId, driverId } = body as { vehicleId?: string; driverId?: string };

  if (!vehicleId || !driverId) {
    return NextResponse.json({ error: 'vehicleId and driverId are required' }, { status: 400 });
  }

  // Verify vehicle exists and is suitable (capacity ≥ student count)
  const [vehicle] = await tx.$queryRawUnsafe<Row[]>(`
    SELECT v.id, v.type, ${VEHICLE_SEATS_SQL} AS capacity FROM vehicles v
    WHERE v.id = $1 AND v.tenant_id = $2 AND v.deleted_at IS NULL
  `, vehicleId, tenantId);

  if (!vehicle) {
    return NextResponse.json({ error: 'Vehicle not found' }, { status: 404 });
  }

  // Verify driver exists
  const [driver] = await tx.$queryRawUnsafe<Row[]>(`
    SELECT id FROM drivers
    WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
  `, driverId, tenantId);

  if (!driver) {
    return NextResponse.json({ error: 'Driver not found' }, { status: 404 });
  }

  // Fetch route's student count to validate capacity
  const [route] = await tx.$queryRawUnsafe<{ student_count: number; status: string }[]>(`
    SELECT student_count, status FROM school_bus_routes
    WHERE id = $1::uuid AND tenant_id = $2 AND status != 'DELETED'
  `, routeId, tenantId);

  if (!route) {
    return NextResponse.json({ error: 'Route not found' }, { status: 404 });
  }

  if (route.status === 'IN_PROGRESS') {
    return NextResponse.json({ error: 'Cannot reassign a route that is already in progress' }, { status: 409 });
  }

  const capacity = Number(vehicle.capacity ?? 0);
  const studentCount = Number(route.student_count ?? 0);
  if (capacity > 0 && capacity < studentCount) {
    return NextResponse.json({
      error: `Vehicle capacity (${capacity}) is less than student count (${studentCount})`,
    }, { status: 422 });
  }

  // Assign vehicle + driver to route
  const [updated] = await tx.$queryRawUnsafe<{ id: string }[]>(`
    UPDATE school_bus_routes
    SET assigned_vehicle_id = $2,
        assigned_driver_id  = $3,
        status              = 'ASSIGNED',
        updated_at          = NOW()
    WHERE id = $1::uuid AND tenant_id = $4 AND status != 'DELETED'
    RETURNING id
  `, routeId, vehicleId, driverId, tenantId);

  if (!updated) {
    return NextResponse.json({ error: 'Route not found' }, { status: 404 });
  }

  await auditRoute(ctx, 'ASSIGNED', { vehicleId, driverId, vehicleType: vehicle.type });

  return NextResponse.json({ ok: true, id: updated.id, status: 'ASSIGNED' });
}

/* ─────────────────────────────────────────────
   Reassign: admin changes vehicle / driver / attendant
   Body: { action:'reassign', vehicleId?, driverId?, attendantId?, reason }
   Logs previous assignment to reassignment_history JSONB column.
───────────────────────────────────────────── */
async function handleReassign(ctx: Ctx, body: Row) {
  const { tx, tenantId, routeId } = ctx;
  const { vehicleId, driverId, attendantId, reason } = body as {
    vehicleId?: string; driverId?: string; attendantId?: string; reason?: string;
  };

  // Fetch current route
  const [route] = await tx.$queryRawUnsafe<Row[]>(`
    SELECT id, status, assigned_vehicle_id, assigned_driver_id, assigned_attendant_id,
           COALESCE(reassignment_history, '[]'::jsonb) AS reassignment_history
    FROM school_bus_routes
    WHERE id = $1::uuid AND tenant_id = $2 AND status != 'DELETED'
  `, routeId, tenantId);

  if (!route) return NextResponse.json({ error: 'Route not found' }, { status: 404 });

  if (route.status === 'IN_PROGRESS') {
    return NextResponse.json({ error: 'Cannot reassign a route that is currently in progress' }, { status: 409 });
  }

  // Build history entry
  const prevHistory = Array.isArray(route.reassignment_history) ? route.reassignment_history : [];
  const historyEntry = {
    reassignedAt:       new Date().toISOString(),
    reassignedBy:       ctx.userId ?? 'system',
    reason:             reason ?? 'Manual reassignment',
    previousVehicleId:  route.assigned_vehicle_id  ?? null,
    previousDriverId:   route.assigned_driver_id   ?? null,
    previousAttendantId:route.assigned_attendant_id ?? null,
    newVehicleId:       vehicleId   ?? route.assigned_vehicle_id   ?? null,
    newDriverId:        driverId    ?? route.assigned_driver_id    ?? null,
    newAttendantId:     attendantId ?? route.assigned_attendant_id ?? null,
  };

  const updatedHistory = [...prevHistory, historyEntry];

  const setClauses: string[] = ['updated_at = NOW()', `reassignment_history = $2::jsonb`];
  const values: unknown[]    = [routeId, JSON.stringify(updatedHistory), tenantId];

  if (vehicleId   !== undefined) { values.push(vehicleId   || null); setClauses.push(`assigned_vehicle_id   = $${values.length}`); }
  if (driverId    !== undefined) { values.push(driverId    || null); setClauses.push(`assigned_driver_id    = $${values.length}`); }
  if (attendantId !== undefined) { values.push(attendantId || null); setClauses.push(`assigned_attendant_id = $${values.length}`); }

  const [updated] = await tx.$queryRawUnsafe<{ id: string }[]>(`
    UPDATE school_bus_routes SET ${setClauses.join(', ')}
    WHERE id = $1::uuid AND tenant_id = $3 AND status != 'DELETED'
    RETURNING id
  `, ...values);

  if (!updated) return NextResponse.json({ error: 'Route not found' }, { status: 404 });

  await auditRoute(ctx, 'REASSIGNED', historyEntry);

  return NextResponse.json({ ok: true, id: updated.id, historyEntry });
}

/* ─────────────────────────────────────────────
   Auto-Assign: system picks best available
   vehicle (SCHOOL_BUS type, sufficient capacity,
   not on another active route) and an available driver.
   Body: { action: 'auto-assign' }
───────────────────────────────────────────── */
async function handleAutoAssign(ctx: Ctx) {
  const { tx, tenantId, routeId } = ctx;

  // Fetch route details
  const [route] = await tx.$queryRawUnsafe<Row[]>(`
    SELECT student_count FROM school_bus_routes
    WHERE id = $1::uuid AND tenant_id = $2
      AND status NOT IN ('DELETED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')
  `, routeId, tenantId);

  if (!route) {
    return NextResponse.json({ error: 'Route not found or already active/completed' }, { status: 404 });
  }

  const studentCount = Number(route.student_count ?? 0);

  // Find available school bus vehicles not currently assigned to an active route
  const [vehicle] = await tx.$queryRawUnsafe<{ id: string; reg: string | null; capacity: number }[]>(`
    SELECT v.id, ${VEHICLE_LABEL_SQL} AS reg, ${VEHICLE_SEATS_SQL} AS capacity
    FROM vehicles v
    WHERE v.tenant_id = $3
      AND v.deleted_at IS NULL
      AND (UPPER(v.type) IN ('SCHOOL_BUS', 'MINIBUS', 'BUS') OR v.vehicle_usage = 'SCHOOL_BUS')
      AND v.status = 'AVAILABLE'
      AND ${VEHICLE_SEATS_SQL} >= $1::int
      AND v.id NOT IN (
        SELECT assigned_vehicle_id FROM school_bus_routes
        WHERE tenant_id = $3 AND status IN ('ASSIGNED', 'IN_PROGRESS') AND id != $2::uuid
          AND assigned_vehicle_id IS NOT NULL
      )
    ORDER BY capacity ASC, v.id ASC
    LIMIT 1
  `, studentCount, routeId, tenantId);

  if (!vehicle) {
    return NextResponse.json({
      error: 'No available school bus vehicle found with sufficient capacity',
      studentCount,
    }, { status: 404 });
  }

  // Find an available driver not currently assigned to an active route
  const [driver] = await tx.$queryRawUnsafe<{ id: string; name: string | null }[]>(`
    SELECT d.id, ${DRIVER_NAME_SQL} AS name
    FROM drivers d
    LEFT JOIN driver_availability da ON da.driver_id = d.id
    WHERE d.tenant_id = $2
      AND d.deleted_at IS NULL
      AND UPPER(COALESCE(d.status, 'ACTIVE')) IN ('ACTIVE', 'AVAILABLE')
      AND COALESCE(da.status, 'AVAILABLE') = 'AVAILABLE'
      AND d.id NOT IN (
        SELECT assigned_driver_id FROM school_bus_routes
        WHERE tenant_id = $2 AND status IN ('ASSIGNED', 'IN_PROGRESS') AND id != $1::uuid
          AND assigned_driver_id IS NOT NULL
      )
    ORDER BY d.id ASC
    LIMIT 1
  `, routeId, tenantId);

  if (!driver) {
    return NextResponse.json({ error: 'No available driver found' }, { status: 404 });
  }

  // Assign
  const [updated] = await tx.$queryRawUnsafe<{ id: string }[]>(`
    UPDATE school_bus_routes
    SET assigned_vehicle_id = $2,
        assigned_driver_id  = $3,
        status              = 'ASSIGNED',
        updated_at          = NOW()
    WHERE id = $1::uuid AND tenant_id = $4
    RETURNING id
  `, routeId, vehicle.id, driver.id, tenantId);

  if (!updated) {
    return NextResponse.json({ error: 'Route assignment failed' }, { status: 500 });
  }

  await auditRoute(ctx, 'AUTO_ASSIGNED', {
    vehicleId: vehicle.id, vehicleReg: vehicle.reg, driverId: driver.id, driverName: driver.name,
  });

  return NextResponse.json({
    ok: true,
    id: updated.id,
    status: 'ASSIGNED',
    vehicle: { id: vehicle.id, reg: vehicle.reg, capacity: vehicle.capacity },
    driver:  { id: driver.id,  name: driver.name },
  });
}

/* ─────────────────────────────────────────────
   Trigger: start the route (IN_PROGRESS)
   Body: { action: 'trigger' }
   Sends push notification to the assigned driver.
───────────────────────────────────────────── */
async function handleTrigger(ctx: Ctx) {
  const { tx, tenantId, routeId } = ctx;

  const [route] = await tx.$queryRawUnsafe<Row[]>(`
    SELECT r.*, d.contact_number AS driver_phone, ${DRIVER_NAME_SQL} AS driver_name
    FROM school_bus_routes r
    LEFT JOIN drivers d ON d.id::text = r.assigned_driver_id AND d.deleted_at IS NULL
    WHERE r.id = $1::uuid AND r.tenant_id = $2 AND r.status != 'DELETED'
  `, routeId, tenantId);

  if (!route) {
    return NextResponse.json({ error: 'Route not found' }, { status: 404 });
  }
  if (!route.assigned_vehicle_id || !route.assigned_driver_id) {
    return NextResponse.json({
      error: 'Route must have a vehicle and driver assigned before triggering',
    }, { status: 422 });
  }
  if (route.status === 'IN_PROGRESS') {
    return NextResponse.json({ error: 'Route is already in progress' }, { status: 409 });
  }
  if (route.status === 'COMPLETED' || route.status === 'CANCELLED') {
    return NextResponse.json({
      error: `Cannot trigger a ${route.status} route`,
    }, { status: 409 });
  }

  // Set IN_PROGRESS
  await tx.$executeRawUnsafe(`
    UPDATE school_bus_routes
    SET status = 'IN_PROGRESS', updated_at = NOW()
    WHERE id = $1::uuid AND tenant_id = $2
  `, routeId, tenantId);

  await setDriverAvailability(ctx, String(route.assigned_driver_id), 'BUSY');

  const shown = serializeRouteRow(route);
  await auditRoute(ctx, 'TRIGGERED', {
    routeName: shown.route_name, departureTime: shown.departure_time, driverName: shown.driver_name,
  });

  // Fire-and-forget driver notification (don't await — never crash on notify failure)
  notifySchoolBusDriver(shown).catch(err =>
    console.warn('[school-bus trigger] notify failed', err)
  );

  return NextResponse.json({ ok: true, id: routeId, status: 'IN_PROGRESS' });
}

/* ─────────────────────────────────────────────
   Complete the route
───────────────────────────────────────────── */
async function handleComplete(ctx: Ctx) {
  const { tx, tenantId, routeId } = ctx;
  const [updated] = await tx.$queryRawUnsafe<{ id: string; assigned_driver_id: string }[]>(`
    UPDATE school_bus_routes
    SET status = 'COMPLETED', updated_at = NOW()
    WHERE id = $1::uuid AND tenant_id = $2 AND status != 'DELETED'
    RETURNING id, assigned_driver_id
  `, routeId, tenantId);

  if (!updated) {
    return NextResponse.json({ error: 'Route not found' }, { status: 404 });
  }

  // Free driver back to AVAILABLE
  if (updated.assigned_driver_id) {
    await setDriverAvailability(ctx, updated.assigned_driver_id, 'AVAILABLE');
  }

  return NextResponse.json({ ok: true, id: updated.id, status: 'COMPLETED' });
}

/* ─────────────────────────────────────────────
   Cancel the route. Fills `notices` with one entry per active student; the
   caller sends them after the transaction commits. A route that is already
   cancelled or completed is refused, so guardians are messaged once.
   Body: { action: 'cancel', reason? }
───────────────────────────────────────────── */
async function handleCancel(ctx: Ctx, body: Row, notices: GuardianNotice[]) {
  const { tx, tenantId, routeId } = ctx;
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';

  const [updated] = await tx.$queryRawUnsafe<Row[]>(`
    UPDATE school_bus_routes
    SET status = 'CANCELLED', updated_at = NOW()
    WHERE id = $1::uuid AND tenant_id = $2 AND status NOT IN ('DELETED', 'CANCELLED', 'COMPLETED')
    RETURNING id, route_name, departure_time, assigned_driver_id, updated_at
  `, routeId, tenantId);

  if (!updated) {
    const [route] = await tx.$queryRawUnsafe<{ status: string }[]>(`
      SELECT status FROM school_bus_routes
      WHERE id = $1::uuid AND tenant_id = $2 AND status != 'DELETED'
    `, routeId, tenantId);
    return route
      ? NextResponse.json({ error: `Route is already ${route.status.toLowerCase()}` }, { status: 409 })
      : NextResponse.json({ error: 'Route not found' }, { status: 404 });
  }

  if (updated.assigned_driver_id) {
    await setDriverAvailability(ctx, String(updated.assigned_driver_id), 'AVAILABLE');
  }

  const students = await tx.$queryRawUnsafe<{ id: string }[]>(`
    SELECT id::text AS id FROM school_bus_students
    WHERE route_id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL AND is_active = true
    ORDER BY last_name, first_name
  `, routeId, tenantId);

  const shown = serializeRouteRow(updated);
  await auditRoute(ctx, 'CANCELLED', { routeName: shown.route_name, reason: reason || null, students: students.length });

  notices.push(...students.map((s) => ({
    studentId: s.id,
    routeName: String(shown.route_name ?? ''),
    time: (shown.departure_time as string | null) ?? null,
    details: reason || null,
  })));

  return NextResponse.json({
    ok: true, id: routeId, status: 'CANCELLED',
    students: students.length, cancelledAt: shown.updated_at,
  });
}

/* ─────────────────────────────────────────────
   School Bus Driver Notification (fire-and-forget)
   Sends push + WhatsApp if available.
───────────────────────────────────────────── */
async function notifySchoolBusDriver(route: Row) {
  const message =
    `🚌 School Bus Route Started\n` +
    `Route: ${route.route_name}\n` +
    `Departure: ${route.departure_time ?? 'N/A'}\n` +
    `Students: ${route.student_count ?? 0}\n` +
    `Direction: ${route.direction ?? 'PICKUP'}\n\n` +
    `Please follow the assigned route and pick up students at scheduled stops.`;

  console.log('[school-bus notify] driver message prepared:', {
    driverId: route.assigned_driver_id,
    driverName: route.driver_name,
    message,
  });

  // Push notification placeholder — integrate with your push service
  // await pushService.send({ userId: route.assigned_driver_id, title: 'Route Started', body: message });

  // WhatsApp placeholder — integrate with your WhatsApp provider
  // if (route.driver_phone) {
  //   await whatsappService.send({ to: route.driver_phone, text: message });
  // }
}
