/**
 * Shared by route and trip cancellation and approved incidents: whose
 * guardians are messaged, and the report the dispatcher sees afterwards.
 */
import type { TxClient } from '@/lib/rls';

/** Alias-free condition on school_bus_trips. The buses run on Dubai time; the server on UTC. */
export const TRIP_NOT_PAST_SQL = `scheduled_date >= (NOW() AT TIME ZONE 'Asia/Dubai')::date`;

/** Alias `s` = school_bus_students, $1 = route id, $2 = tenant. */
const ACTIVE_ON_ROUTE_SQL =
  `s.route_id = $1::uuid AND s.tenant_id = $2 AND s.deleted_at IS NULL AND s.is_active = true`;

export function activeStudentsOnRoute(tx: TxClient, tenantId: string, routeId: string): Promise<{ id: string }[]> {
  return tx.$queryRawUnsafe<{ id: string }[]>(
    `SELECT s.id::text AS id FROM school_bus_students s WHERE ${ACTIVE_ON_ROUTE_SQL} ORDER BY s.last_name, s.first_name`,
    routeId, tenantId,
  );
}

interface StudentRow {
  id: string;
  name: string;
  guardian1_name: string | null;
  guardian1_phone: string | null;
  guardian2_name: string | null;
  guardian2_phone: string | null;
  has_contact: boolean;
  /** null = no message attempt logged yet. */
  sent: boolean | null;
}

export interface CancellationPerson {
  id: string;
  name: string;
  guardians: Array<{ name: string | null; phone: string | null }>;
}

export interface CancellationReport {
  students: number;
  /** Students with no guardian phone or email. */
  noContact: number;
  sent?: number;
  notSent?: CancellationPerson[];
  waiting?: CancellationPerson[];
}

/**
 * Without `since`: who a message would go to. With it (when the cancellation
 * or decision was saved): how the messages are going. "sent" means a provider
 * accepted a message for at least one guardian; it is not proof of delivery.
 */
export async function cancellationReport(tx: TxClient, opts: {
  tenantId: string;
  kind: 'ROUTE_CANCELLED' | 'TRIP_CANCELLED' | 'INCIDENT';
  /** Every active student on this route, unless `studentIds` names them. */
  routeId?: string;
  studentIds?: string[];
  since: Date | null;
  /** Count only messages about this trip: two trips of a route can be cancelled together. */
  tripId?: string;
  /** Likewise for messages about one incident report. */
  incidentId?: string;
}): Promise<CancellationReport> {
  const about = opts.incidentId ? { incidentId: opts.incidentId } : opts.tripId ? { tripId: opts.tripId } : null;
  const params: unknown[] = [opts.studentIds ?? opts.routeId, opts.tenantId, opts.kind, (opts.since ?? new Date()).toISOString()];
  if (about) params.push(JSON.stringify([about]));

  const rows = await tx.$queryRawUnsafe<StudentRow[]>(`
    SELECT s.id::text AS id,
           CONCAT_WS(' ', s.first_name, s.last_name) AS name,
           s.guardian1_name, s.guardian1_phone, s.guardian2_name, s.guardian2_phone,
           COALESCE(NULLIF(TRIM(s.guardian1_phone), ''), NULLIF(TRIM(s.guardian1_email), ''),
                    NULLIF(TRIM(s.guardian2_phone), ''), NULLIF(TRIM(s.guardian2_email), '')) IS NOT NULL AS has_contact,
           (SELECT BOOL_OR(n.reached_guardian1 OR n.reached_guardian2)
              FROM school_bus_guardian_notifications n
             WHERE n.student_id = s.id AND n.kind = $3 AND n.sent_at >= $4::timestamptz
               ${about ? 'AND n.attempts_json @> $5::jsonb' : ''}) AS sent
      FROM school_bus_students s
     WHERE ${opts.studentIds ? 's.id = ANY($1::uuid[]) AND s.tenant_id = $2' : ACTIVE_ON_ROUTE_SQL}
     ORDER BY s.last_name, s.first_name
  `, ...params);

  const person = (r: StudentRow): CancellationPerson => ({
    id: r.id,
    name: r.name,
    guardians: [
      { name: r.guardian1_name, phone: r.guardian1_phone },
      { name: r.guardian2_name, phone: r.guardian2_phone },
    ].filter((g) => g.name || g.phone),
  });

  return {
    students: rows.length,
    noContact: rows.filter((r) => !r.has_contact).length,
    ...(opts.since && {
      sent: rows.filter((r) => r.sent === true).length,
      notSent: rows.filter((r) => r.sent === false).map(person),
      waiting: rows.filter((r) => r.sent === null).map(person),
    }),
  };
}

/** ?since= as a Date, null when absent, undefined when it is not a date. */
export function parseSince(value: string | null): Date | null | undefined {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
