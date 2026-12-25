/** Loads what buildPmSchedule needs, for all of a tenant's active plans or one. */
import type { TxClient } from '@/lib/rls';
import { buildPmSchedule, planJob, type ScheduleEntry } from './schedule';

export async function loadPmSchedule(tx: TxClient, tenantId: string, planId?: string): Promise<{ plans: number; entries: ScheduleEntry[] }> {
  const plans = await tx.maintenancePlan.findMany({
    where: { tenantId, deletedAt: null, isActive: true, ...(planId ? { id: planId } : {}) },
    include: { triggers: true },
    orderBy: { name: 'asc' },
  });
  if (plans.length === 0) return { plans: 0, entries: [] };

  const items = await tx.pMScheduleItem.findMany({
    where: { tenantId, planId: { in: plans.map((p) => p.id) } },
    select: {
      planId: true, vehicleId: true, lastServiceDate: true, lastOdometerKm: true, nextDueDateCalc: true,
      nextDueOdometerKm: true, status: true, generatedRequestId: true,
    },
  });
  const generated = items.map((i) => i.generatedRequestId).filter((id): id is string => !!id);

  const [vehicles, requests] = await Promise.all([
    tx.vehicle.findMany({
      where: { tenantId, deletedAt: null, isActive: true },
      select: { id: true, licensePlate: true, make: true, model: true, type: true, currentMileage: true, odometerReading: true },
    }),
    // A service under a plan carries the plan's name as a job. Requests the
    // plan generated before they did are found through its schedule rows.
    tx.maintenanceRequest.findMany({
      where: {
        tenantId, deletedAt: null,
        OR: [{ maintenanceJobs: { hasSome: plans.map((p) => planJob(p.name)) } }, { id: { in: generated } }],
      },
      select: { id: true, vehicleId: true, maintenanceJobs: true, completionDate: true, requestDate: true, createdAt: true, odometer: true, status: true },
    }),
  ]);

  const entries = buildPmSchedule({
    plans,
    vehicles: vehicles.map((v) => ({
      ...v,
      odometerKm: v.odometerReading != null ? Number(v.odometerReading) : v.currentMileage != null ? Number(v.currentMileage) : null,
    })),
    requests: requests.map((r) => ({ ...r, odometer: r.odometer == null ? null : Number(r.odometer) })),
    items,
  });
  return { plans: plans.length, entries };
}
