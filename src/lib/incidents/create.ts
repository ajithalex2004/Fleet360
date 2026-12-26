/**
 * Creating incidents and the records that come with them:
 *  - insertIncident: a NEW incident (Report Incident, driver SOS)
 *  - createSosIncident: one incident per emergency, however often the button
 *    is pressed or the tracking device repeats the alarm
 *  - createAmbulanceCallForIncident: a MEDICAL incident's emergency call
 *
 * All run inside the caller's tenant-scoped transaction.
 */
import {
  hasAmbulanceIncidentColumn, hasAmbulancePickupCoordinateColumns, hasIncidentCoordinateColumns, type IncidentCoordinates,
} from '@/lib/incidents/coordinates';
import { incidentZoneColumnsExist, resolveIncidentZone } from '@/lib/incidents/zone';
import { incidentContactColumnsExist, type IncidentContact } from '@/lib/incidents/contact';
import { incidentSourceColumnsExist, type IncidentSource } from '@/lib/incidents/source';
import { addIncidentNote, SOS_ACK_NOTE } from '@/lib/incidents/dispatch-db';
import { ACTIVE_STATUS_VALUES } from '@/lib/incidents/dispatch-lifecycle';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

export const MEDICAL_INCIDENT = 'MEDICAL';

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const pointText = (p: IncidentCoordinates) => `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`;

/** INC-YYYYMMDD-XXXX / AMB-YYYYMMDD-XXXX */
function dailyNumber(prefix: string): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `${prefix}-${date}-${Math.floor(Math.random() * 9000) + 1000}`;
}

export interface NewIncident {
  tenantId: string; incidentType: string; severity: string;
  description?: string | null; location?: string | null; point?: IncidentCoordinates | null;
  vehicleId?: string | null; driverId?: string | null; incidentDate?: Date;
  source?: IncidentSource | null; callerMobile?: string | null;
  contact?: IncidentContact | null;
  /** The operator's zone choice (resolveIncidentZone); worked out from the point when not given. */
  zone?: string | null;
}

/** A value in the request that cannot be used. */
export class IncidentInputError extends Error {}

export async function insertIncident(tx: Tx, a: NewIncident): Promise<{
  id: string; incidentNo: string; location: string | null; coordinatesSaved: boolean; contactSaved: boolean;
}> {
  const point = a.point ?? null;
  // Stored only once migration 20261222090000_incident_coordinates has run;
  // before that the incident is saved with its text location.
  const storePoint = point !== null && await hasIncidentCoordinateColumns(tx);
  const location = a.location?.trim() || (point ? pointText(point) : null);
  const incidentNo = dailyNumber('INC');

  const columns = [
    'tenant_id', 'incident_no', 'incident_type', 'severity', 'description', 'location',
    'vehicle_id', 'driver_id', 'incident_date',
  ];
  const values: unknown[] = [
    a.tenantId, incidentNo, a.incidentType, a.severity, a.description ?? null, location,
    a.vehicleId ?? null, a.driverId ?? null, a.incidentDate ?? new Date(),
  ];
  if (storePoint && point) {
    columns.push('latitude', 'longitude', 'location_accuracy_m', 'location_source');
    values.push(point.latitude, point.longitude, point.accuracyM, point.source);
  }
  // Inside / outside an Operational Zone, for the response KPI (IMS guide 6.6).
  if ((storePoint || a.zone) && await incidentZoneColumnsExist(tx)) {
    const zone = await resolveIncidentZone(tx, a.tenantId, a.zone, storePoint ? point : null);
    if (!zone) throw new IncidentInputError('The chosen zone was not found among the active Operational Zones');
    columns.push('in_zone', 'zone_place_id');
    values.push(zone.inZone, zone.placeId);
  }
  // Who reported it and the requester's mobile (migration 20261225090000_incident_source_caller).
  if ((a.source || a.callerMobile) && await incidentSourceColumnsExist(tx)) {
    columns.push('incident_source', 'caller_mobile');
    values.push(a.source ?? null, a.callerMobile ?? null);
  }
  const contact = a.contact && Object.values(a.contact).some(Boolean) ? a.contact : null;
  const contactSaved = !contact || await incidentContactColumnsExist(tx);
  if (contact && contactSaved) {
    columns.push('contact_name', 'contact_number', 'remarks', 'requested_vehicle_type_id');
    values.push(contact.contactName, contact.contactNumber, contact.remarks, contact.vehicleTypeId);
  }

  // incidents.tenant_id is a UUID column, and Postgres refuses a text
  // parameter for one without a cast. A cast UUID also fits a text column.
  const tenantParam = UUID_RE.test(a.tenantId) ? '$1::uuid' : '$1';
  const placeholders = values.map((_, i) => (i === 0 ? tenantParam : `$${i + 1}`)).join(', ');
  // A failed statement aborts the transaction, so there is no retry here.
  const inserted = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO operations.incidents
       (id, ${columns.join(', ')}, status, created_at, updated_at)
     VALUES
       (gen_random_uuid(), ${placeholders}, 'NEW', NOW(), NOW())
     RETURNING id::text AS id`,
    ...values,
  );
  return { id: inserted[0]?.id, incidentNo, location, coordinatesSaved: storePoint, contactSaved };
}

/** SOS incidents are recognised by how their description starts. */
export const SOS_PREFIX = 'Driver SOS';
/** Timeline lines for later presses start with this (sos-feed.ts reads them). */
export const SOS_REPEAT_PREFIX = 'SOS pressed again';
/** A press this long after the first is treated as a new emergency. */
const SAME_SOS_HOURS = 4;

/** Presses and acknowledgements for one vehicle (or driver) wait for each other. */
export async function lockSos(tx: Tx, tenantId: string, subject: string | null): Promise<void> {
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, `incident-sos:${tenantId}:${subject}`);
}

/**
 * The incident for an SOS. While an SOS incident for the same vehicle (or
 * driver, when there is no vehicle) is still being worked, another press
 * adds a line to its timeline, at most one every five minutes unless the
 * driver presses again after the office acknowledged the last one. A medical press
 * on an incident that was not medical makes it MEDICAL (`becameMedical`), so
 * the caller can request the ambulance the first press did not ask for.
 */
export async function createSosIncident(tx: Tx, a: {
  tenantId: string; vehicleId: string | null; driverId: string | null; medical: boolean;
  detail: string; point: IncidentCoordinates | null; occurredAt?: Date;
}): Promise<{
  id: string; incidentNo: string | null; created: boolean; becameMedical: boolean; incidentType: string; location: string | null;
}> {
  const subject = a.vehicleId ?? a.driverId;
  // Two presses at once must not both find "no open incident".
  await lockSos(tx, a.tenantId, subject);
  const [open] = await tx.$queryRawUnsafe<Array<{
    id: string; incident_no: string | null; incident_type: string; location: string | null;
  }>>(
    `SELECT id::text AS id, incident_no, incident_type, location
       FROM operations.incidents
      WHERE tenant_id::text = $1 AND ${a.vehicleId ? 'vehicle_id' : 'driver_id'}::text = $2
        AND status = ANY($3::text[]) AND description LIKE '${SOS_PREFIX}%'
        AND created_at > NOW() - INTERVAL '${SAME_SOS_HOURS} hours'
      ORDER BY created_at DESC LIMIT 1`,
    a.tenantId, subject, [...ACTIVE_STATUS_VALUES],
  );
  if (open && a.medical && open.incident_type !== MEDICAL_INCIDENT) {
    await tx.$executeRawUnsafe(
      `UPDATE operations.incidents SET incident_type = '${MEDICAL_INCIDENT}', updated_at = NOW()
        WHERE id::text = $1 AND tenant_id::text = $2`,
      open.id, a.tenantId,
    );
    await addIncidentNote(tx, {
      tenantId: a.tenantId, incidentId: open.id, author: 'System',
      content: `${SOS_REPEAT_PREFIX} as a medical emergency${a.point ? ` at ${pointText(a.point)}` : ''}. ${a.detail}`,
    });
    return {
      id: open.id, incidentNo: open.incident_no, created: false, becameMedical: true, incidentType: MEDICAL_INCIDENT,
      // Where the driver is now, for the ambulance.
      location: a.point ? pointText(a.point) : open.location,
    };
  }
  if (open) {
    const [recent] = await tx.$queryRawUnsafe<Array<{ n: bigint | number }>>(
      `SELECT COUNT(*) AS n FROM incident_notes
        WHERE incident_id::text = $1 AND content LIKE '${SOS_REPEAT_PREFIX}%' AND created_at > NOW() - INTERVAL '5 minutes'${
          // A tracking device repeats its alarm by itself, so for it the five minutes always hold.
          a.driverId ? `
          AND created_at > COALESCE((SELECT MAX(k.created_at) FROM incident_notes k
                                      WHERE k.incident_id::text = $1 AND k.note_type = '${SOS_ACK_NOTE}'), '-infinity'::timestamptz)` : ''}`,
      open.id,
    );
    if (Number(recent?.n ?? 0) === 0) {
      await addIncidentNote(tx, {
        tenantId: a.tenantId, incidentId: open.id, author: 'System',
        content: `${SOS_REPEAT_PREFIX}${a.point ? ` at ${pointText(a.point)}` : ''}. ${a.detail}`,
      });
    }
    return { id: open.id, incidentNo: open.incident_no, created: false, becameMedical: false, incidentType: open.incident_type, location: open.location };
  }

  const incidentType = a.medical ? MEDICAL_INCIDENT : 'OTHER';
  const inc = await insertIncident(tx, {
    tenantId: a.tenantId, incidentType, severity: 'CRITICAL', description: `${SOS_PREFIX}. ${a.detail}`,
    point: a.point, vehicleId: a.vehicleId, driverId: a.driverId, incidentDate: a.occurredAt, source: 'DRIVER',
  });
  return { id: inc.id, incidentNo: inc.incidentNo, created: true, becameMedical: false, incidentType, location: inc.location };
}

/**
 * The emergency call for a MEDICAL incident, waiting in Ambulance Management
 * as CALL_RECEIVED for a dispatcher to assign a unit. The caller checks that
 * the tenant has the ambulance-mgmt module. Returns the call number.
 */
export async function createAmbulanceCallForIncident(tx: Tx, a: {
  tenantId: string; incidentId: string; incidentNo: string | null; severity: string | null;
  description: string | null; location: string | null; point: IncidentCoordinates | null;
  callerMobile?: string | null;
}): Promise<string> {
  const callNo = dailyNumber('AMB');
  const no = a.incidentNo ?? a.incidentId;
  const priority = (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).find((p) => p === a.severity?.toUpperCase()) ?? 'HIGH';
  const columns = ['tenant_id', 'call_no', 'priority', 'caller_phone', 'chief_complaint', 'pickup_location', 'notes'];
  const values: unknown[] = [
    a.tenantId, callNo, priority, a.callerMobile ?? null, a.description?.slice(0, 500) || 'Medical incident',
    a.location || (a.point ? pointText(a.point) : `Location not given, see incident ${no}`),
    `Created from incident ${no}`,
  ];
  if (a.point && await hasAmbulancePickupCoordinateColumns(tx)) {
    columns.push('pickup_latitude', 'pickup_longitude', 'pickup_accuracy_m', 'pickup_location_source');
    values.push(a.point.latitude, a.point.longitude, a.point.accuracyM, a.point.source);
  }
  if (await hasAmbulanceIncidentColumn(tx)) {
    columns.push('incident_id');
    values.push(a.incidentId);
  }
  await tx.$executeRawUnsafe(
    `INSERT INTO ambulance_calls (${columns.join(', ')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')})`,
    ...values,
  );
  await addIncidentNote(tx, {
    tenantId: a.tenantId, incidentId: a.incidentId, author: 'System',
    content: `Ambulance call ${callNo} created. Assign a unit in Ambulance Management.`,
  });
  return callNo;
}
