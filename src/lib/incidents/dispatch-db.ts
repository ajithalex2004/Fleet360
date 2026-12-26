/**
 * Database side of the incident dispatch lifecycle
 * (operations.incident_dispatches, migration 20261223090000_incident_dispatches).
 * Rules live in ./dispatch-lifecycle; every function here runs inside the
 * caller's tenant-scoped transaction and also filters by tenant explicitly.
 */
import { hasAmbulanceIncidentColumn, hasColumns, hasIncidentCoordinateColumns } from '@/lib/incidents/coordinates';
import {
  type DispatchStage, type DispatchStatus, RESPONSE_VEHICLE_USAGE, STAGE_TIMESTAMP,
  ambulanceCallStage, canReassign, canReject, deriveIncidentStatus, dispatchTimes, isOpenDispatch, nextDispatchStages,
  normalizeIncidentStatus,
} from '@/lib/incidents/dispatch-lifecycle';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

export class DispatchError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

const DISPATCH_TABLE = {
  schema: 'operations', table: 'incident_dispatches',
  columns: ['id', 'status', 'incident_id', 'vehicle_id', 'reached_at', 'completed_at'],
} as const;
const INCIDENT_LIFECYCLE_COLUMNS = {
  schema: 'operations', table: 'incidents', columns: ['completed_at', 'cancelled_at', 'cancel_reason'],
} as const;

/** Whether migration 20261223090000_incident_dispatches has run. */
export async function dispatchAvailable(tx: Tx): Promise<boolean> {
  const [a, b] = await Promise.all([hasColumns(tx, DISPATCH_TABLE), hasColumns(tx, INCIDENT_LIFECYCLE_COLUMNS)]);
  return a && b;
}

export const DISPATCH_UNAVAILABLE =
  'Incident dispatch needs migration 20261223090000_incident_dispatches to be applied';

export interface DispatchRow {
  id: string; incident_id: string; vehicle_id: string; driver_id: string | null;
  status: DispatchStatus; is_additional: boolean; reassigned_from: string | null;
  dispatched_by: string | null;
  dispatched_at: Date | null; job_received_at: Date | null; accepted_at: Date | null;
  moving_at: Date | null; reached_at: Date | null; external_requested_at: Date | null;
  external_reached_at: Date | null; completed_at: Date | null; rejected_at: Date | null;
  reassigned_at: Date | null; cancelled_at: Date | null;
  reject_reason: string | null; external_resource: string | null; delay_reason: string | null;
  last_update_reason: string | null; last_updated_by: string | null;
  vehicle_plate: string | null; vehicle_code: string | null; vehicle_type: string | null;
  driver_name: string | null;
}

const DISPATCH_SELECT = `
  SELECT d.id::text AS id, d.incident_id, d.vehicle_id, d.driver_id, d.status, d.is_additional,
         d.reassigned_from::text AS reassigned_from, d.dispatched_by,
         d.dispatched_at, d.job_received_at, d.accepted_at, d.moving_at, d.reached_at,
         d.external_requested_at, d.external_reached_at, d.completed_at, d.rejected_at,
         d.reassigned_at, d.cancelled_at, d.reject_reason, d.external_resource, d.delay_reason,
         d.last_update_reason, d.last_updated_by,
         v.plate_number AS vehicle_plate, v.vehicle_code, vt.name AS vehicle_type,
         NULLIF(TRIM(CONCAT(dr.first_name, ' ', dr.last_name)), '') AS driver_name
    FROM operations.incident_dispatches d
    LEFT JOIN vehicles v       ON v.id::text = d.vehicle_id
    LEFT JOIN vehicle_types vt ON vt.id::text = v.vehicle_type_id
    LEFT JOIN drivers dr       ON dr.id::text = d.driver_id`;

/** JSON shape for the API: ISO timestamps plus response / clearance minutes. */
export function dispatchJson(d: DispatchRow) {
  const iso = (v: Date | null) => (v ? new Date(v).toISOString() : null);
  return {
    id: d.id, incident_id: d.incident_id, vehicle_id: d.vehicle_id, driver_id: d.driver_id,
    status: d.status, is_additional: d.is_additional, reassigned_from: d.reassigned_from,
    dispatched_by: d.dispatched_by,
    vehicle_plate: d.vehicle_plate, vehicle_code: d.vehicle_code, vehicle_type: d.vehicle_type,
    driver_name: d.driver_name,
    dispatched_at: iso(d.dispatched_at), job_received_at: iso(d.job_received_at),
    accepted_at: iso(d.accepted_at), moving_at: iso(d.moving_at), reached_at: iso(d.reached_at),
    external_requested_at: iso(d.external_requested_at), external_reached_at: iso(d.external_reached_at),
    completed_at: iso(d.completed_at), rejected_at: iso(d.rejected_at),
    reassigned_at: iso(d.reassigned_at), cancelled_at: iso(d.cancelled_at),
    reject_reason: d.reject_reason, external_resource: d.external_resource, delay_reason: d.delay_reason,
    last_update_reason: d.last_update_reason, last_updated_by: d.last_updated_by,
    ...(() => {
      const t = dispatchTimes(d);
      return { response_time_min: t.responseMin, clearance_time_min: t.clearanceMin };
    })(),
  };
}

export async function listDispatches(tx: Tx, tenantId: string, incidentId: string): Promise<DispatchRow[]> {
  return tx.$queryRawUnsafe<DispatchRow[]>(
    `${DISPATCH_SELECT}
      WHERE d.tenant_id = $1 AND d.incident_id = $2
      ORDER BY d.dispatched_at ASC, d.created_at ASC`,
    tenantId, incidentId,
  );
}

export async function getDispatch(tx: Tx, tenantId: string, dispatchId: string): Promise<DispatchRow | null> {
  const rows = await tx.$queryRawUnsafe<DispatchRow[]>(
    `${DISPATCH_SELECT} WHERE d.tenant_id = $1 AND d.id::text = $2 LIMIT 1`,
    tenantId, dispatchId,
  );
  return rows[0] ?? null;
}

interface IncidentState { id: string; status: string | null; incident_no: string | null }

/** `lock`: hold the row until the transaction ends, so two vehicles finishing at once are counted one after the other. */
export async function getIncidentState(
  tx: Tx, tenantId: string, incidentId: string, opts: { lock?: boolean } = {},
): Promise<IncidentState | null> {
  const rows = await tx.$queryRawUnsafe<IncidentState[]>(
    `SELECT id::text AS id, status, incident_no FROM operations.incidents
      WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1${opts.lock ? ' FOR UPDATE' : ''}`,
    incidentId, tenantId,
  );
  return rows[0] ?? null;
}

/** Ambulance calls created from the incident; none before migration 20261229090000_ambulance_call_incident_link. */
export async function listAmbulanceCalls(tx: Tx, tenantId: string, incidentId: string): Promise<Array<{ call_no: string; status: string }>> {
  if (!(await hasAmbulanceIncidentColumn(tx))) return [];
  return tx.$queryRawUnsafe<Array<{ call_no: string; status: string }>>(
    `SELECT call_no, status FROM ambulance_calls WHERE tenant_id = $1 AND incident_id = $2`,
    tenantId, incidentId,
  );
}

/** The dispatch stages those calls count as (ambulanceCallStage). */
export async function listAmbulanceStages(tx: Tx, tenantId: string, incidentId: string): Promise<DispatchStage[]> {
  return (await listAmbulanceCalls(tx, tenantId, incidentId))
    .map((c) => ambulanceCallStage(c.status)).filter((s): s is DispatchStage => s !== null);
}

/**
 * Writes the status the incident's dispatches and ambulance calls imply
 * (unless it is cancelled) and stamps completed_at when it completes. Returns it.
 */
export async function syncIncidentStatus(tx: Tx, tenantId: string, incidentId: string): Promise<string> {
  const inc = await getIncidentState(tx, tenantId, incidentId, { lock: true });
  if (!inc) throw new DispatchError('Incident not found', 404);
  if (normalizeIncidentStatus(inc.status) === 'CANCELLED') return 'CANCELLED';
  const rows = await tx.$queryRawUnsafe<Array<{ status: string }>>(
    `SELECT status FROM operations.incident_dispatches WHERE tenant_id = $1 AND incident_id = $2`,
    tenantId, incidentId,
  );
  const next = deriveIncidentStatus([...rows.map((r) => r.status), ...await listAmbulanceStages(tx, tenantId, incidentId)]);
  await tx.$executeRawUnsafe(
    `UPDATE operations.incidents
        SET status = $1,
            completed_at = CASE WHEN $1 = 'COMPLETED' THEN COALESCE(completed_at, NOW()) ELSE NULL END,
            resolved_at  = CASE WHEN $1 = 'COMPLETED' THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
            updated_at = NOW()
      WHERE id::text = $2 AND tenant_id::text = $3`,
    next, incidentId, tenantId,
  );
  return next;
}

export interface ResponseVehicle {
  id: string; plate_number: string | null; vehicle_code: string | null; vehicle_type_id: string | null;
  vehicle_type: string | null; status: string | null; assigned_driver_id: string | null;
  driver_name: string | null; busy_incident_id: string | null; busy_incident_no: string | null;
  busy_status: string | null;
}

/**
 * Response vehicles (vehicle_usage = RESPONSE) with what each is busy on.
 * Free = no open dispatch and not in maintenance / inactive / sold.
 */
export async function listResponseVehicles(tx: Tx, tenantId: string, vehicleTypeId?: string | null): Promise<ResponseVehicle[]> {
  const values: unknown[] = [tenantId, RESPONSE_VEHICLE_USAGE];
  let typeFilter = '';
  if (vehicleTypeId) { values.push(vehicleTypeId); typeFilter = `AND v.vehicle_type_id = $${values.length}`; }
  return tx.$queryRawUnsafe<ResponseVehicle[]>(
    `SELECT v.id::text AS id, v.plate_number, v.vehicle_code, v.vehicle_type_id, vt.name AS vehicle_type,
            v.status, v.assigned_driver_id::text AS assigned_driver_id,
            NULLIF(TRIM(CONCAT(dr.first_name, ' ', dr.last_name)), '') AS driver_name,
            busy.incident_id AS busy_incident_id, busy.incident_no AS busy_incident_no, busy.status AS busy_status
       FROM vehicles v
       LEFT JOIN vehicle_types vt ON vt.id::text = v.vehicle_type_id
       LEFT JOIN drivers dr ON dr.id::text = v.assigned_driver_id::text
       LEFT JOIN LATERAL (
         SELECT d.incident_id, i.incident_no, d.status
           FROM operations.incident_dispatches d
           LEFT JOIN operations.incidents i ON i.id::text = d.incident_id
          WHERE d.tenant_id = $1 AND d.vehicle_id = v.id::text
            AND d.status NOT IN ('COMPLETED', 'REJECTED', 'REASSIGNED', 'CANCELLED')
          ORDER BY d.dispatched_at DESC LIMIT 1
       ) busy ON TRUE
      WHERE v.tenant_id::text = $1 AND v.deleted_at IS NULL AND v.vehicle_usage = $2
        ${typeFilter}
      ORDER BY (busy.incident_id IS NULL) DESC, v.vehicle_code NULLS LAST, v.plate_number`,
    ...values,
  );
}

export function isVehicleFree(v: ResponseVehicle): boolean {
  return !v.busy_incident_id && !['MAINTENANCE', 'INACTIVE', 'SOLD'].includes((v.status ?? '').toUpperCase());
}

/** Sends a response vehicle (and its assigned driver) to an incident. */
export async function createDispatch(tx: Tx, args: {
  tenantId: string; incidentId: string; vehicleId: string; by: string;
  additional?: boolean; reassignedFrom?: string | null;
}): Promise<string> {
  const vehicles = await listResponseVehicles(tx, args.tenantId);
  const v = vehicles.find((x) => x.id === args.vehicleId);
  if (!v) throw new DispatchError('Vehicle not found among response vehicles', 404);
  if (!isVehicleFree(v)) {
    throw new DispatchError(
      v.busy_incident_id ? `Vehicle is already dispatched to ${v.busy_incident_no ?? 'another incident'}` : 'Vehicle is not available',
      409,
    );
  }
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO operations.incident_dispatches
       (tenant_id, incident_id, vehicle_id, driver_id, status, is_additional, reassigned_from, dispatched_by, dispatched_at)
     VALUES ($1, $2, $3, $4, 'DISPATCHED', $5, $6::uuid, $7, NOW())
     RETURNING id::text AS id`,
    args.tenantId, args.incidentId, args.vehicleId, v.assigned_driver_id,
    !!args.additional, args.reassignedFrom ?? null, args.by,
  );
  return rows[0].id;
}

/**
 * Moves a dispatch to `to`, if the lifecycle allows it. `to` may also be
 * REJECTED (before acceptance) or REASSIGNED / CANCELLED (operator).
 */
export async function moveDispatch(tx: Tx, args: {
  tenantId: string; dispatch: DispatchRow; to: DispatchStatus; by: string;
  reason?: string | null; delayReason?: string | null; externalResource?: string | null;
}): Promise<void> {
  const { dispatch: d, to } = args;
  const allowed =
    (to === 'REJECTED' && canReject(d.status)) ||
    (to === 'REASSIGNED' && canReassign(d.status)) ||
    (to === 'CANCELLED' && isOpenDispatch(d.status)) ||
    (nextDispatchStages(d.status) as string[]).includes(to);
  if (!allowed) throw new DispatchError(`Cannot move a ${d.status} dispatch to ${to}`, 409);
  if (to === 'REJECTED' && !args.reason?.trim()) throw new DispatchError('A reason is required to reject the job', 400);
  if (to === 'EXTERNAL_SERVICE_REQUESTED' && !args.externalResource?.trim()) {
    throw new DispatchError('Say which external resource is needed', 400);
  }

  const col = STAGE_TIMESTAMP[to];
  // A driver accepting straight from DISPATCHED also received the job.
  const alsoReceived = to === 'ACCEPTED' && d.status === 'DISPATCHED' ? ', job_received_at = COALESCE(job_received_at, NOW())' : '';
  await tx.$executeRawUnsafe(
    `UPDATE operations.incident_dispatches
        SET status = $1, ${col} = NOW()${alsoReceived},
            reject_reason      = CASE WHEN $1 = 'REJECTED' THEN $2 ELSE reject_reason END,
            external_resource  = COALESCE($3, external_resource),
            delay_reason       = COALESCE($4, delay_reason),
            last_update_reason = $5,
            last_updated_by    = $6,
            updated_at = NOW()
      WHERE id::text = $7 AND tenant_id = $8`,
    to, args.reason ?? null, args.externalResource?.trim() || null, args.delayReason?.trim() || null,
    args.reason ?? null, args.by, d.id, args.tenantId,
  );
}

export interface DriverJobRow extends DispatchRow {
  incident_no: string | null; incident_type: string | null; severity: string | null;
  description: string | null; location: string | null; incident_date: Date | null;
  /** The incident's GPS / map point; null when it has none or before migration 20261222090000_incident_coordinates. */
  latitude: number | null; longitude: number | null;
}

/**
 * Open dispatches for a driver: assigned to them, or to a vehicle they drive
 * (assigned driver, or the vehicle of their active shift).
 */
export async function listDriverDispatches(tx: Tx, tenantId: string, driverId: string, vehicleIds: readonly string[]): Promise<DriverJobRow[]> {
  const point = (await hasIncidentCoordinateColumns(tx))
    ? 'i.latitude, i.longitude'
    : 'NULL::float8 AS latitude, NULL::float8 AS longitude';
  return tx.$queryRawUnsafe<DriverJobRow[]>(
    `SELECT x.*, i.incident_no, i.incident_type, i.severity, i.description, i.location, i.incident_date, ${point}
       FROM (${DISPATCH_SELECT}
              WHERE d.tenant_id = $1
                AND d.status NOT IN ('COMPLETED', 'REJECTED', 'REASSIGNED', 'CANCELLED')
                AND (d.driver_id = $2 OR d.vehicle_id = ANY($3::text[])
                     OR d.vehicle_id IN (SELECT id::text FROM vehicles WHERE tenant_id::text = $1 AND assigned_driver_id::text = $2))
            ) x
       JOIN operations.incidents i ON i.id::text = x.incident_id AND i.tenant_id::text = $1
      ORDER BY x.dispatched_at DESC`,
    tenantId, driverId, [...vehicleIds],
  );
}

/** Note type of an SOS acknowledgement (src/lib/incidents/sos-feed.ts). */
export const SOS_ACK_NOTE = 'SOS_ACK';

/** Writes a line to the incident's timeline (incident_notes). */
export async function addIncidentNote(tx: Tx, args: {
  tenantId: string; incidentId: string; content: string; author: string; type?: string;
}): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id, created_at)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
    args.incidentId, args.type ?? 'UPDATE', args.content, args.author, args.tenantId,
  );
}

export function vehicleLabel(d: { vehicle_code?: string | null; vehicle_plate?: string | null; plate_number?: string | null; vehicle_id?: string }): string {
  return d.vehicle_code || d.vehicle_plate || d.plate_number || (d.vehicle_id ?? '').slice(0, 8) || 'vehicle';
}

export type { DispatchStage };
