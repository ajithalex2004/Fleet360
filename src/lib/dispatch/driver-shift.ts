/**
 * Puts a driver on the dispatch list when they start a shift in the Driver App, and takes them off when they
 * sign out or end it. Nobody checks in by hand: driver_availability, which dispatch picks from, follows `shifts`.
 *
 * Both calls run in their own transaction after the shift itself is saved, so a dispatch problem never stops a
 * driver from starting work or signing out.
 */
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { ensureDispatchSchema } from './schema';

/** Drivers often close the app without signing out; after this long they are no longer offered jobs. */
export const MAX_SHIFT_HOURS = 16;

/** Which dispatch work a vehicle is for, so a container truck is not offered a passenger trip. */
export function serviceTypesForVehicle(usage?: string | null, type?: string | null): string[] {
  switch ((usage ?? '').trim().toUpperCase()) {
    case 'LOGISTICS': return ['FREIGHT', 'DELIVERY'];
    case 'AMBULANCE': return ['AMBULANCE'];
    case 'SCHOOL_BUS': return ['SCHOOL_BUS'];
    case 'RESPONSE': return []; // incident response has its own dispatch
  }
  const t = (type ?? '').toUpperCase();
  if (t.includes('AMBULANCE')) return ['AMBULANCE'];
  if (/TRUCK|TRAILER|TRACTOR|PRIME.?MOVER/.test(t)) return ['FREIGHT', 'DELIVERY'];
  return ['PASSENGER'];
}

interface ShiftDriver { tenantId: string; userId: string }

/** The driver's profile id: the signed-in user's id, or the profile linked to that user. */
const DRIVER_ID_SQL = `SELECT id::text AS id FROM drivers
  WHERE tenant_id::text = $1 AND deleted_at IS NULL AND (id::text = $2 OR user_id = $2)
  ORDER BY (id::text = $2) DESC LIMIT 1`;

export async function checkInDriverForShift({ tenantId, userId, vehicleId }: ShiftDriver & { vehicleId?: string | null }): Promise<void> {
  try {
    await ensureDispatchSchema();
    await withTenantRls(prisma, tenantId, async (tx) => {
      const [driver] = await tx.$queryRawUnsafe<Array<{ id: string }>>(DRIVER_ID_SQL, tenantId, userId);
      if (!driver) return;
      const [vehicle] = await tx.$queryRawUnsafe<Array<{ id: string; usage: string | null; type: string | null }>>(
        `SELECT id::text AS id, vehicle_usage AS usage, type FROM vehicles
          WHERE tenant_id::text = $1 AND deleted_at IS NULL
            AND CASE WHEN $2::text IS NOT NULL THEN id::text = $2 ELSE assigned_driver_id::text = $3 END
          ORDER BY updated_at DESC LIMIT 1`,
        tenantId, vehicleId ?? null, driver.id,
      );
      // Without a vehicle there is nothing to dispatch
      if (!vehicle) return;

      // A driver signing in again halfway through a dispatch job stays BUSY on it
      await tx.$executeRawUnsafe(
        `INSERT INTO driver_availability AS da
           (driver_id, tenant_id, vehicle_id, status, service_types, shift_start, shift_starts_at, shift_end, shift_ends_at, last_ping, updated_at)
         VALUES ($1, $2, $3, 'AVAILABLE', $4::jsonb, NOW(), NOW(),
                 NOW() + $5::int * INTERVAL '1 hour', NOW() + $5::int * INTERVAL '1 hour', NOW(), NOW())
         ON CONFLICT (driver_id) DO UPDATE SET
           tenant_id = EXCLUDED.tenant_id,
           vehicle_id = EXCLUDED.vehicle_id,
           service_types = EXCLUDED.service_types,
           status = CASE WHEN EXISTS (
             SELECT 1 FROM dispatch_jobs j
              WHERE j.id::text = da.current_job_id::text AND j.status NOT IN ('COMPLETED', 'CANCELLED', 'FAILED', 'ESCALATED')
           ) THEN 'BUSY' ELSE 'AVAILABLE' END,
           shift_start = NOW(), shift_starts_at = NOW(),
           shift_end = EXCLUDED.shift_end, shift_ends_at = EXCLUDED.shift_ends_at,
           last_ping = NOW(), updated_at = NOW()`,
        driver.id, tenantId, vehicle.id, JSON.stringify(serviceTypesForVehicle(vehicle.usage, vehicle.type)), MAX_SHIFT_HOURS,
      );

      // Dispatch only picks AVAILABLE vehicles. IN_USE, DISPATCHED, in repair, rented and the like are left alone.
      await tx.$executeRawUnsafe(
        `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
          WHERE id::text = $1 AND tenant_id::text = $2 AND (status IS NULL OR status IN ('ACTIVE', 'STANDBY', 'IDLE'))`,
        vehicle.id, tenantId,
      );
    });
  } catch (err) {
    console.error('[dispatch] driver not checked in for their shift:', err);
  }
}

/** Closes the driver's open shift and takes them off the dispatch list. Does nothing for someone who is not a driver. */
export async function endDriverShift({ tenantId, userId }: ShiftDriver): Promise<void> {
  try {
    await ensureDispatchSchema();
    await withTenantRls(prisma, tenantId, async (tx) => {
      const [driver] = await tx.$queryRawUnsafe<Array<{ id: string }>>(DRIVER_ID_SQL, tenantId, userId);
      if (!driver) return;
      await tx.$executeRawUnsafe(
        `UPDATE shifts SET status = 'CLOSED', ended_at = NOW(), updated_at = NOW()
          WHERE tenant_id::text = $1 AND driver_id::text IN ($2, $3) AND status = 'ACTIVE'`,
        tenantId, userId, driver.id,
      );
      await tx.$executeRawUnsafe(
        `UPDATE driver_availability
            SET status = 'OFF_DUTY', shift_end = NOW(), shift_ends_at = NOW(), updated_at = NOW(),
                hours_worked_today = LEAST(24, COALESCE(EXTRACT(EPOCH FROM (NOW() - shift_starts_at)) / 3600.0, 0))
          WHERE driver_id = $1 AND tenant_id = $2 AND status <> 'OFF_DUTY'`,
        driver.id, tenantId,
      );
    });
  } catch (err) {
    console.error('[dispatch] driver shift not ended:', err);
  }
}
