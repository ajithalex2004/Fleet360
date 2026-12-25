/**
 * Modify Incident (IMS guide 1.2.1): changes the fields a request names, on
 * an incident no vehicle has been sent to yet, and records what changed on
 * its timeline. Runs inside the caller's tenant-scoped transaction.
 */
import { hasIncidentCoordinateColumns, parseIncidentCoordinates, type IncidentCoordinates } from '@/lib/incidents/coordinates';
import { incidentSourceColumnsExist, parseSourceAndCaller, sourceLabel } from '@/lib/incidents/source';
import { contactNote, incidentContactColumnsExist, parseContact, vehicleTypeName } from '@/lib/incidents/contact';
import { incidentZoneColumnsExist, resolveIncidentZone } from '@/lib/incidents/zone';
import { parseIncidentDate } from '@/lib/incidents/incident-date';
import { addIncidentNote } from '@/lib/incidents/dispatch-db';
import { normalizeIncidentStatus } from '@/lib/incidents/dispatch-lifecycle';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export interface UpdatedIncident {
  incidentNo: string | null; incidentType: string; previousType: string; severity: string | null;
  description: string | null; location: string | null; point: IncidentCoordinates | null; callerMobile: string | null;
}
export type UpdateResult =
  | { ok: true; incident: UpdatedIncident }
  | { ok: false; status: number; error: string };

const bad = (error: string, status = 400): UpdateResult => ({ ok: false, status, error });
const same = (a: unknown, b: unknown) =>
  (a instanceof Date || b instanceof Date)
    ? !!a && !!b && new Date(a as Date).getTime() === new Date(b as Date).getTime()
    : (a ?? null) === (b ?? null);

export async function updateIncidentDetails(tx: Tx, a: {
  tenantId: string; incidentId: string; by: string; body: Record<string, unknown>;
}): Promise<UpdateResult> {
  const { body, tenantId, incidentId } = a;
  // Locked, so a vehicle dispatched at the same moment is seen or waits.
  const [cur] = await tx.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 FOR UPDATE`, incidentId, tenantId,
  );
  if (!cur) return bad('Incident not found', 404);
  if (normalizeIncidentStatus(cur.status as string | null) !== 'NEW') return bad('Only a NEW incident can be modified', 409);

  const given = (...keys: string[]) => keys.some((k) => body[k] !== undefined);
  const next: Record<string, unknown> = {};
  const changes: string[] = [];
  const set = (column: string, value: unknown, change?: string) => {
    if (same(cur[column], value)) return;
    next[column] = value;
    if (change) changes.push(change);
  };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const shown = (v: unknown) => (v ? String(v) : 'none');

  if (given('incidentType')) {
    const type = str(body.incidentType);
    if (!type) return bad('incidentType is required');
    set('incident_type', type, `type ${shown(cur.incident_type)} → ${type}`);
  }
  if (given('severity')) {
    const severity = str(body.severity)?.toUpperCase();
    if (!severity || !SEVERITIES.includes(severity)) return bad(`severity must be one of ${SEVERITIES.join(', ')}`);
    set('severity', severity, `severity ${shown(cur.severity)} → ${severity}`);
  }
  if (given('description')) set('description', str(body.description), 'description');
  if (given('incidentDate')) {
    const when = parseIncidentDate(body.incidentDate);
    if (!when.ok) return bad(when.error);
    if (when.value) set('incident_date', when.value, 'incident date and time');
  }

  // Location: the text, the point and the zone they fall in.
  const coordinateColumns = await hasIncidentCoordinateColumns(tx);
  let point: IncidentCoordinates | null = cur.latitude != null && cur.longitude != null ? {
    latitude: Number(cur.latitude), longitude: Number(cur.longitude),
    accuracyM: cur.location_accuracy_m != null ? Number(cur.location_accuracy_m) : null,
    source: (cur.location_source as IncidentCoordinates['source'] | null) ?? 'MAP',
  } : null;
  const pointGiven = given('latitude', 'longitude');
  if (pointGiven) {
    const coords = parseIncidentCoordinates(body);
    if (!coords.ok) return bad(coords.error);
    const p = coords.value;
    if (coordinateColumns) {
      const moved = p?.latitude !== point?.latitude || p?.longitude !== point?.longitude;
      set('latitude', p?.latitude ?? null);
      set('longitude', p?.longitude ?? null);
      set('location_accuracy_m', p?.accuracyM ?? null);
      set('location_source', p?.source ?? null);
      if (moved) changes.push(p ? `map point ${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}` : 'map point removed');
    }
    point = p;
  }
  if (given('location') || pointGiven) {
    const text = given('location') ? str(body.location) : cur.location as string | null;
    const location = text ?? (point ? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}` : null);
    set('location', location, `location ${shown(location)}`);
  }
  if ((pointGiven || given('zone')) && await incidentZoneColumnsExist(tx)) {
    const zone = await resolveIncidentZone(tx, tenantId, body.zone, coordinateColumns ? point : null);
    if (!zone) return bad('The chosen zone was not found among the active Operational Zones');
    set('in_zone', zone.inZone);
    set('zone_place_id', zone.placeId);
    if ('in_zone' in next || 'zone_place_id' in next) changes.push('zone');
  }

  if (given('incidentSource', 'callerMobile') && await incidentSourceColumnsExist(tx)) {
    const reporter = parseSourceAndCaller(body);
    if (!reporter.ok) return bad(reporter.error);
    if (given('incidentSource')) set('incident_source', reporter.source, `source ${reporter.source ? sourceLabel(reporter.source) : 'none'}`);
    if (given('callerMobile')) set('caller_mobile', reporter.callerMobile, 'caller mobile');
  }

  let kept: string | null = null;
  if (given('contactName', 'contactNumber', 'remarks', 'vehicleTypeId')) {
    const contact = parseContact(body);
    if (!contact.ok) return bad(contact.error);
    const c = contact.value;
    const typeName = c.vehicleTypeId ? await vehicleTypeName(tx, c.vehicleTypeId) : null;
    // A type removed since the incident was reported may stay on it.
    if (c.vehicleTypeId && !typeName && c.vehicleTypeId !== cur.requested_vehicle_type_id) return bad('Vehicle type not found');
    if (await incidentContactColumnsExist(tx)) {
      if (given('contactName')) set('contact_name', c.contactName, 'contact name');
      if (given('contactNumber')) set('contact_number', c.contactNumber, 'contact number');
      if (given('remarks')) set('remarks', c.remarks, 'remarks');
      if (given('vehicleTypeId')) set('requested_vehicle_type_id', c.vehicleTypeId, `vehicle type needed ${typeName ?? 'any'}`);
    } else {
      kept = contactNote(c, typeName);
    }
  }

  const columns = Object.keys(next);
  if (columns.length > 0) {
    await tx.$executeRawUnsafe(
      `UPDATE operations.incidents SET ${columns.map((c, i) => `${c} = $${i + 3}`).join(', ')}, updated_at = NOW()
        WHERE id::text = $1 AND tenant_id::text = $2`,
      incidentId, tenantId, ...columns.map((c) => next[c]),
    );
  }
  const note = [changes.length ? `Incident modified: ${changes.join('; ')}` : null, kept].filter(Boolean).join('. ');
  if (note) await addIncidentNote(tx, { tenantId, incidentId, author: a.by, content: note });

  const now = { ...cur, ...next } as Record<string, string | null>;
  return {
    ok: true,
    incident: {
      incidentNo: now.incident_no, incidentType: now.incident_type ?? '', previousType: String(cur.incident_type ?? ''),
      severity: now.severity, description: now.description, location: now.location, point, callerMobile: now.caller_mobile ?? null,
    },
  };
}
