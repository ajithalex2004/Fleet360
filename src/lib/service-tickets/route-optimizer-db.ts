/**
 * Server-side PostgreSQL repository & orchestration service for Field Service
 * Multi-Stop Road-Network Route Optimization (Phase 2B — PR 8).
 *
 * Bridges Fleet360's RoutingIntelligenceService (`computeDistanceMatrix`:
 * Google Routes -> Mapbox -> OSRM -> Haversine fallback) with our pure
 * Skill + Shift + Territory + Time-Window VRPTW solver (`solveFsmMultiStopRoutes`),
 * persisting DRAFT plans and atomically committing stops into `fsm_work_visits`.
 */

import type { TxClient } from '@/lib/rls';
import { computeDistanceMatrix, type LatLng } from '@/lib/logistics/distance-matrix';
import { getCertificationStatus } from './workforce';
import { WorkforceError, listTechnicians, listTerritories } from './workforce-db';
import {
  ROUTE_OBJECTIVES,
  solveFsmMultiStopRoutes,
  type FsmRoutePlanRecord,
  type FsmRoutePlanStopRecord,
  type RouteObjective,
  type RoutePlanStatus,
  type RouteSolverJob,
  type RouteSolverTechnician,
  type TimeBlockMin,
  type UnassignedRouteJob,
} from './route-optimizer';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertUuid(v: unknown, label: string): string {
  const s = String(v ?? '').trim();
  if (!UUID_RE.test(s)) throw new WorkforceError(`Invalid ${label} ID.`, 400);
  return s;
}

function optUuid(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  return UUID_RE.test(s) ? s : null;
}

function assertPlanDate(v: unknown): string {
  const s = String(v ?? '').trim().slice(0, 10);
  if (!DATE_RE.test(s)) throw new WorkforceError('planDate must be formatted YYYY-MM-DD.', 400);
  return s;
}

function minutesToIsoOnDay(planDate: string, minsFromMidnight: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minsFromMidnight)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${planDate}T${hh}:${mm}:00.000Z`;
}

function isoToMinutesOnDay(iso: string | null, planDate: string): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dayStart = new Date(`${planDate}T00:00:00.000Z`).getTime();
  const diffMins = Math.round((d.getTime() - dayStart) / 60_000);
  if (diffMins < 0 || diffMins > 1440) return null;
  return diffMins;
}

// ── Row Mappers ──────────────────────────────────────────────────────────────

interface PlanRow {
  id: string;
  tenant_id: string;
  plan_date: string;
  name: string;
  status: string;
  objective: string;
  matrix_provider: string;
  territory_id: string | null;
  territory_name: string | null;
  technicians_used: number;
  stops_assigned: number;
  stops_unassigned: number;
  total_distance_km: string | number;
  total_drive_mins: number;
  total_work_mins: number;
  distance_saved_km: string | number;
  distance_saved_pct: string | number;
  unassigned_json: unknown;
  committed_at: string | null;
  committed_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface StopRow {
  id: string;
  route_plan_id: string;
  technician_id: string;
  technician_name: string;
  technician_code: string;
  ticket_id: string;
  ticket_readable_id: string | null;
  ticket_title: string | null;
  ticket_priority: string | null;
  visit_id: string | null;
  stop_sequence: number;
  site_name: string | null;
  site_address: string | null;
  latitude: string | number;
  longitude: string | number;
  leg_distance_km: string | number;
  leg_drive_mins: number;
  estimated_work_mins: number;
  planned_arrival_at: string;
  planned_departure_at: string;
  window_start_at: string | null;
  window_end_at: string | null;
  on_time: boolean;
  late_mins: number;
  route_polyline: unknown;
}

function mapPlanRow(r: PlanRow): FsmRoutePlanRecord {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    planDate: r.plan_date.slice(0, 10),
    name: r.name,
    status: (r.status as RoutePlanStatus) || 'DRAFT',
    objective: (r.objective as RouteObjective) || 'balanced',
    matrixProvider: r.matrix_provider || 'haversine',
    territoryId: r.territory_id,
    territoryName: r.territory_name,
    techniciansUsed: Number(r.technicians_used ?? 0),
    stopsAssigned: Number(r.stops_assigned ?? 0),
    stopsUnassigned: Number(r.stops_unassigned ?? 0),
    totalDistanceKm: Number(r.total_distance_km ?? 0),
    totalDriveMins: Number(r.total_drive_mins ?? 0),
    totalWorkMins: Number(r.total_work_mins ?? 0),
    distanceSavedKm: Number(r.distance_saved_km ?? 0),
    distanceSavedPct: Number(r.distance_saved_pct ?? 0),
    unassigned: Array.isArray(r.unassigned_json) ? (r.unassigned_json as UnassignedRouteJob[]) : [],
    committedAt: r.committed_at,
    committedBy: r.committed_by,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapStopRow(r: StopRow): FsmRoutePlanStopRecord {
  return {
    id: r.id,
    routePlanId: r.route_plan_id,
    technicianId: r.technician_id,
    technicianName: r.technician_name,
    technicianCode: r.technician_code,
    ticketId: r.ticket_id,
    ticketReadableId: r.ticket_readable_id,
    ticketTitle: r.ticket_title,
    ticketPriority: r.ticket_priority,
    visitId: r.visit_id,
    stopSequence: Number(r.stop_sequence),
    siteName: r.site_name,
    siteAddress: r.site_address,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    legDistanceKm: Number(r.leg_distance_km ?? 0),
    legDriveMins: Number(r.leg_drive_mins ?? 0),
    estimatedWorkMins: Number(r.estimated_work_mins ?? 60),
    plannedArrivalAt: r.planned_arrival_at,
    plannedDepartureAt: r.planned_departure_at,
    windowStartAt: r.window_start_at,
    windowEndAt: r.window_end_at,
    onTime: Boolean(r.on_time),
    lateMins: Number(r.late_mins ?? 0),
    routePolyline: Array.isArray(r.route_polyline) ? (r.route_polyline as Array<[number, number]>) : null,
  };
}

export async function listRoutePlans(
  tx: TxClient,
  tenantId: string,
  filters?: { date?: string; status?: string; limit?: number },
): Promise<FsmRoutePlanRecord[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.date && DATE_RE.test(filters.date.slice(0, 10))) {
    params.push(filters.date.slice(0, 10));
    extra += ` AND rp.plan_date = $${params.length}::date`;
  }
  if (filters?.status) {
    params.push(filters.status.toUpperCase());
    extra += ` AND rp.status = $${params.length}`;
  }
  const limit = Math.max(1, Math.min(100, Math.floor(filters?.limit ?? 30)));
  params.push(limit);

  const rows = await tx.$queryRawUnsafe<PlanRow[]>(
    `SELECT rp.id::text, rp.tenant_id, rp.plan_date::text, rp.name, rp.status,
            rp.objective, rp.matrix_provider, rp.territory_id::text,
            tr.name AS territory_name,
            rp.technicians_used, rp.stops_assigned, rp.stops_unassigned,
            rp.total_distance_km, rp.total_drive_mins, rp.total_work_mins,
            rp.distance_saved_km, rp.distance_saved_pct, rp.unassigned_json,
            rp.committed_at::text, rp.committed_by, rp.created_by,
            rp.created_at::text, rp.updated_at::text
       FROM fsm_route_plans rp
       LEFT JOIN fsm_territories tr ON tr.id = rp.territory_id AND tr.tenant_id = rp.tenant_id
      WHERE rp.tenant_id = $1${extra}
      ORDER BY rp.plan_date DESC, rp.created_at DESC
      LIMIT $${params.length}`,
    ...params,
  );
  return rows.map(mapPlanRow);
}

export async function getRoutePlan(
  tx: TxClient,
  tenantId: string,
  planId: string,
): Promise<FsmRoutePlanRecord> {
  const id = assertUuid(planId, 'route plan');
  const [planRow] = await tx.$queryRawUnsafe<PlanRow[]>(
    `SELECT rp.id::text, rp.tenant_id, rp.plan_date::text, rp.name, rp.status,
            rp.objective, rp.matrix_provider, rp.territory_id::text,
            tr.name AS territory_name,
            rp.technicians_used, rp.stops_assigned, rp.stops_unassigned,
            rp.total_distance_km, rp.total_drive_mins, rp.total_work_mins,
            rp.distance_saved_km, rp.distance_saved_pct, rp.unassigned_json,
            rp.committed_at::text, rp.committed_by, rp.created_by,
            rp.created_at::text, rp.updated_at::text
       FROM fsm_route_plans rp
       LEFT JOIN fsm_territories tr ON tr.id = rp.territory_id AND tr.tenant_id = rp.tenant_id
      WHERE rp.tenant_id = $1 AND rp.id = $2::uuid`,
    tenantId,
    id,
  );
  if (!planRow) throw new WorkforceError('Route plan not found.', 404);

  const stopRows = await tx.$queryRawUnsafe<StopRow[]>(
    `SELECT s.id::text, s.route_plan_id::text, s.technician_id::text,
            t.full_name AS technician_name, t.employee_code AS technician_code,
            s.ticket_id::text, st.readable_id AS ticket_readable_id,
            st.title AS ticket_title, st.priority AS ticket_priority,
            s.visit_id::text, s.stop_sequence, s.site_name, s.site_address,
            s.latitude, s.longitude, s.leg_distance_km, s.leg_drive_mins,
            s.estimated_work_mins, s.planned_arrival_at::text, s.planned_departure_at::text,
            s.window_start_at::text, s.window_end_at::text, s.on_time, s.late_mins,
            s.route_polyline
       FROM fsm_route_plan_stops s
       JOIN fsm_technicians t ON t.id = s.technician_id AND t.tenant_id = s.tenant_id
       LEFT JOIN service_tickets st ON st.id = s.ticket_id AND st.tenant_id = s.tenant_id
      WHERE s.tenant_id = $1 AND s.route_plan_id = $2::uuid
      ORDER BY t.full_name ASC, s.stop_sequence ASC`,
    tenantId,
    id,
  );

  return {
    ...mapPlanRow(planRow),
    stops: stopRows.map(mapStopRow),
  };
}

// ── Optimize & Persist Draft Route Plan ──────────────────────────────────────

export async function generateOptimizedRoutePlan(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<FsmRoutePlanRecord> {
  const planDate = assertPlanDate(body.planDate ?? new Date().toISOString().slice(0, 10));
  const rawObjective = String(body.objective ?? 'balanced').toLowerCase();
  const objective: RouteObjective = (ROUTE_OBJECTIVES as readonly string[]).includes(rawObjective)
    ? (rawObjective as RouteObjective)
    : 'balanced';
  const territoryId = optUuid(body.territoryId);
  const requestedTechIds = Array.isArray(body.technicianIds)
    ? body.technicianIds.map(String).filter((x) => UUID_RE.test(x))
    : [];
  const requestedTicketIds = Array.isArray(body.ticketIds)
    ? body.ticketIds.map(String).filter((x) => UUID_RE.test(x))
    : [];
  const defaultWorkMins = Math.max(15, Math.min(480, Math.round(Number(body.defaultWorkMins ?? 60) || 60)));
  const shiftStartHour = Math.max(0, Math.min(20, Math.floor(Number(body.shiftStartHour ?? 8) || 8)));
  const shiftEndHour = Math.max(shiftStartHour + 2, Math.min(23, Math.floor(Number(body.shiftEndHour ?? 18) || 18)));
  const preferredProvider =
    body.provider === 'google' || body.provider === 'mapbox' || body.provider === 'osrm' || body.provider === 'haversine'
      ? body.provider
      : undefined;

  const [allTechs, territories] = await Promise.all([
    listTechnicians(tx, tenantId, { activeOnly: true }),
    listTerritories(tx, tenantId),
  ]);
  const territoryById = new Map(territories.map((tr) => [tr.id, tr]));

  // Filter eligible active technicians
  const filteredTechs = allTechs
    .filter((t) => t.availabilityStatus !== 'ON_LEAVE')
    .filter((t) => (requestedTechIds.length === 0 ? true : requestedTechIds.includes(t.id)))
    .filter((t) =>
      !territoryId || t.territories.length === 0 || t.territories.some((tt) => tt.territoryId === territoryId),
    );

  if (filteredTechs.length === 0) {
    throw new WorkforceError('No eligible active technicians found for route optimization.', 400);
  }

  // Load shifts / leave blocks for planDate
  const dayStartIso = `${planDate}T00:00:00.000Z`;
  const dayEndIso = `${planDate}T23:59:59.999Z`;
  const techIds = filteredTechs.map((t) => t.id);

  const shiftRows = await tx.$queryRawUnsafe<
    Array<{ technician_id: string; entry_type: string; starts_at: string; ends_at: string }>
  >(
    `SELECT technician_id::text, entry_type, starts_at::text, ends_at::text
       FROM fsm_technician_shifts
      WHERE tenant_id = $1
        AND technician_id = ANY($2::uuid[])
        AND ends_at >= $3::timestamptz
        AND starts_at <= $4::timestamptz`,
    tenantId,
    techIds,
    dayStartIso,
    dayEndIso,
  );

  // Load target open/scheduled tickets with site coordinates
  // $1 = tenantId, $2 = planDate (used by LATERAL visit subquery); extra filters start at $3.
  const ticketParams: unknown[] = [tenantId, planDate];
  let ticketExtra = '';
  if (requestedTicketIds.length > 0) {
    ticketParams.push(requestedTicketIds);
    ticketExtra += ` AND st.id = ANY($${ticketParams.length}::uuid[])`;
  } else {
    ticketExtra += ` AND st.status NOT IN ('Resolved', 'Completed', 'Closed', 'Rejected')`;
    if (territoryId) {
      ticketParams.push(territoryId);
      ticketExtra += ` AND (st.territory_id IS NULL OR st.territory_id = $${ticketParams.length}::uuid)`;
    }
  }

  const ticketRows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      readable_id: string | null;
      title: string;
      priority: string;
      territory_id: string | null;
      site_name: string | null;
      site_address: string | null;
      site_lat: string | number | null;
      site_lng: string | number | null;
      scheduled_start_at: string | null;
      scheduled_end_at: string | null;
      custom_fields: unknown;
      existing_visit_id: string | null;
      existing_visit_dur: number | null;
      arrival_window_start: string | null;
      arrival_window_end: string | null;
    }>
  >(
    `SELECT st.id::text, st.readable_id, st.title, st.priority,
            st.territory_id::text,
            cs.name AS site_name, cs.address AS site_address,
            cs.latitude AS site_lat, cs.longitude AS site_lng,
            st.scheduled_start_at::text, st.scheduled_end_at::text,
            st.custom_fields,
            v.id::text AS existing_visit_id,
            v.estimated_duration_mins AS existing_visit_dur,
            v.arrival_window_start::text, v.arrival_window_end::text
       FROM service_tickets st
       LEFT JOIN customer_sites cs ON cs.id = st.customer_site_id AND cs.deleted_at IS NULL
       LEFT JOIN LATERAL (
         SELECT id, estimated_duration_mins, arrival_window_start, arrival_window_end
           FROM fsm_work_visits
          WHERE tenant_id = st.tenant_id AND ticket_id = st.id
            AND status IN ('SCHEDULED', 'DISPATCHED')
            AND scheduled_start_at::date = $2::date
          ORDER BY visit_number DESC
          LIMIT 1
       ) v ON TRUE
      WHERE st.tenant_id = $1 AND st.deleted_at IS NULL${ticketExtra}
      ORDER BY CASE st.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
               st.created_at ASC
      LIMIT 40`,
    ...ticketParams,
  );

  if (ticketRows.length === 0) {
    throw new WorkforceError('No open work orders found to route for this date/filter.', 400);
  }

  // Fallback city anchor (Dubai center) only if a tech/site has neither GPS nor territory centroid
  const defaultAnchor = { lat: 25.2048, lng: 55.2708 };

  const matrixPoints: LatLng[] = [];
  const now = new Date();
  const solverTechs: RouteSolverTechnician[] = [];

  for (const tech of filteredTechs) {
    const primaryTerr = tech.territories.find((tt) => tt.isPrimary) ?? tech.territories[0];
    const terr = primaryTerr ? territoryById.get(primaryTerr.territoryId) : undefined;
    const lat = tech.location?.latitude ?? tech.homeBaseLat ?? terr?.centerLat ?? defaultAnchor.lat;
    const lng = tech.location?.longitude ?? tech.homeBaseLng ?? terr?.centerLng ?? defaultAnchor.lng;
    const matrixIndex = matrixPoints.length;
    matrixPoints.push({ latitude: lat, longitude: lng });

    const techShifts = shiftRows.filter((s) => s.technician_id === tech.id);
    const blockedWindows: TimeBlockMin[] = [];
    let shiftStartMin = shiftStartHour * 60;
    let shiftEndMin = shiftEndHour * 60;

    for (const sh of techShifts) {
      const sMin = isoToMinutesOnDay(sh.starts_at, planDate) ?? 0;
      const eMin = isoToMinutesOnDay(sh.ends_at, planDate) ?? 1440;
      if (sh.entry_type === 'LEAVE' || sh.entry_type === 'BLOCKED') {
        blockedWindows.push({ startMin: sMin, endMin: eMin });
      } else if (sh.entry_type === 'SHIFT') {
        shiftStartMin = Math.max(0, sMin);
        shiftEndMin = Math.min(1440, eMin);
      }
    }

    const validSkills = tech.skills
      .filter((sk) => !sk.isCertification || getCertificationStatus(sk, now).status !== 'EXPIRED')
      .map((sk) => sk.skillCode.toUpperCase());

    solverTechs.push({
      technicianId: tech.id,
      fullName: tech.fullName,
      employeeCode: tech.employeeCode,
      startMatrixIndex: matrixIndex,
      startLat: lat,
      startLng: lng,
      shiftStartMin,
      shiftEndMin,
      maxDailyJobs: tech.maxDailyJobs,
      validSkills,
      territoryIds: tech.territories.map((tt) => tt.territoryId),
      primaryTerritoryId: primaryTerr?.territoryId ?? null,
      hourlyCostRate: tech.hourlyCostRate,
      blockedWindows,
    });
  }

  const solverJobs: RouteSolverJob[] = [];
  for (let i = 0; i < ticketRows.length; i++) {
    const t = ticketRows[i];
    const terr = t.territory_id ? territoryById.get(t.territory_id) : undefined;
    const lat =
      t.site_lat !== null
        ? Number(t.site_lat)
        : terr?.centerLat !== null && terr?.centerLat !== undefined
          ? terr.centerLat
          : defaultAnchor.lat + ((i % 5) - 2) * 0.015;
    const lng =
      t.site_lng !== null
        ? Number(t.site_lng)
        : terr?.centerLng !== null && terr?.centerLng !== undefined
          ? terr.centerLng
          : defaultAnchor.lng + (Math.floor(i / 5) - 1) * 0.015;

    const matrixIndex = matrixPoints.length;
    matrixPoints.push({ latitude: lat, longitude: lng });

    const cf = t.custom_fields && typeof t.custom_fields === 'object' ? (t.custom_fields as Record<string, unknown>) : {};
    const requiredSkills = Array.isArray(cf.requiredSkills)
      ? cf.requiredSkills.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
      : [];

    solverJobs.push({
      ticketId: t.id,
      ticketReadableId: t.readable_id,
      ticketTitle: t.title,
      priority: t.priority || 'Medium',
      visitId: t.existing_visit_id,
      siteName: t.site_name,
      siteAddress: t.site_address,
      matrixIndex,
      latitude: lat,
      longitude: lng,
      estimatedWorkMins: t.existing_visit_dur ?? defaultWorkMins,
      requiredSkills,
      territoryId: t.territory_id,
      windowStartMin: isoToMinutesOnDay(t.arrival_window_start, planDate),
      windowEndMin: isoToMinutesOnDay(t.arrival_window_end, planDate),
    });
  }

  // Compute road-network distance & duration matrix via Fleet360 RoutingIntelligenceService
  let matrix;
  try {
    matrix = await computeDistanceMatrix(matrixPoints, {
      provider: preferredProvider,
      tier: 'HISTORICAL_TRAVEL_TIME',
      detourFactor: 1.3,
      avgSpeedKmh: 45,
    });
  } catch {
    matrix = await computeDistanceMatrix(matrixPoints, {
      provider: 'haversine',
      detourFactor: 1.3,
      avgSpeedKmh: 45,
    });
  }

  const solved = solveFsmMultiStopRoutes({
    planDate,
    distances: matrix.distances,
    durations: matrix.durations,
    technicians: solverTechs,
    jobs: solverJobs,
    objective,
  });

  const planName =
    String(body.name ?? '').trim().slice(0, 140) ||
    `Route Plan ${planDate} (${objective.toUpperCase()})`;

  const [insertedPlan] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO fsm_route_plans (
       tenant_id, plan_date, name, status, objective, matrix_provider, territory_id,
       technicians_used, stops_assigned, stops_unassigned,
       total_distance_km, total_drive_mins, total_work_mins,
       distance_saved_km, distance_saved_pct, unassigned_json, created_by
     ) VALUES (
       $1, $2::date, $3, 'DRAFT', $4, $5, $6::uuid,
       $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16
     ) RETURNING id::text`,
    tenantId,
    planDate,
    planName,
    objective,
    matrix.provider,
    territoryId,
    solved.summary.techniciansUsed,
    solved.summary.stopsAssigned,
    solved.summary.stopsUnassigned,
    solved.summary.totalDistanceKm,
    solved.summary.totalDriveMins,
    solved.summary.totalWorkMins,
    solved.summary.distanceSavedKm,
    solved.summary.distanceSavedPct,
    JSON.stringify(solved.unassigned),
    actor,
  );

  for (const route of solved.routes) {
    for (const stop of route.stops) {
      const arrivalIso = minutesToIsoOnDay(planDate, stop.arriveMin);
      const departIso = minutesToIsoOnDay(planDate, stop.departMin);
      const winStartIso = stop.windowStartMin !== null ? minutesToIsoOnDay(planDate, stop.windowStartMin) : null;
      const winEndIso = stop.windowEndMin !== null ? minutesToIsoOnDay(planDate, stop.windowEndMin) : null;
      // Store full technician polyline on stop 1 so the map can render every technician's route in 1 pass
      const polyJson = stop.stopSequence === 1 ? JSON.stringify(route.polyline) : null;

      await tx.$executeRawUnsafe(
        `INSERT INTO fsm_route_plan_stops (
           tenant_id, route_plan_id, technician_id, ticket_id, visit_id,
           stop_sequence, site_name, site_address, latitude, longitude,
           leg_distance_km, leg_drive_mins, estimated_work_mins,
           planned_arrival_at, planned_departure_at,
           window_start_at, window_end_at, on_time, late_mins, route_polyline
         ) VALUES (
           $1, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14::timestamptz, $15::timestamptz,
           $16::timestamptz, $17::timestamptz, $18, $19, $20::jsonb
         )`,
        tenantId,
        insertedPlan.id,
        route.technicianId,
        stop.ticketId,
        stop.visitId,
        stop.stopSequence,
        stop.siteName,
        stop.siteAddress,
        stop.latitude,
        stop.longitude,
        stop.legDistanceKm,
        stop.legDriveMins,
        stop.estimatedWorkMins,
        arrivalIso,
        departIso,
        winStartIso,
        winEndIso,
        stop.onTime,
        stop.lateMins,
        polyJson,
      );
    }
  }

  return getRoutePlan(tx, tenantId, insertedPlan.id);
}

/**
 * Atomically commits a DRAFT route plan to the live Dispatch Board:
 *   - Creates or reschedules `fsm_work_visits` for every sequenced stop
 *   - Assigns the technician as `LEAD` in `fsm_visit_crew`
 *   - Updates `service_tickets` (`primary_technician_id`, scheduled window, status='Assigned')
 *   - Marks `fsm_route_plans.status = 'COMMITTED'`
 */
export async function commitRoutePlan(
  tx: TxClient,
  tenantId: string,
  actor: string,
  planId: string,
): Promise<{ plan: FsmRoutePlanRecord; visitsCreated: number; visitsUpdated: number }> {
  const plan = await getRoutePlan(tx, tenantId, planId);
  if (plan.status === 'COMMITTED') {
    throw new WorkforceError('This route plan has already been committed.', 409);
  }
  if (plan.status === 'CANCELLED') {
    throw new WorkforceError('Cancelled route plans cannot be committed.', 409);
  }
  const stops = plan.stops ?? [];
  if (stops.length === 0) {
    throw new WorkforceError('Route plan has no stops to commit.', 400);
  }

  let visitsCreated = 0;
  let visitsUpdated = 0;

  for (const stop of stops) {
    let visitId = stop.visitId;
    if (visitId) {
      const updated = await tx.$executeRawUnsafe(
        `UPDATE fsm_work_visits
            SET scheduled_start_at = $3::timestamptz,
                scheduled_end_at = $4::timestamptz,
                estimated_duration_mins = $5,
                status = CASE WHEN status = 'SCHEDULED' THEN 'DISPATCHED' ELSE status END,
                dispatch_notes = COALESCE(dispatch_notes, $6),
                updated_at = NOW()
          WHERE tenant_id = $1 AND id = $2::uuid AND status IN ('SCHEDULED', 'DISPATCHED')`,
        tenantId,
        visitId,
        stop.plannedArrivalAt,
        stop.plannedDepartureAt,
        stop.estimatedWorkMins,
        `Optimized Stop #${stop.stopSequence} (${plan.name})`,
      );
      if (updated > 0) {
        visitsUpdated++;
      } else {
        visitId = null;
      }
    }

    if (!visitId) {
      const [numRow] = await tx.$queryRawUnsafe<Array<{ next_num: number }>>(
        `SELECT COALESCE(MAX(visit_number), 0) + 1 AS next_num
           FROM fsm_work_visits
          WHERE tenant_id = $1 AND ticket_id = $2::uuid`,
        tenantId,
        stop.ticketId,
      );
      const visitNumber = Number(numRow?.next_num ?? 1);
      const [insVisit] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO fsm_work_visits (
           tenant_id, ticket_id, visit_number, status,
           scheduled_start_at, scheduled_end_at,
           arrival_window_start, arrival_window_end,
           estimated_duration_mins, dispatch_notes, created_by
         ) VALUES (
           $1, $2::uuid, $3, 'DISPATCHED',
           $4::timestamptz, $5::timestamptz,
           $6::timestamptz, $7::timestamptz,
           $8, $9, $10
         ) RETURNING id::text`,
        tenantId,
        stop.ticketId,
        visitNumber,
        stop.plannedArrivalAt,
        stop.plannedDepartureAt,
        stop.windowStartAt,
        stop.windowEndAt,
        stop.estimatedWorkMins,
        `Optimized Stop #${stop.stopSequence} — ${stop.legDistanceKm} km / ${stop.legDriveMins} min drive (${plan.name})`,
        actor,
      );
      visitId = insVisit.id;
      visitsCreated++;

      await tx.$executeRawUnsafe(
        `UPDATE fsm_route_plan_stops SET visit_id = $3::uuid
          WHERE tenant_id = $1 AND id = $2::uuid`,
        tenantId,
        stop.id,
        visitId,
      );
    }

    // Ensure assigned technician is LEAD on the visit crew
    await tx.$executeRawUnsafe(
      `DELETE FROM fsm_visit_crew
        WHERE tenant_id = $1 AND visit_id = $2::uuid AND role = 'LEAD' AND technician_id <> $3::uuid`,
      tenantId,
      visitId,
      stop.technicianId,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_visit_crew (tenant_id, visit_id, technician_id, role)
       VALUES ($1, $2::uuid, $3::uuid, 'LEAD')
       ON CONFLICT (tenant_id, visit_id, technician_id) DO UPDATE SET role = 'LEAD'`,
      tenantId,
      visitId,
      stop.technicianId,
    );

    // Sync primary technician & schedule window on service_tickets
    await tx.$executeRawUnsafe(
      `UPDATE service_tickets
          SET primary_technician_id = $3::uuid,
              scheduled_start_at = $4::timestamptz,
              scheduled_end_at = $5::timestamptz,
              dispatched_at = COALESCE(dispatched_at, NOW()),
              acknowledged_at = COALESCE(acknowledged_at, NOW()),
              status = CASE WHEN status IN ('Pending', 'Acknowledged', 'Escalated') THEN 'Assigned' ELSE status END,
              updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
      tenantId,
      stop.ticketId,
      stop.technicianId,
      stop.plannedArrivalAt,
      stop.plannedDepartureAt,
    );
  }

  await tx.$executeRawUnsafe(
    `UPDATE fsm_route_plans
        SET status = 'COMMITTED', committed_at = NOW(), committed_by = $3, updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid`,
    tenantId,
    plan.id,
    actor,
  );

  const committedPlan = await getRoutePlan(tx, tenantId, plan.id);
  return { plan: committedPlan, visitsCreated, visitsUpdated };
}

export async function cancelRoutePlan(tx: TxClient, tenantId: string, planId: string): Promise<void> {
  const id = assertUuid(planId, 'route plan');
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_route_plans SET status = 'CANCELLED', updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND status = 'DRAFT'`,
    tenantId,
    id,
  );
  if (count === 0) {
    throw new WorkforceError('Draft route plan not found (committed plans cannot be cancelled).', 404);
  }
}
