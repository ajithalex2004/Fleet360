/**
 * Port & Drayage — Pure location helpers: trailer location, UAE place names, milestone locations, haversine distance.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import type { DrayageTrailer } from './types';

const TRAILER_DONE_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'REJECTED', 'STREET_TURNED', 'CONTAINER_DROPPED', 'EMPTY_DEPOSITED']);
const TRAILER_LEFT_AT_CUSTOMER_STATUSES = new Set([
  'TRAILER_DETACHED',
  'CONTAINER_DETACHED',
  'REASSIGN_TRAILER_DETACHED',
  'READY_FOR_PICKUP',
  'CONTAINER_OFFLOADED',
  'WAITING_MT_RETURN',
]);

/**
 * Where a trailer is, from the jobs it was used on (newest first):
 * - on an active job and coupled to the truck: "On DRY-L1-1455 · DXB-66176" (+ the truck's last GPS place);
 * - left at a customer (trailer detached, or an L2 waiting for a truck): "<customer> (Ramp|Yard)";
 * - last job finished at the port: the drop terminal;
 * - otherwise the location typed on the trailer.
 */
export function resolveDrayageTrailerLocation(
  trailer: { id: string; currentLocation?: string | null },
  jobs: Array<{
    jobCode: string;
    jobPhase?: string | null;
    status?: string | null;
    assignedTrailerId?: string | null;
    assignedVehicleId?: string | null;
    assignedVehiclePlate?: string | null;
    trailerDetached?: boolean | null;
    placementLocation?: string | null;
    warehouseName?: string | null;
    terminalName?: string | null;
    returnTerminalName?: string | null;
    currentLat?: number | null;
    currentLng?: number | null;
    updatedAt?: string | null;
  }>,
): { text: string | null; source: DrayageTrailer['liveLocationSource'] } {
  const mine = jobs
    .filter((j) => j.assignedTrailerId && j.assignedTrailerId === trailer.id)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const placeLabel = (j: (typeof mine)[number]) => {
    const where = String(j.placementLocation || '').toUpperCase();
    const suffix = where === 'YARD' ? ' (Yard)' : where === 'RAMP' ? ' (Ramp)' : '';
    return `${j.warehouseName || 'Customer'}${suffix}`;
  };
  const active = mine.find((j) => !TRAILER_DONE_STATUSES.has(String(j.status || '').trim().toUpperCase()));
  if (active) {
    const st = String(active.status || '').trim().toUpperCase();
    const isL2 = String(active.jobPhase || '').toUpperCase() === 'L2' || active.jobCode.toUpperCase().includes('-L2');
    if (active.trailerDetached || TRAILER_LEFT_AT_CUSTOMER_STATUSES.has(st) || st.includes('REASSIGN TO') || st.includes('REASSIGN_TO')) {
      return { text: placeLabel(active), source: 'CUSTOMER' };
    }
    if (!active.assignedVehicleId) {
      // An L2 waiting for its truck: the trailer is still where the L1 left it, at the customer
      return isL2 ? { text: `${active.warehouseName || 'Customer'} (awaiting L2 pickup)`, source: 'CUSTOMER' } : { text: trailer.currentLocation || null, source: 'TYPED' };
    }
    const near =
      typeof active.currentLat === 'number' && typeof active.currentLng === 'number'
        ? ` · near ${resolveUaePlaceNameFromCoords(active.currentLat, active.currentLng)}`
        : '';
    return { text: `On ${active.jobCode} · ${active.assignedVehiclePlate || 'truck'}${near}`, source: 'ON_JOB' };
  }
  const last = mine[0];
  if (last) {
    const st = String(last.status || '').trim().toUpperCase();
    const isL2 = String(last.jobPhase || '').toUpperCase() === 'L2' || last.jobCode.toUpperCase().includes('-L2');
    if (isL2 || st === 'STREET_TURNED' || st === 'CONTAINER_DROPPED' || st === 'EMPTY_DEPOSITED') {
      return { text: last.returnTerminalName || last.terminalName || trailer.currentLocation || null, source: 'PORT' };
    }
    if (last.trailerDetached) return { text: placeLabel(last), source: 'CUSTOMER' };
  }
  return { text: trailer.currentLocation || null, source: trailer.currentLocation ? 'TYPED' : null };
}

const MAJOR_OPERATIONAL_MILESTONE_STATUSES = new Set([
  'ACCEPTED',
  'AWAITING_CONTAINER',
  'ARRIVED_AT_PORT',
  'AT_PORT',
  'EMPTY_AT_PORT',
  'CONTAINER_PICKED',
  'LOADED',
  'TRAILER_ATTACHED',
  'UNDER_INSPECTION',
  'INSPECTION_CLEARED',
  'INSPECTION_REPORTED',
  'INSPECTION_SKIPPED',
  'AWAITING_POD',
  'POD_SKIPPED',
  'PHOTO_UPLOADED',
  'EN_ROUTE_WAREHOUSE',
  'EN_ROUTE_TERMINAL',
  'IN_TRANSIT',
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
  'REMAIN_COUPLED',
  'UNLOAD_LOAD_COMPLETE',
  'SHUNTING_TO_YARD',
  'SHUNTING_TO_RAMP',
  'EPOD_SIGNED',
  'TRAILER_DETACHED',
  'CONTAINER_DETACHED',
  'REASSIGN_TRAILER_DETACHED',
  'FCL_REASSIGN',
  'MT_REASSIGN',
  'MT_REASSIGN TO YARD',
  'FCL_REASSIGN TO YARD',
  'FCL_REASSIGN TO RAMP',
  'MT_REASSIGN TO RAMP',
  'MT_REASSIGN_TO_YARD',
  'FCL_REASSIGN_TO_YARD',
  'FCL_REASSIGN_TO_RAMP',
  'MT_REASSIGN_TO_RAMP',
  'READY_FOR_PICKUP',
  'CONTAINER_OFFLOADED',
  'RETURN_TERMINAL_CHANGED',
  'CONTAINER_DROPPED',
  'EMPTY_DEPOSITED',
  'CONTAINER_DELIVERED',
  'COMPLETED',
]);

const UAE_GEOGRAPHIC_REFERENCE_POINTS: Array<{
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
}> = [
  // Abu Dhabi Island & Metropolitan
  { name: 'Al Nahyan, Abu Dhabi', lat: 24.4594, lng: 54.3818, radiusKm: 2.5 },
  { name: 'Al Mushrif, Abu Dhabi', lat: 24.4425, lng: 54.3965, radiusKm: 3.0 },
  { name: 'Al Bateen, Abu Dhabi', lat: 24.4535, lng: 54.3425, radiusKm: 3.0 },
  { name: 'Al Danah / Central Abu Dhabi', lat: 24.4882, lng: 54.3665, radiusKm: 3.0 },
  { name: 'Al Zahiyah / Mina Zayed, Abu Dhabi', lat: 24.5135, lng: 54.3775, radiusKm: 3.5 },
  { name: 'Al Reem Island, Abu Dhabi', lat: 24.4960, lng: 54.4060, radiusKm: 3.5 },
  { name: 'Al Maqta / Rabdan, Abu Dhabi', lat: 24.4160, lng: 54.4820, radiusKm: 4.0 },
  { name: 'Mussafah Industrial, Abu Dhabi', lat: 24.3540, lng: 54.5020, radiusKm: 6.5 },
  { name: 'ICAD Industrial City, Abu Dhabi', lat: 24.3120, lng: 54.4780, radiusKm: 6.5 },
  { name: 'Khalifa City, Abu Dhabi', lat: 24.4210, lng: 54.5750, radiusKm: 6.0 },
  { name: 'Mohammed Bin Zayed City, Abu Dhabi', lat: 24.3510, lng: 54.5580, radiusKm: 6.0 },
  { name: 'Yas Island / Shahama Corridor, Abu Dhabi', lat: 24.4950, lng: 54.6080, radiusKm: 7.0 },
  { name: 'KEZAD / Khalifa Port, Abu Dhabi', lat: 24.7920, lng: 54.6820, radiusKm: 8.5 },
  { name: 'Al Samha / Ghantoot (E11 Corridor)', lat: 24.8550, lng: 54.8450, radiusKm: 10.0 },
  { name: 'Al Ain Logistics Corridor', lat: 24.2075, lng: 55.7447, radiusKm: 18.0 },
  // Dubai & Jebel Ali Logistics Corridor
  { name: 'Jebel Ali Port (T1/T2/T3), Dubai', lat: 25.0112, lng: 55.0612, radiusKm: 2.8 },
  { name: 'JAFZA North Free Zone, Dubai', lat: 24.9910, lng: 55.0750, radiusKm: 3.0 },
  { name: 'JAFZA South Logistics Zone, Dubai', lat: 24.9642, lng: 55.0915, radiusKm: 3.5 },
  { name: 'National Industries Park (NIP), Dubai', lat: 24.9220, lng: 55.0680, radiusKm: 4.5 },
  { name: 'Dubai South (DWC Logistics District)', lat: 24.8960, lng: 55.1450, radiusKm: 6.0 },
  { name: 'Dubai Investments Park (DIP)', lat: 24.9850, lng: 55.1680, radiusKm: 5.5 },
  { name: 'Al Yalayis / E311 Freight Corridor, Dubai', lat: 25.0020, lng: 55.1350, radiusKm: 5.0 },
  { name: 'Al Marina / JLT, Dubai', lat: 25.0750, lng: 55.1420, radiusKm: 4.0 },
  { name: 'Al Quoz Industrial Area, Dubai', lat: 25.1360, lng: 55.2280, radiusKm: 5.5 },
  { name: 'Business Bay / Downtown, Dubai', lat: 25.1880, lng: 55.2680, radiusKm: 4.5 },
  { name: 'Ras Al Khor Industrial, Dubai', lat: 25.1780, lng: 55.3520, radiusKm: 5.5 },
  { name: 'Dubai Creek / Al Jaddaf, Dubai', lat: 25.2150, lng: 55.3280, radiusKm: 4.5 },
  { name: 'Port Rashid / Al Mina, Dubai', lat: 25.2620, lng: 55.2780, radiusKm: 4.5 },
  { name: 'Deira / Al Qusais Industrial, Dubai', lat: 25.2810, lng: 55.3880, radiusKm: 6.0 },
  // Northern Emirates
  { name: 'Sharjah Industrial Area', lat: 25.3180, lng: 55.4120, radiusKm: 8.5 },
  { name: 'Ajman Industrial Zone', lat: 25.3890, lng: 55.4790, radiusKm: 8.0 },
  { name: 'Saqr Port / Ras Al Khaimah', lat: 25.7890, lng: 55.9430, radiusKm: 18.0 },
  { name: 'Fujairah Port Corridor', lat: 25.1288, lng: 56.3265, radiusKm: 18.0 },
];

function calcDistanceKmFast(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function resolveUaePlaceNameFromCoords(
  lat: number,
  lng: number,
  options?: {
    terminalName?: string | null;
    termLat?: number | null;
    termLng?: number | null;
    warehouseName?: string | null;
    whLat?: number | null;
    whLng?: number | null;
  },
): string {
  if (
    options?.terminalName &&
    options.termLat != null &&
    options.termLng != null &&
    calcDistanceKmFast(lat, lng, Number(options.termLat), Number(options.termLng)) <= 2.2
  ) {
    return String(options.terminalName).trim();
  }
  if (
    options?.warehouseName &&
    options.whLat != null &&
    options.whLng != null &&
    calcDistanceKmFast(lat, lng, Number(options.whLat), Number(options.whLng)) <= 2.0
  ) {
    return String(options.warehouseName).trim();
  }

  let bestName = '';
  let bestDistKm = Infinity;
  for (const ref of UAE_GEOGRAPHIC_REFERENCE_POINTS) {
    const d = calcDistanceKmFast(lat, lng, ref.lat, ref.lng);
    if (d <= ref.radiusKm && d < bestDistKm) {
      bestDistKm = d;
      bestName = ref.name;
    }
  }
  if (bestName) return bestName;

  for (const ref of UAE_GEOGRAPHIC_REFERENCE_POINTS) {
    const d = calcDistanceKmFast(lat, lng, ref.lat, ref.lng);
    if (d < bestDistKm) {
      bestDistKm = d;
      bestName = ref.name;
    }
  }
  if (bestName && bestDistKm <= 25) {
    return bestName;
  }
  if (lat >= 24.15 && lat <= 24.75 && lng >= 54.15 && lng <= 54.85) {
    return 'Abu Dhabi Mobile GPS';
  }
  if (lat >= 24.80 && lat <= 25.32 && lng >= 54.90 && lng <= 55.55) {
    return 'Dubai Mobile GPS';
  }
  return 'Driver Mobile GPS';
}

export function extractCoordsFromLocationText(text?: string | null): { lat: number; lng: number; prefix: string } | null {
  if (!text) return null;
  const m = String(text).match(/^(.*?)\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)\s*$/);
  if (!m) return null;
  const lat = Number(m[2]);
  const lng = Number(m[3]);
  if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return null;
  return {
    prefix: m[1].trim(),
    lat,
    lng,
  };
}

export function resolveOperationalMilestoneLocation(args: {
  status: string;
  rawNotes?: string | null;
  explicitLocation?: string | null;
  lat?: number | null;
  lng?: number | null;
  jobPhase?: string | null;
  jobCode?: string | null;
  terminalName?: string | null;
  warehouseName?: string | null;
  termLat?: number | null;
  termLng?: number | null;
  whLat?: number | null;
  whLng?: number | null;
}): string | undefined {
  const cleanStatus = String(args.status || '')
    .replace(/^MILESTONE_ALERT_/i, '')
    .trim()
    .toUpperCase();

  if (!MAJOR_OPERATIONAL_MILESTONE_STATUSES.has(cleanStatus)) {
    return undefined;
  }

  const terminalName = String(args.terminalName || 'DPW-Jebel Ali-T1').trim();
  const warehouseName = String(args.warehouseName || 'Consignee Warehouse').trim();
  const tLat = args.termLat != null && Number(args.termLat) !== 0 ? Number(args.termLat) : 25.0112;
  const tLng = args.termLng != null && Number(args.termLng) !== 0 ? Number(args.termLng) : 55.0612;
  const wLat = args.whLat != null && Number(args.whLat) !== 0 ? Number(args.whLat) : 24.9642;
  const wLng = args.whLng != null && Number(args.whLng) !== 0 ? Number(args.whLng) : 55.0915;

  const isHardcodedFacilityPrefix = (prefix: string, lat: number, lng: number): boolean => {
    const p = prefix.trim().toLowerCase();
    if (!p) return true;
    const termLower = terminalName.toLowerCase();
    const whLower = warehouseName.toLowerCase();
    if (
      p === termLower ||
      p === 'dpw-jebel ali-t1' ||
      p === 'port terminal' ||
      p.startsWith('e11 corridor') ||
      p.includes(`→ ${termLower}`)
    ) {
      return calcDistanceKmFast(lat, lng, tLat, tLng) > 2.5;
    }
    if (
      p === whLower ||
      p === 'consignee warehouse' ||
      p.includes(`→ ${whLower}`)
    ) {
      return calcDistanceKmFast(lat, lng, wLat, wLng) > 2.2;
    }
    return false;
  };

  const normalizeTaggedLocation = (rawLoc: string): string => {
    const parsed = extractCoordsFromLocationText(rawLoc);
    if (!parsed) return rawLoc.trim();
    const { prefix, lat, lng } = parsed;
    if (isHardcodedFacilityPrefix(prefix, lat, lng)) {
      const truePlace = resolveUaePlaceNameFromCoords(lat, lng, {
        terminalName,
        termLat: tLat,
        termLng: tLng,
        warehouseName,
        whLat: wLat,
        whLng: wLng,
      });
      return `${truePlace} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    }
    return `${prefix} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
  };

  const notesStr = String(args.rawNotes || '');
  const locTagMatch = notesStr.match(/\[LOC:([^\]]+)\]/i);
  if (locTagMatch && locTagMatch[1]?.trim()) {
    return normalizeTaggedLocation(locTagMatch[1].trim());
  }

  if (args.explicitLocation && String(args.explicitLocation).trim()) {
    return normalizeTaggedLocation(String(args.explicitLocation).trim());
  }

  const hasLiveCoords =
    args.lat != null &&
    args.lng != null &&
    !isNaN(Number(args.lat)) &&
    !isNaN(Number(args.lng)) &&
    (Number(args.lat) !== 0 || Number(args.lng) !== 0);

  if (hasLiveCoords) {
    const finalLat = Number(args.lat);
    const finalLng = Number(args.lng);
    const placeName = resolveUaePlaceNameFromCoords(finalLat, finalLng, {
      terminalName,
      termLat: tLat,
      termLng: tLng,
      warehouseName,
      whLat: wLat,
      whLng: wLng,
    });
    return `${placeName} (${finalLat.toFixed(4)}, ${finalLng.toFixed(4)})`;
  }

  const isL2 =
    String(args.jobPhase || '').toUpperCase() === 'L2' ||
    String(args.jobCode || '').toUpperCase().includes('-L2');
  const cLat = Number(((tLat + wLat) / 2).toFixed(4));
  const cLng = Number(((tLng + wLng) / 2).toFixed(4));

  let stageFacility = terminalName;
  let stageLat = tLat;
  let stageLng = tLng;

  if (isL2) {
    if (['ACCEPTED', 'CONTAINER_PICKED', 'TRAILER_ATTACHED', 'AWAITING_POD'].includes(cleanStatus)) {
      stageFacility = warehouseName;
      stageLat = wLat;
      stageLng = wLng;
    } else if (['EN_ROUTE_TERMINAL', 'IN_TRANSIT'].includes(cleanStatus)) {
      stageFacility = `E11 Corridor → ${terminalName}`;
      stageLat = cLat;
      stageLng = cLng;
    } else {
      stageFacility = terminalName;
      stageLat = tLat;
      stageLng = tLng;
    }
  } else {
    if (
      [
        'ACCEPTED',
        'AWAITING_CONTAINER',
        'ARRIVED_AT_PORT',
        'AT_PORT',
        'CONTAINER_PICKED',
        'LOADED',
        'UNDER_INSPECTION',
      ].includes(cleanStatus)
    ) {
      stageFacility = terminalName;
      stageLat = tLat;
      stageLng = tLng;
    } else if (['EN_ROUTE_WAREHOUSE', 'IN_TRANSIT'].includes(cleanStatus)) {
      stageFacility = `E11 Corridor → ${warehouseName}`;
      stageLat = cLat;
      stageLng = cLng;
    } else {
      stageFacility = warehouseName;
      stageLat = wLat;
      stageLng = wLng;
    }
  }

  return `${stageFacility} (${stageLat.toFixed(4)}, ${stageLng.toFixed(4)})`;
}

export function computeHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
