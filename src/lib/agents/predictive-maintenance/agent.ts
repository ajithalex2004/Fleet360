/**
 * Predictive Maintenance Agent — 9-Signal Advanced Runner
 * --------------------------------------------------------
 * Evaluates fleet vehicles across all 9 failure estimation dimensions:
 *  1. Historical Repairs & Subsystem Work Logs
 *  2. CAN-bus DTC Fault Codes (SAE J2012 / J1939)
 *  3. Live Telemetry Sensors (Coolant, Oil Pressure, Battery Voltage)
 *  4. Mileage & Cumulative Distance Curve
 *  5. Engine Operating Hours & Urban Idling / PTO Stress
 *  6. Thermal Degradation & High Temperature Warnings
 *  7. Fuel Consumption Baseline vs 30d Anomaly
 *  8. Repeat Subsystem Failures (Chronic Fault Detection)
 *  9. Component History & Subsystem Remaining Useful Life (RUL)
 *
 * Upserts granular risk scores into `fleet_risk_scores` and auto-provisions
 * preventive work orders for CRITICAL / Emergency vehicles.
 */

import { prisma } from '@/lib/prisma';
import { AgentDefinition, AgentEvent, AgentRunResult, VehicleRiskScore } from '../types';
import {
  ComprehensiveVehicleInput,
  HistoricalRepairRecord,
  SensorInputs,
  scoreVehicleComprehensive,
} from './scoring';
import { submitGatedAction, type GateOutcome } from '@/lib/agents/governance/gated-actions';
import { bestEffortInTx } from '@/lib/db/best-effort';

// ── Data Collection Interfaces ─────────────────────────────────────────────────

interface VehicleRow {
  id: string;
  vehicle_code: string | null;
  make: string | null;
  model: string | null;
  license_plate: string | null;
  purchase_date: string | null;
  odometer_reading: number | null;
}

interface WoRow {
  vehicle_id: string;
  open_count: number;
  recent_count: number;
}

interface FuelRow {
  vehicle_id: string;
  baseline_l_per_100: number | null;
  recent_l_per_100: number | null;
}

interface ServiceRow {
  vehicle_id: string;
  last_service_date: string | null;
  last_service_odometer: number | null;
}

interface RepairHistoryRow {
  vehicle_id: string;
  subsystem: string;
  completed_at: string;
}

interface TelemetryRow {
  vehicle_id: string;
  coolant_temp_c: number | null;
  oil_pressure_kpa: number | null;
  battery_voltage: number | null;
  transmission_temp_c: number | null;
  engine_hours: number | null;
  dtc_codes: string[] | null;
}

// ── Database Fetchers ──────────────────────────────────────────────────────────

async function fetchVehicles(tenantId: string, vehicleId?: string): Promise<VehicleRow[]> {
  // vehicles.id is TEXT and holds legacy non-uuid ids, so no uuid cast.
  const filter = vehicleId ? `AND id = $2` : '';
  const params = vehicleId ? [vehicleId] : [];
  // Not caught: without the vehicle list there is nothing to score, and an
  // empty list would be reported as a completed run of 0 vehicles.
  return prisma.$queryRawUnsafe<VehicleRow[]>(
    `SELECT id, vehicle_code, make, model, license_plate, purchase_date,
            COALESCE(odometer_reading, 0)::float8 AS odometer_reading
     FROM vehicles
     WHERE tenant_id = $1
       AND deleted_at IS NULL
       AND status NOT IN ('INACTIVE','SOLD')
       ${filter}
     ORDER BY created_at DESC
     LIMIT 500`,
    tenantId,
    ...params,
  );
}

async function fetchWorkOrderStats(tenantId: string): Promise<WoRow[]> {
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  // fleet_work_orders has no tenant_id column - scope via a join against
  // vehicles (which has it) on the shared vehicle_id, matching the same
  // pattern used everywhere else this table needs tenant scoping.
  return prisma.$queryRawUnsafe<WoRow[]>(
    `SELECT
       fwo.vehicle_id::text,
       COUNT(*) FILTER (WHERE fwo.status IN ('OPEN','IN_PROGRESS','PENDING_PARTS'))::int AS open_count,
       COUNT(*) FILTER (WHERE fwo.created_at >= $1::timestamptz)::int                    AS recent_count
     FROM fleet_work_orders fwo
     JOIN vehicles v ON v.id = fwo.vehicle_id::text
     WHERE v.tenant_id = $2
     GROUP BY fwo.vehicle_id`,
    cutoff,
    tenantId,
  ).catch(() => []);
}

async function fetchFuelStats(tenantId: string): Promise<FuelRow[]> {
  const cutoff90 = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const cutoff30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  // fuel_logs.mileage is an odometer reading at each fill-up, not a per-log
  // distance — km driven between fill-ups has to come from the delta against
  // the previous reading for that vehicle (LAG), not a flat SUM(km_driven);
  // that column never existed on this table.
  return prisma.$queryRawUnsafe<FuelRow[]>(
    `WITH deltas AS (
       SELECT vehicle_id, fuel_date, liters,
              GREATEST(mileage - LAG(mileage) OVER (PARTITION BY vehicle_id ORDER BY fuel_date), 0) AS km_driven
       FROM fuel_logs
       WHERE mileage IS NOT NULL AND tenant_id = $3
     )
     SELECT
       vehicle_id::text,
       CASE WHEN SUM(km_driven) FILTER (WHERE fuel_date >= $1::timestamptz AND km_driven > 0) > 0
            THEN ROUND(((SUM(liters) FILTER (WHERE fuel_date >= $1::timestamptz AND km_driven > 0)
                 / SUM(km_driven) FILTER (WHERE fuel_date >= $1::timestamptz AND km_driven > 0)) * 100)::numeric, 2)
            ELSE NULL END AS baseline_l_per_100,
       CASE WHEN SUM(km_driven) FILTER (WHERE fuel_date >= $2::timestamptz AND km_driven > 0) > 0
            THEN ROUND(((SUM(liters) FILTER (WHERE fuel_date >= $2::timestamptz AND km_driven > 0)
                 / SUM(km_driven) FILTER (WHERE fuel_date >= $2::timestamptz AND km_driven > 0)) * 100)::numeric, 2)
            ELSE NULL END AS recent_l_per_100
     FROM deltas
     GROUP BY vehicle_id`,
    cutoff90,
    cutoff30,
    tenantId,
  ).catch(() => []);
}

async function fetchServiceHistory(tenantId: string): Promise<ServiceRow[]> {
  // fleet_lifecycle_events has no odometer, status, or tenant_id column —
  // it's an immutable log, not a workflow with a completion state. Scope
  // via a join against vehicles for the tenant_id it doesn't carry itself.
  return prisma.$queryRawUnsafe<ServiceRow[]>(
    `SELECT DISTINCT ON (fle.vehicle_id)
       fle.vehicle_id::text,
       fle.event_date::TEXT AS last_service_date,
       NULL::float8 AS last_service_odometer
     FROM fleet_lifecycle_events fle
     JOIN vehicles v ON v.id = fle.vehicle_id::text
     WHERE v.tenant_id = $1
       AND fle.event_type IN ('MAINTENANCE','SERVICE','REPAIR')
     ORDER BY fle.vehicle_id, fle.event_date DESC`,
    tenantId,
  ).catch(() => []);
}

async function fetchRepairSubsystemHistory(tenantId: string): Promise<RepairHistoryRow[]> {
  const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  return prisma.$queryRawUnsafe<RepairHistoryRow[]>(
    `SELECT
       fwo.vehicle_id::text,
       COALESCE(fwo.wo_type, 'GENERAL') AS subsystem,
       COALESCE(fwo.end_date, fwo.created_at)::text AS completed_at
     FROM fleet_work_orders fwo
     JOIN vehicles v ON v.id = fwo.vehicle_id::text
     WHERE fwo.created_at >= $1::timestamptz
       AND v.tenant_id = $2
     ORDER BY fwo.created_at DESC`,
    cutoff,
    tenantId,
  ).catch(() => []);
}

async function fetchLatestTelematicsAndDTC(): Promise<TelemetryRow[]> {
  // Query latest telematics readings or diagnostics logs if available
  return prisma.$queryRawUnsafe<TelemetryRow[]>(
    `SELECT DISTINCT ON (vehicle_id)
       vehicle_id::text,
       (payload->'sensors'->>'coolantTempC')::float8       AS coolant_temp_c,
       (payload->'sensors'->>'oilPressureKpa')::float8      AS oil_pressure_kpa,
       (payload->'sensors'->>'batteryVoltage')::float8      AS battery_voltage,
       (payload->'sensors'->>'transmissionTempC')::float8   AS transmission_temp_c,
       (payload->'sensors'->>'engineHours')::float8         AS engine_hours,
       CASE WHEN payload ? 'dtcCodes'
            THEN ARRAY(SELECT jsonb_array_elements_text(payload->'dtcCodes'))
            ELSE ARRAY[]::text[] END                       AS dtc_codes
     FROM telematics_events
     WHERE event_type IN ('CANBUS_TELEMETRY', 'DTC_ALERT', 'DIAGNOSTIC_FRAME')
     ORDER BY vehicle_id, created_at DESC`,
  ).catch(() => []);
}

async function getExistingPredictiveWOs(tenantId: string): Promise<Set<string>> {
  const rows = await prisma.$queryRawUnsafe<{ vehicle_id: string }[]>(
    `SELECT DISTINCT fwo.vehicle_id::text
     FROM fleet_work_orders fwo
     JOIN vehicles v ON v.id = fwo.vehicle_id::text
     WHERE fwo.requested_by = 'Predictive Maintenance Agent'
       AND fwo.status IN ('OPEN','IN_PROGRESS','PENDING_PARTS')
       AND v.tenant_id = $1`,
    tenantId,
  ).catch(() => []);
  return new Set(rows.map((r) => r.vehicle_id));
}

// ── Work Order Proposal ────────────────────────────────────────────────────────
// A CRITICAL vehicle no longer gets a work order written directly: the order
// is proposed through the governance gate (src/lib/agents/governance/
// gated-actions.ts) and created only when the tenant's policy allows L4 or a
// reviewer approves it.
async function proposeWorkOrder(tenantId: string, score: VehicleRiskScore): Promise<GateOutcome> {
  const priority = score.riskLevel === 'CRITICAL' ? 'CRITICAL' : 'HIGH';
  const title = `[Predictive Maintenance] ${score.make ?? ''} ${score.model ?? ''} — ${score.riskLevel} Risk`;

  const dtcList = score.factors.activeDtcCodes?.length > 0
    ? `Active DTC Faults: ${score.factors.activeDtcCodes.join(', ')} (${score.factors.dtcSeveritySummary})\n`
    : '';

  const sensorAlerts = score.factors.sensorWarningList?.length > 0
    ? `Sensor Telemetry Alerts: ${score.factors.sensorWarningList.join('; ')}\n`
    : '';

  const description =
    `${title}\n\n` +
    `Auto-generated by 9-Signal Predictive Maintenance Agent (Score: ${score.riskScore.toFixed(3)}).\n` +
    `Risk Level: ${score.riskLevel} | Predicted Failure Window: ${score.predictedFailureWindow}\n` +
    `Primary Trigger: ${score.primaryFailureReason ?? 'Multi-factor degradation'}\n` +
    `Action: ${score.recommendedAction}\n` +
    dtcList +
    sensorAlerts +
    `Subsystem RUL: Powertrain: ${score.factors.subsystemRUL?.powertrainPct ?? 100}% | ` +
    `Brakes: ${score.factors.subsystemRUL?.brakingPct ?? 100}% | ` +
    `Electrical: ${score.factors.subsystemRUL?.electricalPct ?? 100}% | ` +
    `HVAC: ${score.factors.subsystemRUL?.hvacPct ?? 100}%\n` +
    `Service Overdue: ${score.factors.serviceOverdueDays} days / ${score.factors.serviceOverdueKm} km | ` +
    `Fuel Anomaly Score: ${Math.round(score.factors.fuelAnomalyScore * 100)}%`;

  return submitGatedAction(tenantId, {
    agentId:     'predictive-maintenance',
    entityType:  'VEHICLE',
    entityId:    score.vehicleId,
    actionType:  'CREATE_PREDICTIVE_WORK_ORDER',
    title,
    description,
    payload:     { vehicleId: score.vehicleId, description, priority, riskScore: score.riskScore },
  });
}

// ── Upsert Granular Risk Score ─────────────────────────────────────────────────
async function upsertRiskScore(score: VehicleRiskScore, runId: string, woId?: string | null): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO fleet_risk_scores (
       vehicle_id, vehicle_code, make, model, license_plate,
       risk_score, risk_level, factors, recommended_action,
       predicted_failure_window, auto_work_order_id, agent_run_id, scored_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11::uuid,$12::uuid,NOW())
     ON CONFLICT (vehicle_id) DO UPDATE SET
       vehicle_code = EXCLUDED.vehicle_code,
       make = EXCLUDED.make,
       model = EXCLUDED.model,
       license_plate = EXCLUDED.license_plate,
       risk_score = EXCLUDED.risk_score,
       risk_level = EXCLUDED.risk_level,
       factors = EXCLUDED.factors,
       recommended_action = EXCLUDED.recommended_action,
       predicted_failure_window = EXCLUDED.predicted_failure_window,
       auto_work_order_id = COALESCE(EXCLUDED.auto_work_order_id, fleet_risk_scores.auto_work_order_id),
       agent_run_id = EXCLUDED.agent_run_id,
       scored_at = NOW()`,
    score.vehicleId,
    score.vehicleCode,
    score.make,
    score.model,
    score.licensePlate,
    score.riskScore,
    score.riskLevel,
    JSON.stringify(score.factors),
    score.recommendedAction,
    score.predictedFailureWindow,
    woId ?? null,
    runId,
  );
}

// ── Agent Runner Implementation ────────────────────────────────────────────────
async function run(event: AgentEvent): Promise<AgentRunResult> {
  const started = Date.now();
  // Under the orchestrator, which owns the agent_runs row, run_id is set and
  // this agent leaves the row alone. Called directly (e.g. the eval runner),
  // it logs its own.
  const runId = event.run_id ?? crypto.randomUUID();
  const ownsRunRow = !event.run_id;

  if (ownsRunRow) await prisma.$executeRawUnsafe(
    `INSERT INTO agent_runs (id, agent_id, tenant_id, event_type, entity_id, status, created_at)
     VALUES ($1::uuid,'predictive-maintenance',$2,$3,$4,'RUNNING',NOW())`,
    runId,
    event.tenant_id,
    event.event_type,
    event.entity_id ?? null,
  ).catch(() => {});

  const [
    vehicles,
    woStats,
    fuelStats,
    serviceHistory,
    repairHistory,
    telemetryData,
    existingPredWOs,
  ] = await Promise.all([
    fetchVehicles(event.tenant_id, event.entity_id),
    fetchWorkOrderStats(event.tenant_id),
    fetchFuelStats(event.tenant_id),
    fetchServiceHistory(event.tenant_id),
    fetchRepairSubsystemHistory(event.tenant_id),
    fetchLatestTelematicsAndDTC(),
    getExistingPredictiveWOs(event.tenant_id),
  ]);

  // Build lookup maps
  const woMap         = new Map(woStats.map((r) => [r.vehicle_id, r]));
  const fuelMap       = new Map(fuelStats.map((r) => [r.vehicle_id, r]));
  const serviceMap    = new Map(serviceHistory.map((r) => [r.vehicle_id, r]));
  const telemetryMap  = new Map(telemetryData.map((r) => [r.vehicle_id, r]));

  // Group repair history by vehicle
  const repairMap = new Map<string, HistoricalRepairRecord[]>();
  for (const rep of repairHistory) {
    const list = repairMap.get(rep.vehicle_id) ?? [];
    let sub: HistoricalRepairRecord['subsystem'] = 'GENERAL';
    const cat = rep.subsystem.toUpperCase();
    if (cat.includes('BRAKE')) sub = 'BRAKES';
    else if (cat.includes('ENGINE') || cat.includes('TRANS') || cat.includes('POWERTRAIN')) sub = 'POWERTRAIN';
    else if (cat.includes('ELEC') || cat.includes('BATTERY')) sub = 'ELECTRICAL';
    else if (cat.includes('AC') || cat.includes('HVAC') || cat.includes('COOLING')) sub = 'HVAC';
    else if (cat.includes('SUSPENSION') || cat.includes('TIRE')) sub = 'SUSPENSION';

    list.push({ subsystem: sub, completedAt: rep.completed_at });
    repairMap.set(rep.vehicle_id, list);
  }

  // Fleet-wide average WOs per 90 days
  const totalWo90 = woStats.reduce((s, r) => s + Number(r.recent_count ?? 0), 0);
  const fleetAvgWo = vehicles.length > 0 ? totalWo90 / vehicles.length : 0;

  const now = Date.now();
  const scores: VehicleRiskScore[] = [];
  let actionsCreated = 0;

  for (const v of vehicles) {
    const wo      = woMap.get(v.id);
    const fuel    = fuelMap.get(v.id);
    const svc     = serviceMap.get(v.id);
    const telem   = telemetryMap.get(v.id);
    const repairs = repairMap.get(v.id) ?? [];

    // Service overdue calculation
    const lastSvcDate = svc?.last_service_date ? new Date(svc.last_service_date) : null;
    const daysSinceLastService = lastSvcDate
      ? Math.floor((now - lastSvcDate.getTime()) / (1000 * 60 * 60 * 24))
      : SERVICE_INTERVAL_DAYS;

    const currentOdometer = Number(v.odometer_reading ?? 0);
    const lastSvcOdometer = Number(svc?.last_service_odometer ?? 0);
    const kmSinceLastService = Math.max(currentOdometer - lastSvcOdometer, 0);

    const sensors: SensorInputs = {
      coolantTempC: telem?.coolant_temp_c ?? undefined,
      oilPressureKpa: telem?.oil_pressure_kpa ?? undefined,
      batteryVoltage: telem?.battery_voltage ?? undefined,
      transmissionTempC: telem?.transmission_temp_c ?? undefined,
    };

    const input: ComprehensiveVehicleInput = {
      id:                   v.id,
      vehicleCode:          v.vehicle_code ?? '',
      make:                 v.make ?? '',
      model:                v.model ?? '',
      licensePlate:         v.license_plate ?? '',
      purchaseDate:         v.purchase_date,
      odometerReading:      currentOdometer,
      daysSinceLastService,
      kmSinceLastService,
      baselineFuelLper100:   fuel ? Number(fuel.baseline_l_per_100) : null,
      recentFuelLper100:     fuel ? Number(fuel.recent_l_per_100)   : null,
      openWorkOrders:        Number(wo?.open_count ?? 0),
      workOrdersLast90Days:  Number(wo?.recent_count ?? 0),
      historicalRepairs:     repairs,
      activeDtcCodes:        telem?.dtc_codes ?? [],
      sensors,
      engineOperatingHours:  telem?.engine_hours ?? null,
    };

    const score = scoreVehicleComprehensive(input, fleetAvgWo);
    scores.push(score);

    // fleet_work_orders.vehicle_id is still a native uuid column, but
    // vehicles.id isn't guaranteed to be — some rows in this fleet carry
    // legacy non-uuid string ids (e.g. "veh-a1-..."). Those vehicles can
    // still get a persisted risk score (fleet_risk_scores.vehicle_id is now
    // TEXT, matching vehicles.id) - they just can't get an auto-created work
    // order without corrupting that write, so only that half stays gated.
    let woId: string | null = null;
    if (isUuid(v.id) && score.riskLevel === 'CRITICAL' && !existingPredWOs.has(v.id)) {
      // In a savepoint: one vehicle's failed proposal must not abort the
      // run (and the risk scores of every other vehicle) with it.
      const gate = await bestEffortInTx(prisma, 'predictive-maintenance.propose-work-order', () =>
        proposeWorkOrder(event.tenant_id, score));
      if (gate?.outcome === 'EXECUTED' && gate.result.ok) {
        woId = String(gate.result.detail.workOrderId);
        actionsCreated++;
      } else if (gate?.outcome === 'QUEUED') {
        actionsCreated++;
      }
    }

    await upsertRiskScore(score, runId, woId);
  }

  const durationMs = Date.now() - started;

  if (ownsRunRow) await prisma.$executeRawUnsafe(
    `UPDATE agent_runs SET
       status='COMPLETED', items_processed=$1, actions_created=$2,
       duration_ms=$3, output=$4::jsonb
     WHERE id=$5::uuid`,
    scores.length,
    actionsCreated,
    durationMs,
    JSON.stringify({ summary: buildSummary(scores), scored: scores.length }),
    runId,
  ).catch(() => {});

  return {
    agentId:        'predictive-maintenance',
    tenantId:       event.tenant_id,
    eventType:      event.event_type,
    entityId:       event.entity_id,
    status:         'COMPLETED',
    durationMs,
    itemsProcessed: scores.length,
    actionsCreated,
    output: {
      summary: buildSummary(scores),
      scores,
    },
  };
}

function buildSummary(scores: VehicleRiskScore[]) {
  return {
    total:    scores.length,
    critical: scores.filter((s) => s.riskLevel === 'CRITICAL').length,
    high:     scores.filter((s) => s.riskLevel === 'HIGH').length,
    medium:   scores.filter((s) => s.riskLevel === 'MEDIUM').length,
    low:      scores.filter((s) => s.riskLevel === 'LOW').length,
    avgScore: scores.length > 0
      ? parseFloat((scores.reduce((a, s) => a + s.riskScore, 0) / scores.length).toFixed(3))
      : 0,
  };
}

const SERVICE_INTERVAL_DAYS = 90;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

export const PREDICTIVE_MAINTENANCE_AGENT: AgentDefinition = {
  id:          'predictive-maintenance',
  name:        'Predictive Maintenance Agent',
  description: '9-factor failure estimation engine analyzing DTCs, sensors, engine hours, thermal stress, repair history, repeat faults, and component RUL.',
  version:     '2.0.0',
  agentType:   'BATCH',
  subscribedEvents: [
    'vehicle.odometer_updated',
    'vehicle.fuel_log_added',
    'vehicle.work_order_created',
    'manual.trigger',
    'schedule.nightly',
  ],
  supportsEntityScan: true,
  run,
};
