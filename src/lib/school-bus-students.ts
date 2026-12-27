/**
 * Shared by the student register and attendance endpoints.
 *
 * school_bus_students.route_id is uuid and belongs to school_bus_routes, as in
 * capacity-check, trips and driver/today. bus_routes is the staff transport
 * table, with TEXT ids: joining it failed with "text = uuid" (42883), so both
 * screens were always empty. Text parameters are cast ($1::uuid, $1::date)
 * because Postgres does not compare or store text as uuid or date.
 */

/** Alias `s` = school_bus_students. The student's tenant also owns the route. */
export const STUDENT_ROUTE_JOIN =
  `LEFT JOIN school_bus_routes r ON r.id = s.route_id AND r.tenant_id = s.tenant_id`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checked before a value is cast: a bad uuid fails the whole transaction. */
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

/** Forms send '' for a field left empty; store NULL. */
export function blankToNull(v: unknown): unknown {
  return v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v;
}

/** A DATE column as YYYY-MM-DD, which a date input accepts. Prisma returns a Date at 00:00 UTC. */
export function dateOnly(v: unknown): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

type QueryTx = { $queryRawUnsafe: <T = unknown>(sql: string, ...args: unknown[]) => Promise<T> };

export async function routeExists(tx: QueryTx, tenantId: string, routeId: unknown): Promise<boolean> {
  if (!isUuid(routeId)) return false;
  const rows = await tx.$queryRawUnsafe<unknown[]>(
    `SELECT id FROM school_bus_routes WHERE id = $1::uuid AND tenant_id = $2 AND status <> 'DELETED'`,
    routeId, tenantId,
  );
  return rows.length > 0;
}
