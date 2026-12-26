/**
 * SOS incidents nobody has acknowledged yet, for the warning shown on every
 * office screen (src/components/SosAlarm.tsx).
 *
 * An acknowledgement is a line on the incident's timeline (note type
 * SOS_ACK), so it needs no column of its own and shows who responded. It
 * covers the presses up to then: a later press brings the warning back.
 */
import { ACTIVE_STATUS_VALUES } from '@/lib/incidents/dispatch-lifecycle';
import { SOS_PREFIX, SOS_REPEAT_PREFIX, lockSos } from '@/lib/incidents/create';
import { addIncidentNote, SOS_ACK_NOTE } from '@/lib/incidents/dispatch-db';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

/** An SOS left open longer than this is no longer sounded; it stays in the incident list. */
export const SOS_WARNING_HOURS = 24;
const MAX_WARNINGS = 20;

export interface SosWarning {
  id: string;
  incidentNo: string | null;
  medical: boolean;
  driverName: string | null;
  vehicle: string | null;
  location: string | null;
  /** The latest press, in epoch milliseconds. */
  pressedAt: number;
  /** Pressed again after the first time. */
  repeated: boolean;
}

interface Row {
  id: string; incident_no: string | null; incident_type: string | null; location: string | null;
  driver_name: string | null; vehicle: string | null; pressed_ms: bigint | number | string; last_repeat: string | null;
}

/** The position in an "SOS pressed again… at 24.45000, 54.37000. …" note. */
export function repeatLocation(note: string | null): string | null {
  return /^SOS pressed again(?: as a medical emergency)? at (-?\d+\.\d+, -?\d+\.\d+)\./.exec(note ?? '')?.[1] ?? null;
}

// Whole milliseconds, rounded down: the browser sends this value back.
const PRESSED_MS = 'FLOOR(EXTRACT(EPOCH FROM GREATEST(i.created_at, n.last_press)) * 1000)::bigint';

const PRESSES = `
  LEFT JOIN LATERAL (
    SELECT MAX(x.created_at) FILTER (WHERE x.content LIKE '${SOS_REPEAT_PREFIX}%') AS last_press,
           MAX(x.created_at) FILTER (WHERE x.note_type = '${SOS_ACK_NOTE}')        AS acked_at,
           (ARRAY_AGG(x.content ORDER BY x.created_at DESC) FILTER (WHERE x.content LIKE '${SOS_REPEAT_PREFIX}%'))[1] AS last_repeat
      FROM incident_notes x
     WHERE x.incident_id::text = i.id::text
  ) n ON TRUE`;

export async function listSosWarnings(tx: Tx, tenantId: string): Promise<SosWarning[]> {
  const rows = await tx.$queryRawUnsafe<Row[]>(
    `SELECT i.id::text AS id, i.incident_no, i.incident_type, i.location, n.last_repeat,
            COALESCE(NULLIF(TRIM(d.name), ''), NULLIF(TRIM(CONCAT_WS(' ', d.first_name, d.last_name)), '')) AS driver_name,
            COALESCE(v.license_plate, v.plate_number, v.vehicle_code) AS vehicle,
            ${PRESSED_MS} AS pressed_ms
       FROM operations.incidents i
       ${PRESSES}
       LEFT JOIN drivers d ON d.id::text = i.driver_id::text AND d.tenant_id::text = i.tenant_id::text
       LEFT JOIN vehicles v ON v.id::text = i.vehicle_id::text AND v.tenant_id::text = i.tenant_id::text
      WHERE i.tenant_id::text = $1 AND i.status = ANY($2::text[])
        AND i.description LIKE '${SOS_PREFIX}%'
        AND i.created_at > NOW() - INTERVAL '${SOS_WARNING_HOURS} hours'
        AND (n.acked_at IS NULL OR GREATEST(i.created_at, n.last_press) > n.acked_at)
      ORDER BY GREATEST(i.created_at, n.last_press) DESC
      LIMIT ${MAX_WARNINGS}`,
    tenantId, [...ACTIVE_STATUS_VALUES],
  );
  return rows.map((r) => ({
    id: r.id,
    incidentNo: r.incident_no,
    medical: r.incident_type === 'MEDICAL',
    driverName: r.driver_name,
    vehicle: r.vehicle,
    // Where the driver last pressed, not where they first did.
    location: repeatLocation(r.last_repeat) ?? r.location,
    pressedAt: Number(r.pressed_ms),
    repeated: r.last_repeat !== null,
  }));
}

export type AckResult = 'acknowledged' | 'already' | 'pressed-again' | 'not-found';

/**
 * Records that `by` has seen the SOS as of `seenPressedAt`. A press the
 * person has not been shown yet is never acknowledged ('pressed-again').
 */
export async function acknowledgeSos(tx: Tx, a: {
  tenantId: string; incidentId: string; by: string; seenPressedAt: number;
}): Promise<AckResult> {
  const [inc] = await tx.$queryRawUnsafe<Array<{ vehicle_id: string | null; driver_id: string | null }>>(
    `SELECT vehicle_id::text AS vehicle_id, driver_id::text AS driver_id
       FROM operations.incidents
      WHERE id::text = $1 AND tenant_id::text = $2 AND description LIKE '${SOS_PREFIX}%' LIMIT 1`,
    a.incidentId, a.tenantId,
  );
  if (!inc) return 'not-found';
  // The lock a press takes, so a press being saved right now is either seen here or comes after.
  await lockSos(tx, a.tenantId, inc.vehicle_id ?? inc.driver_id);
  const [state] = await tx.$queryRawUnsafe<Array<{ pressed_ms: bigint | number | string; acked: boolean }>>(
    `SELECT ${PRESSED_MS} AS pressed_ms,
            COALESCE(n.acked_at >= GREATEST(i.created_at, n.last_press), FALSE) AS acked
       FROM operations.incidents i ${PRESSES}
      WHERE i.id::text = $1 AND i.tenant_id::text = $2`,
    a.incidentId, a.tenantId,
  );
  if (!state) return 'not-found';
  if (state.acked) return 'already';
  if (Number(state.pressed_ms) > a.seenPressedAt) return 'pressed-again';
  await addIncidentNote(tx, {
    tenantId: a.tenantId, incidentId: a.incidentId, author: a.by, type: SOS_ACK_NOTE, content: `SOS acknowledged by ${a.by}`,
  });
  return 'acknowledged';
}
