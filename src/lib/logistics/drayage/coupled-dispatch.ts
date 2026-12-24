/**
 * Port & Drayage — Smart Analysis dispatch of a coupled L1 (Remain Coupled) with its next job.
 * The container is physically on the L1's truck, so the pair always runs on that truck, driver and chassis.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import type { DrayageDbClient } from './types';
import { canReturnCoupledJobToPort, isDrayageJobCoupled, resolveCoupledTruck } from './status-rules';
import { ensureDrayageSchema } from './shared';
import { canPlanNextJob, executeStreetTurnTriangulation, findPlannedNextL1Candidates, setPlannedNextL1 } from './smart-optimizers';
import { returnCoupledJobToPort } from './execution-telemetry';
import { bookDrayageJobToken } from './pcs-edi';

/**
 * What dispatching a coupled L1 from Smart Analysis does:
 * - RETURN_TO_PORT: unloaded / loaded, so the L1 closes, its L2 starts on the same truck and the next L1 is chained;
 * - PLAN_NEXT: still at the customer, so the next L1 is reserved for this truck until Return to Port;
 * - STREET_TURN: the empty import box goes straight to an export booking on the same truck (no L2);
 * - BLOCKED: coupled, but this pairing can't run now (e.g. a street-turn while the box is still full).
 */
export type CoupledDispatchMode = 'RETURN_TO_PORT' | 'PLAN_NEXT' | 'STREET_TURN' | 'BLOCKED';

/** Null when the job isn't a coupled L1 (normal dispatch applies). */
export function resolveCoupledDispatchMode(
  job: {
    jobPhase?: string | null;
    status?: string | null;
    shipmentType?: string | null;
    remainCoupled?: boolean | null;
    trailerDetached?: boolean | null;
    l2Activated?: boolean | null;
    assignedVehicleId?: string | null;
  },
  isInlandStreetTurn: boolean,
): CoupledDispatchMode | null {
  if (String(job.jobPhase || '').toUpperCase() === 'L2' || !isDrayageJobCoupled(job)) return null;
  const canLeave = canReturnCoupledJobToPort(job);
  if (isInlandStreetTurn) {
    // Only an unloaded import box is empty; a loaded export container has to go to the port
    return canLeave && String(job.shipmentType || 'IMPORT').toUpperCase() !== 'EXPORT' ? 'STREET_TURN' : 'BLOCKED';
  }
  if (canLeave) return 'RETURN_TO_PORT';
  return canPlanNextJob(job) ? 'PLAN_NEXT' : 'BLOCKED';
}

/**
 * Dispatch a Smart Analysis pair. Pairs that don't start from a coupled L1 go through
 * executeStreetTurnTriangulation unchanged; a coupled L1 follows its CoupledDispatchMode.
 */
export async function dispatchSmartAnalysisPair(
  db: DrayageDbClient,
  args: Parameters<typeof executeStreetTurnTriangulation>[1] & { acceptRisk?: boolean },
) {
  await ensureDrayageSchema(db);
  const { acceptRisk, ...pair } = args;
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l2JobId,
    args.tenantId,
  );
  const l1 = rows[0];
  const mode = l1
    ? resolveCoupledDispatchMode(
        {
          jobPhase: l1.job_phase ? String(l1.job_phase) : null,
          status: l1.status ? String(l1.status) : null,
          shipmentType: l1.shipment_type ? String(l1.shipment_type) : null,
          remainCoupled: Boolean(l1.remain_coupled),
          trailerDetached: Boolean(l1.trailer_detached),
          l2Activated: Boolean(l1.l2_activated),
          assignedVehicleId: l1.assigned_vehicle_id ? String(l1.assigned_vehicle_id) : null,
        },
        args.matchMode === 'INLAND_STREET_TURN',
      )
    : null;
  if (!l1 || !mode || mode === 'STREET_TURN') return executeStreetTurnTriangulation(db, pair);

  const l1Code = String(l1.job_code || '');
  if (mode === 'BLOCKED') {
    throw new Error(
      `${l1Code} is still coupled to its truck and can't take this pairing yet: unloading must be complete first (and only an empty import container can be street-turned).`,
    );
  }
  const truck = resolveCoupledTruck(l1, args);

  if (mode === 'PLAN_NEXT') {
    const plan = await setPlannedNextL1(db, {
      tenantId: args.tenantId,
      l1JobId: args.l2JobId,
      nextL1JobId: args.exportJobId,
      acceptRisk,
      actor: args.actor,
    });
    return {
      ok: true as const,
      coupledMode: mode,
      l1JobCode: l1Code,
      exportJobCode: plan.nextL1JobCode,
      vehiclePlate: truck.vehiclePlate,
      terminalName: plan.terminalName,
    };
  }

  // RETURN_TO_PORT. Check everything before the first write.
  const { candidates, terminalName } = await findPlannedNextL1Candidates(db, {
    tenantId: args.tenantId,
    l1JobId: args.l2JobId,
  });
  const next = candidates.find((c) => c.jobId === args.exportJobId);
  if (!next) {
    throw new Error(
      `That L1 can't follow ${l1Code}: it must be a pending, unassigned L1 collected at ${terminalName}, not linked or reserved for another job. Refresh and pick again.`,
    );
  }
  if (next.blockers.length > 0) throw new Error(`${next.jobCode} can't follow ${l1Code}: ${next.blockers.join('; ')}`);
  if (next.warnings.length > 0 && !acceptRisk) {
    throw new Error(`${next.jobCode} has timing risks (${next.warnings.join('; ')}). Accept the risk or pick another L1.`);
  }
  const l2Token = args.tokenNumber?.trim();
  const nextToken = args.exportTokenNumber?.trim();
  if (!l2Token) throw new Error('Enter the port token for the L2 (drop at the return terminal).');
  if (!nextToken) throw new Error('Enter the port token for the next L1 (pickup at the terminal).');

  const returned = await returnCoupledJobToPort(db, {
    tenantId: args.tenantId,
    l1JobId: args.l2JobId,
    actor: args.actor,
    nextJobChosenByDispatch: next.jobCode,
    pcsSlotStart: args.pcsSlotStart,
    pcsSlotEnd: args.pcsSlotEnd,
  });
  const chain = await executeStreetTurnTriangulation(db, {
    ...pair,
    ...truck,
    l2JobId: returned.l2JobId,
    skipL2Assign: true,
    tokenNumber: l2Token,
    exportTokenNumber: nextToken,
  });
  // Opens the L2's Awaiting Token gate: the container is already on the truck, so it moves to Container Picked
  const booked = await bookDrayageJobToken(db, {
    tenantId: args.tenantId,
    jobId: returned.l2JobId,
    tokenNumber: l2Token,
    actor: args.actor,
  });
  return { ...chain, coupledMode: mode, l1JobCode: l1Code, vehiclePlate: truck.vehiclePlate, tokenGate: booked.tokenGate };
}
