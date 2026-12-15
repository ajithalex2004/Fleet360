/**
 * Browser-safe shared types, validation helpers, technician matching scorer,
 * certification expiry evaluation, and granular FSM RBAC permission evaluator.
 */

export const AVAILABILITY_STATUSES = [
  'AVAILABLE',
  'ON_JOB',
  'EN_ROUTE',
  'ON_BREAK',
  'OFF_SHIFT',
  'ON_LEAVE',
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export const EMPLOYMENT_TYPES = ['INTERNAL', 'CONTRACTOR'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const SHIFT_ENTRY_TYPES = ['SHIFT', 'ON_CALL', 'LEAVE', 'TRAINING', 'BLOCKED'] as const;
export type ShiftEntryType = (typeof SHIFT_ENTRY_TYPES)[number];

export const FSM_ROLES = [
  'FSM_ADMIN',
  'FSM_DISPATCHER',
  'FSM_TEAM_LEAD',
  'FSM_TECHNICIAN',
  'FSM_COMMERCIAL_MANAGER',
  'FSM_VIEWER',
] as const;
export type FsmRole = (typeof FSM_ROLES)[number];

export const FSM_ROLE_META: Record<FsmRole, { label: string; description: string }> = {
  FSM_ADMIN: {
    label: 'FSM Admin',
    description: 'Full access to workforce, teams, territories, dispatch, contracts, and RBAC.',
  },
  FSM_DISPATCHER: {
    label: 'Dispatcher',
    description: 'Assigns technicians/teams, manages shifts, schedules visits, and triages requests.',
  },
  FSM_TEAM_LEAD: {
    label: 'Team Lead / Supervisor',
    description: 'Manages assigned team/territory workload, escalations, and approvals.',
  },
  FSM_TECHNICIAN: {
    label: 'Field Technician',
    description: 'Views and executes own assigned field visits and updates job status.',
  },
  FSM_COMMERCIAL_MANAGER: {
    label: 'Commercial Manager',
    description: 'Manages AMCs, warranties, chargeable entitlements, and cost recharges.',
  },
  FSM_VIEWER: {
    label: 'Read-Only Viewer',
    description: 'View-only access to requests, technicians, and SLA dashboards within scope.',
  },
};

export const COMMON_FSM_SKILLS: Array<{ code: string; name: string; regulated?: boolean }> = [
  { code: 'HVAC', name: 'HVAC / Chiller Systems' },
  { code: 'ELECTRICAL_LV', name: 'Electrical (Low Voltage)', regulated: true },
  { code: 'PLUMBING', name: 'Plumbing & Water Systems' },
  { code: 'FIRE_SAFETY', name: 'Fire Alarm & Life Safety', regulated: true },
  { code: 'LIFT_MECH', name: 'Lift & Escalator Mechanical', regulated: true },
  { code: 'BUILDING_FABRIC', name: 'Building Fabric / Civil' },
  { code: 'CLEANING_OPS', name: 'Soft Services / Cleaning' },
  { code: 'PEST_CONTROL', name: 'Pest Control Certified', regulated: true },
  { code: 'SECURITY_CCTV', name: 'CCTV & Access Control' },
  { code: 'AUTO_MECH', name: 'Fleet / Automotive Mechanic' },
  { code: 'RECOVERY_TOW', name: 'Roadside Recovery & Towing', regulated: true },
  { code: 'WORKING_AT_HEIGHT', name: 'Working at Heights', regulated: true },
];

export type CertStatus = 'EXPIRED' | 'EXPIRING_SOON' | 'VALID' | 'NO_EXPIRY';

export interface FsmTechnicianSkill {
  id: string;
  technicianId: string;
  skillCode: string;
  skillName: string;
  proficiencyLevel: number; // 1..4
  isCertification: boolean;
  certificateNumber: string | null;
  issuingAuthority: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  documentUrl: string | null;
}

export interface FsmTechnicianTerritory {
  territoryId: string;
  territoryCode: string;
  territoryName: string;
  isPrimary: boolean;
}

export interface FsmTechnicianLocation {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  batteryPct: number | null;
  recordedAt: string;
}

export interface FsmTechnicianShift {
  id: string;
  technicianId: string;
  entryType: ShiftEntryType;
  startsAt: string;
  endsAt: string;
  notes: string | null;
}

export interface FsmTechnician {
  id: string;
  tenantId: string;
  userId: string | null;
  employeeCode: string;
  fullName: string;
  email: string;
  mobile: string | null;
  photoUrl: string | null;
  primaryDepartment: string;
  employmentType: EmploymentType;
  contractorPartnerId: string | null;
  homeBaseAddress: string | null;
  homeBaseLat: number | null;
  homeBaseLng: number | null;
  assignedVehicleId: string | null;
  hourlyCostRate: number;
  hourlyBillableRate: number;
  currency: string;
  maxDailyJobs: number;
  availabilityStatus: AvailabilityStatus;
  isActive: boolean;
  skills: FsmTechnicianSkill[];
  territories: FsmTechnicianTerritory[];
  location: FsmTechnicianLocation | null;
  createdAt: string;
  updatedAt: string;
}

export type ZoneShape = 'CIRCLE' | 'POLYGON';

export interface ZoneLatLng {
  lat: number;
  lng: number;
}

export interface FsmTerritory {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  city: string | null;
  shape?: ZoneShape;
  centerLat: number | null;
  centerLng: number | null;
  radiusKm: number | null;
  polygon?: ZoneLatLng[] | null;
  isActive: boolean;
  technicianCount: number;
  teamCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FsmTeamMember {
  technicianId: string;
  fullName: string;
  email: string;
  employeeCode: string;
  availabilityStatus: AvailabilityStatus;
  role: 'LEAD' | 'MEMBER';
}

export interface FsmTeam {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  departmentKey: string;
  territoryId: string | null;
  territoryName: string | null;
  leadTechnicianId: string | null;
  leadTechnicianName: string | null;
  leadTechnicianEmail: string | null;
  isActive: boolean;
  members: FsmTeamMember[];
  createdAt: string;
  updatedAt: string;
}

export interface FsmUserScope {
  id: string;
  tenantId: string;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  fsmRole: FsmRole;
  territoryId: string | null;
  territoryName: string | null;
  teamId: string | null;
  teamName: string | null;
  createdAt: string;
}

// ── Certification & Shift Helpers ────────────────────────────────────────────

const MS_PER_DAY = 86_400_000;

/**
 * Evaluate a skill/certification expiry state.
 * Certs expiring within `soonDays` (default 30) are flagged EXPIRING_SOON.
 */
export function getCertificationStatus(
  skill: Pick<FsmTechnicianSkill, 'isCertification' | 'expiresAt'>,
  now: Date = new Date(),
  soonDays = 30,
): { status: CertStatus; daysRemaining: number | null } {
  if (!skill.expiresAt) {
    return { status: 'NO_EXPIRY', daysRemaining: null };
  }
  const expMs = new Date(`${skill.expiresAt.slice(0, 10)}T23:59:59Z`).getTime();
  if (!Number.isFinite(expMs)) {
    return { status: 'NO_EXPIRY', daysRemaining: null };
  }
  const daysRemaining = Math.floor((expMs - now.getTime()) / MS_PER_DAY);
  if (daysRemaining < 0) return { status: 'EXPIRED', daysRemaining };
  if (daysRemaining <= soonDays) return { status: 'EXPIRING_SOON', daysRemaining };
  return { status: 'VALID', daysRemaining };
}

/** Check whether a technician has any expired certifications. */
export function expiredCertificationsOf(
  skills: readonly Pick<FsmTechnicianSkill, 'skillCode' | 'skillName' | 'isCertification' | 'expiresAt'>[],
  now: Date = new Date(),
) {
  return skills.filter(
    (s) => s.isCertification && getCertificationStatus(s, now).status === 'EXPIRED',
  );
}

/** Check whether a technician is blocked by leave/blocked shift at `at`. */
export function isTechnicianAvailableAt(
  tech: Pick<FsmTechnician, 'isActive' | 'availabilityStatus'>,
  shifts: readonly Pick<FsmTechnicianShift, 'entryType' | 'startsAt' | 'endsAt'>[],
  at: Date = new Date(),
): { available: boolean; reason?: string } {
  if (!tech.isActive) return { available: false, reason: 'Inactive technician' };
  if (tech.availabilityStatus === 'ON_LEAVE') return { available: false, reason: 'Marked on leave' };
  const ts = at.getTime();
  for (const s of shifts) {
    if (s.entryType !== 'LEAVE' && s.entryType !== 'BLOCKED') continue;
    const start = new Date(s.startsAt).getTime();
    const end = new Date(s.endsAt).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && ts >= start && ts < end) {
      return {
        available: false,
        reason: s.entryType === 'LEAVE' ? 'Scheduled leave' : 'Blocked shift window',
      };
    }
  }
  return { available: true };
}

// ── Best-Fit Assignment Scoring ──────────────────────────────────────────────

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface TechnicianScoreBreakdown {
  availability: number;
  skills: number;
  territoryDept: number;
  proximity: number;
  workloadAdjustment: number;
}

export interface TechnicianMatchRecommendation {
  technicianId: string;
  score: number; // 0..100
  eligible: boolean;
  distanceKm: number | null;
  todayJobCount?: number;
  maxDailyJobs?: number;
  utilizationPct?: number;
  breakdown?: TechnicianScoreBreakdown;
  badges: string[];
  warnings: string[];
}

export interface InferredSkillMatch {
  code: string;
  name: string;
  matchedKeyword: string;
}

const SKILL_INFERENCE_RULES: ReadonlyArray<{
  code: string;
  name: string;
  patterns: readonly RegExp[];
  ticketTypes?: readonly string[];
}> = [
  {
    code: 'HVAC',
    name: 'HVAC / Chiller Systems',
    patterns: [/\bhvac\b/i, /\bchiller/i, /\bahu\b/i, /\bfcu\b/i, /\bair[\s-]*cond/i, /\ba\/c\b/i, /\bac\s+(unit|leak|not\s+cool|repair|maint|service|filter|compressor)/i, /\bthermostat/i, /\bcooling\b/i, /\bduct/i, /\brefrigerant/i, /\bventilation\b/i],
  },
  {
    code: 'ELECTRICAL_LV',
    name: 'Electrical (Low Voltage)',
    patterns: [/\belectric/i, /\bpower\s+(outage|trip|fail|supply)/i, /\bbreaker\b/i, /\bmcb\b/i, /\bdb\s+panel/i, /\bdistribution\s+board/i, /\bwiring\b/i, /\bsocket/i, /\bswitchgear/i, /\blighting\b/i, /\blight\s+(out|flicker|bulb|fixture)/i, /\bups\b/i, /\bgenerator\b/i, /\bvoltage\b/i],
  },
  {
    code: 'PLUMBING',
    name: 'Plumbing & Water Systems',
    patterns: [/\bplumb/i, /\bwater\s+(leak|pump|heater|pipe|line|pressure|tank)/i, /\bpipe\s*(burst|leak)/i, /\bdrain/i, /\bblock(ed|age)\s+(sink|toilet|drain)/i, /\bsanitary\b/i, /\btoilet\b/i, /\bfaucet\b/i, /\btap\s+leak/i, /\bsewage\b/i, /\bvalve\b/i],
  },
  {
    code: 'FIRE_SAFETY',
    name: 'Fire Alarm & Life Safety',
    patterns: [/\bfire\s*(alarm|pump|panel|extinguisher|sprinkler|safety|door|fighting)/i, /\bsmoke\s+detector/i, /\bheat\s+detector/i, /\bsprinkler/i, /\bcivil\s+defen/i, /\blife\s+safety/i, /\bemergency\s+exit/i],
  },
  {
    code: 'LIFT_MECH',
    name: 'Lift & Escalator Mechanical',
    patterns: [/\blift\b/i, /\belevator/i, /\bescalator/i, /\bhoistway/i, /\bdumbwaiter/i],
  },
  {
    code: 'BUILDING_FABRIC',
    name: 'Building Fabric / Civil',
    patterns: [/\bcivil\b/i, /\bcarpentr/i, /\bmasonry\b/i, /\bgypsum\b/i, /\bceiling\b/i, /\bdoor\s*(lock|hinge|closer|repair|jam|glass)/i, /\bwindow\b/i, /\btile/i, /\bpaint(ing)?\b/i, /\bfabric\b/i, /\bwall\s+crack/i, /\bflooring\b/i, /\bhandyman\b/i],
  },
  {
    code: 'CLEANING_OPS',
    name: 'Soft Services / Cleaning',
    patterns: [/\bclean(ing|er)?\b/i, /\bjanitor/i, /\bhousekeep/i, /\bsanitiz/i, /\bdisinfect/i, /\bdeep\s+clean/i, /\bwaste\s+remov/i, /\bwash(ing)?\b/i],
    ticketTypes: ['CLEANING'],
  },
  {
    code: 'PEST_CONTROL',
    name: 'Pest Control Certified',
    patterns: [/\bpest\b/i, /\brodent/i, /\bcockroach/i, /\bfumigat/i, /\binsect/i, /\btermite/i, /\bant\s+infest/i, /\bmosquito/i],
  },
  {
    code: 'SECURITY_CCTV',
    name: 'CCTV & Access Control',
    patterns: [/\bcctv\b/i, /\bcamera\b/i, /\baccess\s+control/i, /\bbiometric/i, /\bintercom\b/i, /\bboom\s+barrier/i, /\bgate\s+barrier/i, /\bcard\s+reader/i, /\bturnstile\b/i, /\bsecurity\s+system/i],
  },
  {
    code: 'AUTO_MECH',
    name: 'Fleet / Automotive Mechanic',
    patterns: [/\bmechanic\b/i, /\bengine\b/i, /\bbrake/i, /\btransmission\b/i, /\bgearbox\b/i, /\boil\s+change/i, /\bbattery\s+replace/i, /\btyre\b|\btire\b/i, /\bvehicle\s+repair/i, /\bworkshop\b/i],
    ticketTypes: ['MAINTENANCE'],
  },
  {
    code: 'RECOVERY_TOW',
    name: 'Roadside Recovery & Towing',
    patterns: [/\btow(ing)?\b/i, /\bflatbed\b/i, /\broadside\b/i, /\brecovery\b/i, /\bbreakdown\b/i, /\bjump[\s-]*start/i],
    ticketTypes: ['TOWING'],
  },
  {
    code: 'WORKING_AT_HEIGHT',
    name: 'Working at Heights',
    patterns: [/\bfacade\b/i, /\brope\s+access/i, /\bscaffold/i, /\bhigh[\s-]*level\b/i, /\brooftop\b/i, /\bworking\s+at\s+height/i, /\bcradle\b/i],
  },
];

/**
 * Automatically infer canonical FSM trade skill codes from a service request's
 * type, category, title, and description (deterministic, zero-latency).
 */
export function inferRequiredSkillsForRequest(input: {
  ticketType?: string | null;
  categoryName?: string | null;
  serviceTypeName?: string | null;
  title?: string | null;
  description?: string | null;
}): InferredSkillMatch[] {
  const typeUpper = (input.ticketType ?? '').trim().toUpperCase();
  const haystack = [
    input.serviceTypeName ?? '',
    input.categoryName ?? '',
    input.ticketType ?? '',
    input.title ?? '',
    input.description ?? '',
  ]
    .join(' ')
    .trim();

  const matches: InferredSkillMatch[] = [];
  const seen = new Set<string>();

  for (const rule of SKILL_INFERENCE_RULES) {
    if (seen.has(rule.code)) continue;
    let matchedKeyword: string | null = null;

    if (haystack) {
      for (const re of rule.patterns) {
        const hit = haystack.match(re);
        if (hit && hit[0]) {
          matchedKeyword = hit[0].trim();
          break;
        }
      }
    }

    // Only fall back to ticketType mapping if no stronger explicit text match was found
    if (!matchedKeyword && rule.ticketTypes?.includes(typeUpper)) {
      // Avoid mapping generic MAINTENANCE FM tickets to AUTO_MECH if an FM trade matched
      if (rule.code === 'AUTO_MECH' && matches.length > 0) {
        continue;
      }
      matchedKeyword = typeUpper;
    }

    if (matchedKeyword) {
      seen.add(rule.code);
      matches.push({
        code: rule.code,
        name: rule.name,
        matchedKeyword,
      });
    }
  }

  // If FM trades matched AND AUTO_MECH only matched via generic ticketType='MAINTENANCE', drop AUTO_MECH
  if (matches.length > 1) {
    const autoIdx = matches.findIndex((m) => m.code === 'AUTO_MECH' && m.matchedKeyword === 'MAINTENANCE');
    if (autoIdx >= 0) {
      matches.splice(autoIdx, 1);
    }
  }

  return matches.slice(0, 4);
}

export interface MatchedTerritoryResult {
  territory: FsmTerritory;
  distanceKm: number;
  withinRadius: boolean;
}

/**
 * Ray-casting point-in-polygon test for custom Google Maps Polygon Zones.
 * Expects at least 3 vertices `{ lat, lng }`.
 */
export function isPointInPolygon(
  lat: number,
  lng: number,
  polygon: readonly ZoneLatLng[],
): boolean {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const yi = polygon[i].lat;
    const xi = polygon[i].lng;
    const yj = polygon[j].lat;
    const xj = polygon[j].lng;
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Automatically match a customer site's GPS pin `(siteLat, siteLng)` to the
 * best active service zone plotted on Google Maps (supports BOTH Circle zones
 * via `center + radiusKm` AND custom Polygon zones via exact point-in-polygon).
 * Prefers the closest enclosing zone, falling back to the nearest zone within 50 km.
 */
export function matchTerritoryForSite(
  siteLat: number | null | undefined,
  siteLng: number | null | undefined,
  territories: readonly FsmTerritory[],
): MatchedTerritoryResult | null {
  if (
    typeof siteLat !== 'number' ||
    typeof siteLng !== 'number' ||
    !Number.isFinite(siteLat) ||
    !Number.isFinite(siteLng)
  ) {
    return null;
  }

  let bestInside: MatchedTerritoryResult | null = null;
  let bestNearby: MatchedTerritoryResult | null = null;

  for (const tr of territories) {
    if (!tr.isActive) continue;

    // Polygon zone: check exact point-in-polygon first
    if (Array.isArray(tr.polygon) && tr.polygon.length >= 3) {
      const refLat =
        typeof tr.centerLat === 'number'
          ? tr.centerLat
          : tr.polygon.reduce((s, p) => s + p.lat, 0) / tr.polygon.length;
      const refLng =
        typeof tr.centerLng === 'number'
          ? tr.centerLng
          : tr.polygon.reduce((s, p) => s + p.lng, 0) / tr.polygon.length;
      const dist = Math.round(haversineKm(siteLat, siteLng, refLat, refLng) * 10) / 10;

      if (isPointInPolygon(siteLat, siteLng, tr.polygon)) {
        if (!bestInside || dist < bestInside.distanceKm) {
          bestInside = { territory: tr, distanceKm: dist, withinRadius: true };
        }
      } else if (dist <= 50) {
        if (!bestNearby || dist < bestNearby.distanceKm) {
          bestNearby = { territory: tr, distanceKm: dist, withinRadius: false };
        }
      }
      continue;
    }

    // Circle zone: check center + radiusKm
    if (typeof tr.centerLat !== 'number' || typeof tr.centerLng !== 'number') continue;
    const dist = Math.round(haversineKm(siteLat, siteLng, tr.centerLat, tr.centerLng) * 10) / 10;
    const radius = typeof tr.radiusKm === 'number' && tr.radiusKm > 0 ? tr.radiusKm : 15;
    if (dist <= radius) {
      if (!bestInside || dist < bestInside.distanceKm) {
        bestInside = { territory: tr, distanceKm: dist, withinRadius: true };
      }
    } else if (dist <= 50) {
      if (!bestNearby || dist < bestNearby.distanceKm) {
        bestNearby = { territory: tr, distanceKm: dist, withinRadius: false };
      }
    }
  }

  return bestInside ?? bestNearby;
}

/**
 * Deterministic 0–100 recommendation score for assigning a technician to a ticket.
 * Weights:
 *   - Availability & Active status (25 pts)
 *   - Skill & Proficiency match (35 pts)
 *   - Department & Territory match (20 pts)
 *   - Proximity / Distance to site (20 pts)
 *   - Daily Workload Balancing adjustment (+4 light load / -6 heavy / -15 at capacity)
 */
export function scoreTechnicianForAssignment(input: {
  tech: FsmTechnician;
  department?: string | null;
  territoryId?: string | null;
  requiredSkills?: string[];
  siteLat?: number | null;
  siteLng?: number | null;
  shifts?: readonly Pick<FsmTechnicianShift, 'entryType' | 'startsAt' | 'endsAt'>[];
  todayJobCount?: number;
  now?: Date;
}): TechnicianMatchRecommendation {
  const now = input.now ?? new Date();
  const badges: string[] = [];
  const warnings: string[] = [];
  let availabilityPts = 0;
  let skillsPts = 0;
  let territoryDeptPts = 0;
  let proximityPts = 0;
  let workloadAdj = 0;

  const avail = isTechnicianAvailableAt(input.tech, input.shifts ?? [], now);
  if (!avail.available) {
    warnings.push(avail.reason ?? 'Unavailable');
  } else if (input.tech.availabilityStatus === 'AVAILABLE') {
    availabilityPts = 25;
    badges.push('Available now');
  } else if (input.tech.availabilityStatus === 'ON_JOB' || input.tech.availabilityStatus === 'EN_ROUTE') {
    availabilityPts = 14;
    badges.push(input.tech.availabilityStatus === 'EN_ROUTE' ? 'En route' : 'Currently on job');
  } else {
    availabilityPts = 8;
  }

  // Skills & certification checks
  const req = (input.requiredSkills ?? []).map((s) => s.toUpperCase());
  const expired = expiredCertificationsOf(input.tech.skills, now);
  if (expired.length > 0) {
    warnings.push(`Expired cert: ${expired.map((c) => c.skillName).join(', ')}`);
  }

  if (req.length === 0) {
    skillsPts = input.tech.skills.length > 0 ? 25 : 15;
  } else {
    let matched = 0;
    let profSum = 0;
    for (const code of req) {
      const hit = input.tech.skills.find((s) => s.skillCode.toUpperCase() === code);
      if (hit) {
        const expStatus = getCertificationStatus(hit, now).status;
        if (hit.isCertification && expStatus === 'EXPIRED') {
          warnings.push(`Required cert expired: ${hit.skillName}`);
        } else {
          matched++;
          profSum += hit.proficiencyLevel;
        }
      }
    }
    const ratio = matched / req.length;
    skillsPts = Math.round(ratio * 27 + (matched > 0 ? Math.min(8, (profSum / matched) * 2) : 0));
    if (matched === req.length) badges.push('All required skills');
    else if (matched > 0) badges.push(`${matched}/${req.length} skills`);
    else warnings.push('Missing required skill');
  }

  // Department & territory
  if (input.department && input.tech.primaryDepartment === input.department) {
    territoryDeptPts += 12;
    badges.push('Matching dept');
  }
  if (input.territoryId) {
    const matchTerr = input.tech.territories.find((t) => t.territoryId === input.territoryId);
    if (matchTerr) {
      territoryDeptPts += matchTerr.isPrimary ? 8 : 5;
      badges.push(matchTerr.isPrimary ? 'Primary territory' : 'Secondary territory');
    }
  } else {
    territoryDeptPts += 6;
  }

  // Distance
  const techLat = input.tech.location?.latitude ?? input.tech.homeBaseLat;
  const techLng = input.tech.location?.longitude ?? input.tech.homeBaseLng;
  let distanceKm: number | null = null;
  if (
    typeof input.siteLat === 'number' &&
    typeof input.siteLng === 'number' &&
    typeof techLat === 'number' &&
    typeof techLng === 'number'
  ) {
    distanceKm = Math.round(haversineKm(techLat, techLng, input.siteLat, input.siteLng) * 10) / 10;
    if (distanceKm <= 5) proximityPts = 20;
    else if (distanceKm <= 15) proximityPts = 15;
    else if (distanceKm <= 35) proximityPts = 10;
    else proximityPts = 4;
    badges.push(`${distanceKm} km away`);
  } else {
    proximityPts = 10;
  }

  // Daily workload balancing (when live todayJobCount is provided)
  const maxDailyJobs = Math.max(1, input.tech.maxDailyJobs || 8);
  let utilizationPct: number | undefined;
  if (typeof input.todayJobCount === 'number' && Number.isFinite(input.todayJobCount) && input.todayJobCount >= 0) {
    const count = Math.floor(input.todayJobCount);
    utilizationPct = Math.round((count / maxDailyJobs) * 100);
    if (count >= maxDailyJobs) {
      workloadAdj = -15;
      warnings.push(`At daily capacity (${count}/${maxDailyJobs} jobs)`);
    } else if (count / maxDailyJobs >= 0.75) {
      workloadAdj = -6;
      badges.push(`Heavy load (${count}/${maxDailyJobs})`);
    } else if (count / maxDailyJobs <= 0.35) {
      workloadAdj = 4;
      badges.push(`${count}/${maxDailyJobs} jobs today`);
    } else {
      badges.push(`${count}/${maxDailyJobs} jobs today`);
    }
  }

  const rawScore = availabilityPts + skillsPts + territoryDeptPts + proximityPts + workloadAdj;
  const eligible = avail.available && !warnings.some((w) => w.startsWith('Required cert expired'));

  return {
    technicianId: input.tech.id,
    score: Math.max(0, Math.min(100, rawScore)),
    eligible,
    distanceKm,
    todayJobCount: typeof input.todayJobCount === 'number' ? Math.floor(input.todayJobCount) : undefined,
    maxDailyJobs,
    utilizationPct,
    breakdown: {
      availability: availabilityPts,
      skills: skillsPts,
      territoryDept: territoryDeptPts,
      proximity: proximityPts,
      workloadAdjustment: workloadAdj,
    },
    badges,
    warnings,
  };
}

/**
 * Generates a crisp, human-readable 1-sentence dispatcher rationale explaining
 * why a technician is the recommended assignment (used immediately & as fallback
 * whenever Gemini AI is unavailable).
 */
export function buildDeterministicAssignmentRationale(
  tech: FsmTechnician,
  rec: TechnicianMatchRecommendation,
  context?: {
    siteName?: string | null;
    territoryName?: string | null;
    requiredSkillNames?: string[];
  },
): string {
  const highlights: string[] = [];

  if (tech.availabilityStatus === 'AVAILABLE') {
    highlights.push('is available now');
  } else {
    highlights.push(`is currently ${tech.availabilityStatus.toLowerCase().replace('_', ' ')}`);
  }

  if (rec.distanceKm !== null) {
    const where = context?.siteName ? ` from ${context.siteName}` : ' from the site';
    highlights.push(`${rec.distanceKm} km${where}`);
  }

  if (rec.badges.includes('All required skills') && context?.requiredSkillNames?.length) {
    highlights.push(`holds valid ${context.requiredSkillNames.join(' & ')} certification/skill`);
  } else if (rec.badges.includes('All required skills')) {
    highlights.push('matches all required trade skills');
  } else if (tech.skills.length > 0) {
    highlights.push(`trained in ${tech.skills.slice(0, 2).map((s) => s.skillName).join(', ')}`);
  }

  if (rec.badges.includes('Primary territory') && context?.territoryName) {
    highlights.push(`covers ${context.territoryName} as Primary zone`);
  } else if (rec.badges.includes('Secondary territory') && context?.territoryName) {
    highlights.push(`covers ${context.territoryName} zone`);
  }

  if (typeof rec.todayJobCount === 'number' && typeof rec.maxDailyJobs === 'number') {
    highlights.push(`has ${rec.todayJobCount}/${rec.maxDailyJobs} jobs today`);
  }

  const base = `${tech.fullName} (${rec.score}% match) ${highlights.join(', ')}.`;
  if (rec.warnings.length > 0) {
    return `${base} Note: ${rec.warnings.join('; ')}.`;
  }
  return base;
}

// ── Granular FSM RBAC Evaluator ──────────────────────────────────────────────

export type FsmPermissionAction =
  | 'workforce:read'
  | 'workforce:write'
  | 'dispatch:assign'
  | 'tickets:escalate'
  | 'contracts:manage'
  | 'inventory:manage'
  | 'inventory:consume'
  | 'rbac:manage';

const ROLE_PERMISSIONS: Record<FsmRole, ReadonlySet<FsmPermissionAction>> = {
  FSM_ADMIN: new Set([
    'workforce:read',
    'workforce:write',
    'dispatch:assign',
    'tickets:escalate',
    'contracts:manage',
    'inventory:manage',
    'inventory:consume',
    'rbac:manage',
  ]),
  FSM_DISPATCHER: new Set(['workforce:read', 'dispatch:assign', 'tickets:escalate', 'inventory:manage', 'inventory:consume']),
  FSM_TEAM_LEAD: new Set(['workforce:read', 'dispatch:assign', 'tickets:escalate', 'inventory:manage', 'inventory:consume']),
  FSM_TECHNICIAN: new Set(['workforce:read', 'inventory:consume']),
  FSM_COMMERCIAL_MANAGER: new Set(['workforce:read', 'contracts:manage', 'inventory:manage']),
  FSM_VIEWER: new Set(['workforce:read']),
};

const PLATFORM_ADMIN_ROLES = new Set(['SUPER_ADMIN', 'TENANT_ADMIN']);
const PLATFORM_OPS_ROLES = new Set(['OPERATIONS_MANAGER', 'FLEET_MANAGER', 'OPERATIONS', 'MAINTENANCE_MANAGER', 'DISPATCHER']);
const PLATFORM_FIELD_ROLES = new Set(['TECHNICIAN', 'FIELD_TECHNICIAN', 'DRIVER', 'MECHANIC']);

/**
 * Evaluates whether a caller with `platformRole` + tenant `fsmScopes` can perform
 * `action`, optionally constrained by `targetTerritoryId` or `targetTeamId`.
 */
export function checkFsmPermission(input: {
  platformRole: string | null | undefined;
  fsmScopes: readonly Pick<FsmUserScope, 'fsmRole' | 'territoryId' | 'teamId'>[];
  action: FsmPermissionAction;
  targetTerritoryId?: string | null;
  targetTeamId?: string | null;
}): { allowed: boolean; reason?: string } {
  const role = (input.platformRole ?? '').trim().toUpperCase();
  if (PLATFORM_ADMIN_ROLES.has(role)) return { allowed: true };

  // Check explicit granular FSM scopes first (supports territory/team restrictions).
  if (input.fsmScopes.length > 0) {
    for (const s of input.fsmScopes) {
      if (!ROLE_PERMISSIONS[s.fsmRole]?.has(input.action)) continue;
      const terrMatch = !s.territoryId || !input.targetTerritoryId || s.territoryId === input.targetTerritoryId;
      const teamMatch = !s.teamId || !input.targetTeamId || s.teamId === input.targetTeamId;
      if (terrMatch && teamMatch) {
        return { allowed: true };
      }
    }
    return {
      allowed: false,
      reason: `Your FSM role/territory scope does not permit "${input.action}" for this target.`,
    };
  }

  // Backward-compatible fallback for existing platform operations roles when no granular scopes are assigned yet.
  if (PLATFORM_OPS_ROLES.has(role)) {
    if (input.action === 'rbac:manage') {
      return { allowed: false, reason: 'Only Tenant Admins or FSM Admins can manage FSM role scopes.' };
    }
    return { allowed: true };
  }

  if (PLATFORM_FIELD_ROLES.has(role) && input.action === 'inventory:consume') {
    return { allowed: true };
  }

  if (input.action === 'workforce:read') {
    return { allowed: true };
  }

  return { allowed: false, reason: `Insufficient permissions for "${input.action}".` };
}

// ── Input Normalization & Validation ─────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeCode(raw: string, maxLen = 40): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
}

export function validateTechnicianInput(input: {
  fullName?: unknown;
  email?: unknown;
  employeeCode?: unknown;
  maxDailyJobs?: unknown;
}): string | null {
  const name = String(input.fullName ?? '').trim();
  if (!name) return 'Technician full name is required.';
  if (name.length > 120) return 'Technician full name must be 120 characters or fewer.';

  const email = String(input.email ?? '').trim();
  if (!email || !EMAIL_RE.test(email)) return 'A valid email address is required.';

  if (input.employeeCode !== undefined && String(input.employeeCode).trim()) {
    const code = normalizeCode(String(input.employeeCode));
    if (!code) return 'Employee code must contain letters or digits.';
  }

  if (input.maxDailyJobs !== undefined && input.maxDailyJobs !== null && input.maxDailyJobs !== '') {
    const n = Number(input.maxDailyJobs);
    if (!Number.isInteger(n) || n < 1 || n > 50) return 'Max daily jobs must be an integer between 1 and 50.';
  }
  return null;
}

export function validateShiftWindow(startsAt: unknown, endsAt: unknown): string | null {
  const s = new Date(String(startsAt ?? ''));
  const e = new Date(String(endsAt ?? ''));
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return 'Valid start and end timestamps are required.';
  }
  if (e.getTime() <= s.getTime()) {
    return 'Shift end time must be after start time.';
  }
  return null;
}
