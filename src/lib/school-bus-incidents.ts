/**
 * Incident reports from drivers. Guardians hear about one only after the
 * office approves it. The decision is its own row in school_bus_trip_events
 * (event_type INCIDENT_DECISION), so the driver's report is never changed:
 * its description says who decided what, its event_time when, and its metadata
 * holds IncidentDecision.
 */
import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, type TxClient } from '@/lib/rls';
import { hasPermission } from '@/lib/permissions';
import { getVerifiedRequestSession } from '@/lib/tenant-session';
import type { AuthorizedTenantResult } from '@/lib/tenant-context';

/** Written by the approval endpoint only; the events endpoint refuses it. */
export const INCIDENT_DECISION = 'INCIDENT_DECISION';
export const MAX_INCIDENT_TEXT = 1000;

export interface IncidentDecision {
  incidentId: string;
  decision: 'send' | 'dismiss';
  /** What guardians were sent; null when nothing was sent. */
  text: string | null;
  /** Whose guardians were to be messaged. */
  studentIds: string[];
  decidedBy: { userId: string; name: string };
}

export interface IncidentReport {
  id: string;
  tripId: string;
  tripCode: string | null;
  routeName: string | null;
  reportedAt: string;
  severity: string | null;
  text: string | null;
}

type Approver = { tenantId: string; userId: string; name: string };

/**
 * The signed-in user when they may decide on incident reports: School Bus
 * "approve" in their role, and not a driver login. The middleware asks for the
 * same permission on the POST, but AUTHZ_MODE can switch that off.
 */
export async function requireIncidentApprover(
  req: NextRequest, auth: Extract<AuthorizedTenantResult, { ok: true }>,
): Promise<
  { approver: Approver; refusal: null } | { approver: null; refusal: NextResponse }
> {
  const refuse = (status: number, error: string) => ({ approver: null, refusal: NextResponse.json({ error }, { status }) });
  const session = await getVerifiedRequestSession(req);
  if (!session || session.userId !== auth.userId || (session.tenantId !== auth.tenantId && session.role !== 'SUPER_ADMIN')) {
    return refuse(401, 'Please sign in again.');
  }
  const user = await withPlatformAdmin(prisma, (tx) => tx.user.findUnique({
    where: { id: session.userId },
    select: { email: true, firstName: true, lastName: true, userType: true, isActive: true },
  }));
  if (!user?.isActive
    || (user.userType ?? '').toUpperCase() === 'DRIVER'
    || (session.role !== 'SUPER_ADMIN' && !hasPermission(session.permissions ?? [], 'school-bus', 'approve'))) {
    return refuse(403, 'You do not have permission to approve messages to guardians.');
  }
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
  return { approver: { tenantId: auth.tenantId, userId: session.userId, name }, refusal: null };
}

/** Active students on the trip's route, except those excused from its session. */
export async function studentsToTell(tx: TxClient, tenantId: string, tripId: string): Promise<string[]> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT s.id::text AS id FROM school_bus_students s
     JOIN school_bus_trips t ON t.route_id = s.route_id AND t.tenant_id = s.tenant_id
     WHERE t.id = $1::uuid AND t.tenant_id = $2 AND s.deleted_at IS NULL AND s.is_active = true
       AND NOT EXISTS (
         SELECT 1 FROM school_bus_attendance a
         WHERE a.student_id = s.id AND a.date = t.scheduled_date
           AND a.session_type = t.session AND a.status = 'EXCUSED')`,
    tripId, tenantId,
  );
  return rows.map((r) => r.id);
}

/** Alias `e` = the report, `t` = its trip. */
const REPORT_SQL = `
  SELECT e.id::text AS id, t.id::text AS "tripId", t.trip_code AS "tripCode", t.route_name AS "routeName",
         e.event_time AS "reportedAt", e.metadata->>'severity' AS severity, e.description AS text
    FROM school_bus_trip_events e
    JOIN school_bus_trips t ON t.id = e.trip_id AND t.tenant_id = e.tenant_id
   WHERE e.tenant_id = $1 AND e.event_type = 'INCIDENT'`;

/** Reports nobody has decided on yet, newest first. */
export function waitingIncidents(tx: TxClient, tenantId: string): Promise<IncidentReport[]> {
  return tx.$queryRawUnsafe<IncidentReport[]>(
    `${REPORT_SQL}
       AND NOT EXISTS (
         SELECT 1 FROM school_bus_trip_events d
          WHERE d.trip_id = e.trip_id AND d.tenant_id = e.tenant_id
            AND d.event_type = '${INCIDENT_DECISION}' AND d.metadata->>'incidentId' = e.id::text)
     ORDER BY e.event_time DESC
     LIMIT 100`,
    tenantId,
  );
}

/**
 * One report and its decision, if any. With `lock`, a second caller waits
 * here until the first has committed and then sees that decision.
 */
export async function loadIncident(tx: TxClient, tenantId: string, id: string, lock = false) {
  const [report] = await tx.$queryRawUnsafe<IncidentReport[]>(
    `${REPORT_SQL} AND e.id = $2::uuid${lock ? ' FOR UPDATE OF e' : ''}`, tenantId, id,
  );
  if (!report) return null;
  // A separate statement: it must read what was committed while waiting for the lock.
  const [decided] = await tx.$queryRawUnsafe<Array<{ at: Date; metadata: IncidentDecision }>>(
    `SELECT event_time AS at, metadata FROM school_bus_trip_events
      WHERE tenant_id = $1 AND trip_id = $2::uuid
        AND event_type = '${INCIDENT_DECISION}' AND metadata->>'incidentId' = $3`,
    tenantId, report.tripId, id,
  );
  return { report, decided: decided ?? null };
}
