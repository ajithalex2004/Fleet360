/**
 * The school bus dispatch board's cards. The board read vehicle_id, driver_id,
 * name and scheduled_departure, which GET /api/school-bus/routes does not
 * send: every card had no name, bus or driver, and Auto-Assign never showed.
 */
export interface SBRoute {
  id: string;
  name: string;
  status: string;
  vehicle_id?: string;
  driver_id?: string;
  school_name?: string;
  student_count?: number;
  total_stops?: number;
  scheduled_departure?: string;
  actual_departure?: string;
  actual_arrival?: string;
  vehicle?: { plate_number?: string; make?: string; model?: string; capacity?: number };
  driver?: { name?: string; phone?: string; license_number?: string };
  meta?: Record<string, unknown>;
}

/** A row of GET /api/school-bus/routes. */
export interface ApiRoute {
  id: string;
  route_name: string;
  status: string;
  assigned_vehicle_id?: string | null;
  assigned_driver_id?: string | null;
  student_count?: number;
  stop_sequence?: unknown[];
  departure_time?: string | null; // HH:MM
  vehicle_reg?: string | null;
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  vehicle_capacity?: number;
  driver_name?: string | null;
  driver_phone?: string | null;
}

/**
 * The board's card for an API row. A route is created as ACTIVE, which here
 * means "waiting for a vehicle and driver". Departure is today at that time.
 */
export function toBoardRoute(r: ApiRoute, now = new Date()): SBRoute {
  let departure: string | undefined;
  if (r.departure_time) {
    const [h, m] = r.departure_time.split(':').map(Number);
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    departure = d.toISOString();
  }
  return {
    id: r.id,
    name: r.route_name,
    status: r.status === 'ACTIVE'
      ? (r.assigned_vehicle_id && r.assigned_driver_id ? 'ASSIGNED' : 'SCHEDULED')
      : r.status,
    vehicle_id: r.assigned_vehicle_id ?? undefined,
    driver_id: r.assigned_driver_id ?? undefined,
    student_count: r.student_count,
    total_stops: r.stop_sequence?.length ?? 0,
    scheduled_departure: departure,
    vehicle: r.assigned_vehicle_id
      ? {
          plate_number: r.vehicle_reg ?? undefined, make: r.vehicle_make ?? undefined,
          model: r.vehicle_model ?? undefined, capacity: r.vehicle_capacity || undefined,
        }
      : undefined,
    driver: r.assigned_driver_id
      ? { name: r.driver_name ?? undefined, phone: r.driver_phone ?? undefined }
      : undefined,
  };
}
