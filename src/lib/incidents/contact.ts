/**
 * The contact at the scene, remarks and the type of vehicle an incident needs
 * (IMS guide 1.1), stored in operations.incidents (migration
 * 20261230090000_incident_contact_details). Until that has run, the values
 * go on the incident's timeline instead (contactNote).
 */
import { hasColumns } from '@/lib/incidents/coordinates';
import { parsePhone } from '@/lib/incidents/source';

export const INCIDENT_CONTACT_COLUMNS = {
  schema: 'operations', table: 'incidents',
  columns: ['contact_name', 'contact_number', 'remarks', 'requested_vehicle_type_id'],
} as const;

type Tx = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };
export function incidentContactColumnsExist(tx: Tx): Promise<boolean> {
  return hasColumns(tx, INCIDENT_CONTACT_COLUMNS);
}

export interface IncidentContact {
  contactName: string | null; contactNumber: string | null; remarks: string | null; vehicleTypeId: string | null;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Reads { contactName, contactNumber, remarks, vehicleTypeId }, all optional. */
export function parseContact(body: Record<string, unknown>): { ok: true; value: IncidentContact } | { ok: false; error: string } {
  const contactName = text(body.contactName);
  if (contactName && contactName.length > 120) return { ok: false, error: 'contactName can be at most 120 characters' };
  const remarks = text(body.remarks);
  if (remarks && remarks.length > 2000) return { ok: false, error: 'remarks can be at most 2000 characters' };
  const number = parsePhone(body.contactNumber, 'contactNumber');
  if (!number.ok) return number;
  return { ok: true, value: { contactName, contactNumber: number.value, remarks, vehicleTypeId: text(body.vehicleTypeId) } };
}

export async function vehicleTypeName(tx: Tx, id: string): Promise<string | null> {
  const rows = await tx.$queryRawUnsafe<Array<{ name: string | null }>>(
    `SELECT name FROM vehicle_types WHERE id::text = $1 LIMIT 1`, id,
  );
  return rows.length ? rows[0].name ?? 'Unnamed type' : null;
}

/** Those values as one timeline line, for before the columns exist; null when there are none. */
export function contactNote(c: IncidentContact, typeName?: string | null): string | null {
  const parts = [
    c.contactName || c.contactNumber ? `Contact: ${[c.contactName, c.contactNumber].filter(Boolean).join(', ')}` : null,
    c.vehicleTypeId ? `Vehicle type needed: ${typeName ?? c.vehicleTypeId}` : null,
    c.remarks ? `Remarks: ${c.remarks}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join('. ') : null;
}
