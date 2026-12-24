/**
 * Keeps a vehicle's fleet status in step with its repair.
 *
 * Nothing in the maintenance workflow marked a vehicle as in maintenance, so
 * one being repaired still showed as AVAILABLE and could be dispatched. And
 * the only release was on the garage's invoice, days after the vehicle was
 * back. Now a request entering the workshop (Under Maintenance to Inspection
 * Failed, see isInWorkshop) puts its vehicle in MAINTENANCE, and leaving it
 * releases the vehicle.
 */
import type { TxClient } from '@/lib/rls';
import { findGroundingBlocks, isInWorkshop } from '@/lib/fleet/grounding-blocks';
import { computeSafePostRentalVehicleStatus } from '@/lib/rental/locks';

export interface RepairState { vehicleId: string | null; status: string | null }

/**
 * Statuses a repair replaces. RENTED and RESERVED belong to a rental or
 * lease, which sets the vehicle's next status from its open repairs when it
 * ends; GROUNDED is stricter than MAINTENANCE; SOLD, INACTIVE and the like
 * are not the workshop's to change.
 */
const REPLACED_BY_REPAIR = ['AVAILABLE', 'ACTIVE', 'STANDBY', 'IDLE', 'IN_USE', 'DISPATCHED'];
const IN_MAINTENANCE = ['MAINTENANCE', 'IN_MAINTENANCE', 'UNDER_REPAIR'];

async function hold(tx: TxClient, tenantId: string, vehicleId: string): Promise<void> {
  await tx.vehicle.updateMany({
    where: { id: vehicleId, tenantId, deletedAt: null, OR: [{ status: null }, { status: { in: REPLACED_BY_REPAIR } }] },
    data: { status: 'MAINTENANCE' },
  });
}

async function release(tx: TxClient, tenantId: string, vehicleId: string): Promise<void> {
  // The row lock makes two repairs of one vehicle finishing together take
  // turns: the second sees the first as finished and releases the vehicle.
  await tx.$queryRawUnsafe(`SELECT id FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 FOR UPDATE`, vehicleId, tenantId);
  const blocks = (await findGroundingBlocks(tx, tenantId, [vehicleId])).get(vehicleId) ?? [];
  if (blocks.some((b) => b.source === 'MAINTENANCE' && isInWorkshop(b.status))) return; // another repair is still open
  // GROUNDED when a critical ticket, breakdown or expired document still
  // holds the vehicle: resolving those releases GROUNDED, not MAINTENANCE.
  const next = blocks.length > 0
    ? { status: 'GROUNDED', isActive: false }
    : { status: (await computeSafePostRentalVehicleStatus(tx, { tenantId, vehicleId })).status, isActive: true };
  await tx.vehicle.updateMany({ where: { id: vehicleId, tenantId, status: { in: IN_MAINTENANCE } }, data: next });
}

/**
 * Call after saving a change to a maintenance request, in its transaction.
 * `before` is null for a new request, `after` is null for a deleted one.
 */
export async function syncVehicleWithRepair(
  tx: TxClient, tenantId: string, before: RepairState | null, after: RepairState | null,
): Promise<void> {
  const was = before && isInWorkshop(before.status) ? before.vehicleId : null;
  const now = after && isInWorkshop(after.status) ? after.vehicleId : null;
  if (was && was !== now) await release(tx, tenantId, was);
  if (now && (was !== now || before?.status !== after?.status)) await hold(tx, tenantId, now);
}
