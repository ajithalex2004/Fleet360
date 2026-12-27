export const dynamic = 'force-dynamic';

/**
 * POST /api/school-bus/attendance/sweep-no-show
 *
 * Tells guardians that a student did not board the morning bus. Runs every
 * 5 minutes from 06:00 to 10:00 Dubai time (src/lib/jobs/scheduler.ts).
 *
 * A trip counts only when:
 *   - it is one of today's morning trips, COMPLETED in the last hour, so later
 *     stops have been served and nobody is told hours late
 *   - at least one student was scanned on board, so schools that do not scan
 *     never get these messages
 *   - no other morning trip of its route is still to run
 *
 * Then every active student on the route who was not scanned and is not
 * marked PRESENT, LATE or EXCUSED is recorded ABSENT (marked_by AUTO_NO_SHOW)
 * and their guardians are messaged. That mark is also what limits it to one
 * message per student per day.
 *
 * Auth: CRON_SECRET Bearer (all tenants) or a tenant session.
 * Query: ?dryRun=1 to preview.
 */

import { NextRequest, NextResponse } from 'next/server';
import { notifyGuardians, type GuardianNotice } from '@/lib/school-bus-notify';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { prisma } from '@/lib/prisma';
import { runSweep } from '@/lib/prisma-sweep';
import { withPlatformAdmin, withTenantRls, type TxClient } from '@/lib/rls';
import { busClock, busToday } from '@/lib/school-bus-time';

import { requireAuthorizedTenant } from '@/lib/tenant-context';
export const runtime = 'nodejs';

const AUTO_MARK = 'AUTO_NO_SHOW';

/** Alias `t` = school_bus_trips, $1 = today. */
const JUST_FINISHED_SQL = `t.scheduled_date = $1::date AND t.session = 'MORNING'
           AND t.status = 'COMPLETED' AND t.actual_end >= NOW() - INTERVAL '1 hour'`;

interface StudentRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  pickup_stop: string | null;
  status: string | null;
}

interface Assessment {
  tripId: string;
  studentId: string;
  studentName: string | null;
  stopName: string | null;
  reason: 'no_attendance_row' | 'recorded_absent';
}

/** Students not scanned on this tenant's morning trips that have just finished. */
async function findNoShows(tx: TxClient, tenantId: string, today: string) {
  const trips = await tx.$queryRawUnsafe<Array<{ id: string; route_id: string }>>(
    `SELECT t.id::text, t.route_id::text
     FROM school_bus_trips t
     WHERE ${JUST_FINISHED_SQL} AND t.tenant_id = $2
       AND EXISTS (
         SELECT 1 FROM school_bus_trip_events e
         WHERE e.trip_id = t.id AND e.event_type = 'BOARDING' AND e.student_id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM school_bus_trips o
         WHERE o.route_id = t.route_id AND o.tenant_id = t.tenant_id AND o.scheduled_date = t.scheduled_date
           AND o.session = 'MORNING' AND o.status IN ('SCHEDULED', 'IN_PROGRESS'))`,
    today, tenantId,
  );

  const assessments: Assessment[] = [];
  const seen = new Set<string>();
  for (const trip of trips) {
    // Boardings posted to trips/[id]/events write no attendance row, so
    // the event log is checked as well.
    const students = await tx.$queryRawUnsafe<StudentRow[]>(
      `SELECT s.id::text, s.first_name, s.last_name, s.pickup_stop, a.status
       FROM school_bus_students s
       LEFT JOIN school_bus_attendance a
         ON a.student_id = s.id AND a.date = $3::date AND a.session_type = 'MORNING'
       WHERE s.route_id = $1::uuid AND s.tenant_id = $2 AND s.deleted_at IS NULL AND s.is_active = true
         AND (a.id IS NULL OR (a.status = 'ABSENT' AND a.marked_by IS DISTINCT FROM $4))
         AND NOT EXISTS (
           SELECT 1 FROM school_bus_trip_events e
           WHERE e.student_id = s.id AND e.event_type = 'BOARDING'
             AND e.event_time >= NOW() - INTERVAL '6 hours')`,
      trip.route_id, tenantId, today, AUTO_MARK,
    );
    for (const s of students) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      assessments.push({
        tripId: trip.id,
        studentId: s.id,
        studentName: [s.first_name, s.last_name].filter(Boolean).join(' ') || null,
        stopName: s.pickup_stop,
        reason: s.status === 'ABSENT' ? 'recorded_absent' : 'no_attendance_row',
      });
    }
  }
  return { trips: trips.length, assessments };
}

/**
 * Records each student ABSENT and returns the notices to send. A student
 * scanned, excused or already handled since findNoShows gets none.
 */
async function markNoShows(tx: TxClient, tenantId: string, today: string, assessments: Assessment[]) {
  const notices: GuardianNotice[] = [];
  for (const a of assessments) {
    const marked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO school_bus_attendance AS att
         (tenant_id, student_id, date, session_type, status, trip_id, marked_by)
       VALUES ($1, $2::uuid, $3::date, 'MORNING', 'ABSENT', $4::uuid, $5)
       ON CONFLICT (student_id, date, session_type)
       DO UPDATE SET marked_by = EXCLUDED.marked_by, updated_at = NOW()
         WHERE att.status = 'ABSENT' AND att.marked_by IS DISTINCT FROM EXCLUDED.marked_by
       RETURNING att.id::text AS id`,
      tenantId, a.studentId, today, a.tripId, AUTO_MARK,
    );
    if (marked.length > 0) {
      notices.push({ studentId: a.studentId, stopName: a.stopName, time: busClock(new Date()), tripId: a.tripId });
    }
  }
  return notices;
}

export async function POST(req: NextRequest) {
  const tenantHeader = req.headers.get('x-tenant-id');
  const cronSecret = process.env.CRON_SECRET;

  // A cron-triggered, all-tenants call has no tenant header at all.
  // requireAuthorizedTenant unconditionally 401s when there's neither a
  // tenant nor a user header, so it must never run for that case — it was
  // called first, unconditionally, which made the CRON_SECRET check below
  // unreachable dead code for every genuine cron invocation. This route
  // was also single-tenant-only (a bare withTenantRls call, no runSweep),
  // so there was no sensible tenant to scope to for an all-tenants call
  // anyway — restructured below to iterate every active tenant, matching
  // every sibling sweep route.
  if (!tenantHeader) {
    if (!cronSecret || req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });
    }
  } else {
    const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
  }

  const sp = req.nextUrl.searchParams;
  const dryRun = sp.get('dryRun') === '1';
  const today = busToday();

  let errors = 0;
  const failed = (err: unknown, step: string, tenantId: string) => {
    errors += 1;
    captureException(err, { context: `school-bus.sweep-no-show.${step}`, tags: { tenantId } });
  };

  try {
    // Most runs find no trip at all, so only tenants that have one are visited.
    const tenantIds = tenantHeader ? undefined : (await withPlatformAdmin(prisma, (tx) =>
      tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(
        `SELECT DISTINCT t.tenant_id FROM school_bus_trips t WHERE ${JUST_FINISHED_SQL}`, today,
      ))).map((r) => r.tenant_id);

    const perTenant = await runSweep(async ({ tx, tenantId }) => {
      try {
        return await findNoShows(tx, tenantId, today);
      } catch (err) {
        // One tenant's failure must not stop the others.
        failed(err, 'find', tenantId);
        return { trips: 0, assessments: [] as Assessment[] };
      }
    }, { tenantHeader: tenantHeader ?? undefined, tenantIds });

    let notified = 0;
    for (const { tenantId, result } of dryRun ? [] : perTenant) {
      if (result.assessments.length === 0) continue;
      try {
        // Marked and committed first, then messaged: a run that fails or
        // overlaps another never messages a guardian twice.
        const notices = await withTenantRls(prisma, tenantId, (tx) => markNoShows(tx, tenantId, today, result.assessments));
        const results = await notifyGuardians(tenantId, 'NO_SHOW', notices);
        notified += results.filter((n) => n.ok).length;
      } catch (err) {
        failed(err, 'apply', tenantId);
      }
    }

    const totals = perTenant.reduce(
      (acc, r) => {
        acc.tripsScanned += r.result.trips;
        acc.candidates    += r.result.assessments.length;
        return acc;
      },
      { tripsScanned: 0, candidates: 0 },
    );

    if (!dryRun && notified > 0) {
      void logAudit({
        userId: req.headers.get('x-user-id') ?? 'system:cron',
        userRole: 'SYSTEM',
        entityType: 'SchoolBusAttendance',
        action: 'UPDATE',
        details: `No-show sweep: ${totals.tripsScanned} trips scanned across ${perTenant.length} tenant(s), ${totals.candidates} candidates, ${notified} students' guardians notified, ${errors} errors.`,
      });
    }

    return NextResponse.json({
      dryRun,
      runAt: new Date().toISOString(),
      tenantsScanned: perTenant.length,
      ...totals,
      notified,
      errors,
      assessments: perTenant.flatMap(r => r.result.assessments),
    });
  } catch (err) {
    captureException(err, { context: 'school-bus.sweep-no-show' });
    return NextResponse.json({ error: 'Sweep failed' }, { status: 500 });
  }
}

