export const dynamic = 'force-dynamic';

/**
 * POST /api/school-bus/trips/[id]/action
 *
 * Lifecycle actions for a school bus trip.
 *
 * Actions:
 *   start      — SCHEDULED → IN_PROGRESS  (sets actual_start, logs DEPARTURE event,
 *                                          does not message guardians)
 *   complete   — IN_PROGRESS → COMPLETED  (sets actual_end, logs ARRIVAL event)
 *   cancel     — any → CANCELLED          (logs CANCELLED event, tells the guardians
 *                                          unless notify is false or the trip date has passed)
 *   breakdown  — IN_PROGRESS → BREAKDOWN  (logs BREAKDOWN event)
 *
 * Body: { action, reason?, notes?, operatorId?, notify? }
 *
 * Returns: { ok, trip: { id, status, actual_start, actual_end } }
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { notifyGuardians, type GuardianNotice } from '@/lib/school-bus-notify';
import { activeStudentsOnRoute, TRIP_NOT_PAST_SQL } from '@/lib/school-bus-cancellation';

import { isUuid } from '@/lib/school-bus-students';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
type Row = Record<string, unknown>;

function ser(r: Row): Row {
  const o: Row = {};
  for (const [k, v] of Object.entries(r)) {
    o[k] = v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v;
  }
  return o;
}

/* ── start, complete, breakdown ────────────────────────── */
interface Move {
  /** SET list; extra values start at $3. */
  set: string;
  values?: unknown[];
  /** Condition on the current status, checked again in the UPDATE itself. */
  allowed: string;
  event: string;
  describe: (trip: Row) => string;
  metadata: Row;
}

/**
 * Moves the trip and logs its event in one transaction. Returns null when the
 * trip was not updated; a rejected UPDATE throws. Never messages guardians.
 */
async function moveTrip(tripId: string, tenantId: string, move: Move): Promise<Row | null> {
  return withTenantRls(prisma, tenantId, async (tx) => {
    const [trip] = await tx.$queryRawUnsafe<Row[]>(`
      UPDATE school_bus_trips
      SET ${move.set}, updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2 AND ${move.allowed}
      RETURNING id::text AS id, status, actual_start, actual_end, duration_min, direction, route_name, trip_code, notes
    `, tripId, tenantId, ...(move.values ?? []));
    if (!trip) return null;

    await bestEffortInTx(tx, `school-bus trip ${move.event} event`, () => tx.$executeRawUnsafe(`
      INSERT INTO school_bus_trip_events
        (tenant_id, trip_id, event_type, event_time, description, metadata)
      VALUES ($1, $2::uuid, $3, NOW(), $4, $5::jsonb)
    `, tenantId, tripId, move.event, move.describe(trip), JSON.stringify({
      ...move.metadata, routeName: trip.route_name, tripCode: trip.trip_code, durationMin: trip.duration_min,
    })));
    return trip;
  });
}

/* ── cancel ─────────────────────────────────────────────── */
/**
 * Cancels the trip and collects one guardian notice per active student on its
 * route. The caller sends them once this has committed. Finished and already
 * cancelled trips are refused, so guardians are messaged once per trip.
 */
async function cancelTrip(tripId: string, tenantId: string, body: Row) {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
  const reason = text(body.reason);
  const notes = text(body.notes);
  const shownReason = [reason === 'Other' ? '' : reason, notes].filter(Boolean).join(': ');
  const cancelReason = shownReason || 'Cancelled by dispatcher';

  return withTenantRls(prisma, tenantId, async (tx) => {
    const [trip] = await tx.$queryRawUnsafe<Row[]>(`
      UPDATE school_bus_trips
      SET status = 'CANCELLED', notes = $3, updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2 AND status NOT IN ('CANCELLED', 'COMPLETED')
      RETURNING id::text AS id, status, route_id::text AS route_id, route_name, trip_code, notes, updated_at,
                to_char(scheduled_date, 'DD/MM/YYYY') AS trip_date,
                to_char(scheduled_start::time, 'HH24:MI') AS trip_time,
                ${TRIP_NOT_PAST_SQL} AS not_past
    `, tripId, tenantId, cancelReason);
    // It was completed or cancelled since it was read.
    if (!trip) return null;

    await bestEffortInTx(tx, 'school-bus trip cancel event', () => tx.$executeRawUnsafe(`
      INSERT INTO school_bus_trip_events
        (tenant_id, trip_id, event_type, event_time, description, metadata)
      VALUES ($1, $2::uuid, 'CANCELLED', NOW(), $3, $4::jsonb)
    `, tenantId, tripId, `Trip ${trip.trip_code ?? tripId} cancelled — ${cancelReason}`, JSON.stringify({
      action: 'cancel', operatorId: body.operatorId ?? 'dispatcher',
      routeName: trip.route_name, tripCode: trip.trip_code, reason: cancelReason,
    })));

    const students = body.notify !== false && trip.not_past && trip.route_id
      ? await activeStudentsOnRoute(tx, tenantId, String(trip.route_id))
      : [];
    const notices: GuardianNotice[] = students.map((s) => ({
      studentId: s.id,
      tripId,
      routeName: trip.route_name as string | null,
      date: trip.trip_date as string | null,
      time: trip.trip_time as string | null,
      details: shownReason || null,
    }));
    return { trip, notices };
  });
}

/* ── main handler ──────────────────────────────────────── */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  try {
    const { id: tripId } = await params;
    const body = stripTenantOwnershipFields(await req.json().catch(() => ({})));
    const {
      action = '',
      reason = '',
      notes  = '',
      operatorId = 'dispatcher',
    } = body as { action: string; reason?: string; notes?: string; operatorId?: string };

    const [trip] = isUuid(tripId)
      ? await withTenantRls(prisma, tenantId, (tx) => tx.$queryRawUnsafe<Row[]>(
        `SELECT status FROM school_bus_trips WHERE id = $1::uuid AND tenant_id = $2`, tripId, tenantId,
      ))
      : [];
    if (!trip) return NextResponse.json({ error: 'Trip not found' }, { status: 404 });

    const code = (t: Row) => String(t.trip_code ?? tripId);
    // Someone else moved the trip after it was read above.
    const notUpdated = () => NextResponse.json(
      { error: 'The trip was not updated because its status has changed. Refresh and try again.' }, { status: 409 });

    /* ── START ─────────────────────────────────────────── */
    if (action === 'start') {
      if (trip.status === 'IN_PROGRESS') {
        return NextResponse.json({ error: 'Trip is already in progress' }, { status: 409 });
      }
      if (trip.status === 'COMPLETED') {
        return NextResponse.json({ error: 'Trip is already completed' }, { status: 409 });
      }
      if (trip.status === 'CANCELLED') {
        return NextResponse.json({ error: 'Cannot start a cancelled trip' }, { status: 409 });
      }

      const updated = await moveTrip(tripId, tenantId, {
        set: `status = 'IN_PROGRESS', actual_start = COALESCE(actual_start, NOW())`,
        allowed: `status NOT IN ('IN_PROGRESS', 'COMPLETED', 'CANCELLED')`,
        event: 'DEPARTURE',
        describe: (t) => `Trip ${code(t)} started — ${t.route_name ?? 'Unknown Route'}`,
        metadata: { action, operatorId },
      });
      if (!updated) return notUpdated();

      return NextResponse.json({
        ok: true,
        message: `Trip started successfully`,
        trip: ser(updated),
      });
    }

    /* ── COMPLETE / STOP ───────────────────────────────── */
    if (action === 'complete') {
      if (trip.status !== 'IN_PROGRESS') {
        return NextResponse.json({
          error: `Cannot complete a trip with status: ${trip.status}. Trip must be IN_PROGRESS.`,
        }, { status: 409 });
      }

      const updated = await moveTrip(tripId, tenantId, {
        set: `status = 'COMPLETED', actual_end = NOW(),
              duration_min = COALESCE(ROUND(EXTRACT(EPOCH FROM (NOW() - actual_start)) / 60)::int, duration_min)`,
        allowed: `status = 'IN_PROGRESS'`,
        event: 'ARRIVAL',
        describe: (t) => `Trip ${code(t)} completed — all students ${t.direction === 'PICKUP' ? 'delivered to school' : 'dropped home'}`,
        metadata: { action, operatorId, notes },
      });
      if (!updated) return notUpdated();

      return NextResponse.json({
        ok: true,
        message: `Trip completed successfully${updated.duration_min ? ` in ${updated.duration_min} min` : ''}`,
        trip: ser(updated),
      });
    }

    /* ── CANCEL ────────────────────────────────────────── */
    if (action === 'cancel') {
      if (trip.status === 'COMPLETED') {
        return NextResponse.json({ error: 'Cannot cancel a completed trip' }, { status: 409 });
      }
      if (trip.status === 'CANCELLED') {
        return NextResponse.json({ error: 'Trip is already cancelled' }, { status: 409 });
      }

      const cancelled = await cancelTrip(tripId, tenantId, body as Row);
      if (!cancelled) {
        return NextResponse.json({ error: 'Trip is already finished or cancelled' }, { status: 409 });
      }

      // Only once the cancellation is saved. Not awaited: a full bus takes a
      // while, and GET ./cancellation reports who was messaged. Never throws.
      if (cancelled.notices.length > 0) void notifyGuardians(tenantId, 'TRIP_CANCELLED', cancelled.notices);

      const { id, status, route_name, trip_code, notes: savedNotes } = cancelled.trip;
      return NextResponse.json({
        ok: true,
        message: `Trip cancelled`,
        trip: { id, status, route_name, trip_code, notes: savedNotes },
        students: cancelled.notices.length,
        cancelledAt: ser(cancelled.trip).updated_at,
      });
    }

    /* ── BREAKDOWN ─────────────────────────────────────── */
    if (action === 'breakdown') {
      if (trip.status === 'COMPLETED' || trip.status === 'CANCELLED') {
        return NextResponse.json({
          error: `Cannot report breakdown for a ${trip.status} trip`,
        }, { status: 409 });
      }

      const breakdownReason = reason || 'Vehicle breakdown reported';

      const updated = await moveTrip(tripId, tenantId, {
        set: `status = 'BREAKDOWN', notes = $3`,
        values: [breakdownReason],
        allowed: `status NOT IN ('COMPLETED', 'CANCELLED')`,
        event: 'BREAKDOWN',
        describe: (t) => `Breakdown reported on ${code(t)} — ${breakdownReason}`,
        metadata: { action, operatorId, reason: breakdownReason, notes },
      });
      if (!updated) return notUpdated();

      return NextResponse.json({
        ok: true,
        message: `Breakdown reported. Dispatch notified.`,
        trip: ser(updated),
      });
    }

    return NextResponse.json({
      error: `Unknown action: "${action}". Valid actions: start, complete, cancel, breakdown`,
    }, { status: 400 });
    } catch (err) {
    console.error('[school-bus/trips/[id]/action POST]', err);
    return NextResponse.json({ ok: false, error: 'The trip was not updated. Please try again.' }, { status: 500 });
  }
}
