/**
 * SQL fragments and row formatting shared by the school-bus route endpoints.
 *
 * The endpoints used registration_number, licence_number, phone, mobile,
 * seat_capacity and employee_id, none of which `vehicles` / `drivers` have.
 * Postgres rejected every query (42703): the route list and detail answered
 * 500 and the vehicle / driver pickers were always empty. The real columns are
 * in the Vehicle and Driver models in prisma/schema.prisma.
 *
 * vehicles.id and drivers.id are TEXT: compare them as text. A `$1::uuid`
 * parameter fails with "operator does not exist: text = uuid" (42883).
 */

/** What staff call the vehicle: its plate, else its fleet code. Alias `v`. */
export const VEHICLE_LABEL_SQL =
  `COALESCE(NULLIF(v.license_plate, ''), NULLIF(v.plate_number, ''), NULLIF(v.registration_no, ''), NULLIF(v.vehicle_code, ''))`;

/** Seats on the vehicle, 0 when not recorded. Alias `v`. */
export const VEHICLE_SEATS_SQL = `COALESCE(v.seating_capacity, 0)`;

/** Driver's full name; `name` when first / last are not filled in. Alias `d`. */
export const DRIVER_NAME_SQL =
  `COALESCE(NULLIF(TRIM(CONCAT_WS(' ', d.first_name, d.last_name)), ''), d.name)`;

const TIME_COLUMNS = new Set(['departure_time', 'arrival_time']);

/**
 * A school_bus_routes row as JSON. Prisma returns a TIME column as a Date on
 * 1970-01-01 UTC; the screens show it as is and put it in a time input, so it
 * goes out as HH:MM.
 */
export function serializeRouteRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Date) {
      out[k] = TIME_COLUMNS.has(k) ? v.toISOString().slice(11, 16) : v.toISOString();
    } else {
      out[k] = typeof v === 'bigint' ? Number(v) : v;
    }
  }
  return out;
}
