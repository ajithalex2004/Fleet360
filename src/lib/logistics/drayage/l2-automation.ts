/**
 * Port & Drayage — 4-factor ramp scoring, auto-L2 activation, return terminal and ETC timers.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient, DrayageAutomationConfig } from './types';
import {
  DRAYAGE_L1_STAGE,
  DRAYAGE_L2_TOKEN_PREBOOKED,
  DRAYAGE_TOKEN_MISSING,
  DRAYAGE_AWAITING_TOKEN,
} from './types';
import {
  getDrayageOperationalStageIndex,
  parseReturnTerminalTag,
  canChangeDrayageReturnTerminal,
  isDrayageJobCoupled,
  resolveDirectionalReassignStatus,
} from './status-rules';
import { computeHaversineKm } from './locations';
import { ensureDrayageSchema } from './shared';
import {
  getTenantAutomationConfig,
  clampCoupledAlertGraceMinutes,
  clampSmartAnalysisMaxLegs,
  normalizeClockTime,
} from './automation-config';
import { assignDrayageJob } from './jobs';
import { parsePrebookedL2Token } from './internal/rules';
import { logDrayageStatus } from './internal/db';

export async function saveTenantAutomationConfig(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    config: Partial<DrayageAutomationConfig>;
    actor?: string;
  },
): Promise<{ ok: boolean; automationConfig: DrayageAutomationConfig; autoActivatedCount?: number }> {
  await ensureDrayageSchema(db);
  const current = await getTenantAutomationConfig(db, args.tenantId);

  let prox = Math.max(0, Math.round(Number(args.config.weightProximityPct ?? current.weightProximityPct)));
  let idle = Math.max(0, Math.round(Number(args.config.weightIdlenessPct ?? current.weightIdlenessPct)));
  let work = Math.max(0, Math.round(Number(args.config.weightWorkloadPct ?? current.weightWorkloadPct)));
  let avail = Math.max(0, Math.round(Number(args.config.weightAvailabilityPct ?? current.weightAvailabilityPct)));
  const sum = prox + idle + work + avail;
  if (sum > 0 && sum !== 100) {
    // Normalize weights to total 100%
    prox = Math.round((prox / sum) * 100);
    idle = Math.round((idle / sum) * 100);
    work = Math.round((work / sum) * 100);
    avail = Math.max(0, 100 - (prox + idle + work));
  } else if (sum === 0) {
    prox = 60;
    idle = 25;
    work = 10;
    avail = 5;
  }

  const nextConfig: DrayageAutomationConfig = {
    autoL2DispatchEnabled:
      typeof args.config.autoL2DispatchEnabled === 'boolean'
        ? args.config.autoL2DispatchEnabled
        : current.autoL2DispatchEnabled,
    thresholdMinutes: Math.min(
      180,
      Math.max(5, Math.round(Number(args.config.thresholdMinutes ?? current.thresholdMinutes))),
    ),
    weightProximityPct: prox,
    weightIdlenessPct: idle,
    weightWorkloadPct: work,
    weightAvailabilityPct: avail,
    streetTurnRadiusKm: Math.min(
      100,
      Math.max(1, Math.round(Number(args.config.streetTurnRadiusKm ?? current.streetTurnRadiusKm) * 10) / 10),
    ),
    streetTurnStrictCarrierMatch:
      typeof args.config.streetTurnStrictCarrierMatch === 'boolean'
        ? args.config.streetTurnStrictCarrierMatch
        : current.streetTurnStrictCarrierMatch,
    bogieWindowHours: Math.min(
      12,
      Math.max(0.5, Math.round(Number(args.config.bogieWindowHours ?? current.bogieWindowHours) * 10) / 10),
    ),
    bogieMaxPayloadKg: Math.min(
      60000,
      Math.max(15000, Math.round(Number(args.config.bogieMaxPayloadKg ?? current.bogieMaxPayloadKg))),
    ),
    criticalRiskWindowHours: Math.min(
      120,
      Math.max(4, Math.round(Number(args.config.criticalRiskWindowHours ?? current.criticalRiskWindowHours))),
    ),
    driverJobRejectEnabled:
      typeof args.config.driverJobRejectEnabled === 'boolean'
        ? args.config.driverJobRejectEnabled
        : current.driverJobRejectEnabled,
    coupledAlertGraceMinutes: clampCoupledAlertGraceMinutes(
      args.config.coupledAlertGraceMinutes ?? current.coupledAlertGraceMinutes,
    ),
    awaitingTokenAlertMinutes: clampCoupledAlertGraceMinutes(
      args.config.awaitingTokenAlertMinutes ?? current.awaitingTokenAlertMinutes,
    ),
    smartAnalysisMaxLegs: clampSmartAnalysisMaxLegs(args.config.smartAnalysisMaxLegs ?? current.smartAnalysisMaxLegs),
    dispatcherHoursStart: normalizeClockTime(args.config.dispatcherHoursStart, current.dispatcherHoursStart),
    dispatcherHoursEnd: normalizeClockTime(args.config.dispatcherHoursEnd, current.dispatcherHoursEnd),
    autoChainOffHours:
      typeof args.config.autoChainOffHours === 'boolean' ? args.config.autoChainOffHours : current.autoChainOffHours,
    updatedAt: new Date().toISOString(),
    updatedBy: args.actor || 'Super Admin',
  };

  const cfgId = `cfg-engine-${args.tenantId.slice(0, 16)}`;
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor, created_at)
     VALUES ($1, $2, 'SYSTEM_CONFIG', 'SUPER_ADMIN_ENGINE_CONFIG', 'ENGINE_CONFIG_UPDATED', $3, $4, NOW())
     ON CONFLICT (id) DO UPDATE
        SET notes = EXCLUDED.notes,
            actor = EXCLUDED.actor,
            created_at = NOW()`,
    cfgId,
    args.tenantId,
    JSON.stringify(nextConfig),
    nextConfig.updatedBy,
  );

  // Keep CONFIG_AUTO_L2_DISPATCH_T30 in sync
  const alertId = `cfg-autol2-${args.tenantId.slice(0, 12)}`;
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_alerts (id, tenant_id, alert_key, acknowledged, updated_at)
     VALUES ($1, $2, 'CONFIG_AUTO_L2_DISPATCH_T30', $3, NOW())
     ON CONFLICT (id) DO UPDATE SET acknowledged = $3, updated_at = NOW() WHERE logistics_drayage_alerts.tenant_id = EXCLUDED.tenant_id`,
    alertId,
    args.tenantId,
    nextConfig.autoL2DispatchEnabled,
  );

  let autoActivatedCount = 0;
  if (nextConfig.autoL2DispatchEnabled) {
    const res = await checkAndAutoActivateExpiredEtcJobs(db, args.tenantId, {
      thresholdMinutes: nextConfig.thresholdMinutes,
      preAssignTractor: true,
    }).catch(() => ({ checked: 0, activated: [] }));
    autoActivatedCount = res.activated.length;
  }

  return {
    ok: true,
    automationConfig: nextConfig,
    autoActivatedCount,
  };
}

export async function getTenantAutoL2DispatchEnabled(db: DrayageDbClient, tenantId: string): Promise<boolean> {
  const cfg = await getTenantAutomationConfig(db, tenantId);
  return cfg.autoL2DispatchEnabled;
}

export async function setTenantAutoL2DispatchMode(
  db: DrayageDbClient,
  args: { tenantId: string; enabled: boolean },
): Promise<{ ok: boolean; autoL2DispatchEnabled: boolean; thresholdMinutes: number; autoActivatedCount?: number }> {
  const saved = await saveTenantAutomationConfig(db, {
    tenantId: args.tenantId,
    config: { autoL2DispatchEnabled: Boolean(args.enabled) },
    actor: 'Tenant Dispatch Admin',
  });
  return {
    ok: true,
    autoL2DispatchEnabled: saved.automationConfig.autoL2DispatchEnabled,
    thresholdMinutes: saved.automationConfig.thresholdMinutes,
    autoActivatedCount: saved.autoActivatedCount,
  };
}

export async function findBest4FactorAssetsForRampPickup(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    targetLat: number;
    targetLng: number;
    containerSize?: string;
    containerType?: string;
    preferredTrailerId?: string | null;
    preferredTrailerPlate?: string | null;
  },
) {
  const [rawVehicles, rawDrivers, rawTrailers, activeJobs] = await Promise.all([
    db
      .$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT id, plate_number, license_plate, make, model, status, current_lat, current_lng, fuel_level_pct, fuel_level, current_mileage, next_service_km, assigned_driver_id, updated_at
           FROM vehicles
          WHERE deleted_at IS NULL
            AND tenant_id = $1
          LIMIT 50`,
        args.tenantId,
      )
      .catch(() => []),
    db
      .$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT id, first_name, last_name, name, status, assigned_vehicle_id
           FROM drivers
          WHERE deleted_at IS NULL
            AND tenant_id = $1
          LIMIT 50`,
        args.tenantId,
      )
      .catch(() => []),
    db
      .$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT id, plate_number, trailer_type, master_status
           FROM logistics_drayage_trailers
          WHERE tenant_id = $1
          LIMIT 50`,
        args.tenantId,
      )
      .catch(() => []),
    db
      .$queryRawUnsafe<Array<{ assigned_vehicle_id: string | null; assigned_driver_id: string | null; status: string }>>(
        `SELECT assigned_vehicle_id, assigned_driver_id, status
           FROM logistics_drayage_jobs
          WHERE tenant_id = $1`,
        args.tenantId,
      )
      .catch(() => []),
  ]);

  const busyVehicleIds = new Set(
    activeJobs
      .filter((j) => j.assigned_vehicle_id && !['COMPLETED', 'EMPTY_DEPOSITED', 'STREET_TURNED', 'CONTAINER_DETACHED'].includes(String(j.status)))
      .map((j) => String(j.assigned_vehicle_id)),
  );

  const tripsByDriver = new Map<string, number>();
  for (const j of activeJobs) {
    if (j.assigned_driver_id) {
      const dId = String(j.assigned_driver_id);
      tripsByDriver.set(dId, (tripsByDriver.get(dId) || 0) + 1);
    }
  }

  const lightPatterns = ['pilot', 'civic', 'corolla', 'camry', 'sunny', 'yaris', 'sedan', 'suv', 'patrol', 'prado', 'van'];
  const primeMovers = rawVehicles.filter((v) => {
    const label = `${v.make ?? ''} ${v.model ?? ''}`.toLowerCase();
    return !lightPatterns.some((p) => label.includes(p));
  });

  const candidateVehicles = primeMovers.filter((v) => !busyVehicleIds.has(String(v.id)));
  const pool = candidateVehicles.length > 0 ? candidateVehicles : primeMovers;
  if (pool.length === 0 || rawDrivers.length === 0) return null;

  const tenantCfg = await getTenantAutomationConfig(db, args.tenantId);
  const wProx = tenantCfg.weightProximityPct / 100;
  const wIdle = tenantCfg.weightIdlenessPct / 100;
  const wWork = tenantCfg.weightWorkloadPct / 100;
  const wAvail = tenantCfg.weightAvailabilityPct / 100;

  const scored = pool.map((v) => {
    const vId = String(v.id);
    const rawLat = v.current_lat != null ? Number(v.current_lat) : NaN;
    const rawLng = v.current_lng != null ? Number(v.current_lng) : NaN;
    const hasRealCoords =
      !isNaN(rawLat) &&
      !isNaN(rawLng) &&
      (rawLat !== 0 || rawLng !== 0) &&
      !(Math.abs(rawLat - 25.0112) < 0.0005 && (Math.abs(rawLng - 55.0612) < 0.0005 || Math.abs(rawLng - 55.0617) < 0.0005)) &&
      !(Math.abs(rawLat - 25.2048) < 0.0005 && Math.abs(rawLng - 55.2708) < 0.0005);
    const distanceKm = hasRealCoords ? computeHaversineKm(rawLat, rawLng, args.targetLat, args.targetLng) : 999;

    // 1. Proximity (Default 60%, Super Admin configurable)
    let proximityScore = 0;
    if (hasRealCoords) {
      if (distanceKm <= 3) proximityScore = 100;
      else if (distanceKm <= 10) proximityScore = Math.max(79, Math.round(100 - (distanceKm - 3) * 3));
      else if (distanceKm <= 30) proximityScore = Math.max(39, Math.round(79 - (distanceKm - 10) * 2));
      else if (distanceKm <= 70) proximityScore = Math.max(15, Math.round(39 - (distanceKm - 30) * 0.6));
      else proximityScore = Math.max(5, Math.round(15 - (distanceKm - 70) * 0.2));
    }

    // 2. Idleness (Default 25%, Super Admin configurable)
    let idleHours = 2.4;
    if (v.updated_at) {
      const ts = new Date(String(v.updated_at)).getTime();
      if (!isNaN(ts)) {
        idleHours = Math.max(0.1, Math.round(((Date.now() - ts) / 3600000) * 10) / 10);
      }
    }
    let idlenessScore = 85;
    if (idleHours < 0.5) idlenessScore = 40;
    else if (idleHours < 1.5) idlenessScore = 70;
    else if (idleHours <= 6.0) idlenessScore = 100;
    else idlenessScore = 95;

    // Resolve bound or lowest-workload driver
    const boundDrv =
      rawDrivers.find((d) => String(d.id) === String(v.assigned_driver_id || '')) ||
      rawDrivers.find((d) => String(d.assigned_vehicle_id || '') === vId) ||
      rawDrivers[0];
    const dId = String(boundDrv.id);
    const tripsToday = tripsByDriver.get(dId) || 0;

    // 3. Workload (Default 10%, Super Admin configurable)
    const workloadScore = tripsToday === 0 ? 100 : tripsToday === 1 ? 90 : tripsToday === 2 ? 75 : 50;

    // 4. Availability (Default 5%, Super Admin configurable)
    const fuelPct = Number(v.fuel_level_pct ?? v.fuel_level ?? 85);
    const fuelScore = fuelPct >= 70 ? 100 : fuelPct >= 50 ? 80 : 55;
    const availabilityScore = Math.round(0.7 * fuelScore + 30);

    const totalScore = Math.round(
      wProx * proximityScore + wIdle * idlenessScore + wWork * workloadScore + wAvail * availabilityScore,
    );

    const driverFullName =
      `${boundDrv.first_name ?? ''} ${boundDrv.last_name ?? ''}`.trim() ||
      String(boundDrv.name ?? 'Assigned Driver');

    return {
      vehicleId: vId,
      vehiclePlate: String(v.plate_number ?? v.license_plate ?? 'DXB-TRACTOR'),
      driverId: dId,
      driverName: driverFullName,
      totalScore,
      distanceKm: hasRealCoords ? Math.round(distanceKm * 10) / 10 : 0,
      hasLiveGps: hasRealCoords,
      hasLoggedInDriver: Boolean(v.assigned_driver_id),
    };
  });

  scored.sort((a, b) => {
    const aActive = a.hasLoggedInDriver || a.hasLiveGps ? 1 : 0;
    const bActive = b.hasLoggedInDriver || b.hasLiveGps ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    return b.totalScore - a.totalScore;
  });
  const best = scored[0];

  let trailerId = args.preferredTrailerId ? String(args.preferredTrailerId) : '';
  let trailerPlate = args.preferredTrailerPlate ? String(args.preferredTrailerPlate) : '';
  if (!trailerId && rawTrailers.length > 0) {
    const availTr = rawTrailers.find((t) => String(t.master_status) === 'AVAILABLE') || rawTrailers[0];
    trailerId = String(availTr.id);
    trailerPlate = String(availTr.plate_number ?? 'DXB-TR-9901');
  }

  return {
    ...best,
    trailerId: trailerId || `tr-9901-${crypto.createHash('sha256').update(args.tenantId).digest('hex').slice(0, 12)}`,
    trailerPlate: trailerPlate || 'DXB-TR-9901',
  };
}

/** The L2 already created for an L1 (by parent, or by code for old rows without one). */
export async function findExistingL2ForL1(
  db: DrayageDbClient,
  args: { tenantId: string; l1JobId: string; l1JobCode: string },
): Promise<Record<string, unknown> | null> {
  const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT *
       FROM logistics_drayage_jobs
      WHERE tenant_id = $1
        AND job_phase = 'L2'
        AND (parent_job_id = $2 OR (parent_job_id IS NULL AND UPPER(job_code) = UPPER($3)))
      ORDER BY created_at ASC
      LIMIT 1`,
    args.tenantId,
    args.l1JobId,
    args.l1JobCode.replace('L1', 'L2'),
  );
  return rows[0] ?? null;
}

export async function activateL2EmptyReturnJob(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    l1JobId: string;
    preAssignTractor?: boolean;
    triggerSource?: 'MANUAL' | 'AUTO_T30';
    /** Container left in the customer's yard: without a port token the L2 waits for dispatch to book one. */
    awaitDispatchToken?: boolean;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.l1JobId,
    args.tenantId,
  );
  const l1 = jobRows[0];
  if (!l1) throw new Error('L1 Job not found');

  const l2Code = String(l1.job_code).replace('L1', 'L2') || `DRY-L2-${Math.floor(1000 + Math.random() * 9000)}`;

  // Idempotency & race guard: if an L2 job already exists for this L1 job or L2 jobCode, return it without inserting a duplicate
  const existingL2 = await findExistingL2ForL1(db, {
    tenantId: args.tenantId,
    l1JobId: args.l1JobId,
    l1JobCode: String(l1.job_code),
  });
  if (existingL2) {
    if (!l1.l2_activated || String(l1.status).toUpperCase() !== 'COMPLETED') {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET l2_activated = TRUE,
                status = 'COMPLETED',
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        args.l1JobId,
        args.tenantId,
      );
    }
    return {
      ok: true,
      l2JobId: String(existingL2.id),
      l2JobCode: String(existingL2.job_code),
      preAssigned: Boolean(existingL2.assigned_vehicle_plate),
      vehiclePlate: existingL2.assigned_vehicle_plate ? String(existingL2.assigned_vehicle_plate) : undefined,
      driverName: existingL2.assigned_driver_name ? String(existingL2.assigned_driver_name) : undefined,
    };
  }

  if (l1.l2_activated) throw new Error('L2 Empty Return is already activated for this container');

  const l1Status = String(l1.status || '').toUpperCase();
  const l1Stage = getDrayageOperationalStageIndex(l1Status, Boolean(l1.trailer_detached));
  const l1Placement = String(l1.placement_location || '').toUpperCase();
  const isInitialYardDrop =
    l1Placement === 'YARD' &&
    (['PLACED_AT_YARD', 'FCL_REASSIGN', 'MT_REASSIGN'].includes(l1Status) ||
      l1Status.includes('TO RAMP') ||
      l1Status.includes('TO_RAMP'));
  if (l1Stage < DRAYAGE_L1_STAGE.PLACED || isInitialYardDrop) {
    throw new Error(
      'L2 Empty Return can only be triggered after the container is Placed at Ramp, Ready for Pickup, or Detached after Reassignment.',
    );
  }

  const l2Id = `job-l2-${crypto.randomUUID().slice(0, 10)}`;
  const rampLat = l1.current_lat != null ? Number(l1.current_lat) : 24.9642;
  const rampLng = l1.current_lng != null ? Number(l1.current_lng) : 55.0915;

  // Atomically claim L1 as COMPLETED / L2_ACTIVATED so concurrent triggers cannot insert twice
  const claimedRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `UPDATE logistics_drayage_jobs
        SET l2_activated = TRUE,
            status = 'COMPLETED',
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND COALESCE(l2_activated, FALSE) = FALSE
      RETURNING id`,
    args.l1JobId,
    args.tenantId,
  );
  if (claimedRows.length === 0) {
    const concurrentL2Rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT id, job_code, assigned_vehicle_plate, assigned_driver_name
         FROM logistics_drayage_jobs
        WHERE tenant_id = $1
          AND job_phase = 'L2'
          AND (parent_job_id = $2 OR (parent_job_id IS NULL AND UPPER(job_code) = UPPER($3)))
        ORDER BY created_at ASC
        LIMIT 1`,
      args.tenantId,
      args.l1JobId,
      l2Code,
    );
    if (concurrentL2Rows.length > 0) {
      const concurrentL2 = concurrentL2Rows[0];
      return {
        ok: true,
        l2JobId: String(concurrentL2.id),
        l2JobCode: String(concurrentL2.job_code),
        preAssigned: Boolean(concurrentL2.assigned_vehicle_plate),
      };
    }
    throw new Error('L2 Empty Return is already activated for this container');
  }

  // A token booked early for this L2 (Pre-book L2 Token while the container was moved to the yard)
  const prebookedRows = await db
    .$queryRawUnsafe<Array<{ notes: string | null }>>(
      `SELECT notes FROM logistics_drayage_status_logs
        WHERE tenant_id = $1 AND job_id = $2 AND status = $3
        ORDER BY created_at DESC LIMIT 1`,
      args.tenantId,
      args.l1JobId,
      DRAYAGE_L2_TOKEN_PREBOOKED,
    )
    .catch(() => []);
  const prebookedL2Token = parsePrebookedL2Token(prebookedRows[0]?.notes);
  const awaitingDispatchToken = Boolean(args.awaitDispatchToken) && !prebookedL2Token;
  // No truck is sent to a yard container before its port token is booked (no placeholder tokens)
  const shouldPreAssign = Boolean(args.preAssignTractor) && !awaitingDispatchToken;

  // Resolve any redirected L2 Return Terminal set during L1 (EN_ROUTE_WAREHOUSE -> PLACED_AT_RAMP/YARD -> READY_FOR_PICKUP)
  let targetReturnTerminalId: string | null = l1.return_terminal_id
    ? String(l1.return_terminal_id)
    : l1.terminal_id
    ? String(l1.terminal_id)
    : null;
  let targetReturnTerminalName: string = l1.return_terminal_name
    ? String(l1.return_terminal_name)
    : String(l1.terminal_name);

  const rtLogRows = await db
    .$queryRawUnsafe<Array<{ notes: string }>>(
      `SELECT notes
         FROM logistics_drayage_status_logs
        WHERE tenant_id = $1
          AND (job_id = $2 OR UPPER(job_code) = UPPER($3))
          AND status = 'RETURN_TERMINAL_CHANGED'
        ORDER BY created_at DESC
        LIMIT 1`,
      args.tenantId,
      args.l1JobId,
      String(l1.job_code),
    )
    .catch(() => []);
  if (rtLogRows[0]?.notes) {
    const parsedRt = parseReturnTerminalTag(rtLogRows[0].notes);
    if (parsedRt) {
      targetReturnTerminalId = parsedRt.returnTerminalId ?? targetReturnTerminalId;
      targetReturnTerminalName = parsedRt.returnTerminalName || targetReturnTerminalName;
    }
  }

  // Create L2 Empty Return Job (from Warehouse back to Target Return Terminal)
  const l2BoxcareInspection = Boolean(l1.boxcare_inspection);
  const l2InspectionStatus = l2BoxcareInspection ? 'HOLD_PENDING' : 'CLEARED';
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_jobs (
      id, tenant_id, job_code, job_phase, parent_job_id, shipment_type, status, priority,
      customer_id, customer_name, warehouse_id, warehouse_name, terminal_id, terminal_name,
      container_id, container_number, container_size, container_type, do_expiry_date,
      assigned_trailer_id, assigned_trailer_plate,
      rate_amount_aed, driver_allowance_aed,
      boxcare_inspection, inspection_status,
      current_lat, current_lng, notes
    ) VALUES (
      $1,$2,$3,'L2',$4,$5,'PENDING','HIGH',
      $6,$7,$8,$9,$10,$11,
      $12,$13,$14,$15,$16::timestamptz,
      $17,$18,
      950, 120,
      $19,$20,
      $21,$22,$23
    )`,
    l2Id,
    args.tenantId,
    l2Code,
    args.l1JobId,
    String(l1.shipment_type ?? 'IMPORT'),
    l1.customer_id ? String(l1.customer_id) : null,
    String(l1.customer_name),
    l1.warehouse_id ? String(l1.warehouse_id) : null,
    String(l1.warehouse_name),
    targetReturnTerminalId,
    targetReturnTerminalName,
    l1.container_id ? String(l1.container_id) : null,
    String(l1.container_number),
    String(l1.container_size ?? '40HC'),
    String(l1.container_type ?? 'DRY'),
    l1.do_expiry_date ? new Date(String(l1.do_expiry_date)).toISOString() : null,
    l1.assigned_trailer_id ? String(l1.assigned_trailer_id) : null,
    l1.assigned_trailer_plate ? String(l1.assigned_trailer_plate) : null,
    l2BoxcareInspection,
    l2InspectionStatus,
    rampLat,
    rampLng,
    targetReturnTerminalName !== String(l1.terminal_name)
      ? `Auto-generated L2 Empty Container Return from ${l1.job_code} (Return Terminal Redirected: ${l1.terminal_name} → ${targetReturnTerminalName})`
      : `Auto-generated L2 Empty Container Return from ${l1.job_code}`,
  );

  if (prebookedL2Token) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET token_number = $3, pcs_token_number = $3, pcs_token_status = 'BOOKED', updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      l2Id,
      args.tenantId,
      prebookedL2Token,
    );
  } else if (awaitingDispatchToken) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET pcs_token_status = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      l2Id,
      args.tenantId,
      DRAYAGE_TOKEN_MISSING,
    );
    await logDrayageStatus(db, {
      tenantId: args.tenantId,
      jobId: l2Id,
      jobCode: l2Code,
      status: DRAYAGE_AWAITING_TOKEN,
      notes: `Container ${String(l1.container_number || '')} left in the customer's yard by ${String(l1.job_code || '')}: book the port token before dispatching a truck`,
      actor: 'System',
    });
  }

  // Optional L2 POD stage: inherit the flag from the L1 job or its container (default: not required)
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET pod_required = $3::boolean OR COALESCE(
              (SELECT c.pod_required FROM logistics_drayage_containers c
                WHERE c.tenant_id = $2 AND c.id = $4::text LIMIT 1),
              false)
      WHERE id = $1 AND tenant_id = $2`,
    l2Id,
    args.tenantId,
    Boolean(l1.pod_required),
    l1.container_id ? String(l1.container_id) : null,
  );

  await db
    .$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET return_terminal_id = $3,
              return_terminal_name = $4
        WHERE id = $1 AND tenant_id = $2`,
      l2Id,
      args.tenantId,
      targetReturnTerminalId,
      targetReturnTerminalName,
    )
    .catch(() => {});

  let preAssignedInfo: {
    vehiclePlate?: string;
    driverName?: string;
    matchScorePct?: number;
    distanceKm?: number;
    tokenNumber?: string;
  } | null = null;

  if (shouldPreAssign) {
    const bestMatch = await findBest4FactorAssetsForRampPickup(db, {
      tenantId: args.tenantId,
      targetLat: rampLat,
      targetLng: rampLng,
      containerSize: String(l1.container_size ?? '40HC'),
      containerType: String(l1.container_type ?? 'DRY'),
      preferredTrailerId: l1.assigned_trailer_id ? String(l1.assigned_trailer_id) : null,
      preferredTrailerPlate: l1.assigned_trailer_plate ? String(l1.assigned_trailer_plate) : null,
    });

    if (bestMatch) {
      const termLower = String(targetReturnTerminalName ?? '').toLowerCase();
      const tokenPrefix = termLower.includes('khalifa') || termLower.includes('ad ports') ? 'MQT-L2' : 'DPW-L2';
      const tokenNumber = `${tokenPrefix}-${Math.floor(1000 + Math.random() * 9000)}`;

      await assignDrayageJob(db, {
        tenantId: args.tenantId,
        jobId: l2Id,
        vehicleId: bestMatch.vehicleId,
        vehiclePlate: bestMatch.vehiclePlate,
        driverId: bestMatch.driverId,
        driverName: bestMatch.driverName,
        trailerId: bestMatch.trailerId,
        trailerPlate: bestMatch.trailerPlate,
        tokenNumber,
      });

      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET notes = COALESCE(notes || ' | ', '') || $3,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        l2Id,
        args.tenantId,
        `4-Factor Telematics Pre-Assigned: ${bestMatch.vehiclePlate} (${bestMatch.driverName}) [${bestMatch.totalScore}% Match · ${bestMatch.distanceKm} km from ramp]`,
      );

      preAssignedInfo = {
        vehiclePlate: bestMatch.vehiclePlate,
        driverName: bestMatch.driverName,
        matchScorePct: bestMatch.totalScore,
        distanceKm: bestMatch.distanceKm,
        tokenNumber,
      };
    }
  }

  if (l1.container_id) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET status = 'WAITING_MT_RETURN',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(l1.container_id),
      args.tenantId,
    );
  }

  const logNote = preAssignedInfo
    ? `L2 Empty Return ${l2Code} activated & Pre-Assigned to ${preAssignedInfo.vehiclePlate} (${preAssignedInfo.driverName}) via 4-Factor Telematics Match [${preAssignedInfo.matchScorePct}% Match · ${preAssignedInfo.distanceKm} km]`
    : `L2 Empty Container Return ${l2Code} activated for container ${l1.container_number} (Return Terminal: ${targetReturnTerminalName})`;

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'L2_ACTIVATED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.l1JobId,
    String(l1.job_code),
    logNote,
    'Dispatch Console',
  );

  return {
    ok: true,
    l2JobId: l2Id,
    l2JobCode: l2Code,
    preAssigned: Boolean(preAssignedInfo),
    ...preAssignedInfo,
  };
}

export async function updateDrayageReturnTerminal(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    returnTerminalId?: string | null;
    returnTerminalName?: string | null;
    reason?: string | null;
    actor?: string | null;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const jobPhase =
    String(job.job_phase || '').trim().toUpperCase() === 'L2' ||
    String(job.job_code || '').toUpperCase().includes('-L2')
      ? 'L2'
      : 'L1';
  const jobStatus = String(job.status || 'PENDING').trim();

  // Enforce the exact status window:
  // Unlocked from CONTAINER_PICKED on L1 (container picked at the port) through the customer steps and L2 - PENDING.
  // Locked before the container is picked on L1 and locked after L2 - PENDING.
  const isAllowed = canChangeDrayageReturnTerminal({
    jobPhase,
    jobCode: String(job.job_code || ''),
    status: jobStatus,
    l2Activated: Boolean(job.l2_activated),
    assignedVehicleId: job.assigned_vehicle_id ? String(job.assigned_vehicle_id) : null,
    assignedVehiclePlate: job.assigned_vehicle_plate ? String(job.assigned_vehicle_plate) : null,
  });

  if (!isAllowed) {
    throw new Error(
      jobPhase === 'L1'
        ? `Return Terminal can only be changed once the container has been picked up at the port on L1 (from CONTAINER_PICKED until the L2 is assigned). Current status: ${jobStatus}.`
        : `Return Terminal for L2 jobs can only be changed while in PENDING status (before L2 Vehicle Assignment). Current status: ${jobStatus}.`,
    );
  }

  // Resolve target terminal from Terminal Master
  let resolvedTerminalId: string | null = args.returnTerminalId ? String(args.returnTerminalId).trim() : null;
  let resolvedTerminalName: string = args.returnTerminalName ? String(args.returnTerminalName).trim() : '';

  if (resolvedTerminalId) {
    const termRows = await db
      .$queryRawUnsafe<Array<{ id: string; name: string }>>(
        `SELECT id, name FROM logistics_drayage_terminals WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        resolvedTerminalId,
        args.tenantId,
      )
      .catch(() => []);
    if (termRows[0]) {
      resolvedTerminalId = String(termRows[0].id);
      resolvedTerminalName = String(termRows[0].name);
    }
  } else if (resolvedTerminalName) {
    const termRows = await db
      .$queryRawUnsafe<Array<{ id: string; name: string }>>(
        `SELECT id, name FROM logistics_drayage_terminals WHERE tenant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
        args.tenantId,
        resolvedTerminalName,
      )
      .catch(() => []);
    if (termRows[0]) {
      resolvedTerminalId = String(termRows[0].id);
      resolvedTerminalName = String(termRows[0].name);
    }
  }

  if (!resolvedTerminalName) {
    throw new Error('Please select a valid Return Terminal.');
  }

  // Determine previous / origin terminal name for audit logging
  let originTerminalName = String(job.terminal_name || 'Port Terminal');
  if (jobPhase === 'L2' && job.parent_job_id) {
    const parentRows = await db
      .$queryRawUnsafe<Array<{ terminal_name: string }>>(
        `SELECT terminal_name FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        String(job.parent_job_id),
        args.tenantId,
      )
      .catch(() => []);
    if (parentRows[0]?.terminal_name) {
      originTerminalName = String(parentRows[0].terminal_name);
    }
  }

  const prevReturnRows = await db
    .$queryRawUnsafe<Array<{ notes: string }>>(
      `SELECT notes
         FROM logistics_drayage_status_logs
        WHERE tenant_id = $1
          AND (job_id = $2 OR UPPER(job_code) = UPPER($3))
          AND status = 'RETURN_TERMINAL_CHANGED'
        ORDER BY created_at DESC
        LIMIT 1`,
      args.tenantId,
      args.jobId,
      String(job.job_code),
    )
    .catch(() => []);
  const prevParsed = prevReturnRows[0]?.notes ? parseReturnTerminalTag(prevReturnRows[0].notes) : null;
  const previousEffectiveTerminalName =
    prevParsed?.returnTerminalName ||
    (job.return_terminal_name ? String(job.return_terminal_name) : String(job.terminal_name));

  // 1. If L2 job (in PENDING status), update terminal_id and terminal_name directly on the L2 job
  if (jobPhase === 'L2') {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET terminal_id = $3,
              terminal_name = $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
      resolvedTerminalId,
      resolvedTerminalName,
    );
  } else {
    // Touch updated_at on L1 job so caches refresh
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
    );
    // Also update any already-spawned PENDING L2 child job if one exists
    const l2Code = String(job.job_code).replace('-L1-', '-L2-');
    await db
      .$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET terminal_id = $4,
                terminal_name = $5,
                updated_at = NOW()
          WHERE tenant_id = $1
            AND job_phase = 'L2'
            AND status = 'PENDING'
            AND (parent_job_id = $2 OR (parent_job_id IS NULL AND UPPER(job_code) = UPPER($3)))`,
        args.tenantId,
        args.jobId,
        l2Code,
        resolvedTerminalId,
        resolvedTerminalName,
      )
      .catch(() => {});
  }

  // 2. Update return_terminal_id / return_terminal_name columns if migration is applied
  await db
    .$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET return_terminal_id = $3,
              return_terminal_name = $4,
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      args.jobId,
      args.tenantId,
      resolvedTerminalId,
      resolvedTerminalName,
    )
    .catch(() => {});

  if (job.container_id) {
    await db
      .$executeRawUnsafe(
        `UPDATE logistics_drayage_containers
            SET return_terminal_id = $3,
                return_terminal_name = $4,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        String(job.container_id),
        args.tenantId,
        resolvedTerminalId,
        resolvedTerminalName,
      )
      .catch(() => {});
  }

  // 3. Record RETURN_TERMINAL_CHANGED in logistics_drayage_status_logs (both for Timeline Audit & Zero-DDL persistence)
  const reasonSuffix = args.reason && String(args.reason).trim() ? ` — Reason: ${String(args.reason).trim()}` : '';
  const structuredTag = `[RETURN_TERM:${resolvedTerminalId || ''}|${resolvedTerminalName}|FROM:${originTerminalName}]`;
  const auditNote = `${structuredTag} L2 Empty Return Terminal changed: ${previousEffectiveTerminalName} → ${resolvedTerminalName} (Origin L1 Pickup: ${originTerminalName})${reasonSuffix}`;

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'RETURN_TERMINAL_CHANGED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    auditNote,
    args.actor || 'Dispatch Console',
  );

  return {
    ok: true,
    jobId: args.jobId,
    jobCode: String(job.job_code),
    jobPhase,
    originTerminalName,
    previousReturnTerminalName: previousEffectiveTerminalName,
    returnTerminalId: resolvedTerminalId,
    returnTerminalName: resolvedTerminalName,
  };
}

/** Maximum a single ETC change may push the ETC ahead of now (48 hours). */
const MAX_ETC_AHEAD_MS = 48 * 3_600_000;
const RAMP_REASSIGN_STATUSES = new Set(['MT_REASSIGN TO YARD', 'FCL_REASSIGN TO YARD', 'MT_REASSIGN_TO_YARD', 'FCL_REASSIGN_TO_YARD']);

/** The truck the ETC worker took off a ramp job when it moved it to Reassign to Yard. */
export type FreedEtcTruck = {
  vehicleId: string;
  vehiclePlate: string | null;
  driverId: string | null;
  driverName: string | null;
};

const FREED_TRUCK_TAG = /\[freed-truck:([^|\]]*)\|([^|\]]*)\|([^|\]]*)\|([^\]]*)\]/;

/** Note text recording the freed truck, so an ETC extension can put it back. */
export function formatFreedEtcTruckNote(truck: {
  vehicleId?: unknown;
  vehiclePlate?: unknown;
  driverId?: unknown;
  driverName?: unknown;
}): string {
  const clean = (v: unknown) => String(v ?? '').replace(/[|\]]/g, ' ').trim();
  const vehicleId = clean(truck.vehicleId);
  if (!vehicleId) return '';
  const label = [clean(truck.vehiclePlate) || vehicleId, clean(truck.driverName)].filter(Boolean).join(' / ');
  return `Truck freed: ${label} [freed-truck:${vehicleId}|${clean(truck.vehiclePlate)}|${clean(truck.driverId)}|${clean(truck.driverName)}]`;
}

export function parseFreedEtcTruck(notes?: string | null): FreedEtcTruck | null {
  const m = FREED_TRUCK_TAG.exec(String(notes || ''));
  if (!m || !m[1].trim()) return null;
  return {
    vehicleId: m[1].trim(),
    vehiclePlate: m[2].trim() || null,
    driverId: m[3].trim() || null,
    driverName: m[4].trim() || null,
  };
}

/** Can dispatch see / change the offloading ETC of this job? (L1 still at the customer, not completed.) */
export function canEditDrayageEtc(job: {
  jobPhase?: string | null;
  status?: string | null;
  l2Activated?: boolean | null;
  etcTime?: string | null;
}): boolean {
  if (String(job.jobPhase || '').toUpperCase() !== 'L1' || job.l2Activated) return false;
  const st = String(job.status || '').trim().toUpperCase();
  if (['COMPLETED', 'CANCELLED', 'READY_FOR_PICKUP', 'CONTAINER_DROPPED', 'EMPTY_DEPOSITED'].includes(st)) return false;
  return Boolean(job.etcTime) || ['PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP'].includes(st);
}

/**
 * Extend (or set) the offloading ETC. With minutesToAdd the time is added to the current ETC, or to now when
 * the ETC has already passed. With newEtcTime the ETC is set to that exact time (must be in the future).
 * A ramp job at MT/FCL Reassign to Yard (or RE-ASSIGNED to a shunt truck for it, move not started) goes back to
 * where it was at the ramp (detached, or Placed @ Ramp) so the new ETC counts again; a shunt truck is released.
 * A coupled job also gets back the truck the ETC worker freed, when the worker recorded it and the truck is free.
 */
export async function extendDrayageJobEtcTime(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    minutesToAdd?: number;
    /** Set the ETC to this exact time instead of adding minutes. */
    newEtcTime?: string | null;
    reason?: string;
    actor?: string;
    now?: Date;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');
  const jobCode = String(job.job_code);
  const status = String(job.status || '').trim();
  const statusUpper = status.toUpperCase();
  const oldEtcIso = job.etc_time ? new Date(String(job.etc_time)).toISOString() : null;
  if (
    !canEditDrayageEtc({
      jobPhase: job.job_phase ? String(job.job_phase) : 'L1',
      status,
      l2Activated: Boolean(job.l2_activated),
      etcTime: oldEtcIso,
    })
  ) {
    throw new Error(`${jobCode}: the ETC can only be changed on an L1 still at the customer (now ${status || 'unknown'}).`);
  }

  const nowMs = (args.now ?? new Date()).getTime();
  let newEtcMs: number;
  if (args.newEtcTime) {
    newEtcMs = new Date(args.newEtcTime).getTime();
    if (!Number.isFinite(newEtcMs)) throw new Error('The new ETC is not a valid date and time.');
    if (newEtcMs <= nowMs) throw new Error('The new ETC must be later than now.');
  } else {
    const minutes = Math.round(Number(args.minutesToAdd ?? 60));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) {
      throw new Error('Extend the ETC by 1 minute to 24 hours.');
    }
    const oldMs = oldEtcIso ? new Date(oldEtcIso).getTime() : NaN;
    // An ETC that has already passed is extended from now, not from the old time
    const baseMs = Number.isFinite(oldMs) && oldMs > nowMs ? oldMs : nowMs;
    newEtcMs = baseMs + minutes * 60_000;
  }
  if (newEtcMs - nowMs > MAX_ETC_AHEAD_MS) throw new Error('The new ETC can be at most 48 hours from now.');
  const newEtc = new Date(newEtcMs).toISOString();

  // Extending the ETC means the container is still being offloaded, so a ramp job that was moved to
  // MT/FCL Reassign to Yard (by the ETC worker or by hand) always goes back to where it was at the ramp, and
  // the new ETC counts again:
  // - MT/FCL Reassign to Yard: a truck still on the job is the job's own truck (assigning a shunt truck turns
  //   the job into RE-ASSIGNED), so it stays. With no truck, the truck the ETC worker freed is put back.
  // - RE-ASSIGNED at the ramp after a Reassign to Yard (shunt truck assigned, move not started): the shunt
  //   truck is released, then the freed truck is put back as above.
  let revertedTo: string | null = null;
  let restoredTruck: FreedEtcTruck | null = null;
  let releasedShunt: { plate: string; driverName: string | null } | null = null;
  const isL1 = String(job.job_phase || 'L1').toUpperCase() === 'L1';
  const isRampReassign = RAMP_REASSIGN_STATUSES.has(statusUpper);
  const isShuntAssignedAtRamp =
    isL1 && statusUpper === 'RE-ASSIGNED' && String(job.placement_location || '').toUpperCase() === 'RAMP';
  if (isL1 && (isRampReassign || isShuntAssignedAtRamp)) {
    const lastLogs = await db
      .$queryRawUnsafe<Array<{ status: string; notes: string | null }>>(
        `SELECT status, notes FROM logistics_drayage_status_logs
          WHERE job_id = $1 AND tenant_id = $2
            AND (UPPER(status) IN ('PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP', 'TRAILER_DETACHED', 'REASSIGN_TRAILER_DETACHED', 'CONTAINER_DETACHED')
                 OR UPPER(status) LIKE '%REASSIGN%TO%YARD')
          ORDER BY created_at DESC
          LIMIT 10`,
        args.jobId,
        args.tenantId,
      )
      .catch(() => []);
    const statusOf = (l: { status: string }) => String(l.status).toUpperCase();
    const isPlacement = (l: { status: string }) => ['PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP'].includes(statusOf(l));
    const isDetach = (l: { status: string }) =>
      ['TRAILER_DETACHED', 'REASSIGN_TRAILER_DETACHED', 'CONTAINER_DETACHED'].includes(statusOf(l));
    const reassignLog = lastLogs.find((l) => RAMP_REASSIGN_STATUSES.has(statusOf(l)));
    // A shunt truck counts only when it was assigned for a Reassign to Yard, i.e. that Reassign is newer than
    // the last ramp placement / detach (a truck pre-assigned at Placed @ Ramp is left alone).
    const latestAnchor = lastLogs.find((l) => RAMP_REASSIGN_STATUSES.has(statusOf(l)) || isPlacement(l) || isDetach(l));
    const shuntForReassign = isShuntAssignedAtRamp && Boolean(latestAnchor && RAMP_REASSIGN_STATUSES.has(statusOf(latestAnchor)));

    if (isRampReassign || shuntForReassign) {
      if (shuntForReassign && job.assigned_vehicle_id) {
        releasedShunt = {
          plate: String(job.assigned_vehicle_plate || job.assigned_vehicle_id),
          driverName: job.assigned_driver_name ? String(job.assigned_driver_name) : null,
        };
      }
      if (Boolean(job.trailer_detached)) {
        revertedTo = String(lastLogs.find(isDetach)?.status || 'TRAILER_DETACHED').toUpperCase();
      } else {
        revertedTo = String(lastLogs.find(isPlacement)?.status || 'PLACED_AT_RAMP').toUpperCase();
        const truckStillOnJob = Boolean(job.assigned_vehicle_id) && !releasedShunt;
        const freed = truckStillOnJob ? null : parseFreedEtcTruck(reassignLog?.notes);
        if (freed) {
          const busy = await db
            .$queryRawUnsafe<Array<{ job_code: string }>>(
              `SELECT job_code FROM logistics_drayage_jobs
                WHERE tenant_id = $1 AND id <> $2 AND assigned_vehicle_id = $3
                  AND UPPER(status) NOT IN ('COMPLETED', 'CANCELLED', 'REJECTED', 'STREET_TURNED')
                LIMIT 1`,
              args.tenantId,
              args.jobId,
              freed.vehicleId,
            )
            .catch(() => [{ job_code: 'unknown' }]);
          if (busy.length === 0) restoredTruck = freed;
        }
      }
    }
  }

  // $9: drop the released shunt truck before putting back the freed one (if any)
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET etc_time = $3::timestamptz,
            etc_alert_status = 'NEW',
            status = COALESCE($4, status),
            placement_location = CASE WHEN $4::text IS NOT NULL THEN 'RAMP' ELSE placement_location END,
            assigned_vehicle_id = CASE WHEN $9::boolean THEN $5 ELSE COALESCE($5, assigned_vehicle_id) END,
            assigned_vehicle_plate = CASE WHEN $9::boolean THEN $6 ELSE COALESCE($6, assigned_vehicle_plate) END,
            assigned_driver_id = CASE WHEN $9::boolean THEN $7 ELSE COALESCE($7, assigned_driver_id) END,
            assigned_driver_name = CASE WHEN $9::boolean THEN $8 ELSE COALESCE($8, assigned_driver_name) END,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    newEtc,
    revertedTo,
    restoredTruck?.vehicleId ?? null,
    restoredTruck?.vehiclePlate ?? null,
    restoredTruck?.driverId ?? null,
    restoredTruck?.driverName ?? null,
    Boolean(releasedShunt),
  );

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Dubai',
    });
  const change = args.newEtcTime
    ? 'set'
    : `extended by +${Math.round(Number(args.minutesToAdd ?? 60))}m`;
  const notes = [
    `Offloading ETC ${change}: ${oldEtcIso ? fmt(oldEtcIso) : 'none'} → ${fmt(newEtc)} (Dubai)`,
    revertedTo ? `${status} undone; back to ${revertedTo.replace(/_/g, ' ')} at the ramp` : '',
    releasedShunt
      ? `Shunt truck ${releasedShunt.plate}${releasedShunt.driverName ? ` / ${releasedShunt.driverName}` : ''} released`
      : '',
    restoredTruck ? `Truck ${restoredTruck.vehiclePlate || restoredTruck.vehicleId}${restoredTruck.driverName ? ` / ${restoredTruck.driverName}` : ''} put back on the job` : '',
    args.reason?.trim() ? `Reason: ${args.reason.trim()}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'ETC_EXTENDED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    jobCode,
    notes,
    args.actor || 'Dispatch Console',
  );

  return { ok: true, etcTime: newEtc, previousEtcTime: oldEtcIso, status: revertedTo ?? status, revertedTo, restoredTruck, releasedShunt };
}

export async function checkAndAutoActivateExpiredEtcJobs(
  db: DrayageDbClient,
  tenantId?: string,
  options?: { thresholdMinutes?: number; preAssignTractor?: boolean },
): Promise<{
  checked: number;
  activated: Array<{
    l2JobId: string;
    l2JobCode: string;
    l1JobCode: string;
    preAssigned?: boolean;
    vehiclePlate?: string;
    driverName?: string;
    matchScorePct?: number;
  }>;
  reassigned?: Array<{
    jobId: string;
    jobCode: string;
    newStatus: string;
  }>;
}> {
  await ensureDrayageSchema(db);
  // LogiXL-Connect pattern (background_worker.go + status_helper.go):
  // 1) Any L1 job at Ramp / Yard / Detached whose ETC has expired (etc_time <= NOW()) transitions to FCL_REASSIGN / MT_REASSIGN
  //    so the Dispatcher is alerted and can reassign a tractor. ETC expiry NEVER triggers L2 directly.
  // 2) Only jobs in READY_FOR_PICKUP (after Reassign) or CONTAINER_OFFLOADED activate L2 Empty Return.
  const shouldPreAssign = Boolean(options?.preAssignTractor);

  const whereClause = tenantId
    ? `tenant_id = $1 AND job_phase = 'L1' AND l2_activated = FALSE AND (
         (etc_time IS NOT NULL AND etc_time <= NOW() + INTERVAL '15 minutes' AND status IN ('PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP', 'PLACED_AT_YARD', 'TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED'))
         OR status IN ('READY_FOR_PICKUP', 'CONTAINER_OFFLOADED')
       )`
    : `job_phase = 'L1' AND l2_activated = FALSE AND (
         (etc_time IS NOT NULL AND etc_time <= NOW() + INTERVAL '15 minutes' AND status IN ('PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP', 'PLACED_AT_YARD', 'TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED'))
         OR status IN ('READY_FOR_PICKUP', 'CONTAINER_OFFLOADED')
       )`;
  const params = tenantId ? [tenantId] : [];
  const dueJobs = await db.$queryRawUnsafe<
    Array<{
      id: string;
      tenant_id: string;
      job_code: string;
      shipment_type: string | null;
      status: string;
      placement_location: string | null;
      trailer_detached: boolean;
      etc_time: Date | null;
      remain_coupled?: boolean | null;
      assigned_vehicle_id?: string | null;
      assigned_vehicle_plate?: string | null;
      assigned_driver_id?: string | null;
      assigned_driver_name?: string | null;
    }>
  >(
    // SELECT * so remain_coupled is read when the column exists (and simply absent before the migration)
    `SELECT * FROM logistics_drayage_jobs WHERE ${whereClause} LIMIT 25`,
    ...params,
  );

  const activated: Array<{
    l2JobId: string;
    l2JobCode: string;
    l1JobCode: string;
    preAssigned?: boolean;
    vehiclePlate?: string;
    driverName?: string;
    matchScorePct?: number;
  }> = [];

  const reassigned: Array<{
    jobId: string;
    jobCode: string;
    newStatus: string;
  }> = [];

  for (const job of dueJobs) {
    try {
      const jobStatus = String(job.status || '').toUpperCase();
      const stage = getDrayageOperationalStageIndex(jobStatus, Boolean(job.trailer_detached));
      if (stage < DRAYAGE_L1_STAGE.PLACED) continue;
      // Remain Coupled: the truck is still on the container, so the ETC never frees it (dispatch gets the
      // coupled-truck alert on the dashboard instead).
      if (isDrayageJobCoupled({ status: jobStatus, remain_coupled: job.remain_coupled, trailer_detached: job.trailer_detached })) {
        continue;
      }

      // 1. First Alert (<= 15m) or ETC Expiry on Ramp / Yard / Detached jobs transitions to directional Reassign status
      const isEtcAlertForReassign = [
        'PLACED_AT_RAMP',
        'REASSIGN_PLACED_AT_RAMP',
        'PLACED_AT_YARD',
        'TRAILER_DETACHED',
        'CONTAINER_DETACHED',
        'REASSIGN_TRAILER_DETACHED',
      ].includes(jobStatus);

      if (isEtcAlertForReassign) {
        const etcMs = job.etc_time ? new Date(job.etc_time).getTime() : 0;
        const minsLeft = Math.ceil((etcMs - Date.now()) / 60000);
        const isExpired = minsLeft <= 0;
        const isDetachedOrExpired =
          isExpired ||
          Boolean(job.trailer_detached) ||
          ['TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED'].includes(jobStatus);
        const originLoc =
          jobStatus === 'PLACED_AT_YARD' || String(job.placement_location || '').toUpperCase() === 'YARD'
            ? 'YARD'
            : 'RAMP';
        const nextStatus = resolveDirectionalReassignStatus({
          originLocation: originLoc,
          shipmentType: String(job.shipment_type || 'IMPORT'),
        });
        const nextAlertStatus = isExpired ? 'EXPIRED' : 'T15_WARNING';

        if (isDetachedOrExpired) {
          await db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs
                SET status = $2,
                    placement_location = $3,
                    etc_alert_status = $4,
                    assigned_vehicle_id = NULL,
                    assigned_vehicle_plate = NULL,
                    assigned_driver_id = NULL,
                    assigned_driver_name = NULL,
                    updated_at = NOW()
              WHERE id = $1`,
            job.id,
            nextStatus,
            originLoc,
            nextAlertStatus,
          );
          await db.$executeRawUnsafe(
            `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
             VALUES ($1, $2, $3, $4, $5, $6, 'ETC Background Worker')`,
            `log-${crypto.randomUUID().slice(0, 12)}`,
            String(job.tenant_id),
            String(job.id),
            String(job.job_code),
            nextStatus,
            [
              `Auto-Trigger: First ETC Alert (${nextAlertStatus}) - Transitioned to ${nextStatus}`,
              formatFreedEtcTruckNote({
                vehicleId: job.assigned_vehicle_id,
                vehiclePlate: job.assigned_vehicle_plate,
                driverId: job.assigned_driver_id,
                driverName: job.assigned_driver_name,
              }),
            ]
              .filter(Boolean)
              .join(' · '),
          ).catch(() => {});
          reassigned.push({
            jobId: String(job.id),
            jobCode: String(job.job_code),
            newStatus: nextStatus,
          });
        } else {
          await db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs
                SET etc_alert_status = $2,
                    updated_at = NOW()
              WHERE id = $1`,
            job.id,
            nextAlertStatus,
          );
        }
        continue;
      }

      // 2. Only READY_FOR_PICKUP / CONTAINER_OFFLOADED jobs trigger L2 Empty Return
      if (!['READY_FOR_PICKUP', 'CONTAINER_OFFLOADED'].includes(jobStatus)) {
        continue;
      }

      const res = await activateL2EmptyReturnJob(db, {
        tenantId: String(job.tenant_id),
        l1JobId: String(job.id),
        preAssignTractor: shouldPreAssign,
        triggerSource: 'MANUAL',
      });
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_jobs
            SET etc_alert_status = 'ACTIVATED',
                updated_at = NOW()
          WHERE id = $1`,
        job.id,
      );
      activated.push({
        l2JobId: res.l2JobId,
        l2JobCode: res.l2JobCode,
        l1JobCode: String(job.job_code),
        preAssigned: res.preAssigned,
        vehiclePlate: res.vehiclePlate,
        driverName: res.driverName,
        matchScorePct: res.matchScorePct,
      });
    } catch (err) {
      console.error(`[checkAndAutoActivateExpiredEtcJobs] Error processing ${job.job_code}:`, err);
    }
  }
  return { checked: dueJobs.length, activated, reassigned };
}
