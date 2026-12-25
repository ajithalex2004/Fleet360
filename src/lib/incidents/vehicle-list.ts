/**
 * The response-vehicle list as the operator sees it (IMS guide 1.1, Free /
 * All Vehicles): filtered, searched, nearest first, and exported. Pure.
 */
import { haversineMeters } from '@/lib/planning/zone';
import { toCsv } from '@/lib/incidents/csv';

/** A row of GET /api/incidents/response-vehicles. */
export interface ResponseVehicleView {
  id: string; plate_number: string | null; vehicle_code: string | null; vehicle_type: string | null;
  vehicle_type_id: string | null; status: string | null; driver_name: string | null; free: boolean;
  busy_incident_no: string | null; busy_status: string | null;
  position: { lat: number; lng: number } | null; last_seen_at: string | null; online: boolean;
}
export type ListedVehicle = ResponseVehicleView & { distanceKm: number | null };

export function listVehicles(vehicles: readonly ResponseVehicleView[], f: {
  tab: 'free' | 'all'; typeId?: string; q?: string; excludeIds?: readonly string[];
  /** The incident; vehicles are then listed nearest first (straight line). */
  point?: { latitude: number; longitude: number } | null;
}): ListedVehicle[] {
  const words = (f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const rows = vehicles
    .filter((v) => !f.excludeIds?.includes(v.id) && (f.tab === 'all' || v.free) && (!f.typeId || v.vehicle_type_id === f.typeId))
    .filter((v) => {
      const hay = [v.vehicle_code, v.plate_number, v.vehicle_type, v.driver_name, v.busy_incident_no].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((v) => ({
      ...v,
      distanceKm: f.point && v.position
        ? haversineMeters(f.point.latitude, f.point.longitude, v.position.lat, v.position.lng) / 1000 : null,
    }));
  if (!f.point) return rows;
  return rows.sort((a, b) => Number(b.free) - Number(a.free) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || 0);
}

export function formatKm(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export function vehicleListCsv(rows: readonly ListedVehicle[], time: (iso: string) => string): string {
  return toCsv([
    ['Vehicle', 'Plate', 'Type', 'Driver', 'State', 'Incident', 'Latitude', 'Longitude', 'Last location time', 'Distance km (straight line)'],
    ...rows.map((v) => [
      v.vehicle_code, v.plate_number, v.vehicle_type, v.driver_name,
      v.free ? 'Free' : v.busy_incident_no ? 'Busy' : v.status ?? 'Unavailable', v.busy_incident_no,
      v.position?.lat, v.position?.lng, v.last_seen_at ? time(v.last_seen_at) : '',
      v.distanceKm != null ? v.distanceKm.toFixed(1) : '',
    ]),
  ]);
}
