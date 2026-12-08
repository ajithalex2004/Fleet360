/**
 * Pure, Browser-Safe Multi-Stop Field Service Route Optimizer (Skill + Shift +
 * Territory + Arrival Time-Window VRPTW Solver) & Enterprise Integration Parsers
 * (IoT/BMS Alarms, Inbound Email-to-Ticket, Finance AR Invoice Calculator)
 * (Phase 2B — PR 8).
 *
 * Zero DB / network dependencies — 100% deterministic & unit-testable.
 */

export const ROUTE_OBJECTIVES = ['distance', 'duration', 'balanced'] as const;
export type RouteObjective = (typeof ROUTE_OBJECTIVES)[number];

export const ROUTE_PLAN_STATUSES = ['DRAFT', 'COMMITTED', 'SUPERSEDED', 'CANCELLED'] as const;
export type RoutePlanStatus = (typeof ROUTE_PLAN_STATUSES)[number];

export interface TimeBlockMin {
  startMin: number;
  endMin: number;
}

export interface RouteSolverTechnician {
  technicianId: string;
  fullName: string;
  employeeCode: string;
  /** Index into the N×N road distance/duration matrix for this technician's start point. */
  startMatrixIndex: number;
  startLat: number;
  startLng: number;
  /** Minutes from 00:00 UTC/local day envelope. Default 08:00 (480) to 18:00 (1080). */
  shiftStartMin: number;
  shiftEndMin: number;
  maxDailyJobs: number;
  /** Valid (non-expired) uppercase skill codes held by this technician. */
  validSkills: string[];
  territoryIds: string[];
  primaryTerritoryId: string | null;
  hourlyCostRate: number;
  /** Non-overlapping blocked/leave intervals in minutes-from-midnight. */
  blockedWindows?: TimeBlockMin[];
}

export interface RouteSolverJob {
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string;
  priority: string;
  visitId: string | null;
  siteName: string | null;
  siteAddress: string | null;
  /** Index into the N×N road distance/duration matrix. */
  matrixIndex: number;
  latitude: number;
  longitude: number;
  estimatedWorkMins: number;
  requiredSkills: string[];
  territoryId: string | null;
  /** Optional appointment arrival window in minutes-from-midnight. */
  windowStartMin: number | null;
  windowEndMin: number | null;
  /** If set, pins this job to a specific technician (re-sequencing mode). */
  pinnedTechnicianId?: string | null;
}

export interface RouteSolverInput {
  planDate: string; // YYYY-MM-DD
  /** distances[i][j] in kilometers */
  distances: number[][];
  /** durations[i][j] in minutes */
  durations: number[][];
  technicians: RouteSolverTechnician[];
  jobs: RouteSolverJob[];
  objective?: RouteObjective;
  /** Optional buffer between consecutive visits (minutes). Default 5. */
  turnaroundBufferMins?: number;
}

export interface SolvedFsmStop {
  stopSequence: number;
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string;
  priority: string;
  visitId: string | null;
  siteName: string | null;
  siteAddress: string | null;
  latitude: number;
  longitude: number;
  legDistanceKm: number;
  legDriveMins: number;
  estimatedWorkMins: number;
  arriveMin: number;
  departMin: number;
  windowStartMin: number | null;
  windowEndMin: number | null;
  onTime: boolean;
  lateMins: number;
}

export interface SolvedTechnicianRoute {
  technicianId: string;
  fullName: string;
  employeeCode: string;
  startLat: number;
  startLng: number;
  stops: SolvedFsmStop[];
  totalDistanceKm: number;
  totalDriveMins: number;
  totalWorkMins: number;
  /** Ordered [[lng, lat], ...] polyline starting at technician base through all stops. */
  polyline: Array<[number, number]>;
}

export interface UnassignedRouteJob {
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string;
  reason: 'NO_SKILL_MATCH' | 'CAPACITY_FULL' | 'TIME_WINDOW_INFEASIBLE' | 'NO_ELIGIBLE_TECHNICIAN';
  detail: string;
}

export interface RouteSolverResult {
  routes: SolvedTechnicianRoute[];
  unassigned: UnassignedRouteJob[];
  summary: {
    techniciansUsed: number;
    stopsAssigned: number;
    stopsUnassigned: number;
    totalDistanceKm: number;
    totalDriveMins: number;
    totalWorkMins: number;
    baselineDistanceKm: number;
    distanceSavedKm: number;
    distanceSavedPct: number;
    twoOptSwaps: number;
    relocateMoves: number;
  };
}

// ── Persisted Route Plan API Shapes ──────────────────────────────────────────

export interface FsmRoutePlanStopRecord {
  id: string;
  routePlanId: string;
  technicianId: string;
  technicianName: string;
  technicianCode: string;
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string | null;
  ticketPriority: string | null;
  visitId: string | null;
  stopSequence: number;
  siteName: string | null;
  siteAddress: string | null;
  latitude: number;
  longitude: number;
  legDistanceKm: number;
  legDriveMins: number;
  estimatedWorkMins: number;
  plannedArrivalAt: string;
  plannedDepartureAt: string;
  windowStartAt: string | null;
  windowEndAt: string | null;
  onTime: boolean;
  lateMins: number;
  routePolyline: Array<[number, number]> | null;
}

export interface FsmRoutePlanRecord {
  id: string;
  tenantId: string;
  planDate: string;
  name: string;
  status: RoutePlanStatus;
  objective: RouteObjective;
  matrixProvider: string;
  territoryId: string | null;
  territoryName: string | null;
  techniciansUsed: number;
  stopsAssigned: number;
  stopsUnassigned: number;
  totalDistanceKm: number;
  totalDriveMins: number;
  totalWorkMins: number;
  distanceSavedKm: number;
  distanceSavedPct: number;
  unassigned: UnassignedRouteJob[];
  committedAt: string | null;
  committedBy: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  stops?: FsmRoutePlanStopRecord[];
}

// ── Internal VRP Math ────────────────────────────────────────────────────────

const PRIORITY_RANK: Record<string, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function legWeight(distKm: number, driveMins: number, objective: RouteObjective): number {
  if (objective === 'distance') return distKm;
  if (objective === 'duration') return driveMins;
  // Balanced: 1 km ≈ 1.4 mins of urban travel cost
  return distKm + driveMins * 0.7;
}

function techHasRequiredSkills(tech: RouteSolverTechnician, requiredSkills: string[]): boolean {
  if (!requiredSkills.length) return true;
  const held = new Set(tech.validSkills.map((s) => s.toUpperCase()));
  return requiredSkills.every((req) => held.has(req.toUpperCase()));
}

function territoryPenalty(tech: RouteSolverTechnician, job: RouteSolverJob): number {
  if (!job.territoryId) return 0;
  if (tech.primaryTerritoryId === job.territoryId) return -2; // gentle preference for primary territory
  if (tech.territoryIds.includes(job.territoryId)) return 0;
  return 6; // soft penalty for cross-territory dispatch when another tech covers that zone
}

interface SimulatedRoute {
  feasible: boolean;
  reason?: UnassignedRouteJob['reason'];
  stops: SolvedFsmStop[];
  totalDistanceKm: number;
  totalDriveMins: number;
  totalWorkMins: number;
  objectiveCost: number;
}

/**
 * Evaluates a candidate stop sequence for a single technician against hard shift,
 * blocked-leave, and arrival time-window constraints.
 */
function simulateTechSequence(
  tech: RouteSolverTechnician,
  seq: RouteSolverJob[],
  distances: number[][],
  durations: number[][],
  objective: RouteObjective,
  bufferMins: number,
): SimulatedRoute {
  if (seq.length > tech.maxDailyJobs) {
    return {
      feasible: false,
      reason: 'CAPACITY_FULL',
      stops: [],
      totalDistanceKm: 0,
      totalDriveMins: 0,
      totalWorkMins: 0,
      objectiveCost: Infinity,
    };
  }

  const blocked = (tech.blockedWindows ?? []).slice().sort((a, b) => a.startMin - b.startMin);
  let cursorIdx = tech.startMatrixIndex;
  let currentTime = tech.shiftStartMin;
  let totalDist = 0;
  let totalDrive = 0;
  let totalWork = 0;
  let objectiveCost = 0;
  const solved: SolvedFsmStop[] = [];

  for (let i = 0; i < seq.length; i++) {
    const job = seq[i];
    const dist = Math.max(0, distances[cursorIdx]?.[job.matrixIndex] ?? 0);
    const drive = Math.max(0, Math.round(durations[cursorIdx]?.[job.matrixIndex] ?? 0));
    const travelEnd = currentTime + drive + (i > 0 ? bufferMins : 0);

    // Wait if arriving before appointment window opens
    let arriveMin = job.windowStartMin !== null ? Math.max(travelEnd, job.windowStartMin) : travelEnd;
    const workMins = Math.max(15, Math.round(job.estimatedWorkMins || 60));

    // Skip over any leave/blocked window overlapping [arriveMin, arriveMin + workMins]
    for (const blk of blocked) {
      if (arriveMin < blk.endMin && arriveMin + workMins > blk.startMin) {
        arriveMin = Math.max(arriveMin, blk.endMin);
      }
    }

    const departMin = arriveMin + workMins;
    const lateMins = job.windowEndMin !== null && arriveMin > job.windowEndMin ? arriveMin - job.windowEndMin : 0;

    // Hard constraints: must arrive within appointment window & finish within shift
    if (lateMins > 0 || departMin > tech.shiftEndMin) {
      return {
        feasible: false,
        reason: 'TIME_WINDOW_INFEASIBLE',
        stops: [],
        totalDistanceKm: 0,
        totalDriveMins: 0,
        totalWorkMins: 0,
        objectiveCost: Infinity,
      };
    }

    totalDist += dist;
    totalDrive += drive;
    totalWork += workMins;
    objectiveCost += legWeight(dist, drive, objective) + territoryPenalty(tech, job);

    solved.push({
      stopSequence: i + 1,
      ticketId: job.ticketId,
      ticketReadableId: job.ticketReadableId,
      ticketTitle: job.ticketTitle,
      priority: job.priority,
      visitId: job.visitId,
      siteName: job.siteName,
      siteAddress: job.siteAddress,
      latitude: job.latitude,
      longitude: job.longitude,
      legDistanceKm: round2(dist),
      legDriveMins: drive,
      estimatedWorkMins: workMins,
      arriveMin,
      departMin,
      windowStartMin: job.windowStartMin,
      windowEndMin: job.windowEndMin,
      onTime: true,
      lateMins: 0,
    });

    cursorIdx = job.matrixIndex;
    currentTime = departMin;
  }

  return {
    feasible: true,
    stops: solved,
    totalDistanceKm: round2(totalDist),
    totalDriveMins: totalDrive,
    totalWorkMins: totalWork,
    objectiveCost,
  };
}

/**
 * Multi-Stop Field Service VRPTW Solver:
 *   1. Priority + tightest-window cheapest insertion across eligible technicians.
 *   2. Intra-route 2-opt segment reversals (preserving all time windows & shifts).
 *   3. Inter-route relocate moves shifting boundary stops to closer eligible technicians.
 */
export function solveFsmMultiStopRoutes(input: RouteSolverInput): RouteSolverResult {
  const objective: RouteObjective = input.objective ?? 'balanced';
  const bufferMins = Math.max(0, input.turnaroundBufferMins ?? 5);
  const { distances, durations, technicians } = input;

  const techById = new Map(technicians.map((t) => [t.technicianId, t]));
  const assignedSeqs = new Map<string, RouteSolverJob[]>();
  for (const t of technicians) assignedSeqs.set(t.technicianId, []);

  // Sort jobs: pinned first, then Critical -> High -> Medium -> Low, then tightest arrival deadline
  const orderedJobs = [...input.jobs].sort((a, b) => {
    const aPin = a.pinnedTechnicianId ? 0 : 1;
    const bPin = b.pinnedTechnicianId ? 0 : 1;
    if (aPin !== bPin) return aPin - bPin;
    const pa = PRIORITY_RANK[a.priority] ?? 2;
    const pb = PRIORITY_RANK[b.priority] ?? 2;
    if (pa !== pb) return pa - pb;
    const wa = a.windowEndMin ?? 1440;
    const wb = b.windowEndMin ?? 1440;
    return wa - wb;
  });

  const unassigned: UnassignedRouteJob[] = [];

  // Phase 1: Cheapest feasible insertion
  for (const job of orderedJobs) {
    const candidates = job.pinnedTechnicianId
      ? [techById.get(job.pinnedTechnicianId)].filter((t): t is RouteSolverTechnician => Boolean(t))
      : technicians;

    if (candidates.length === 0) {
      unassigned.push({
        ticketId: job.ticketId,
        ticketReadableId: job.ticketReadableId,
        ticketTitle: job.ticketTitle,
        reason: 'NO_ELIGIBLE_TECHNICIAN',
        detail: 'No active technicians with coordinates available for this route plan.',
      });
      continue;
    }

    const skillEligible = candidates.filter((t) => techHasRequiredSkills(t, job.requiredSkills));
    if (skillEligible.length === 0) {
      unassigned.push({
        ticketId: job.ticketId,
        ticketReadableId: job.ticketReadableId,
        ticketTitle: job.ticketTitle,
        reason: 'NO_SKILL_MATCH',
        detail: `No active technician holds valid required skills: ${job.requiredSkills.join(', ')}.`,
      });
      continue;
    }

    let bestTechId: string | null = null;
    let bestPos = -1;
    let bestDelta = Infinity;
    let sawCapacityFull = false;

    for (const tech of skillEligible) {
      const curSeq = assignedSeqs.get(tech.technicianId)!;
      if (curSeq.length >= tech.maxDailyJobs) {
        sawCapacityFull = true;
        continue;
      }
      const baseSim = simulateTechSequence(tech, curSeq, distances, durations, objective, bufferMins);
      const baseCost = curSeq.length === 0 ? 0 : baseSim.objectiveCost;

      for (let pos = 0; pos <= curSeq.length; pos++) {
        const trial = [...curSeq.slice(0, pos), job, ...curSeq.slice(pos)];
        const sim = simulateTechSequence(tech, trial, distances, durations, objective, bufferMins);
        if (!sim.feasible) continue;
        // Slight workload balancing term (+0.5 per existing stop) prevents one tech absorbing everything when equidistant
        const delta = sim.objectiveCost - baseCost + curSeq.length * 0.5;
        if (delta < bestDelta) {
          bestDelta = delta;
          bestTechId = tech.technicianId;
          bestPos = pos;
        }
      }
    }

    if (bestTechId && bestPos >= 0) {
      const cur = assignedSeqs.get(bestTechId)!;
      cur.splice(bestPos, 0, job);
    } else {
      unassigned.push({
        ticketId: job.ticketId,
        ticketReadableId: job.ticketReadableId,
        ticketTitle: job.ticketTitle,
        reason: sawCapacityFull ? 'CAPACITY_FULL' : 'TIME_WINDOW_INFEASIBLE',
        detail: sawCapacityFull
          ? 'Eligible technicians reached max daily job capacity or shift end.'
          : 'Could not fit arrival window and work duration within technician shift hours.',
      });
    }
  }

  // Record naive baseline distance (input job order per assigned technician BEFORE 2-opt/relocate)
  let baselineDistanceKm = 0;
  for (const tech of technicians) {
    const assigned = assignedSeqs.get(tech.technicianId)!;
    if (assigned.length === 0) continue;
    // Naive dispatch order = original input array order for these jobs
    const inputIdxMap = new Map(input.jobs.map((j, idx) => [j.ticketId, idx]));
    const naiveOrder = [...assigned].sort(
      (a, b) => (inputIdxMap.get(a.ticketId) ?? 0) - (inputIdxMap.get(b.ticketId) ?? 0),
    );
    let prev = tech.startMatrixIndex;
    for (const j of naiveOrder) {
      baselineDistanceKm += Math.max(0, distances[prev]?.[j.matrixIndex] ?? 0);
      prev = j.matrixIndex;
    }
  }

  // Phase 2: Intra-route 2-opt local search
  let twoOptSwaps = 0;
  for (const tech of technicians) {
    const seq = assignedSeqs.get(tech.technicianId)!;
    if (seq.length < 3) continue;
    let improved = true;
    let guard = 0;
    while (improved && guard < 40) {
      improved = false;
      guard++;
      const curSim = simulateTechSequence(tech, seq, distances, durations, objective, bufferMins);
      for (let i = 0; i < seq.length - 1; i++) {
        for (let k = i + 1; k < seq.length; k++) {
          const candidate = [...seq.slice(0, i), ...seq.slice(i, k + 1).reverse(), ...seq.slice(k + 1)];
          const candSim = simulateTechSequence(tech, candidate, distances, durations, objective, bufferMins);
          if (candSim.feasible && candSim.objectiveCost < curSim.objectiveCost - 0.05) {
            assignedSeqs.set(tech.technicianId, candidate);
            seq.splice(0, seq.length, ...candidate);
            twoOptSwaps++;
            improved = true;
            break;
          }
        }
        if (improved) break;
      }
    }
  }

  // Phase 3: Inter-route relocate polish (moves unpinned stops across eligible technicians)
  let relocateMoves = 0;
  if (technicians.length > 1) {
    let improved = true;
    let guard = 0;
    while (improved && guard < 20) {
      improved = false;
      guard++;
      for (const fromTech of technicians) {
        const fromSeq = assignedSeqs.get(fromTech.technicianId)!;
        if (fromSeq.length === 0) continue;
        const fromCurSim = simulateTechSequence(fromTech, fromSeq, distances, durations, objective, bufferMins);

        for (let idx = 0; idx < fromSeq.length; idx++) {
          const job = fromSeq[idx];
          if (job.pinnedTechnicianId) continue;

          const fromWithout = [...fromSeq.slice(0, idx), ...fromSeq.slice(idx + 1)];
          const fromAfterSim =
            fromWithout.length === 0
              ? { feasible: true, objectiveCost: 0 }
              : simulateTechSequence(fromTech, fromWithout, distances, durations, objective, bufferMins);
          if (!fromAfterSim.feasible) continue;

          const savingFrom = fromCurSim.objectiveCost - fromAfterSim.objectiveCost;

          for (const toTech of technicians) {
            if (toTech.technicianId === fromTech.technicianId) continue;
            if (!techHasRequiredSkills(toTech, job.requiredSkills)) continue;
            const toSeq = assignedSeqs.get(toTech.technicianId)!;
            if (toSeq.length >= toTech.maxDailyJobs) continue;

            const toBeforeCost =
              toSeq.length === 0
                ? 0
                : simulateTechSequence(toTech, toSeq, distances, durations, objective, bufferMins).objectiveCost;

            let bestInsertPos = -1;
            let bestNetGain = 0.2; // require meaningful reduction

            for (let pos = 0; pos <= toSeq.length; pos++) {
              const trialTo = [...toSeq.slice(0, pos), job, ...toSeq.slice(pos)];
              const toAfterSim = simulateTechSequence(toTech, trialTo, distances, durations, objective, bufferMins);
              if (!toAfterSim.feasible) continue;
              const addedTo = toAfterSim.objectiveCost - toBeforeCost;
              const netGain = savingFrom - addedTo;
              if (netGain > bestNetGain) {
                bestNetGain = netGain;
                bestInsertPos = pos;
              }
            }

            if (bestInsertPos >= 0) {
              fromSeq.splice(idx, 1);
              toSeq.splice(bestInsertPos, 0, job);
              relocateMoves++;
              improved = true;
              break;
            }
          }
          if (improved) break;
        }
        if (improved) break;
      }
    }
  }

  // Final simulation & assembly
  const routes: SolvedTechnicianRoute[] = [];
  let totalDistanceKm = 0;
  let totalDriveMins = 0;
  let totalWorkMins = 0;
  let stopsAssigned = 0;

  for (const tech of technicians) {
    const seq = assignedSeqs.get(tech.technicianId)!;
    if (seq.length === 0) continue;
    const sim = simulateTechSequence(tech, seq, distances, durations, objective, bufferMins);
    const polyline: Array<[number, number]> = [
      [tech.startLng, tech.startLat],
      ...sim.stops.map((st) => [st.longitude, st.latitude] as [number, number]),
    ];
    routes.push({
      technicianId: tech.technicianId,
      fullName: tech.fullName,
      employeeCode: tech.employeeCode,
      startLat: tech.startLat,
      startLng: tech.startLng,
      stops: sim.stops,
      totalDistanceKm: sim.totalDistanceKm,
      totalDriveMins: sim.totalDriveMins,
      totalWorkMins: sim.totalWorkMins,
      polyline,
    });
    totalDistanceKm += sim.totalDistanceKm;
    totalDriveMins += sim.totalDriveMins;
    totalWorkMins += sim.totalWorkMins;
    stopsAssigned += sim.stops.length;
  }

  const roundedOptDist = round2(totalDistanceKm);
  const roundedBaseline = round2(Math.max(baselineDistanceKm, roundedOptDist));
  const savedKm = round2(Math.max(0, roundedBaseline - roundedOptDist));
  const savedPct = roundedBaseline > 0 ? round2((savedKm / roundedBaseline) * 100) : 0;

  return {
    routes,
    unassigned,
    summary: {
      techniciansUsed: routes.length,
      stopsAssigned,
      stopsUnassigned: unassigned.length,
      totalDistanceKm: roundedOptDist,
      totalDriveMins,
      totalWorkMins,
      baselineDistanceKm: roundedBaseline,
      distanceSavedKm: savedKm,
      distanceSavedPct: savedPct,
      twoOptSwaps,
      relocateMoves,
    },
  };
}

/**
 * Builds a single-tap Google Maps multi-stop turn-by-turn navigation URL
 * for a technician's sequenced route.
 */
export function buildMultiStopGoogleMapsUrl(
  origin: { lat: number; lng: number } | null,
  stops: Array<{ latitude: number; longitude: number }>,
): string | null {
  if (stops.length === 0) return null;
  const last = stops[stops.length - 1];
  const waypoints = stops.slice(0, -1).map((s) => `${s.latitude},${s.longitude}`);
  const params = new URLSearchParams({
    api: '1',
    destination: `${last.latitude},${last.longitude}`,
    travelmode: 'driving',
  });
  if (origin) params.set('origin', `${origin.lat},${origin.lng}`);
  if (waypoints.length > 0) params.set('waypoints', waypoints.join('|'));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

// ── Enterprise Integration Pure Parsers (IoT/BMS, Inbound Email, AR Invoice) ─

export interface NormalizedIotAlert {
  deviceId: string;
  assetTag: string | null;
  alarmCode: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  priority: 'Critical' | 'High' | 'Medium' | 'Low';
  title: string;
  description: string;
  dedupKey: string;
  metricName: string | null;
  metricValue: string | null;
  siteHint: string | null;
}

export function normalizeIotAlertPayload(raw: Record<string, unknown>): NormalizedIotAlert | { error: string } {
  const deviceId = String(
    raw.deviceId ?? raw.device_id ?? raw.sensorId ?? raw.sensor_id ?? raw.equipmentId ?? raw.assetTag ?? '',
  ).trim();
  const assetTag =
    String(raw.assetTag ?? raw.asset_tag ?? raw.assetNo ?? raw.asset_no ?? raw.serialNumber ?? '').trim() || null;
  const alarmCode = String(
    raw.alarmCode ?? raw.alarm_code ?? raw.faultCode ?? raw.fault_code ?? raw.eventType ?? raw.alertType ?? 'SENSOR_ALARM',
  )
    .trim()
    .toUpperCase()
    .slice(0, 80);

  if (!deviceId && !assetTag) {
    return { error: 'IoT/BMS payload must include deviceId, sensorId, or assetTag.' };
  }

  const sevRaw = String(raw.severity ?? raw.level ?? raw.priority ?? 'HIGH').trim().toUpperCase();
  let severity: NormalizedIotAlert['severity'] = 'HIGH';
  let priority: NormalizedIotAlert['priority'] = 'High';
  if (['CRITICAL', 'EMERGENCY', 'FATAL', 'P1', 'ALARM'].includes(sevRaw)) {
    severity = 'CRITICAL';
    priority = 'Critical';
  } else if (['HIGH', 'MAJOR', 'FAULT', 'P2'].includes(sevRaw)) {
    severity = 'HIGH';
    priority = 'High';
  } else if (['MEDIUM', 'WARNING', 'WARN', 'MINOR', 'P3'].includes(sevRaw)) {
    severity = 'MEDIUM';
    priority = 'Medium';
  } else if (['LOW', 'INFO', 'NOTICE', 'P4'].includes(sevRaw)) {
    severity = 'LOW';
    priority = 'Low';
  }

  const metricName = String(raw.metric ?? raw.metricName ?? raw.parameter ?? '').trim() || null;
  const metricValue =
    raw.value !== undefined && raw.value !== null
      ? `${raw.value}${raw.unit ? ` ${raw.unit}` : ''}`
      : null;
  const siteHint = String(raw.siteName ?? raw.site_name ?? raw.location ?? '').trim() || null;

  const subjectHint = String(raw.title ?? raw.message ?? raw.alarmName ?? raw.description ?? '').trim();
  const deviceRef = assetTag || deviceId;
  const title = (subjectHint || `[IoT ${severity}] ${alarmCode} on ${deviceRef}`).slice(0, 180);

  const lines = [
    `Automated IoT / BMS Alert ingested for ${deviceRef}.`,
    `Alarm Code: ${alarmCode} | Severity: ${severity}`,
  ];
  if (metricName && metricValue) lines.push(`Telemetry Reading: ${metricName} = ${metricValue}`);
  if (siteHint) lines.push(`Reported Site / Zone: ${siteHint}`);
  if (raw.description && String(raw.description).trim() !== title) {
    lines.push(`Details: ${String(raw.description).trim()}`);
  }

  return {
    deviceId: deviceId || deviceRef,
    assetTag,
    alarmCode,
    severity,
    priority,
    title,
    description: lines.join('\n').slice(0, 2000),
    dedupKey: `${(deviceId || deviceRef).toUpperCase()}::${alarmCode}`,
    metricName,
    metricValue,
    siteHint,
  };
}

export interface ParsedInboundEmail {
  senderEmail: string;
  senderName: string | null;
  senderDomain: string;
  subject: string;
  bodyText: string;
  messageId: string | null;
  existingTicketRef: string | null;
  inferredPriority: 'Critical' | 'High' | 'Medium' | 'Low';
}

const EMAIL_EXTRACT_RE = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;
const TICKET_REF_RE = /\b(FSM-SRQ-\d{4}-\d{3,8}|FSM-SR-[A-Z0-9]+-\d{4,8}|TKT-\d{3,10}|SR-\d{3,10})\b/i;

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseInboundEmailPayload(raw: Record<string, unknown>): ParsedInboundEmail | { error: string } {
  const fromRaw = String(raw.from ?? raw.sender ?? raw.senderEmail ?? raw.fromEmail ?? '').trim();
  const match = EMAIL_EXTRACT_RE.exec(fromRaw);
  if (!match) {
    return { error: 'Inbound email payload must include a valid "from" email address.' };
  }
  const senderEmail = match[1].toLowerCase();
  const senderDomain = senderEmail.split('@')[1] ?? '';
  const namePart = fromRaw.replace(match[0], '').replace(/[<>"]/g, '').trim();
  const senderName = namePart || null;

  const subject = String(raw.subject ?? 'Support Request via Email').trim().slice(0, 180) || 'Support Request via Email';
  const rawText = String(raw.text ?? raw.body ?? raw.plainText ?? raw['stripped-text'] ?? '').trim();
  const rawHtml = String(raw.html ?? raw.bodyHtml ?? '').trim();
  const bodyText = (rawText || (rawHtml ? stripHtmlTags(rawHtml) : subject)).slice(0, 4000);
  const messageId = String(raw.messageId ?? raw['Message-Id'] ?? raw.emailId ?? '').trim() || null;

  const combined = `${subject}\n${bodyText}`;
  const refMatch = TICKET_REF_RE.exec(combined);
  const existingTicketRef = refMatch ? refMatch[1].toUpperCase() : null;

  const lower = combined.toLowerCase();
  let inferredPriority: ParsedInboundEmail['inferredPriority'] = 'Medium';
  if (/\b(urgent|emergency|critical|outage|down|fire|leak|safety|immediately)\b/.test(lower)) {
    inferredPriority = 'Critical';
  } else if (/\b(asap|high priority|broken|not working|stopped|failed)\b/.test(lower)) {
    inferredPriority = 'High';
  } else if (/\b(minor|inquiry|question|when convenient|low priority)\b/.test(lower)) {
    inferredPriority = 'Low';
  }

  return {
    senderEmail,
    senderName,
    senderDomain,
    subject,
    bodyText,
    messageId,
    existingTicketRef,
    inferredPriority,
  };
}

export interface ArInvoiceLinePreview {
  costLineId: string;
  description: string;
  qty: number;
  unitPrice: number;
  costType: string;
}

export function buildFsmArInvoicePreview(
  lines: Array<{
    id: string;
    costType: string;
    actualAmount: number;
    approvedAmount: number;
    estimatedAmount: number;
    notes?: string | null;
  }>,
  vatRate = 5,
): {
  items: ArInvoiceLinePreview[];
  subtotal: number;
  vatRate: number;
  vatAmount: number;
  totalAmount: number;
} {
  const items: ArInvoiceLinePreview[] = lines
    .map((l) => {
      const amount = l.actualAmount > 0 ? l.actualAmount : l.approvedAmount > 0 ? l.approvedAmount : l.estimatedAmount;
      return {
        costLineId: l.id,
        description: l.notes?.trim() || `Field Service ${l.costType}`,
        qty: 1,
        unitPrice: round2(Math.max(0, amount)),
        costType: l.costType,
      };
    })
    .filter((i) => i.unitPrice > 0);

  const subtotal = round2(items.reduce((acc, i) => acc + i.unitPrice * i.qty, 0));
  const rate = Math.max(0, Math.min(100, vatRate));
  const vatAmount = round2(subtotal * (rate / 100));
  const totalAmount = round2(subtotal + vatAmount);

  return { items, subtotal, vatRate: rate, vatAmount, totalAmount };
}
