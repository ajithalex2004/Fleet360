/**
 * What the Emergency Calls page offers when an ambulance is assigned. Pure.
 * /api/vehicles and /api/drivers return Prisma's camelCase field names.
 */
export interface AmbulanceOption { id: string; label: string; status: string; assignedDriverId: string | null }
export interface DriverOption { id: string; name: string }

type Row = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function toAmbulanceOption(v: Row): AmbulanceOption {
  const plate = text(v.plateNumber) || text(v.licensePlate);
  const code = text(v.vehicleCode);
  return {
    id: String(v.id),
    label: [code, plate, text(v.model)].filter(Boolean).join(' · ') || 'Unnamed ambulance',
    status: text(v.status).toUpperCase(),
    assignedDriverId: text(v.assignedDriverId) || null,
  };
}

export function toDriverOption(d: Row): DriverOption {
  const full = [text(d.firstName), text(d.lastName)].filter(Boolean).join(' ');
  return { id: String(d.id), name: full || text(d.name) || 'Unnamed driver' };
}

/** Available ambulances that no open call already holds. */
export function freeAmbulances(
  vehicles: AmbulanceOption[], calls: Array<{ status: string; vehicleId: string | null }>,
): AmbulanceOption[] {
  const held = new Set(calls.filter((c) => c.status !== 'CLEARED' && c.vehicleId).map((c) => c.vehicleId));
  return vehicles.filter((v) => v.status === 'AVAILABLE' && !held.has(v.id));
}

/** A call can be given an ambulance until it is cleared, if it has none. */
export function canAssignAmbulance(call: { status: string; vehicleId: string | null }): boolean {
  return call.status !== 'CLEARED' && !call.vehicleId;
}
