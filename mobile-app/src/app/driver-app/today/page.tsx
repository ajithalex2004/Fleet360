'use client';

/**
 * src/app/(driver)/driver-app/today/page.tsx
 *
 * Simplified LogiXL-Connect Driver App Experience:
 * - Dashboard ("My Jobs") with Active Jobs & History tabs
 * - Single Next-Action Job Detail View (L1, L2, and Reassignment workflows)
 * - Direct Google Maps Turn-by-Turn Navigation for Pickup & Dropoff
 * - 1-Tap ETC Selection Modal (1 Hr / 2 Hrs / 3 Hrs / 4 Hrs) for Placed @ Ramp
 * - Inspection Photo / Document Attachment during Under Inspection
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Bell,
  Camera,
  CheckCircle2,
  Clock,
  FileText,
  Fingerprint,
  Lock,
  MapPin,
  MessageSquare,
  Navigation,
  Send,
  RefreshCw,
  Truck,
  X,
} from 'lucide-react';
import { getApiEndpoint } from '@/lib/api-endpoint';
import { MobileSettingsMenu } from '@/components/mobile/MobileSettingsMenu';
import { useMobileI18n } from '@/contexts/MobileLanguageContext';
import { translateDriverText } from '@/lib/i18n/driver-app-i18n';
import {
  formatStatusLockRemaining,
  useDriverStatusActionLock,
} from '@/lib/driver-status-action-lock';
import {
  resetAutoPushSessionCache,
  startAutoEnableMobilePush,
} from '@/lib/push/auto-enable';
import {
  COMPLETED_JOB_LOCK_MESSAGE,
  isDriverJobLockedForRole,
} from '@/lib/auth/completed-job-lock';
import {
  formatAbuDhabiDateTime,
  formatAbuDhabiTime,
  parseAbuDhabiDateTimeToIso,
} from '@/lib/time/abu-dhabi';

function computeHaversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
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

const UAE_GEOGRAPHIC_REFERENCE_POINTS: Array<{
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
}> = [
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
  { name: 'Sharjah Industrial Area', lat: 25.3180, lng: 55.4120, radiusKm: 8.5 },
  { name: 'Ajman Industrial Zone', lat: 25.3890, lng: 55.4790, radiusKm: 8.0 },
  { name: 'Saqr Port / Ras Al Khaimah', lat: 25.7890, lng: 55.9430, radiusKm: 18.0 },
  { name: 'Fujairah Port Corridor', lat: 25.1288, lng: 56.3265, radiusKm: 18.0 },
];

function resolveUaePlaceNameFromCoords(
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
    computeHaversineKm(lat, lng, Number(options.termLat), Number(options.termLng)) <= 2.2
  ) {
    return String(options.terminalName).trim();
  }
  if (
    options?.warehouseName &&
    options.whLat != null &&
    options.whLng != null &&
    computeHaversineKm(lat, lng, Number(options.whLat), Number(options.whLng)) <= 2.0
  ) {
    return String(options.warehouseName).trim();
  }

  let bestName = '';
  let bestDistKm = Infinity;
  for (const ref of UAE_GEOGRAPHIC_REFERENCE_POINTS) {
    const d = computeHaversineKm(lat, lng, ref.lat, ref.lng);
    if (d <= ref.radiusKm && d < bestDistKm) {
      bestDistKm = d;
      bestName = ref.name;
    }
  }
  if (bestName) return bestName;

  for (const ref of UAE_GEOGRAPHIC_REFERENCE_POINTS) {
    const d = computeHaversineKm(lat, lng, ref.lat, ref.lng);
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

interface GeofenceTarget {
  name: string;
  type: 'CIRCLE' | 'POLYGON';
  lat: number;
  lng: number;
  radiusMeters: number;
  coordinates?: Array<{ lat: number; lng: number }>;
}

interface DrayageChatMessage {
  id: string;
  senderRole: string;
  senderName: string;
  message: string;
  isUrgent?: boolean;
  isBroadcast?: boolean;
  createdAt: string;
}

interface DrayageAssignment {
  id: string;
  jobCode: string;
  jobPhase: 'L1' | 'L2';
  shipmentType: 'IMPORT' | 'EXPORT';
  status: string;
  priority: string;
  customerName?: string | null;
  clientName?: string | null;
  clientDestination?: string | null;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  terminalName: string;
  warehouseName: string;
  tokenNumber?: string | null;
  pcsTokenNumber?: string | null;
  pcsSlotStart?: string | null;
  pcsSlotEnd?: string | null;
  tokenTimeSlot?: string | null;
  customsInspection?: boolean;
  municipalityInspection?: boolean;
  cpipInspection?: boolean;
  mercInspection?: boolean;
  boxcareInspection?: boolean;
  inspectionStatus?: string | null;
  requiresInspection?: boolean;
  podRequired?: boolean;
  podStatus?: 'NOT_REQUIRED' | 'PENDING' | 'CAPTURED' | string;
  /** Remain Coupled: the truck stays coupled to the container at the customer. */
  remainCoupled?: boolean | null;
  /** Remain Coupled phase 2: the L1 planned for this truck after Return to Port. */
  plannedNextJob?: {
    jobId: string;
    jobCode: string;
    containerNumber: string;
    terminalName: string;
    warehouseName: string;
    slotStart?: string | null;
    slotEnd?: string | null;
  } | null;
  assignedDriverId?: string | null;
  assignedDriverName?: string | null;
  assignedVehiclePlate: string | null;
  assignedTrailerPlate: string | null;
  placementLocation: string | null;
  trailerDetached: boolean;
  etcTime: string | null;
  etcAlertStatus: string;
  rateAmountAed?: number;
  driverAllowanceAed?: number;
  notes?: string | null;
  podSignatureName?: string | null;
  podSignedAt?: string | null;
  podPhotoUrl?: string | null;
  terminalGeofence?: GeofenceTarget;
  warehouseGeofence?: GeofenceTarget;
  updatedAt?: string | null;
  messages?: DrayageChatMessage[];
}

function formatDriverTokenTimeSlot(job: DrayageAssignment | null | undefined): string | null {
  if (!job) return null;
  if (job.tokenTimeSlot && job.tokenTimeSlot.trim()) {
    return job.tokenTimeSlot.trim();
  }
  if (job.pcsSlotStart) {
    const sDt = new Date(job.pcsSlotStart);
    if (!Number.isNaN(sDt.getTime())) {
      const eDt = job.pcsSlotEnd
        ? new Date(job.pcsSlotEnd)
        : new Date(sDt.getTime() + 2 * 60 * 60 * 1000);
      if (!Number.isNaN(eDt.getTime())) {
        return `${formatAbuDhabiTime(sDt, { hour12: true, includeLabel: false })} – ${formatAbuDhabiTime(eDt, { hour12: true })}`;
      }
    }
  }
  return null;
}

interface EpodSignatureInfo {
  receiverName: string;
  receiverRole: string;
  signatureDataUri: string;
  uploadedPodDataUri?: string | null;
  uploadedPodFileName?: string | null;
  captureMethod?: 'SIGN_ON_GLASS' | 'UPLOADED_POD' | 'BOTH';
  signedAt: string;
}

interface NextStepMeta {
  nextStatus: string;
  label: string;
  description: string;
  color: string;
  isDualChoice?: boolean;
  isReassign?: boolean;
  canManualInspectOverride?: boolean;
  /** A second button next to the main one (e.g. Trailer Detached | Remain Coupled). */
  secondary?: { nextStatus: string; label: string; color: string };
}

// ── Remain Coupled (live unload / load with the truck still coupled) ──────────
const COUPLED_PLACEMENT_STATUSES = new Set([
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
]);
const COUPLED_MOVEMENT_STATUSES = new Set(['UNLOAD_LOAD_COMPLETE', 'SHUNTING_TO_YARD', 'SHUNTING_TO_RAMP']);

/** Same rule as the server: coupled flag at a placement, or one of the coupled-only steps. */
function isDriverJobCoupled(
  job: Pick<DrayageAssignment, 'status' | 'remainCoupled' | 'trailerDetached'> | null | undefined,
): boolean {
  if (!job) return false;
  const s = (job.status || '').toUpperCase();
  if (COUPLED_MOVEMENT_STATUSES.has(s)) return true;
  return Boolean(job.remainCoupled) && !job.trailerDetached && COUPLED_PLACEMENT_STATUSES.has(s);
}

const REMAIN_COUPLED_SECONDARY = { nextStatus: 'REMAIN_COUPLED', label: 'Remain Coupled', color: '#475569' };

function unloadLoadCompleteStep(job: DrayageAssignment): NextStepMeta {
  const isExport = job.shipmentType === 'EXPORT';
  return {
    nextStatus: 'UNLOAD_LOAD_COMPLETE',
    label: isExport ? 'Loading Complete' : 'Unloading Complete',
    description: isExport
      ? 'Tap when the customer has finished loading the container'
      : 'Tap when the customer has finished unloading the container',
    color: '#0f766e',
  };
}

function returnToPortStep(job: DrayageAssignment): NextStepMeta {
  const isExport = job.shipmentType === 'EXPORT';
  return {
    nextStatus: 'RETURN_TO_PORT',
    label: isExport ? 'Return FCL to Port' : 'Return Empty to Port',
    description: 'Take the container straight to the port on this truck: the job continues as the L2',
    color: '#2563eb',
  };
}

function getDriverJobInspectionBadges(job: DrayageAssignment | null | undefined): string[] {
  if (!job) return [];
  const badges: string[] = [];
  if (job.customsInspection) badges.push('Dubai Customs');
  if (job.municipalityInspection) badges.push('Dubai Municipality');
  if (job.cpipInspection) badges.push('CPIP');
  if (job.mercInspection) badges.push('Merc');
  if (job.boxcareInspection) badges.push('Boxcare');
  return badges;
}

function doesDriverJobRequireInspection(job: DrayageAssignment | null | undefined): boolean {
  if (!job) return false;
  if (typeof job.requiresInspection === 'boolean') {
    return job.requiresInspection;
  }
  const hasAnyFlag = Boolean(
    job.customsInspection ||
      job.municipalityInspection ||
      job.cpipInspection ||
      job.mercInspection ||
      job.boxcareInspection,
  );
  const inspUpper = String(job.inspectionStatus || '').toUpperCase();
  return hasAnyFlag || ['HOLD_PENDING', 'INSPECTION_BOOKED', 'REJECTED'].includes(inspUpper);
}

/** Optional L2 POD stage: only containers flagged "POD Required" stop at the ramp for a POD. */
function doesDriverJobRequirePod(job: DrayageAssignment | null | undefined): boolean {
  return Boolean(job?.podRequired);
}

// Terminal statuses where the driver's leg is finished and the job moves to History
const HISTORY_STATUSES = new Set([
  'COMPLETED',
  'EMPTY_DEPOSITED',
  'TRAILER_DETACHED',
  'CONTAINER_DETACHED',
  'REASSIGN_TRAILER_DETACHED',
  'READY_FOR_PICKUP',
  'CONTAINER_DROPPED',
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
]);

/**
 * Exact LogiXL-Connect Single Next-Action State Machine
 * Matches LogiXL-Connect/mobile/src/screens/JobDetailScreen.js (getNextStep)
 */
function getNextStep(job: DrayageAssignment): NextStepMeta | null {
  const status = (job.status || 'ASSIGNED').toUpperCase();
  const isL2 = job.jobPhase === 'L2' || (job.jobCode && job.jobCode.includes('-L2'));
  const isReassign =
    status === 'RE-ASSIGNED' ||
    status === 'TRAILER_ATTACHED' ||
    status === 'REASSIGN_PLACED_AT_RAMP' ||
    status === 'REASSIGN_PLACED_AT_YARD';
  const coupled = isDriverJobCoupled(job);

  if (HISTORY_STATUSES.has(status)) {
    return null;
  }

  // 0. Remain Coupled steps (same driver and truck, no reassign)
  if (!isL2) {
    if (status === 'UNLOAD_LOAD_COMPLETE') {
      return {
        ...returnToPortStep(job),
        secondary: { nextStatus: 'SHUNTING_TO_YARD', label: 'Move to Yard', color: '#d97706' },
      };
    }
    if (status === 'SHUNTING_TO_YARD') {
      return {
        nextStatus: 'REASSIGN_PLACED_AT_YARD',
        label: 'Placed @ Yard',
        description: 'Confirm the container is placed at the Yard',
        color: '#f59e0b',
        isReassign: true,
      };
    }
    if (status === 'SHUNTING_TO_RAMP') {
      return {
        nextStatus: 'REASSIGN_PLACED_AT_RAMP',
        label: 'Placed @ Ramp',
        description: 'Confirm the container is placed at the Ramp',
        color: '#10b981',
        isReassign: true,
      };
    }
    if (coupled && (status === 'PLACED_AT_RAMP' || status === 'REASSIGN_PLACED_AT_RAMP')) {
      return unloadLoadCompleteStep(job);
    }
    if (coupled && status === 'PLACED_AT_YARD') {
      return {
        nextStatus: 'SHUNTING_TO_RAMP',
        label: 'Move to Ramp',
        description: 'Move the coupled container from the Yard to the Ramp yourself',
        color: '#10b981',
      };
    }
    if (coupled && status === 'REASSIGN_PLACED_AT_YARD') {
      return returnToPortStep(job);
    }
  }

  // 1. Reassignment Workflow (Yard <-> Ramp / Reassigned Trailer)
  if (isReassign) {
    const originLocation = (job.placementLocation || '').toUpperCase();
    switch (status) {
      case 'RE-ASSIGNED':
        return {
          nextStatus: 'TRAILER_ATTACHED',
          label: 'Trailer Attached',
          description:
            originLocation === 'RAMP'
              ? 'Confirm trailer is coupled at the Ramp to move container to the Yard'
              : 'Confirm trailer is coupled at the Yard to move container to the Ramp',
          color: '#2563eb',
          isReassign: true,
        };
      case 'TRAILER_ATTACHED':
        if (originLocation === 'RAMP') {
          return {
            nextStatus: 'REASSIGN_PLACED_AT_YARD',
            label: 'Placed @ Yard',
            description: 'Confirm container has been shunted from the Ramp and placed at the Yard',
            color: '#f59e0b',
            isReassign: true,
          };
        }
        if (originLocation === 'YARD') {
          return {
            nextStatus: 'REASSIGN_PLACED_AT_RAMP',
            label: 'Placed @ Ramp',
            description: 'Confirm container has been shunted from the Yard and placed at the Ramp',
            color: '#10b981',
            isReassign: true,
          };
        }
        return {
          nextStatus: 'REASSIGN_PLACED',
          label: 'Select Placement',
          description: 'Choose whether container is placed at Yard or Ramp',
          color: '#f59e0b',
          isDualChoice: true,
          isReassign: true,
        };
      case 'REASSIGN_PLACED_AT_RAMP':
        return {
          nextStatus: 'REASSIGN_TRAILER_DETACHED',
          label: 'Trailer Detached',
          description: 'Confirm trailer is uncoupled at the ramp to finish your job',
          color: '#7c3aed',
          isReassign: true,
          secondary: REMAIN_COUPLED_SECONDARY,
        };
      case 'REASSIGN_PLACED_AT_YARD':
        // Second yard placement (shunted back from the Ramp): the driver must confirm the
        // trailer is uncoupled before the container counts as Ready for Pickup. The server
        // resolves REASSIGN_TRAILER_DETACHED here to READY_FOR_PICKUP and activates the L2.
        return {
          nextStatus: 'REASSIGN_TRAILER_DETACHED',
          label: 'Trailer Detached',
          description: 'Confirm trailer is uncoupled at the yard so the container is ready for pickup',
          color: '#7c3aed',
          isReassign: true,
          secondary: REMAIN_COUPLED_SECONDARY,
        };
      default:
        return null;
    }
  }

  // 2. Leg 2 (L2 Empty Return: Warehouse -> Port Terminal)
  if (isL2) {
    switch (status) {
      case 'ASSIGNED':
      case 'PENDING':
        return {
          nextStatus: 'CONTAINER_PICKED',
          label: 'Container Picked',
          description: 'Confirm empty container is picked up from customer warehouse',
          color: '#2563eb',
        };
      case 'CONTAINER_PICKED':
        if (doesDriverJobRequirePod(job)) {
          return {
            nextStatus: 'AWAITING_POD',
            label: 'Awaiting POD',
            description: 'POD required for this container — collect the signed POD at the ramp before departing',
            color: '#7c3aed',
          };
        }
        return {
          nextStatus: 'EN_ROUTE_TERMINAL',
          label: 'En Route to Terminal',
          description: 'Start transit back to the port terminal',
          color: '#0891b2',
        };
      case 'AWAITING_POD':
        return {
          nextStatus: 'EN_ROUTE_TERMINAL',
          label: 'En Route to Terminal',
          description: doesDriverJobRequirePod(job)
            ? 'Capture the signed POD (sign-on-glass or upload), then start transit to the port terminal'
            : 'Start transit back to the port terminal',
          color: '#0891b2',
        };
      case 'EN_ROUTE_TERMINAL':
      case 'IN_TRANSIT':
      case 'EMPTY_AT_PORT':
        return {
          nextStatus: 'ARRIVED_AT_PORT',
          label: 'Arrived at Port',
          description: 'Confirm arrival at the port terminal gate',
          color: '#f59e0b',
        };
      case 'ARRIVED_AT_PORT':
      case 'AT_PORT':
        if (doesDriverJobRequireInspection(job)) {
          const agencies = getDriverJobInspectionBadges(job);
          return {
            nextStatus: 'UNDER_INSPECTION',
            label: 'Under Inspection',
            description:
              agencies.length > 0
                ? `Regulatory inspection required (${agencies.join(', ')}) — proceed to gate inspection`
                : 'Container is undergoing port gate inspection',
            color: '#7c3aed',
          };
        }
        return {
          nextStatus: 'CONTAINER_DROPPED',
          label: 'Container Dropped',
          description: 'No regulatory inspection flags — confirm empty container is dropped off at port terminal',
          color: '#10b981',
          canManualInspectOverride: true,
        };
      case 'UNDER_INSPECTION':
        return {
          nextStatus: 'CONTAINER_DROPPED',
          label: 'Container Dropped',
          description: 'Confirm empty container is dropped off at port terminal',
          color: '#10b981',
        };
      default:
        return null;
    }
  }

  // 3. Leg 1 (L1 Full Container Delivery: Port Terminal -> Warehouse)
  switch (status) {
    case 'ASSIGNED':
    case 'PENDING':
      return {
        nextStatus: 'ACCEPTED',
        label: 'Job Accepted',
        description: 'Accept this job to start the container pickup process',
        color: '#2563eb',
      };
    case 'ACCEPTED':
      return {
        nextStatus: 'AWAITING_CONTAINER',
        label: 'Reached @ Terminal - Awaiting Container',
        description: 'Reached at Port Terminal and waiting for the Container',
        color: '#0e7490',
      };
    case 'AWAITING_CONTAINER':
      return {
        nextStatus: 'CONTAINER_PICKED',
        label: 'Container Picked',
        description: 'Container has been picked up at the port terminal',
        color: '#0891b2',
      };
    case 'CONTAINER_PICKED':
    case 'AT_PORT':
      if (doesDriverJobRequireInspection(job)) {
        const agencies = getDriverJobInspectionBadges(job);
        return {
          nextStatus: 'UNDER_INSPECTION',
          label: 'Awaiting Inspection',
          description:
            agencies.length > 0
              ? `Regulatory inspection required (${agencies.join(', ')}) — proceed to inspection bay (attach photos if required)`
              : 'Container is under customs/port inspection (attach photos if required)',
          color: '#7c3aed',
        };
      }
      return {
        nextStatus: 'EN_ROUTE_WAREHOUSE',
        label: 'En Route to WareHouse',
        description: 'No regulatory inspection flags — depart port directly en route to customer warehouse',
        color: '#f59e0b',
        canManualInspectOverride: true,
      };
    case 'UNDER_INSPECTION':
      return {
        nextStatus: 'EN_ROUTE_WAREHOUSE',
        label: 'En Route to WareHouse',
        description: 'Inspection complete — depart port en route to customer warehouse',
        color: '#f59e0b',
      };
    case 'EN_ROUTE_WAREHOUSE':
    case 'IN_TRANSIT':
    case 'LOADED':
      return {
        nextStatus: 'PLACED',
        label: 'Select Placement',
        description: 'Arrived at warehouse — choose Placed @ Yard or Placed @ Ramp',
        color: '#10b981',
        isDualChoice: true,
      };
    case 'PLACED_AT_RAMP':
    case 'PLACED_AT_YARD':
      return {
        nextStatus: 'TRAILER_DETACHED',
        label: 'Trailer Detached',
        description: 'Confirm trailer is detached to complete this job',
        color: '#10b981',
        secondary: REMAIN_COUPLED_SECONDARY,
      };
    default:
      return null;
  }
}

type DriverBadgeJob = Pick<
  DrayageAssignment,
  'status' | 'jobPhase' | 'jobCode' | 'shipmentType' | 'placementLocation' | 'remainCoupled' | 'trailerDetached'
>;

/** Status shown to the driver (texts from the L1 → L2 Workflow with Remain Coupled). */
function getStatusBadgeStyle(job: DriverBadgeJob): { bg: string; text: string; label: string } {
  const s = (job.status || 'ASSIGNED').toUpperCase();
  const isL2 = job.jobPhase === 'L2' || Boolean(job.jobCode && job.jobCode.includes('-L2'));
  const isExport = job.shipmentType === 'EXPORT';
  const coupled = isDriverJobCoupled(job);
  const origin = (job.placementLocation || '').toUpperCase();
  const amber = { bg: 'bg-amber-100 border-amber-300', text: 'text-amber-800' };
  const emerald = { bg: 'bg-emerald-100 border-emerald-300', text: 'text-emerald-800' };
  const teal = { bg: 'bg-teal-100 border-teal-400', text: 'text-teal-900' };
  const indigo = { bg: 'bg-indigo-100 border-indigo-300', text: 'text-indigo-800' };
  const cyan = { bg: 'bg-cyan-100 border-cyan-300', text: 'text-cyan-800' };
  const coupledWorkLabel = isExport ? 'Coupled, Loading in Progress' : 'Coupled, Unloading in Progress';

  if (s.includes('REASSIGN')) {
    // MT_Reassign to Yard, FCL_Reassign to Ramp, ... (after a detach, the driver's leg is done)
    const prefix = s.startsWith('MT') ? 'MT' : 'FCL';
    const dir = s.includes('YARD') ? ' to Yard' : s.includes('RAMP') ? ' to Ramp' : '';
    if (s !== 'REASSIGN_PLACED_AT_RAMP' && s !== 'REASSIGN_PLACED_AT_YARD' && s !== 'REASSIGN_TRAILER_DETACHED') {
      return { ...emerald, label: `${prefix} Reassign${dir}` };
    }
  }

  switch (s) {
    case 'ASSIGNED':
    case 'PENDING':
      return { ...amber, label: 'Assigned' };
    case 'RE-ASSIGNED':
      return { bg: 'bg-orange-100 border-orange-300', text: 'text-orange-800', label: 'Re-assigned' };
    case 'ACCEPTED':
      return { bg: 'bg-blue-100 border-blue-300', text: 'text-blue-800', label: 'Accepted & Moving to Container Location' };
    case 'AWAITING_CONTAINER':
      return { bg: 'bg-sky-100 border-sky-300', text: 'text-sky-800', label: 'Reached Terminal & Waiting for Container' };
    case 'CONTAINER_PICKED':
    case 'LOADED':
      return { ...cyan, label: isL2 ? 'Container Picked (L2)' : 'Container Picked' };
    case 'TRAILER_ATTACHED':
      if (isL2) return { ...cyan, label: 'Container Picked (L2)' };
      return {
        ...cyan,
        label: origin === 'YARD' ? 'Trailer Attached & Moving to Ramp' : 'Trailer attached & Moving to Yard',
      };
    case 'UNDER_INSPECTION':
      return {
        bg: 'bg-purple-100 border-purple-300',
        text: 'text-purple-800',
        label: isL2 ? 'Under Inspection' : 'Waiting for Inspection',
      };
    case 'AWAITING_POD':
      return { bg: 'bg-violet-100 border-violet-300', text: 'text-violet-800', label: 'Awaiting POD' };
    case 'EN_ROUTE_WAREHOUSE':
      return { ...indigo, label: 'Container Picked & En Route to Warehouse' };
    case 'EN_ROUTE_TERMINAL':
      return { ...indigo, label: 'En Route to Terminal' };
    case 'IN_TRANSIT':
      return { ...indigo, label: isL2 ? 'En Route to Terminal' : 'Container Picked & En Route to Warehouse' };
    case 'ARRIVED_AT_PORT':
    case 'AT_PORT':
    case 'EMPTY_AT_PORT':
      return { ...amber, label: 'At Port Terminal' };
    case 'PLACED_AT_RAMP':
      return coupled ? { ...teal, label: coupledWorkLabel } : { ...emerald, label: 'Reached Customer Loc, Placed @ Ramp' };
    case 'PLACED_AT_YARD':
      return coupled ? { ...teal, label: 'Coupled at Yard' } : { ...amber, label: 'Reached Customer Loc, Placed @ Yard' };
    case 'REASSIGN_PLACED_AT_RAMP':
      return coupled ? { ...teal, label: coupledWorkLabel } : { ...emerald, label: 'Placed @ Ramp (shunted)' };
    case 'REASSIGN_PLACED_AT_YARD':
      return coupled
        ? { ...teal, label: 'Coupled at Yard, Awaiting Return' }
        : { ...amber, label: 'Placed @ Yard (shunted)' };
    case 'UNLOAD_LOAD_COMPLETE':
      return {
        ...teal,
        label: isExport ? 'Loading Complete, Awaiting Return' : 'Unloading Complete, Awaiting Return',
      };
    case 'SHUNTING_TO_YARD':
      return { ...amber, label: 'Shunting to Yard' };
    case 'SHUNTING_TO_RAMP':
      return { ...emerald, label: 'Shunting to Ramp' };
    case 'TRAILER_DETACHED':
    case 'CONTAINER_DETACHED':
      if (origin === 'YARD') return { ...emerald, label: 'Trailer Detached @ Yard' };
      return {
        ...emerald,
        label: isExport ? 'Trailer Detached, Loading in Progress' : 'Trailer Detached, Unloading in Progress',
      };
    case 'REASSIGN_TRAILER_DETACHED':
      return { ...emerald, label: 'Detached at Ramp' };
    case 'READY_FOR_PICKUP':
      return { ...emerald, label: 'Ready for Pickup' };
    case 'CONTAINER_DROPPED':
    case 'COMPLETED':
    case 'EMPTY_DEPOSITED':
      return { ...emerald, label: 'Job Completed' };
    default:
      return { bg: 'bg-slate-100 border-slate-300', text: 'text-slate-700', label: s.replace(/_/g, ' ') };
  }
}

function getPickupAndDropoff(job: DrayageAssignment) {
  const isL2 = job.jobPhase === 'L2' || (job.jobCode && job.jobCode.includes('-L2'));
  const statusUpper = (job.status || '').toUpperCase();
  const isReassign = [
    'RE-ASSIGNED',
    'TRAILER_ATTACHED',
    'REASSIGN_PLACED_AT_RAMP',
    'REASSIGN_PLACED_AT_YARD',
    'REASSIGN_TRAILER_DETACHED',
    'READY_FOR_PICKUP',
    'SHUNTING_TO_YARD',
    'SHUNTING_TO_RAMP',
  ].includes(statusUpper);

  if (isReassign) {
    const originLoc = (job.placementLocation || '').toUpperCase();
    const isRampToYard =
      statusUpper === 'SHUNTING_TO_YARD' ||
      statusUpper === 'REASSIGN_PLACED_AT_YARD' ||
      statusUpper === 'READY_FOR_PICKUP' ||
      ((statusUpper === 'RE-ASSIGNED' || statusUpper === 'TRAILER_ATTACHED') && originLoc === 'RAMP');

    if (isRampToYard) {
      return {
        pickupName: `${job.warehouseName || 'Client Warehouse'} (Ramp)`,
        pickupLat: job.warehouseGeofence?.lat ?? null,
        pickupLng: job.warehouseGeofence?.lng ?? null,
        dropoffName: `${job.warehouseName || 'Client Yard'} (Yard)`,
        dropoffLat: job.warehouseGeofence?.lat ?? null,
        dropoffLng: job.warehouseGeofence?.lng ?? null,
      };
    }

    return {
      pickupName: `${job.warehouseName || 'Client Yard'} (Yard)`,
      pickupLat: job.warehouseGeofence?.lat ?? null,
      pickupLng: job.warehouseGeofence?.lng ?? null,
      dropoffName: `${job.warehouseName || 'Client Warehouse'} (Ramp)`,
      dropoffLat: job.warehouseGeofence?.lat ?? null,
      dropoffLng: job.warehouseGeofence?.lng ?? null,
    };
  }

  if (isL2) {
    return {
      pickupName: job.warehouseName || 'Customer Warehouse',
      pickupLat: job.warehouseGeofence?.lat ?? null,
      pickupLng: job.warehouseGeofence?.lng ?? null,
      dropoffName: job.terminalName || 'Port Terminal',
      dropoffLat: job.terminalGeofence?.lat ?? null,
      dropoffLng: job.terminalGeofence?.lng ?? null,
    };
  }

  return {
    pickupName: job.terminalName || 'Port Terminal',
    pickupLat: job.terminalGeofence?.lat ?? null,
    pickupLng: job.terminalGeofence?.lng ?? null,
    dropoffName: job.warehouseName || 'Customer Warehouse',
    dropoffLat: job.warehouseGeofence?.lat ?? null,
    dropoffLng: job.warehouseGeofence?.lng ?? null,
  };
}

function openGoogleMapsNavigation(
  locationName: string,
  lat?: number | null,
  lng?: number | null,
) {
  let destination = '';
  if (lat != null && lng != null && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng))) {
    destination = `${lat},${lng}`;
  } else if (locationName) {
    destination = encodeURIComponent(`${locationName}, UAE`);
  } else {
    return;
  }
  const url = `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function escapeXml(unsafe = '') {
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSignatureSvgDataUri(args: {
  strokes: Array<Array<{ x: number; y: number }>>;
  canvasWidth?: number;
  canvasHeight?: number;
  receiverName: string;
  receiverRole?: string;
  jobNumber: string;
  containerNumber: string;
  statusLabel: string;
}): string {
  const canvasWidth = args.canvasWidth || 340;
  const canvasHeight = args.canvasHeight || 190;
  const pathElements = args.strokes
    .filter((pts) => pts.length > 0)
    .map((pts) => {
      if (pts.length === 1) {
        const p = pts[0];
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2" fill="#0f172a" />`;
      }
      const d = pts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');
      return `<path d="${d}" stroke="#0f172a" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join('\n    ');

  const timestampStr = formatAbuDhabiDateTime(new Date(), { hour12: true });
  const headerTitle = `Fleet360 — Digital ePOD Signature (${escapeXml(args.statusLabel || 'FCL_DELIVERED')})`;
  const subMeta = `Job: ${escapeXml(args.jobNumber || 'N/A')}${args.containerNumber ? ` | Container: ${escapeXml(args.containerNumber)}` : ''}`;
  const signerLine = `Received By: ${escapeXml(args.receiverName)}${args.receiverRole ? ` (${escapeXml(args.receiverRole)})` : ''}`;

  const svgWidth = Math.max(canvasWidth, 320);
  const svgHeight = canvasHeight + 80;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}">
  <rect width="100%" height="100%" rx="12" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
  <rect x="0" y="0" width="100%" height="36" rx="10" fill="#eff6ff"/>
  <text x="14" y="16" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#1e3a8a">${headerTitle}</text>
  <text x="14" y="30" font-family="Arial, sans-serif" font-size="9" fill="#475569">${subMeta}</text>
  <g transform="translate(0, 38)">
    <line x1="16" y1="${canvasHeight - 22}" x2="${svgWidth - 16}" y2="${canvasHeight - 22}" stroke="#cbd5e1" stroke-dasharray="4,4" stroke-width="1"/>
    ${pathElements}
  </g>
  <text x="14" y="${svgHeight - 22}" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#0f172a">${signerLine}</text>
  <text x="14" y="${svgHeight - 8}" font-family="Arial, sans-serif" font-size="9" fill="#64748b">Signed on Glass: ${escapeXml(timestampStr)}</text>
</svg>`;

  if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
    const utf8 = unescape(encodeURIComponent(svg));
    return `data:image/svg+xml;base64,${window.btoa(utf8)}`;
  }
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export default function DriverTodayPage() {
  const router = useRouter();
  const [jobs, setJobs] = useState<DrayageAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [viewMode, setViewMode] = useState<'active' | 'history'>('active');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 1-minute cool-down after every status update (guards against accidental double taps)
  const statusLock = useDriverStatusActionLock();
  // Jobs screens follow the language chosen in the driver app's language bar
  const { language } = useMobileI18n();
  const tr = useCallback((text: string) => translateDriverText(text, language), [language]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Ramp ETC selection modal state (Quick Presets + Custom Date & Time picker)
  const [showEtcModal, setShowEtcModal] = useState(false);
  const [pendingRampStatus, setPendingRampStatus] = useState<string>('PLACED_AT_RAMP');
  const [customEtcDate, setCustomEtcDate] = useState<string>(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });
  const [customEtcTime, setCustomEtcTime] = useState<string>(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${min}`;
  });

  // Sign-on-Glass ePOD & Signed POD Upload Modal state
  const [epodSignatures, setEpodSignatures] = useState<Record<string, EpodSignatureInfo>>({});
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [sigModalKey, setSigModalKey] = useState(0);
  const [pendingActionAfterSign, setPendingActionAfterSign] = useState<{
    targetStatus: string;
    label: string;
    requireEtcModal?: boolean;
    /** POD-flagged L2 departure: the POD cannot be skipped. */
    podMandatory?: boolean;
  } | null>(null);
  const [sigReceiverName, setSigReceiverName] = useState('');
  const [sigReceiverRole, setSigReceiverRole] = useState('');
  const [receiverNameError, setReceiverNameError] = useState(false);
  const [epodCaptureTab, setEpodCaptureTab] = useState<'sign' | 'upload'>('sign');
  const [uploadedPodDataUri, setUploadedPodDataUri] = useState<string | null>(null);
  const [uploadedPodFileName, setUploadedPodFileName] = useState<string | null>(null);
  const [sigStrokes, setSigStrokes] = useState<Array<Array<{ x: number; y: number }>>>([]);
  const [sigCurrentStroke, setSigCurrentStroke] = useState<Array<{ x: number; y: number }>>([]);
  const isDrawingSigRef = useRef(false);
  const sigCurrentStrokeRef = useRef<Array<{ x: number; y: number }>>([]);
  const sigSvgRef = useRef<SVGSVGElement | null>(null);
  const receiverNameInputRef = useRef<HTMLInputElement | null>(null);
  const podUploadInputRef = useRef<HTMLInputElement | null>(null);
  const podCameraInputRef = useRef<HTMLInputElement | null>(null);

  const openEtcModalWithDefaults = useCallback((rampStatus: string) => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    setCustomEtcDate(`${yyyy}-${mm}-${dd}`);
    setCustomEtcTime(`${hh}:${min}`);
    setPendingRampStatus(rampStatus);
    setShowEtcModal(true);
  }, []);

  const openSignatureModalFresh = useCallback(
    (
      pendingAction: {
        targetStatus: string;
        label: string;
        requireEtcModal?: boolean;
        podMandatory?: boolean;
      } | null = null,
    ) => {
      isDrawingSigRef.current = false;
      sigCurrentStrokeRef.current = [];
      setSigCurrentStroke([]);
      setSigStrokes([]);
      setSigReceiverName('');
      setSigReceiverRole('');
      setReceiverNameError(false);
      setEpodCaptureTab('sign');
      setUploadedPodDataUri(null);
      setUploadedPodFileName(null);
      setSigModalKey((prev) => prev + 1);
      setPendingActionAfterSign(pendingAction);
      setShowSignatureModal(true);
    },
    [],
  );

  // Ensure Sign-on-Glass & Upload fields are always cleared whenever the modal opens
  useEffect(() => {
    if (showSignatureModal) {
      isDrawingSigRef.current = false;
      sigCurrentStrokeRef.current = [];
      setSigCurrentStroke([]);
      setSigStrokes([]);
      setSigReceiverName('');
      setSigReceiverRole('');
      setReceiverNameError(false);
      setEpodCaptureTab('sign');
      setUploadedPodDataUri(null);
      setUploadedPodFileName(null);
    }
  }, [showSignatureModal]);

  // Dispatcher <-> Driver chat & broadcast + job assignment notification state
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [broadcastMessages, setBroadcastMessages] = useState<DrayageChatMessage[]>([]);
  // Company setting: may drivers reject a newly assigned job? (off by default; Reject shows disabled)
  const [driverJobRejectEnabled, setDriverJobRejectEnabled] = useState(false);
  const [dismissedBroadcastIds, setDismissedBroadcastIds] = useState<string[]>([]);
  const [showNotificationsPanel, setShowNotificationsPanel] = useState(false);
  const seenMsgIdsRef = useRef<Set<string>>(new Set());
  const seenJobKeysRef = useRef<Set<string>>(new Set());
  const prevJobStatusMapRef = useRef<Map<string, string>>(new Map());
  const initialLoadDoneRef = useRef(false);
  const initialJobLoadDoneRef = useRef(false);
  const driverCoordsRef = useRef<{
    lat: number;
    lng: number;
    speedKmh?: number | null;
    heading?: number | null;
    updatedAt: number;
  } | null>(null);
  const reverseGeocodeCacheRef = useRef<Map<string, string>>(new Map());
  const initialGpsLoginSyncSentRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) return;
    const isDriverAuthenticated = localStorage.getItem('fleet360_driver_authenticated') === 'true';
    const hasSessionToken = Boolean(
      localStorage.getItem('fleet360_session_token') || localStorage.getItem('fleet360_driver_token'),
    );
    if (!isDriverAuthenticated || !hasSessionToken) {
      return;
    }

    let watchId: number | null = null;

    const pushImmediateLoginGpsFix = (lat: number, lng: number, speedKmh: number | null, heading: number | null) => {
      if (initialGpsLoginSyncSentRef.current || (lat === 0 && lng === 0)) return;
      if (localStorage.getItem('fleet360_driver_authenticated') !== 'true') return;
      initialGpsLoginSyncSentRef.current = true;
      try {
        localStorage.setItem(
          'fleet360_last_known_coords',
          JSON.stringify({ lat, lng, speedKmh, heading, updatedAt: Date.now() }),
        );
      } catch {}
      try {
        const placeName = resolveUaePlaceNameFromCoords(lat, lng);
        const location = `${placeName} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
        let storedVehicleId = localStorage.getItem('fleet360_driver_vehicle_id') || '';
        let storedVehiclePlate = localStorage.getItem('fleet360_driver_vehicle_plate') || '';
        if (!storedVehicleId || !storedVehiclePlate) {
          try {
            const rawVeh = localStorage.getItem('fleet360_active_vehicle');
            if (rawVeh) {
              const parsedVeh = JSON.parse(rawVeh);
              if (!storedVehicleId && parsedVeh?.id) storedVehicleId = parsedVeh.id;
              if (!storedVehiclePlate) {
                storedVehiclePlate = parsedVeh?.licensePlate || parsedVeh?.vehicleCode || '';
              }
            }
          } catch {}
        }
        const storedDriverName = localStorage.getItem('fleet360_driver_name') || 'Assigned Driver';
        const storedToken =
          localStorage.getItem('fleet360_session_token') ||
          localStorage.getItem('fleet360_driver_token') ||
          '';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (storedToken) {
          headers.Authorization = `Bearer ${storedToken}`;
        }
        void fetch(getApiEndpoint('/api/driver/jobs/DRIVER_TELEMETRY/status'), {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            action: 'LOCATION_PING',
            latitude: lat,
            longitude: lng,
            speedKmh,
            heading,
            location,
            driverName: storedDriverName,
            vehicleId: storedVehicleId || undefined,
            vehiclePlate: storedVehiclePlate || undefined,
          }),
        }).catch(() => {});
      } catch {}
    };

    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const speedKmh =
            pos.coords.speed != null && pos.coords.speed >= 0
              ? Math.round(pos.coords.speed * 3.6)
              : null;
          const heading = pos.coords.heading ?? null;
          driverCoordsRef.current = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            speedKmh,
            heading,
            updatedAt: Date.now(),
          };
          pushImmediateLoginGpsFix(pos.coords.latitude, pos.coords.longitude, speedKmh, heading);
        },
        () => {},
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 },
      );
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const speedKmh =
            pos.coords.speed != null && pos.coords.speed >= 0
              ? Math.round(pos.coords.speed * 3.6)
              : null;
          const heading = pos.coords.heading ?? null;
          driverCoordsRef.current = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            speedKmh,
            heading,
            updatedAt: Date.now(),
          };
          pushImmediateLoginGpsFix(pos.coords.latitude, pos.coords.longitude, speedKmh, heading);
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 15000 },
      );
    } catch {}
    return () => {
      if (watchId !== null && 'geolocation' in navigator) {
        try {
          navigator.geolocation.clearWatch(watchId);
        } catch {}
      }
    };
  }, []);

  /**
   * Captures the freshest live mobile GPS coordinates and resolves the true
   * geographic place/street/district name (via reverse geocoding + UAE reference lookup).
   * Only uses the job's terminal/warehouse name if the driver's coordinates are physically
   * inside that terminal/warehouse geofence radius.
   */
  const captureLiveDriverLocation = useCallback(
    async (
      job: DrayageAssignment,
      targetStatusUpper?: string,
    ): Promise<{
      lat: number;
      lng: number;
      speedKmh: number | null;
      heading: number | null;
      location: string;
    }> => {
      // 1a. Check Native Android Bridge GPS first (zero latency in APK)
      const now = Date.now();
      if (typeof window !== 'undefined') {
        try {
          const w = window as unknown as {
            Fleet360Android?: {
              getLastKnownLocationJson?: () => string;
            };
          };
          const nativeJson = w.Fleet360Android?.getLastKnownLocationJson?.();
          if (nativeJson) {
            const parsed = JSON.parse(nativeJson) as {
              lat?: number;
              lng?: number;
              speedKmh?: number;
              heading?: number;
              updatedAt?: number;
            };
            if (
              parsed &&
              typeof parsed.lat === 'number' &&
              typeof parsed.lng === 'number' &&
              (parsed.lat !== 0 || parsed.lng !== 0)
            ) {
              driverCoordsRef.current = {
                lat: parsed.lat,
                lng: parsed.lng,
                speedKmh: typeof parsed.speedKmh === 'number' ? parsed.speedKmh : null,
                heading: typeof parsed.heading === 'number' ? parsed.heading : null,
                updatedAt: parsed.updatedAt || now,
              };
            }
          }
        } catch {}
      }

      // 1b. Try to refresh GPS via WebView geolocation if missing or older than 15 seconds (2.2s timeout so UI never blocks)
      if (
        typeof window !== 'undefined' &&
        'geolocation' in navigator &&
        (!driverCoordsRef.current || now - driverCoordsRef.current.updatedAt > 15000)
      ) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => resolve(), 2200);
          try {
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                clearTimeout(timer);
                driverCoordsRef.current = {
                  lat: pos.coords.latitude,
                  lng: pos.coords.longitude,
                  speedKmh:
                    pos.coords.speed != null && pos.coords.speed >= 0
                      ? Math.round(pos.coords.speed * 3.6)
                      : null,
                  heading: pos.coords.heading ?? null,
                  updatedAt: Date.now(),
                };
                resolve();
              },
              () => {
                clearTimeout(timer);
                resolve();
              },
              { enableHighAccuracy: true, timeout: 2000, maximumAge: 10000 },
            );
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }

      const isL2Job = job.jobPhase === 'L2' || Boolean(job.jobCode && job.jobCode.includes('-L2'));
      const tLat = job.terminalGeofence?.lat ?? 25.0112;
      const tLng = job.terminalGeofence?.lng ?? 55.0612;
      const wLat = job.warehouseGeofence?.lat ?? 24.9642;
      const wLng = job.warehouseGeofence?.lng ?? 55.0915;
      const cLat = Number(((tLat + wLat) / 2).toFixed(4));
      const cLng = Number(((tLng + wLng) / 2).toFixed(4));

      const st = (targetStatusUpper || job.status || 'ACCEPTED').toUpperCase();
      let fallbackLat = tLat;
      let fallbackLng = tLng;
      if (isL2Job) {
        if (['ACCEPTED', 'CONTAINER_PICKED', 'TRAILER_ATTACHED', 'AWAITING_POD'].includes(st)) {
          fallbackLat = wLat;
          fallbackLng = wLng;
        } else if (['EN_ROUTE_TERMINAL', 'IN_TRANSIT'].includes(st)) {
          fallbackLat = cLat;
          fallbackLng = cLng;
        } else {
          fallbackLat = tLat;
          fallbackLng = tLng;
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
          ].includes(st)
        ) {
          fallbackLat = tLat;
          fallbackLng = tLng;
        } else if (['EN_ROUTE_WAREHOUSE', 'IN_TRANSIT'].includes(st)) {
          fallbackLat = cLat;
          fallbackLng = cLng;
        } else {
          fallbackLat = wLat;
          fallbackLng = wLng;
        }
      }

      const live = driverCoordsRef.current;
      const finalLat = live?.lat ?? fallbackLat;
      const finalLng = live?.lng ?? fallbackLng;
      const speedKmh = live?.speedKmh ?? null;
      const heading = live?.heading ?? null;

      // 2. Check if physically inside Terminal or Warehouse geofence radius
      const termRadiusKm = Math.max(1.8, (job.terminalGeofence?.radiusMeters ?? 1200) / 1000);
      const whRadiusKm = Math.max(1.5, (job.warehouseGeofence?.radiusMeters ?? 900) / 1000);
      const distToTermKm = computeHaversineKm(finalLat, finalLng, tLat, tLng);
      const distToWhKm = computeHaversineKm(finalLat, finalLng, wLat, wLng);

      let placeName = '';
      if (distToTermKm <= termRadiusKm && job.terminalName) {
        placeName = job.terminalName;
      } else if (distToWhKm <= whRadiusKm && job.warehouseName) {
        placeName = job.warehouseName;
      } else {
        // Resolve real geographic locality/district from mobile coordinates
        const cacheKey = `${finalLat.toFixed(3)},${finalLng.toFixed(3)}`;
        const cached = reverseGeocodeCacheRef.current.get(cacheKey);
        if (cached) {
          placeName = cached;
        } else {
          try {
            const ctrl = new AbortController();
            const timeoutId = setTimeout(() => ctrl.abort(), 1400);
            const geoRes = await fetch(
              `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${finalLat}&longitude=${finalLng}&localityLanguage=en`,
              { signal: ctrl.signal },
            );
            clearTimeout(timeoutId);
            if (geoRes.ok) {
              const geoJson = (await geoRes.json()) as {
                locality?: string;
                city?: string;
                principalSubdivision?: string;
              };
              const locality = (geoJson.locality || '').trim();
              const city = (geoJson.city || geoJson.principalSubdivision || '').trim();
              if (locality && city && locality.toLowerCase() !== city.toLowerCase()) {
                placeName = `${locality}, ${city}`;
              } else if (locality || city) {
                placeName = locality || city;
              }
            }
          } catch {}
          if (!placeName) {
            placeName = resolveUaePlaceNameFromCoords(finalLat, finalLng);
          }
          reverseGeocodeCacheRef.current.set(cacheKey, placeName);
        }
      }

      const location = `${placeName} (${finalLat.toFixed(4)}, ${finalLng.toFixed(4)})`;
      return {
        lat: finalLat,
        lng: finalLng,
        speedKmh,
        heading,
        location,
      };
    },
    [],
  );

  const triggerMobileNotification = useCallback((title: string, body: string, tagKey?: string) => {
    try {
      const keyStr = tagKey || `${title}:${body}:${Date.now()}`;
      let hash = 0;
      for (let i = 0; i < keyStr.length; i += 1) {
        hash = (hash * 31 + keyStr.charCodeAt(i)) | 0;
      }
      const notificationId = Math.abs(hash % 900000) + 10000;

      // 1. Native Android OS Heads-Up Notification (via MainActivity @JavascriptInterface)
      const w = typeof window !== 'undefined' ? (window as unknown as {
        Fleet360Android?: {
          postNotification?: (t: string, b: string, id: number) => void;
          requestPermission?: () => void;
        };
      }) : undefined;
      if (w?.Fleet360Android?.postNotification) {
        w.Fleet360Android.postNotification(title, body, notificationId);
      } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        // 2. Browser Notification API fallback
        new Notification(title, { body, tag: tagKey });
      }

      // 3. Vibration pattern (like WhatsApp / SMS alert)
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([300, 120, 300, 120, 400]);
      }

      // 4. Audible two-tone dispatch chime
      if (typeof window !== 'undefined') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const playTone = (freq: number, startSec: number, durationSec: number) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, ctx.currentTime + startSec);
            gain.gain.setValueAtTime(0.22, ctx.currentTime + startSec);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startSec + durationSec);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(ctx.currentTime + startSec);
            osc.stop(ctx.currentTime + startSec + durationSec);
          };
          playTone(880, 0, 0.16);
          playTone(1174.66, 0.18, 0.24);
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const savedDismissed = localStorage.getItem('fleet360_dismissed_broadcast_ids');
      if (savedDismissed) {
        const parsed = JSON.parse(savedDismissed);
        if (Array.isArray(parsed)) setDismissedBroadcastIds(parsed);
      }
      const savedNotifiedJobs = localStorage.getItem('fleet360_notified_job_keys');
      if (savedNotifiedJobs) {
        const parsedKeys = JSON.parse(savedNotifiedJobs);
        if (Array.isArray(parsedKeys)) {
          for (const k of parsedKeys) {
            if (typeof k === 'string') seenJobKeysRef.current.add(k);
          }
        }
      }
      const savedNotifiedMsgs = localStorage.getItem('fleet360_notified_msg_ids');
      if (savedNotifiedMsgs) {
        const parsedMsgs = JSON.parse(savedNotifiedMsgs);
        if (Array.isArray(parsedMsgs)) {
          for (const mId of parsedMsgs) {
            if (typeof mId === 'string') seenMsgIdsRef.current.add(mId);
          }
        }
      }
      const w = window as unknown as {
        Fleet360Android?: {
          requestPermission?: () => void;
          syncAuthSession?: (token: string, apiHost: string, driverName: string) => void;
        };
      };
      const savedToken = localStorage.getItem('fleet360_session_token');
      if (savedToken && w?.Fleet360Android?.syncAuthSession) {
        w.Fleet360Android.syncAuthSession(
          savedToken,
          localStorage.getItem('fleet360_api_host') || 'https://fleet360-app-production.up.railway.app',
          localStorage.getItem('fleet360_driver_name') || 'Driver',
        );
      }
      if (w?.Fleet360Android?.requestPermission) {
        w.Fleet360Android.requestPermission();
      } else if ('Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => {});
      }
    } catch {}
  }, []);

  // Inspection photo / attachment state
  const [attachedDocs, setAttachedDocs] = useState<Record<string, string[]>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Driver & Vehicle session info from localStorage
  const [driverName, setDriverName] = useState('Driver');
  const [vehiclePlate, setVehiclePlate] = useState<string | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedName = localStorage.getItem('fleet360_driver_name');
    const savedEmail = localStorage.getItem('fleet360_driver_email');
    if (savedName) setDriverName(savedName);
    else if (savedEmail) setDriverName(savedEmail);

    try {
      const rawVeh = localStorage.getItem('fleet360_active_vehicle');
      if (rawVeh) {
        const parsed = JSON.parse(rawVeh);
        setVehiclePlate(parsed.licensePlate || parsed.vehicleCode || null);
        setVehicleId(parsed.id || null);
      }
    } catch {}
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('fleet360_session_token');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
    return headers;
  }, []);

  const isMessageActiveAndUnacknowledged = useCallback(
    (msg: DrayageChatMessage) => {
      if (!msg) return false;
      if (dismissedBroadcastIds.includes(msg.id)) return false;
      if (msg.createdAt) {
        const ts = new Date(msg.createdAt).getTime();
        if (!Number.isNaN(ts) && Date.now() - ts > 12 * 60 * 60 * 1000) {
          return false;
        }
      }
      return true;
    },
    [dismissedBroadcastIds],
  );

  const handleDismissBroadcast = useCallback(
    (msgId: string) => {
      setDismissedBroadcastIds((prev) => {
        const next = prev.includes(msgId) ? prev : [...prev, msgId];
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem('fleet360_dismissed_broadcast_ids', JSON.stringify(next));
          } catch {}
        }
        return next;
      });
      setBroadcastMessages((prev) => prev.filter((b) => b.id !== msgId));
      setJobs((prev) =>
        prev.map((j) => ({
          ...j,
          messages: (j.messages || []).filter((m) => m.id !== msgId),
        })),
      );
      void fetch(getApiEndpoint('/api/driver/jobs/BROADCAST/status'), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'ACK_BROADCAST',
          messageId: msgId,
        }),
      }).catch(() => {});
      showToast(tr("Broadcast message acknowledged ✓"));
    },
    [getAuthHeaders, showToast],
  );

  const fetchDriverJobs = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        let assignmentsPath = '/api/driver-app/today/assignments';
        const c = driverCoordsRef.current;
        if (c && typeof c.lat === 'number' && typeof c.lng === 'number' && (c.lat !== 0 || c.lng !== 0)) {
          const qs = new URLSearchParams({
            lat: String(c.lat),
            lng: String(c.lng),
            speedKmh: String(c.speedKmh ?? 0),
            heading: String(c.heading ?? 0),
          });
          assignmentsPath = `/api/driver-app/today/assignments?${qs.toString()}`;
        }
        const res = await fetch(getApiEndpoint(assignmentsPath), {
          credentials: 'include',
          headers: getAuthHeaders(),
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          const twelveHoursMs = 12 * 60 * 60 * 1000;
          const nowMs = Date.now();
          const localDismissedSet = new Set<string>();
          if (typeof window !== 'undefined') {
            try {
              const rawDismissed = localStorage.getItem('fleet360_dismissed_broadcast_ids');
              if (rawDismissed) {
                const parsed = JSON.parse(rawDismissed);
                if (Array.isArray(parsed)) {
                  for (const id of parsed) {
                    if (typeof id === 'string') localDismissedSet.add(id);
                  }
                }
              }
            } catch {}
          }
          const filterFreshUnacked = (m: DrayageChatMessage) => {
            if (!m) return false;
            if (localDismissedSet.has(m.id)) return false;
            if (m.createdAt) {
              const ts = new Date(m.createdAt).getTime();
              if (!Number.isNaN(ts) && nowMs - ts > twelveHoursMs) return false;
            }
            return true;
          };

          const rawFetched: DrayageAssignment[] = Array.isArray(data.drayageJobs)
            ? data.drayageJobs
            : [];
          const fetched: DrayageAssignment[] = rawFetched.map((j) => ({
            ...j,
            messages: Array.isArray(j.messages) ? j.messages.filter(filterFreshUnacked) : [],
          }));
          const fetchedBroadcasts: DrayageChatMessage[] = Array.isArray(data.broadcastMessages)
            ? (data.broadcastMessages as DrayageChatMessage[]).filter(filterFreshUnacked)
            : [];
          setJobs(fetched);
          setBroadcastMessages(fetchedBroadcasts);
          setDriverJobRejectEnabled(Boolean(data.driverJobRejectEnabled));

          // 1. Detect newly assigned or reassigned jobs and trigger immediate mobile OS notification
          const androidBridge =
            typeof window !== 'undefined'
              ? (window as unknown as {
                  Fleet360Android?: {
                    isJobKeyNotified?: (k: string) => boolean;
                    markJobKeyNotified?: (k: string) => void;
                    isMsgIdNotified?: (id: string) => boolean;
                    markMsgIdNotified?: (id: string) => void;
                  };
                }).Fleet360Android
              : undefined;

          const ASSIGNMENT_STATUSES = new Set([
            'ASSIGNED',
            'PENDING',
            'RE-ASSIGNED',
            'FCL_REASSIGN',
            'MT_REASSIGN',
          ]);
          const newlyAssignedJobs: DrayageAssignment[] = [];
          let jobKeysUpdated = false;

          // Check if driver has any active, uncompleted L2 job.
          // While an L2 job is active, any queued L1 job remains INACTIVE (Waiting for L2 completion).
          const hasActiveUncompletedL2 = fetched.some((item) => {
            const itemSt = (item.status || 'ASSIGNED').toUpperCase();
            const itemIsL2 =
              item.jobPhase === 'L2' || Boolean(item.jobCode && item.jobCode.includes('-L2'));
            return itemIsL2 && !HISTORY_STATUSES.has(itemSt);
          });

          for (const j of fetched) {
            const st = (j.status || 'ASSIGNED').toUpperCase();
            if (HISTORY_STATUSES.has(st)) continue;

            const isL2 = j.jobPhase === 'L2' || Boolean(j.jobCode && j.jobCode.includes('-L2'));
            const isReassignJob =
              st === 'RE-ASSIGNED' ||
              st === 'FCL_REASSIGN' ||
              st === 'MT_REASSIGN' ||
              st === 'TRAILER_ATTACHED' ||
              st === 'REASSIGN_PLACED_AT_RAMP' ||
              st === 'REASSIGN_PLACED_AT_YARD';

            // If this is a queued L1 job while an L2 job is active, keep it INACTIVE and suppress notifications
            // until the L2 job is completed.
            if (!isL2 && !isReassignJob && hasActiveUncompletedL2) {
              continue;
            }

            const isReassignStatus =
              st === 'RE-ASSIGNED' || st === 'FCL_REASSIGN' || st === 'MT_REASSIGN';
            const assignPhase = isReassignStatus ? 'REASSIGN' : 'ASSIGN';
            const assignKey = `${j.id}:${assignPhase}:${j.assignedVehiclePlate || ''}:${j.assignedTrailerPlate || ''}`;
            const legacyAssignKey = `${j.id}:${st}:${j.assignedVehiclePlate || ''}:${j.assignedTrailerPlate || ''}`;

            const alreadyNotifiedByNative =
              Boolean(androidBridge?.isJobKeyNotified?.(assignKey)) ||
              Boolean(androidBridge?.isJobKeyNotified?.(legacyAssignKey));

            if (alreadyNotifiedByNative && !seenJobKeysRef.current.has(assignKey)) {
              seenJobKeysRef.current.add(assignKey);
              jobKeysUpdated = true;
              continue;
            }

            if (!seenJobKeysRef.current.has(assignKey)) {
              seenJobKeysRef.current.add(assignKey);
              androidBridge?.markJobKeyNotified?.(assignKey);
              jobKeysUpdated = true;
              // ONLY push a job notification when the job is in an initial assignment/reassignment status,
              // NEVER on intermediate status updates (ACCEPTED, CONTAINER_PICKED, EN_ROUTE_TERMINAL, etc.)
              if (ASSIGNMENT_STATUSES.has(st)) {
                newlyAssignedJobs.push(j);
              }
            }
          }

          // Detect status updates synced remotely by the Operations team
          for (const j of fetched) {
            const st = (j.status || 'ASSIGNED').toUpperCase();
            if (initialJobLoadDoneRef.current && prevJobStatusMapRef.current.has(j.id)) {
              const prevSt = prevJobStatusMapRef.current.get(j.id)!;
              if (prevSt !== st) {
                prevJobStatusMapRef.current.set(j.id, st);
                showToast(tr(`⚡ Status synced by Operations: ${j.jobCode} → ${st.replace(/_/g, ' ')}`));
              }
            } else {
              prevJobStatusMapRef.current.set(j.id, st);
            }
          }

          if (!initialJobLoadDoneRef.current) {
            initialJobLoadDoneRef.current = true;
          }

          if (jobKeysUpdated && typeof window !== 'undefined') {
            try {
              const keysArr = Array.from(seenJobKeysRef.current).slice(-250);
              localStorage.setItem('fleet360_notified_job_keys', JSON.stringify(keysArr));
            } catch {}
          }

          for (const j of newlyAssignedJobs) {
            const st = (j.status || 'ASSIGNED').toUpperCase();
            const isReassigned = st === 'RE-ASSIGNED' || st === 'FCL_REASSIGN' || st === 'MT_REASSIGN';
            const assignPhase = isReassigned ? 'REASSIGN' : 'ASSIGN';
            const { pickupName, dropoffName } = getPickupAndDropoff(j);
            const notifTitle = isReassigned
              ? `🔄 Job Re-Assigned: ${j.jobCode}`
              : `🚛 New Job Assigned: ${j.jobCode}`;
            const notifBody = `Container ${j.containerNumber} (${j.containerSize}) · Trailer: ${
              j.assignedTrailerPlate || 'Assigned'
            } · ${pickupName} → ${dropoffName}`;
            showToast(`${notifTitle} — ${j.containerNumber} (${pickupName} → ${dropoffName})`);
            triggerMobileNotification(notifTitle, notifBody, `job-assign-${j.id}-${assignPhase}`);
          }

          // 2. Detect newly arrived Dispatcher messages (Broadcast or Individual)
          const allIncomingDispatcherMsgs: Array<DrayageChatMessage & { jobCodeLabel?: string }> = [];
          for (const b of fetchedBroadcasts) {
            if ((b.senderRole || '').toUpperCase() !== 'DRIVER') {
              allIncomingDispatcherMsgs.push({ ...b, isBroadcast: true, jobCodeLabel: 'ALL DRIVERS' });
            }
          }
          for (const j of fetched) {
            for (const m of j.messages || []) {
              if ((m.senderRole || '').toUpperCase() !== 'DRIVER' && !m.isBroadcast) {
                allIncomingDispatcherMsgs.push({ ...m, jobCodeLabel: j.jobCode });
              }
            }
          }

          if (!initialLoadDoneRef.current) {
            for (const m of allIncomingDispatcherMsgs) {
              seenMsgIdsRef.current.add(m.id);
              androidBridge?.markMsgIdNotified?.(m.id);
            }
            initialLoadDoneRef.current = true;
            if (typeof window !== 'undefined') {
              try {
                localStorage.setItem(
                  'fleet360_notified_msg_ids',
                  JSON.stringify(Array.from(seenMsgIdsRef.current).slice(-250)),
                );
              } catch {}
            }
          } else {
            const newlyArrived = allIncomingDispatcherMsgs.filter((m) => {
              if (seenMsgIdsRef.current.has(m.id)) return false;
              if (androidBridge?.isMsgIdNotified?.(m.id)) {
                seenMsgIdsRef.current.add(m.id);
                return false;
              }
              return true;
            });
            if (newlyArrived.length > 0) {
              for (const m of newlyArrived) {
                seenMsgIdsRef.current.add(m.id);
                androidBridge?.markMsgIdNotified?.(m.id);
              }
              if (typeof window !== 'undefined') {
                try {
                  localStorage.setItem(
                    'fleet360_notified_msg_ids',
                    JSON.stringify(Array.from(seenMsgIdsRef.current).slice(-250)),
                  );
                } catch {}
              }
              const latest = newlyArrived[newlyArrived.length - 1];
              const prefix = latest.isBroadcast
                ? '📢 Fleet Broadcast'
                : `💬 ${latest.jobCodeLabel || 'Dispatcher'}`;
              showToast(`${prefix}: "${latest.message}"`);
              triggerMobileNotification(
                latest.isBroadcast ? '📢 Port Operations Broadcast' : `💬 Dispatcher (${latest.jobCodeLabel})`,
                latest.message,
                `msg-${latest.id}`,
              );
            }
          }
        } else if (res.status === 401) {
          setJobs([]);
        }
      } catch (err) {
        console.warn('[DriverTodayPage] Failed to fetch jobs:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [getAuthHeaders, showToast, triggerMobileNotification],
  );

  useEffect(() => {
    void fetchDriverJobs(false);
    const interval = setInterval(() => {
      void fetchDriverJobs(true);
    }, 4000);
    const onVisibleOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void fetchDriverJobs(true);
      }
    };
    let es: EventSource | null = null;
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisibleOrFocus);
      document.addEventListener('visibilitychange', onVisibleOrFocus);
      if ('EventSource' in window) {
        try {
          es = new EventSource(getApiEndpoint('/api/logistics/drayage/stream'), {
            withCredentials: true,
          });
          es.addEventListener('drayage_event', () => {
            void fetchDriverJobs(true);
          });
        } catch {}
      }
    }
    return () => {
      clearInterval(interval);
      if (es) {
        try {
          es.close();
        } catch {}
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibleOrFocus);
        document.removeEventListener('visibilitychange', onVisibleOrFocus);
      }
    };
  }, [fetchDriverJobs]);

  // Split jobs into Active vs. History and sort L2 jobs first (matching LogiXL-Connect DashboardScreen.js)
  const { activeJobs, historyJobs } = useMemo(() => {
    const sorted = [...jobs].sort((a, b) => {
      const aL2 = a.jobPhase === 'L2' || (a.jobCode && a.jobCode.includes('-L2'));
      const bL2 = b.jobPhase === 'L2' || (b.jobCode && b.jobCode.includes('-L2'));
      if (aL2 && !bL2) return -1;
      if (!aL2 && bL2) return 1;
      return 0;
    });

    return {
      activeJobs: sorted.filter((j) => !HISTORY_STATUSES.has((j.status || '').toUpperCase())),
      historyJobs: sorted.filter((j) => HISTORY_STATUSES.has((j.status || '').toUpperCase())),
    };
  }, [jobs]);

  const hasActiveL2Job = useMemo(
    () =>
      activeJobs.some(
        (j) =>
          (j.jobPhase === 'L2' || Boolean(j.jobCode && j.jobCode.includes('-L2'))) &&
          !HISTORY_STATUSES.has((j.status || '').toUpperCase()),
      ),
    [activeJobs],
  );

  const isJobInactiveWaitingForL2 = useCallback(
    (job: DrayageAssignment) => {
      const st = (job.status || 'ASSIGNED').toUpperCase();
      if (HISTORY_STATUSES.has(st)) return false;
      const isL2 = job.jobPhase === 'L2' || Boolean(job.jobCode && job.jobCode.includes('-L2'));
      const isReassign =
        st === 'RE-ASSIGNED' ||
        st === 'FCL_REASSIGN' ||
        st === 'MT_REASSIGN' ||
        st === 'TRAILER_ATTACHED' ||
        st === 'REASSIGN_PLACED_AT_RAMP' ||
        st === 'REASSIGN_PLACED_AT_YARD';
      return !isL2 && !isReassign && hasActiveL2Job;
    },
    [hasActiveL2Job],
  );

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || null,
    [jobs, selectedJobId],
  );

  // All active/assigned jobs for this logged-in driver (including ASSIGNED & RE-ASSIGNED right from Login)
  const trackedJobs = useMemo(
    () =>
      activeJobs.filter((j) => {
        const st = (j.status || '').toUpperCase().trim();
        if (!st || HISTORY_STATUSES.has(st)) return false;
        if (['PENDING', 'UNASSIGNED', 'CANCELLED'].includes(st)) return false;
        return true;
      }),
    [activeJobs],
  );

  // Keep a ref to trackedJobs so the 4-second job poll does NOT tear down and reset the 60-second telemetry timer
  const trackedJobsRef = useRef<DrayageAssignment[]>(trackedJobs);
  trackedJobsRef.current = trackedJobs;
  const trackedJobsKey = useMemo(
    () => trackedJobs.map((j) => `${j.id}:${j.status}`).join('|'),
    [trackedJobs],
  );

  // Immediate On-Login GPS Sync + Continuous 1-Minute Background Telemetry (Login -> Logout)
  useEffect(() => {
    let cancelled = false;

    const sendLocationPingForSessionAndJobs = async () => {
      if (cancelled) return;
      if (typeof window !== 'undefined') {
        const isDriverAuthenticated = localStorage.getItem('fleet360_driver_authenticated') === 'true';
        const hasSessionToken = Boolean(
          localStorage.getItem('fleet360_session_token') || localStorage.getItem('fleet360_driver_token'),
        );
        if (!isDriverAuthenticated || !hasSessionToken) return;
      }
      const currentTrackedJobs = trackedJobsRef.current;

      if (currentTrackedJobs.length > 0) {
        for (const activeJob of currentTrackedJobs) {
          if (cancelled) break;
          try {
            const captured = await captureLiveDriverLocation(activeJob, activeJob.status);
            if (cancelled) break;
            await fetch(getApiEndpoint(`/api/driver/jobs/${activeJob.id}/status`), {
              method: 'POST',
              credentials: 'include',
              headers: getAuthHeaders(),
              body: JSON.stringify({
                action: 'LOCATION_PING',
                latitude: captured.lat,
                longitude: captured.lng,
                speedKmh: captured.speedKmh,
                heading: captured.heading,
                location: captured.location,
                driverName,
                vehicleId: vehicleId || undefined,
                vehiclePlate: vehiclePlate || activeJob.assignedVehiclePlate || undefined,
              }),
            });
          } catch {}
        }
        return;
      }

      // Even when the driver has no active job yet (or only History jobs), capture & sync
      // the logged-in driver's and tractor's live GPS location at Login and every 1 minute.
      try {
        const now = Date.now();
        if (typeof window !== 'undefined') {
          try {
            const w = window as unknown as {
              Fleet360Android?: { getLastKnownLocationJson?: () => string };
            };
            const nativeJson = w.Fleet360Android?.getLastKnownLocationJson?.();
            if (nativeJson) {
              const parsed = JSON.parse(nativeJson) as {
                lat?: number;
                lng?: number;
                speedKmh?: number;
                heading?: number;
                updatedAt?: number;
              };
              if (
                parsed &&
                typeof parsed.lat === 'number' &&
                typeof parsed.lng === 'number' &&
                (parsed.lat !== 0 || parsed.lng !== 0)
              ) {
                driverCoordsRef.current = {
                  lat: parsed.lat,
                  lng: parsed.lng,
                  speedKmh: typeof parsed.speedKmh === 'number' ? parsed.speedKmh : null,
                  heading: typeof parsed.heading === 'number' ? parsed.heading : null,
                  updatedAt: parsed.updatedAt || now,
                };
              }
            }
          } catch {}
        }

        if (
          typeof window !== 'undefined' &&
          'geolocation' in navigator &&
          (!driverCoordsRef.current || now - driverCoordsRef.current.updatedAt > 15000)
        ) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => resolve(), 3500);
            try {
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  clearTimeout(timer);
                  const nextCoords = {
                    lat: pos.coords.latitude,
                    lng: pos.coords.longitude,
                    speedKmh:
                      pos.coords.speed != null && pos.coords.speed >= 0
                        ? Math.round(pos.coords.speed * 3.6)
                        : null,
                    heading: pos.coords.heading ?? null,
                    updatedAt: Date.now(),
                  };
                  driverCoordsRef.current = nextCoords;
                  try {
                    localStorage.setItem('fleet360_last_known_coords', JSON.stringify(nextCoords));
                  } catch {}
                  resolve();
                },
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { enableHighAccuracy: true, timeout: 3200, maximumAge: 30000 },
              );
            } catch {
              clearTimeout(timer);
              resolve();
            }
          });
        }

        if (!driverCoordsRef.current && typeof window !== 'undefined') {
          try {
            const cachedRaw = localStorage.getItem('fleet360_last_known_coords');
            if (cachedRaw) {
              const cached = JSON.parse(cachedRaw);
              if (
                typeof cached?.lat === 'number' &&
                typeof cached?.lng === 'number' &&
                (cached.lat !== 0 || cached.lng !== 0)
              ) {
                driverCoordsRef.current = {
                  lat: cached.lat,
                  lng: cached.lng,
                  speedKmh: 0,
                  heading: cached.heading ?? null,
                  updatedAt: cached.updatedAt || now,
                };
              }
            }
          } catch {}
        }

        if (cancelled) return;
        const live = driverCoordsRef.current;
        if (!live || (live.lat === 0 && live.lng === 0)) return;
        const placeName = resolveUaePlaceNameFromCoords(live.lat, live.lng);
        const location = `${placeName} (${live.lat.toFixed(4)}, ${live.lng.toFixed(4)})`;

        await fetch(getApiEndpoint('/api/driver/jobs/DRIVER_TELEMETRY/status'), {
          method: 'POST',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({
            action: 'LOCATION_PING',
            latitude: live.lat,
            longitude: live.lng,
            speedKmh: live.speedKmh ?? null,
            heading: live.heading ?? null,
            location,
            driverName,
            vehicleId: vehicleId || undefined,
            vehiclePlate: vehiclePlate || undefined,
          }),
        });
      } catch {}
    };

    // Fire immediately at Login / session mount, and then every 1 minute (60,000 ms)
    void sendLocationPingForSessionAndJobs();
    const intervalId = setInterval(() => {
      void sendLocationPingForSessionAndJobs();
    }, 60000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [trackedJobsKey, captureLiveDriverLocation, getAuthHeaders, driverName, vehicleId, vehiclePlate]);

  const handleStatusUpdate = async (
    job: DrayageAssignment,
    newStatus: string,
    etcIsoString: string | null = null,
    overrideSig: EpodSignatureInfo | null = null,
    reasonNote: string | null = null,
  ) => {
    if (isJobInactiveWaitingForL2(job)) {
      showToast(tr("Please complete your active L2 job first to activate this L1 job."));
      return;
    }
    const lockLeftMs = statusLock.remainingMs(job.id);
    if (lockLeftMs > 0) {
      showToast(tr(`Please wait ${formatStatusLockRemaining(lockLeftMs)} before the next status update.`));
      return;
    }
    statusLock.startLock(job.id);
    setSubmitting(true);
    try {
      const upperTarget = newStatus.toUpperCase();
      const isFinishingDriverLeg = HISTORY_STATUSES.has(upperTarget);
      const effectiveTargetStatus = ['CONTAINER_DROPPED', 'EMPTY_DEPOSITED', 'CONTAINER_DELIVERED'].includes(
        upperTarget,
      )
        ? 'COMPLETED'
        : newStatus;
      // Remain Coupled keeps the status (flag only); Return to Port turns the job into its L2;
      // a coupled shunt keeps its origin placement until the driver confirms the new one.
      const isRemainCoupled = upperTarget === 'REMAIN_COUPLED';
      const isReturnToPort = upperTarget === 'RETURN_TO_PORT';
      const isCoupledShunt = upperTarget === 'SHUNTING_TO_YARD' || upperTarget === 'SHUNTING_TO_RAMP';
      const placementLocation = isCoupledShunt || isRemainCoupled || isReturnToPort
        ? undefined
        : newStatus.includes('RAMP')
        ? 'RAMP'
        : newStatus.includes('YARD')
        ? 'YARD'
        : undefined;
      const optimisticStatus = isRemainCoupled || isReturnToPort ? job.status : effectiveTargetStatus;

      const activeSig = overrideSig;
      const receiverLabel = activeSig
        ? `${activeSig.receiverName}${activeSig.receiverRole ? ` (${activeSig.receiverRole})` : ''}`
        : undefined;

      const {
        lat: finalLat,
        lng: finalLng,
        location: capturedLocation,
      } = await captureLiveDriverLocation(job, upperTarget);

      // Optimistic local state update so UI responds immediately
      prevJobStatusMapRef.current.set(job.id, String(optimisticStatus || '').toUpperCase());
      setJobs((prev) =>
        prev.map((j) =>
          j.id === job.id
            ? {
                ...j,
                status: optimisticStatus,
                remainCoupled: isRemainCoupled ? true : j.remainCoupled,
                placementLocation: placementLocation || j.placementLocation,
                trailerDetached: isFinishingDriverLeg ? true : newStatus === 'TRAILER_ATTACHED' ? false : j.trailerDetached,
                etcTime: etcIsoString || j.etcTime,
                podSignatureName: receiverLabel || j.podSignatureName,
                podPhotoUrl: activeSig?.signatureDataUri || j.podPhotoUrl,
              }
            : j,
        ),
      );

      const res = await fetch(getApiEndpoint(`/api/driver/jobs/${job.id}/status`), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'STATUS_UPDATE',
          status: newStatus,
          placementLocation,
          detachTrailer: isFinishingDriverLeg
            ? true
            : newStatus === 'TRAILER_ATTACHED'
            ? false
            : undefined,
          etc: etcIsoString,
          notes: reasonNote || undefined,
          driverName,
          receiverName: receiverLabel,
          signatureDataUri: activeSig?.signatureDataUri || undefined,
          latitude: finalLat,
          longitude: finalLng,
          location: capturedLocation,
        }),
      });

      if (!res.ok) {
        // The update didn't go through, so let the driver retry straight away
        statusLock.clearLock(job.id);
        const errData = await res.json().catch(() => ({}));
        showToast(errData?.error || tr("Could not update status on server — retrying sync."));
      } else {
        const okData = await res.json().catch(() => ({}));
        if (isReturnToPort) {
          // The same truck now carries this container as the L2: open it straight away
          showToast(
            okData?.nextL1JobCode
              ? tr('Job continues as the L2; your planned next job starts after the drop')
              : okData?.plannedNextReleasedReason
              ? tr('Job continues as the L2. Your planned next job could not start; dispatch will assign your next job.')
              : tr('Job continues as the L2 return to port'),
          );
          setSelectedJobId(okData?.l2JobId ? String(okData.l2JobId) : null);
        } else if (isRemainCoupled) {
          showToast(tr('Trailer remains coupled'));
        } else if (isFinishingDriverLeg) {
          showToast(tr(`Job ${job.jobCode} COMPLETED & moved to History!`));
          setSelectedJobId(null);
        } else {
          showToast(tr(`Status updated to ${effectiveTargetStatus.replace(/_/g, ' ')}`));
        }
      }

      await fetchDriverJobs(true);
    } catch {
      statusLock.clearLock(job.id);
      showToast(tr("Network error while updating status."));
    } finally {
      setSubmitting(false);
    }
  };

  // Driver declines a newly assigned job (only when the company allows it)
  const handleRejectJob = async (job: DrayageAssignment) => {
    if (!driverJobRejectEnabled) {
      showToast(tr('Rejecting jobs is turned off for your company'));
      return;
    }
    const reason = window.prompt(tr('Reason for rejecting this job (optional)'), '');
    if (reason === null) return; // cancelled
    setSubmitting(true);
    try {
      const res = await fetch(getApiEndpoint(`/api/driver/jobs/${job.id}/status`), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'REJECT', reason: reason.trim() || undefined, driverName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || tr('Could not reject the job'));
        return;
      }
      showToast(tr('Job rejected and returned to dispatch'));
      setSelectedJobId(null);
      await fetchDriverJobs(true);
    } catch {
      showToast(tr('Could not reject the job'));
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Status action guard:
   * - Placement at Ramp (PLACED_AT_RAMP / REASSIGN_PLACED_AT_RAMP) opens the ETC modal directly.
   * - POD (Sign-on-Glass OR Signed POD Upload) is only for POD-flagged containers on the L2 leg,
   *   at the ramp pickup. L1 legs never ask for a POD.
   */
  const handleActionWithEpodCheck = (
    job: DrayageAssignment,
    targetStatus: string,
    label: string,
  ) => {
    if (isDriverJobLockedForRole(job.status, 'DRIVER')) {
      showToast(COMPLETED_JOB_LOCK_MESSAGE);
      return;
    }
    const lockLeftMs = statusLock.remainingMs(job.id);
    if (lockLeftMs > 0) {
      showToast(tr(`Please wait ${formatStatusLockRemaining(lockLeftMs)} before the next status update.`));
      return;
    }
    const upper = targetStatus.toUpperCase();
    const currentUpper = (job.status || '').toUpperCase();
    const isL2Job = job.jobPhase === 'L2' || Boolean(job.jobCode && job.jobCode.includes('-L2'));
    const isRampTarget = upper === 'PLACED_AT_RAMP' || upper === 'REASSIGN_PLACED_AT_RAMP';

    // Remain Coupled steps: confirm before keeping the truck on the job / leaving the customer
    if (upper === 'REMAIN_COUPLED') {
      if (!window.confirm(tr('Keep the trailer coupled to the container? Your truck stays on this job until the container leaves.'))) return;
      void handleStatusUpdate(job, targetStatus);
      return;
    }
    if (upper === 'SHUNTING_TO_YARD') {
      if (
        job.plannedNextJob &&
        !window.confirm(tr('Moving to the yard cancels your planned next job. Continue?'))
      ) {
        return;
      }
      const reason = window.prompt(tr('Reason for moving the container to the yard (required)'), '');
      if (reason === null) return;
      if (!reason.trim()) {
        showToast(tr('A reason is required to move the container to the yard.'));
        return;
      }
      void handleStatusUpdate(job, targetStatus, null, null, reason.trim());
      return;
    }
    if (upper === 'RETURN_TO_PORT') {
      const question =
        job.shipmentType === 'EXPORT'
          ? 'Take the loaded container straight to the port on this truck?'
          : 'Take the empty container straight to the port on this truck?';
      if (!window.confirm(tr(question))) return;
      void handleStatusUpdate(job, targetStatus);
      return;
    }

    if (isRampTarget) {
      openEtcModalWithDefaults(targetStatus);
      return;
    }

    const localSig = epodSignatures[job.id];
    const hasPodEvidence = Boolean(
      localSig?.signatureDataUri ||
        localSig?.uploadedPodDataUri ||
        job.podPhotoUrl ||
        job.podSignatureName,
    );

    // POD only applies to POD-flagged containers on the L2 leg: a flagged L2 cannot leave the
    // ramp (Awaiting POD / Container Picked → En Route to Terminal) without a POD.
    // L1 legs (Placed @ Ramp, shunts, Ready for Pickup) never ask for a POD.
    const isL2PodDeparture =
      isL2Job &&
      doesDriverJobRequirePod(job) &&
      ['AWAITING_POD', 'CONTAINER_PICKED'].includes(currentUpper) &&
      ['EN_ROUTE_TERMINAL', 'IN_TRANSIT'].includes(upper);
    if (isL2PodDeparture && !hasPodEvidence) {
      openSignatureModalFresh({
        targetStatus,
        label,
        requireEtcModal: false,
        podMandatory: true,
      });
      return;
    }

    void handleStatusUpdate(job, targetStatus);
  };

  const handlePodFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUri) return;
      setUploadedPodDataUri(dataUri);
      setUploadedPodFileName(file.name || `Signed-POD-${Date.now()}.jpg`);
      showToast(tr(`Signed POD "${file.name}" attached`));
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const getPointerCoordsInSvg = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
    const svg = sigSvgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const scaleX = 340 / (rect.width || 340);
    const scaleY = 190 / (rect.height || 190);
    return {
      x: Math.max(0, Math.min(340, (e.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(190, (e.clientY - rect.top) * scaleY)),
    };
  };

  const handleSigPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingSigRef.current = true;
    const pt = getPointerCoordsInSvg(e);
    sigCurrentStrokeRef.current = [pt];
    setSigCurrentStroke([pt]);
  };

  const handleSigPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!isDrawingSigRef.current) return;
    e.preventDefault();
    const pt = getPointerCoordsInSvg(e);
    sigCurrentStrokeRef.current = [...sigCurrentStrokeRef.current, pt];
    setSigCurrentStroke([...sigCurrentStrokeRef.current]);
  };

  const handleSigPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!isDrawingSigRef.current) return;
    e.preventDefault();
    isDrawingSigRef.current = false;
    if (sigCurrentStrokeRef.current.length > 0) {
      const finished = sigCurrentStrokeRef.current;
      setSigStrokes((prev) => [...prev, finished]);
      sigCurrentStrokeRef.current = [];
      setSigCurrentStroke([]);
    }
  };

  const clearSignaturePad = () => {
    isDrawingSigRef.current = false;
    sigCurrentStrokeRef.current = [];
    setSigCurrentStroke([]);
    setSigStrokes([]);
  };

  const handleConfirmSignaturePad = async () => {
    if (!selectedJob) return;
    if (isDriverJobLockedForRole(selectedJob.status, 'DRIVER')) {
      setShowSignatureModal(false);
      showToast(COMPLETED_JOB_LOCK_MESSAGE);
      return;
    }
    const trimmedName = sigReceiverName.trim();
    if (!trimmedName) {
      setReceiverNameError(true);
      receiverNameInputRef.current?.focus();
      showToast(tr("⚠️ Please enter the Name of the Person who signed in the Name column to proceed."));
      return;
    }
    setReceiverNameError(false);

    const allStrokes = sigCurrentStroke.length > 0 ? [...sigStrokes, sigCurrentStroke] : sigStrokes;
    const hasDrawnSignature = allStrokes.length > 0;
    const hasUploadedPod = Boolean(uploadedPodDataUri);

    if (!hasDrawnSignature && !hasUploadedPod) {
      showToast(
        epodCaptureTab === 'upload'
          ? tr("Please capture a photo or upload the signed POD document before confirming.")
          : tr("Please ask the receiver to sign inside the signature box OR switch to Upload Signed POD."),
      );
      return;
    }

    const isL2Job = selectedJob.jobPhase === 'L2' || Boolean(selectedJob.jobCode?.includes('-L2'));
    const epodCode = isL2Job || selectedJob.shipmentType === 'EXPORT' ? 'MT_DELIVERED' : 'FCL_DELIVERED';
    const statusLabel = pendingActionAfterSign?.label || epodCode;

    const signatureSvgDataUri = hasDrawnSignature
      ? buildSignatureSvgDataUri({
          strokes: allStrokes,
          receiverName: trimmedName,
          receiverRole: sigReceiverRole.trim(),
          jobNumber: selectedJob.jobCode,
          containerNumber: selectedJob.containerNumber,
          statusLabel,
        })
      : '';

    const finalPodDataUri = uploadedPodDataUri || signatureSvgDataUri;
    const captureMethod: 'SIGN_ON_GLASS' | 'UPLOADED_POD' | 'BOTH' =
      hasDrawnSignature && hasUploadedPod
        ? 'BOTH'
        : hasUploadedPod
        ? 'UPLOADED_POD'
        : 'SIGN_ON_GLASS';

    const capturedSig: EpodSignatureInfo = {
      receiverName: trimmedName,
      receiverRole: sigReceiverRole.trim(),
      signatureDataUri: finalPodDataUri,
      uploadedPodDataUri: uploadedPodDataUri || null,
      uploadedPodFileName: uploadedPodFileName || null,
      captureMethod,
      signedAt: new Date().toISOString(),
    };

    setEpodSignatures((prev) => ({
      ...prev,
      [selectedJob.id]: capturedSig,
    }));

    const receiverDisplay = `${trimmedName}${sigReceiverRole.trim() ? ` (${sigReceiverRole.trim()})` : ''}`;
    setJobs((prev) =>
      prev.map((j) =>
        j.id === selectedJob.id
          ? {
              ...j,
              podSignatureName: receiverDisplay,
              podPhotoUrl: finalPodDataUri,
              podSignedAt: capturedSig.signedAt,
            }
          : j,
      ),
    );

    const pending = pendingActionAfterSign;
    setShowSignatureModal(false);
    setPendingActionAfterSign(null);
    setSigReceiverName('');
    setSigReceiverRole('');
    setReceiverNameError(false);
    setUploadedPodDataUri(null);
    setUploadedPodFileName(null);
    clearSignaturePad();

    const methodDesc =
      captureMethod === 'BOTH'
        ? `Sign-on-Glass + Signed POD Document (${uploadedPodFileName || 'Attached'})`
        : captureMethod === 'UPLOADED_POD'
        ? `Signed POD Document Uploaded (${uploadedPodFileName || 'Attached'})`
        : `Sign-on-Glass ePOD (${epodCode})`;

    // Always record dedicated Lifecycle Event (POD_SIGNED / EPOD_CAPTURED) in logistics_drayage_status_logs
    try {
      const epodLoc = await captureLiveDriverLocation(selectedJob, 'POD_SIGNED');
      await fetch(getApiEndpoint(`/api/driver/jobs/${selectedJob.id}/status`), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'EPOD_SIGN',
          eventStatus: 'POD_SIGNED / EPOD_CAPTURED',
          captureMethod,
          receiverName: receiverDisplay,
          signatureDataUri: finalPodDataUri,
          uploadedPodDataUri: uploadedPodDataUri || undefined,
          notes: `${methodDesc}${pending ? ` · Stage: ${pending.label}` : ''}`,
          driverName,
          latitude: epodLoc.lat,
          longitude: epodLoc.lng,
          location: epodLoc.location,
        }),
      });
    } catch {}

    // If triggered by a post-ramp / READY_FOR_PICKUP button, proceed with the status transition
    if (pending) {
      if (pending.requireEtcModal) {
        openEtcModalWithDefaults(pending.targetStatus);
        return;
      }
      await handleStatusUpdate(selectedJob, pending.targetStatus, null, null);
      return;
    }

    showToast(`✅ ${methodDesc} saved & logged in Lifecycle for ${selectedJob.jobCode}`);
    await fetchDriverJobs(true);
  };

  const handleSkipSignatureAndProceed = async () => {
    if (!selectedJob) return;
    const pending = pendingActionAfterSign;
    setShowSignatureModal(false);
    setPendingActionAfterSign(null);
    if (!pending) return;

    if (pending.requireEtcModal) {
      openEtcModalWithDefaults(pending.targetStatus);
      return;
    }
    await handleStatusUpdate(selectedJob, pending.targetStatus);
  };

  const handleSendChatMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedJob || !chatInput.trim()) return;
    const msgText = chatInput.trim();
    setSendingChat(true);
    try {
      const optimisticMsg: DrayageChatMessage = {
        id: 'temp-' + Date.now(),
        senderRole: 'DRIVER',
        senderName: driverName || 'Assigned Driver',
        message: msgText,
        isUrgent: false,
        createdAt: new Date().toISOString(),
      };
      setJobs((prev) =>
        prev.map((j) =>
          j.id === selectedJob.id
            ? { ...j, messages: [...(j.messages || []), optimisticMsg] }
            : j,
        ),
      );
      setChatInput('');

      const res = await fetch(getApiEndpoint(`/api/driver/jobs/${selectedJob.id}/status`), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'CHAT',
          message: msgText,
          driverName: driverName || 'Assigned Driver',
          isUrgent: false,
        }),
      });
      if (res.ok) {
        showToast(tr("Reply sent to Dispatcher"));
        await fetchDriverJobs(true);
      } else {
        showToast(tr("Could not send reply — will retry on sync"));
      }
    } catch {
      showToast(tr("Network error sending reply"));
    } finally {
      setSendingChat(false);
    }
  };

  const handleSelectEtcHours = async (hours: number) => {
    if (!selectedJob) return;
    if (isDriverJobLockedForRole(selectedJob.status, 'DRIVER')) {
      setShowEtcModal(false);
      showToast(COMPLETED_JOB_LOCK_MESSAGE);
      return;
    }
    setShowEtcModal(false);
    const etcDate = new Date(Date.now() + hours * 60 * 60 * 1000);
    await handleStatusUpdate(selectedJob, pendingRampStatus, etcDate.toISOString());
  };

  const handleConfirmCustomEtc = async () => {
    if (!selectedJob) return;
    if (isDriverJobLockedForRole(selectedJob.status, 'DRIVER')) {
      setShowEtcModal(false);
      showToast(COMPLETED_JOB_LOCK_MESSAGE);
      return;
    }
    if (!customEtcDate || !customEtcTime) {
      showToast(tr("Please select both Custom Date and Time for Offloading ETC."));
      return;
    }
    const iso = parseAbuDhabiDateTimeToIso(customEtcDate, customEtcTime);
    if (!iso) {
      showToast(tr("Invalid Custom Date or Time selected."));
      return;
    }
    setShowEtcModal(false);
    await handleStatusUpdate(selectedJob, pendingRampStatus, iso);
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedJob) return;
    if (isDriverJobLockedForRole(selectedJob.status, 'DRIVER')) {
      e.target.value = '';
      showToast(COMPLETED_JOB_LOCK_MESSAGE);
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUri = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUri) return;

      setAttachedDocs((prev) => ({
        ...prev,
        [selectedJob.id]: [...(prev[selectedJob.id] || []), file.name],
      }));

      try {
        await fetch(getApiEndpoint(`/api/driver/jobs/${selectedJob.id}/status`), {
          method: 'POST',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({
            action: 'EPOD_SIGN',
            receiverName: `${driverName} (Inspection Photo)`,
            photo: dataUri,
            notes: `Inspection photo/document attached: ${file.name}`,
            driverName,
          }),
        });
        showToast(tr(`Attached "${file.name}" to ${selectedJob.jobCode}`));
      } catch {
        showToast(tr(`Saved "${file.name}" locally`));
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Always mark Driver Online & keep Instant Dispatch Push Alerts and Live GPS Heartbeat active by default on login/mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem('fleet360_driver_authenticated', 'true');
      localStorage.setItem('fleet360_driver_tracking_active', 'true');
      window.dispatchEvent(new Event('fleet360_vehicle_changed'));
    } catch {}

    // Signal DRIVER_LOGIN immediately so Dispatch & Telematics mark the driver Online from login time
    try {
      const token =
        localStorage.getItem('fleet360_session_token') ||
        localStorage.getItem('fleet360_driver_token') ||
        '';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      void fetch(getApiEndpoint('/api/driver/jobs/DRIVER_TELEMETRY/status'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          action: 'DRIVER_LOGIN',
          vehicleId: localStorage.getItem('fleet360_driver_vehicle_id') || undefined,
          vehiclePlate: localStorage.getItem('fleet360_driver_vehicle_plate') || undefined,
          driverName: localStorage.getItem('fleet360_driver_name') || undefined,
        }),
      }).catch(() => {});
    } catch {}

    return startAutoEnableMobilePush({
      appSurface: 'DRIVER_APK',
      apiBase: getApiEndpoint(''),
    });
  }, []);

  const handleLogout = async () => {
    try {
      await fetch(getApiEndpoint('/api/driver/jobs/DRIVER_TELEMETRY/status'), {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: 'DRIVER_LOGOUT',
          vehicleId: vehicleId || undefined,
          vehiclePlate: vehiclePlate || undefined,
          driverName: driverName || undefined,
        }),
      });
    } catch {}
    if (typeof window !== 'undefined') {
      const w = window as unknown as {
        Fleet360Android?: { stopBackgroundService?: () => void };
      };
      w.Fleet360Android?.stopBackgroundService?.();
      resetAutoPushSessionCache();
      localStorage.setItem('fleet360_driver_tracking_active', 'false');
      localStorage.removeItem('fleet360_session_token');
      localStorage.removeItem('fleet360_driver_token');
      localStorage.removeItem('fleet360_tracked_vehicle_id');
      localStorage.removeItem('fleet360_active_vehicle');
      localStorage.removeItem('fleet360_driver_vehicle_id');
      localStorage.removeItem('fleet360_driver_vehicle_plate');
      localStorage.removeItem('fleet360_driver_vehicle_code');
      localStorage.removeItem('fleet360_last_known_coords');
      localStorage.removeItem('fleet360_driver_authenticated');
      window.dispatchEvent(new Event('fleet360_vehicle_changed'));
    }
    try {
      await fetch(getApiEndpoint('/api/auth/logout'), { method: 'POST', credentials: 'include' });
    } catch {}
    router.push('/driver-app');
  };

  // ══════════════════════════════════════════════════════════════════════════
  // VIEW 2: SIMPLIFIED JOB DETAIL SCREEN (LogiXL-Connect JobDetailScreen.js)
  // ══════════════════════════════════════════════════════════════════════════
  if (selectedJob) {
    const isJobLocked = isDriverJobLockedForRole(selectedJob.status, 'DRIVER');
    const nextStep = isJobLocked ? null : getNextStep(selectedJob);
    const statusLockLeftMs = statusLock.remainingForRender(selectedJob.id);
    const isStatusActionLocked = statusLockLeftMs > 0;
    const statusActionDisabled = submitting || isStatusActionLocked;
    const badge = getStatusBadgeStyle(selectedJob);
    const { pickupName, pickupLat, pickupLng, dropoffName, dropoffLat, dropoffLng } =
      getPickupAndDropoff(selectedJob);
    const jobDocs = attachedDocs[selectedJob.id] || [];
    const isReassignJob = [
      'RE-ASSIGNED',
      'FCL_REASSIGN',
      'MT_REASSIGN',
      'TRAILER_ATTACHED',
      'REASSIGN_PLACED_AT_RAMP',
      'REASSIGN_PLACED_AT_YARD',
    ].includes((selectedJob.status || '').toUpperCase());
    const isL2Selected =
      selectedJob.jobPhase === 'L2' || Boolean(selectedJob.jobCode && selectedJob.jobCode.includes('-L2'));
    const epodDeliveryStatusCode =
      isL2Selected || selectedJob.shipmentType === 'EXPORT' ? 'MT_DELIVERED' : 'FCL_DELIVERED';
    const localSignedEpod = epodSignatures[selectedJob.id] || null;
    const isEpodSigned = Boolean(localSignedEpod || selectedJob.podSignatureName);
    const signedReceiverDisplay =
      localSignedEpod
        ? `${localSignedEpod.receiverName}${localSignedEpod.receiverRole ? ` • ${localSignedEpod.receiverRole}` : ''}`
        : selectedJob.podSignatureName || '';
    const signedEpodImage = localSignedEpod?.signatureDataUri || selectedJob.podPhotoUrl || null;
    const allRenderSigStrokes =
      sigCurrentStroke.length > 0 ? [...sigStrokes, sigCurrentStroke] : sigStrokes;

    return (
      <div className="min-h-screen bg-slate-100 pb-16 text-slate-900">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-blue-600 text-white px-4 py-3.5 shadow-md flex items-center justify-between">
          <button
            type="button"
            onClick={() => setSelectedJobId(null)}
            className="flex items-center gap-2 font-bold text-sm bg-blue-700/80 hover:bg-blue-700 px-3 py-1.5 rounded-lg transition active:scale-95"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{tr('Back to My Jobs')}</span>
          </button>
          <span className="font-mono text-xs font-bold bg-blue-800/70 px-2.5 py-1 rounded">
            {selectedJob.jobCode}
          </span>
        </header>

        {toastMessage && (
          <div className="bg-emerald-600 text-white px-4 py-2.5 text-center text-xs font-bold flex items-center justify-center gap-2 shadow">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}

        <main className="max-w-lg mx-auto p-4 space-y-4">
          {/* 1. Primary Blue Action Card — ONLY shows Current Status & Single Next Action */}
          <div className="bg-blue-600 rounded-2xl p-5 text-white shadow-lg space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs text-blue-100 font-semibold uppercase tracking-wider">
                  {tr('Current Status')}
                </div>
                <div className="mt-1 inline-block bg-white text-blue-700 font-extrabold text-sm px-3.5 py-1 rounded-full shadow-sm">
                  {tr(badge.label)}
                </div>
                {doesDriverJobRequireInspection(selectedJob) && (
                  <div className="mt-2 inline-flex items-center gap-1 bg-purple-900/80 border border-purple-300/50 text-purple-100 font-extrabold text-[11px] px-2.5 py-1 rounded-lg shadow-sm">
                    <span>
                      🛃 {tr('Inspection Hold:')}{' '}
                      {getDriverJobInspectionBadges(selectedJob).join(' + ') || tr("Active")}
                    </span>
                  </div>
                )}
              </div>
              {(selectedJob.tokenNumber || selectedJob.pcsTokenNumber) && (
                <div className="text-right">
                  <div className="text-[11px] text-blue-100 font-semibold uppercase">
                    {tr('Port Token & Time Slot')}
                  </div>
                  <div className="mt-1 inline-flex flex-col items-end gap-1">
                    <span className="bg-amber-300 text-slate-900 font-extrabold text-xs px-2.5 py-1 rounded-md shadow-sm">
                      {selectedJob.tokenNumber || selectedJob.pcsTokenNumber}
                    </span>
                    {formatDriverTokenTimeSlot(selectedJob) && (
                      <span className="inline-flex items-center gap-1 bg-blue-800/90 border border-blue-400/50 text-amber-200 font-extrabold text-[11px] px-2.5 py-0.5 rounded-md">
                        <Clock className="w-3 h-3 text-amber-300" />
                        <span>{formatDriverTokenTimeSlot(selectedJob)}</span>
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {nextStep ? (
              <div className="bg-white rounded-xl p-4 text-slate-900 shadow-inner space-y-3">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    {tr('Next Action')}
                  </div>
                  <div className="text-lg font-extrabold text-slate-900 mt-0.5">
                    {tr(nextStep.label)}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">{tr(nextStep.description)}</p>
                </div>

                {/* Inspection Photo / Document Attachment (Shown ONLY during UNDER_INSPECTION) */}
                {selectedJob.status === 'UNDER_INSPECTION' && (
                  <div className="pt-1 space-y-2 border-t border-slate-200">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*,application/pdf"
                      capture="environment"
                      onChange={handlePhotoSelected}
                      className="hidden"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="py-2.5 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow transition active:scale-95"
                      >
                        <Camera className="w-4 h-4" />
                        <span>{tr("Take Inspection Pic")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow transition active:scale-95"
                      >
                        <FileText className="w-4 h-4" />
                        <span>{tr("Attach Docs (")}{jobDocs.length})</span>
                      </button>
                    </div>
                    {jobDocs.length > 0 && (
                      <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 font-semibold">
                        {tr("✓ Attached:")} {jobDocs.join(', ')}
                      </div>
                    )}
                  </div>
                )}

                {/* POD Sign-on-Glass / Signed POD Upload: only for POD-flagged containers on the L2 leg,
                    at the ramp pickup (Container Picked / Awaiting POD). L1 legs never show POD. */}
                {isL2Selected &&
                  doesDriverJobRequirePod(selectedJob) &&
                  (['CONTAINER_PICKED', 'AWAITING_POD'].includes((selectedJob.status || '').toUpperCase()) ||
                    isEpodSigned) && (
                    <div className="pt-1 border-t border-slate-100">
                      {isEpodSigned ? (
                        <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-extrabold text-emerald-800">
                              {tr("✅ ePOD Signed / Uploaded (")}{epodDeliveryStatusCode})
                            </div>
                            <div className="text-[11px] font-semibold text-emerald-700 truncate mt-0.5">
                              {tr("Signed By:")} {signedReceiverDisplay}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => openSignatureModalFresh(null)}
                            className="shrink-0 px-2.5 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-800 font-bold text-[11px] hover:bg-emerald-100 transition"
                          >
                            {tr("Update POD")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => openSignatureModalFresh(null)}
                          className="w-full py-3 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border-2 border-dashed border-emerald-600 text-emerald-800 font-extrabold text-xs text-center transition active:scale-95"
                        >
                          {tr("✍️ Sign-on-Glass OR Upload Signed POD (")}{epodDeliveryStatusCode})
                        </button>
                      )}
                    </div>
                  )}

                {selectedJob.plannedNextJob && !isL2Selected && (
                  <div
                    data-testid="driver-planned-next-job"
                    className="rounded-xl border border-teal-300 bg-teal-50 px-3 py-2 text-[11px] text-teal-900"
                  >
                    <div className="font-extrabold">📅 {tr('Next job after return to port')}</div>
                    <div className="font-bold mt-0.5">
                      {selectedJob.plannedNextJob.jobCode} · {selectedJob.plannedNextJob.containerNumber}
                    </div>
                    <div className="font-semibold">
                      {selectedJob.plannedNextJob.terminalName} → {selectedJob.plannedNextJob.warehouseName}
                      {selectedJob.plannedNextJob.slotStart
                        ? ` · ${formatAbuDhabiTime(new Date(selectedJob.plannedNextJob.slotStart), { hour12: true })}`
                        : ''}
                    </div>
                    <div className="mt-0.5 text-teal-800">
                      {tr('It starts automatically when you tap Return to Port. Move to Yard or Trailer Detached cancels it.')}
                    </div>
                  </div>
                )}

                {isStatusActionLocked && (
                  <div
                    role="status"
                    data-testid="driver-status-cooldown"
                    className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900 text-center"
                  >
                    ⏳ {tr(`Next update available in ${formatStatusLockRemaining(statusLockLeftMs)}`)}
                  </div>
                )}

                {/* Dual Placement Choice: Placed @ Yard OR Placed @ Ramp */}
                {nextStep.isDualChoice ? (
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      type="button"
                      disabled={statusActionDisabled}
                      onClick={() =>
                        handleActionWithEpodCheck(
                          selectedJob,
                          isReassignJob ? 'REASSIGN_PLACED_AT_YARD' : 'PLACED_AT_YARD',
                          'Placed @ Yard',
                        )
                      }
                      className="py-3.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-white font-extrabold text-sm shadow-md transition active:scale-95 disabled:opacity-50"
                    >
                      {tr('Placed @ Yard')}
                    </button>
                    <button
                      type="button"
                      disabled={statusActionDisabled}
                      onClick={() =>
                        handleActionWithEpodCheck(
                          selectedJob,
                          isReassignJob ? 'REASSIGN_PLACED_AT_RAMP' : 'PLACED_AT_RAMP',
                          'Placed @ Ramp',
                        )
                      }
                      className="py-3.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-sm shadow-md transition active:scale-95 disabled:opacity-50"
                    >
                      {tr('Placed @ Ramp')}
                    </button>
                  </div>
                ) : (
                  /* Single Prominent Next Action Button (+ Path B Direct Ramp Completion when at PLACED_AT_RAMP) */
                  <div className="space-y-2.5">
                    {nextStep.nextStatus === 'ACCEPTED' ? (
                      <div className="grid grid-cols-2 gap-2.5" data-testid="driver-detail-accept-reject">
                        <button
                          type="button"
                          disabled={statusActionDisabled}
                          onClick={() => handleActionWithEpodCheck(selectedJob, 'ACCEPTED', nextStep.label)}
                          className="py-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-base shadow-md transition active:scale-95 disabled:opacity-50"
                        >
                          {submitting ? tr('Updating…') : `✓ ${tr('Accept')}`}
                        </button>
                        <button
                          type="button"
                          disabled={submitting || !driverJobRejectEnabled}
                          onClick={() => void handleRejectJob(selectedJob)}
                          title={driverJobRejectEnabled ? undefined : tr('Rejecting jobs is turned off for your company')}
                          className="py-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-base shadow-md transition active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
                        >
                          ✕ {tr('Reject')}
                        </button>
                      </div>
                    ) : nextStep.secondary ? (
                      <div className="grid grid-cols-2 gap-2.5" data-testid="driver-detail-dual-action">
                        <button
                          type="button"
                          disabled={statusActionDisabled}
                          onClick={() =>
                            handleActionWithEpodCheck(selectedJob, nextStep.nextStatus, nextStep.label)
                          }
                          style={{ backgroundColor: nextStep.color }}
                          className="py-4 px-2 rounded-xl text-white font-extrabold text-sm shadow-md hover:opacity-95 transition active:scale-95 disabled:opacity-50"
                        >
                          {submitting ? tr('Updating…') : tr(nextStep.label)}
                        </button>
                        <button
                          type="button"
                          disabled={statusActionDisabled}
                          onClick={() => {
                            const sec = nextStep.secondary;
                            if (sec) handleActionWithEpodCheck(selectedJob, sec.nextStatus, sec.label);
                          }}
                          style={{ backgroundColor: nextStep.secondary.color }}
                          className="py-4 px-2 rounded-xl text-white font-extrabold text-sm shadow-md hover:opacity-95 transition active:scale-95 disabled:opacity-50"
                        >
                          {submitting ? tr('Updating…') : tr(nextStep.secondary.label)}
                        </button>
                      </div>
                    ) : (
                    <button
                      type="button"
                      disabled={statusActionDisabled}
                      onClick={() =>
                        handleActionWithEpodCheck(selectedJob, nextStep.nextStatus, nextStep.label)
                      }
                      style={{ backgroundColor: nextStep.color }}
                      className="w-full py-4 rounded-xl text-white font-extrabold text-base shadow-md hover:opacity-95 transition active:scale-95 disabled:opacity-50"
                    >
                      {submitting
                        ? tr('Updating…')
                        : isStatusActionLocked
                        ? `⏳ ${tr(nextStep.label)} (${formatStatusLockRemaining(statusLockLeftMs)})`
                        : tr(nextStep.label)}
                    </button>
                    )}

                    {nextStep.canManualInspectOverride && (
                      <button
                        type="button"
                        disabled={statusActionDisabled}
                        onClick={() =>
                          handleActionWithEpodCheck(
                            selectedJob,
                            'UNDER_INSPECTION',
                            'Under Inspection',
                          )
                        }
                        className="w-full py-2.5 px-3 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-300 text-purple-800 font-extrabold text-xs shadow-sm transition active:scale-95 disabled:opacity-50"
                      >
                        {tr('🛃 Held at Port Gate? Mark Under Inspection')}
                      </button>
                    )}

                    {!isL2Selected &&
                      !isDriverJobCoupled(selectedJob) &&
                      ['PLACED_AT_RAMP', 'REASSIGN_PLACED_AT_RAMP'].includes(
                        (selectedJob.status || '').toUpperCase(),
                      ) && (
                        <button
                          type="button"
                          disabled={statusActionDisabled}
                          onClick={() =>
                            handleActionWithEpodCheck(
                              selectedJob,
                              'READY_FOR_PICKUP',
                              'Ready for Pickup (Direct Ramp Completion)',
                            )
                          }
                          className="w-full py-3 px-3 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-300 text-blue-800 font-extrabold text-xs shadow-sm transition active:scale-95 disabled:opacity-50"
                        >
                          {tr('✓ Direct Completion from Ramp (Ready for Pickup)')}
                        </button>
                      )}
                  </div>
                )}
              </div>
            ) : (
              <div
                role="status"
                data-testid="driver-completed-job-lock-banner"
                className="bg-emerald-600/95 border border-emerald-300/40 rounded-xl p-4 text-white text-center space-y-1 shadow-inner"
              >
                <div className="font-extrabold text-sm flex items-center justify-center gap-1.5">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>{tr("Completed Job — Locked (Read-Only)")}</span>
                </div>
                <p className="text-[11px] text-emerald-50 font-medium">
                  {tr("All fields, photos, POD signatures, and status updates are locked after completion. Only a Tenant Admin can edit completed jobs.")}
                </p>
              </div>
            )}
          </div>

          {/* 2. Turn-by-Turn Google Maps Navigation Card */}
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 space-y-3">
            <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Navigation className="w-4 h-4 text-blue-600" />
              <span>{tr("Turn-by-Turn GPS Navigation (Google Maps)")}</span>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase text-slate-400">
                    {tr("Pickup Location")}
                  </div>
                  <div className="text-sm font-bold text-slate-900 truncate">{pickupName}</div>
                </div>
                <button
                  type="button"
                  onClick={() => openGoogleMapsNavigation(pickupName, pickupLat, pickupLng)}
                  className="shrink-0 px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1.5 shadow transition active:scale-95"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>{tr("Navigate")}</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase text-slate-400">
                    {tr("Dropoff Location")}
                  </div>
                  <div className="text-sm font-bold text-slate-900 truncate">{dropoffName}</div>
                </div>
                <button
                  type="button"
                  onClick={() => openGoogleMapsNavigation(dropoffName, dropoffLat, dropoffLng)}
                  className="shrink-0 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 shadow transition active:scale-95"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>{tr("Navigate")}</span>
                </button>
              </div>
            </div>
          </div>

          {/* 2B. Dispatcher <-> Driver Communications Card */}
          {(() => {
            const visibleJobMessages = (selectedJob.messages || []).filter(
              isMessageActiveAndUnacknowledged,
            );
            return (
              <div className="bg-white rounded-2xl p-4 shadow-sm border border-blue-200 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-blue-700 flex items-center gap-1.5">
                    <MessageSquare className="w-4 h-4 text-blue-600" />
                    <span>{tr("Dispatcher ↔ Driver Messages")}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    {visibleJobMessages.length}{' '}
                    {visibleJobMessages.length === 1 ? tr("Message") : tr("Messages")}
                  </span>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                  {visibleJobMessages.length === 0 ? (
                    <div className="py-4 text-center text-xs text-slate-400">
                      {tr("No dispatcher instructions yet for this job. You can send a message to Port Operations Desk below.")}
                    </div>
                  ) : (
                    visibleJobMessages.map((msg) => {
                      const isDriver = (msg.senderRole || '').toUpperCase() === 'DRIVER';
                      return (
                        <div
                          key={msg.id}
                          className={`p-3 rounded-xl text-xs space-y-1 ${
                            isDriver
                              ? 'bg-slate-100 border border-slate-200 text-slate-900 ml-6'
                              : msg.isUrgent
                              ? 'bg-rose-50 border-2 border-rose-400 text-slate-900 mr-6'
                              : 'bg-blue-600 text-white mr-6 shadow-sm'
                          }`}
                        >
                          <div
                            className={`flex items-center justify-between gap-2 text-[10px] font-bold ${
                              isDriver ? 'text-slate-500' : msg.isUrgent ? 'text-rose-700' : 'text-blue-100'
                            }`}
                          >
                            <span>{msg.senderName || (isDriver ? driverName : tr("Port Operations Desk"))}</span>
                            <span>
                              {msg.createdAt
                                ? formatAbuDhabiTime(msg.createdAt, { hour12: true })
                                : ''}
                            </span>
                          </div>
                          <p className="text-xs font-semibold leading-relaxed">{msg.message}</p>
                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {msg.isBroadcast && (
                                <span className="inline-block px-2 py-0.5 rounded text-[9px] font-extrabold bg-amber-400 text-slate-950 uppercase">
                                  {tr("📢 BROADCAST TO ALL DRIVERS")}
                                </span>
                              )}
                              {msg.isUrgent && (
                                <span className="inline-block px-2 py-0.5 rounded text-[9px] font-extrabold bg-rose-600 text-white uppercase">
                                  {tr("URGENT INSTRUCTION")}
                                </span>
                              )}
                            </div>
                            {msg.isBroadcast && (
                              <button
                                type="button"
                                onClick={() => handleDismissBroadcast(msg.id)}
                                className="px-2.5 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-[10px] transition shadow-sm"
                              >
                                {tr('Acknowledge ✓')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <form onSubmit={handleSendChatMessage} className="flex items-center gap-2 pt-2 border-t border-slate-100">
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder={tr("Reply to Port Operations Desk...")}
                    className="flex-1 text-xs px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 font-medium focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={sendingChat || !chatInput.trim()}
                    className="px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1 shadow-sm transition active:scale-95 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{tr("Send")}</span>
                  </button>
                </form>
              </div>
            );
          })()}

          {/* 3. Job Details Card (LogiXL-Connect JobDetailScreen parity) */}
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 space-y-2.5 text-sm">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 pb-1 border-b border-slate-100">
              {tr("Job Details")}
            </h3>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Job Number")}</span>
              <span className="font-bold text-slate-900">{selectedJob.jobCode}</span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Customer")}</span>
              <span className="font-bold text-slate-900 text-right">
                {selectedJob.customerName || 'N/A'}
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Client")}</span>
              <span className="font-bold text-slate-900 text-right">
                {selectedJob.clientName || selectedJob.warehouseName || 'N/A'}
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Client Destination")}</span>
              <span className="font-bold text-slate-900 text-right">
                {selectedJob.clientDestination || selectedJob.warehouseName || 'N/A'}
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Container")}</span>
              <span className="font-extrabold text-blue-700 font-mono">
                {selectedJob.containerNumber} ({selectedJob.containerSize}{' '}
                {selectedJob.containerType})
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Type")}</span>
              <span className="font-bold text-slate-900">
                {selectedJob.shipmentType} · {selectedJob.jobPhase}
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Trip Token")}</span>
              <span className="font-bold text-amber-700">
                {selectedJob.tokenNumber || selectedJob.pcsTokenNumber || tr("Not Required")}
              </span>
            </div>

            <div className="flex justify-between items-center py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Token Time Slot")}</span>
              <span className="font-extrabold text-blue-800 bg-blue-50 border border-blue-200 px-2.5 py-0.5 rounded text-xs inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-blue-600" />
                <span>{formatDriverTokenTimeSlot(selectedJob) || tr("Open / Not Assigned")}</span>
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Vehicle")}</span>
              <span className="font-bold text-slate-900">
                {vehiclePlate || selectedJob.assignedVehiclePlate || tr("Assigned Tractor")}
              </span>
            </div>

            <div className="flex justify-between py-1.5 border-b border-slate-100">
              <span className="text-slate-500 font-medium">{tr("Trailer")}</span>
              <span className="font-extrabold text-amber-900 bg-amber-100 px-2 py-0.5 rounded">
                {selectedJob.assignedTrailerPlate || tr("Not Assigned")}
              </span>
            </div>

            {selectedJob.etcTime && (
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500 font-medium">{tr("Offload ETC")}</span>
                <span className="font-bold text-emerald-700">
                  {formatAbuDhabiTime(selectedJob.etcTime, { hour12: true })}
                </span>
              </div>
            )}

            {isEpodSigned && (
              <div className="py-2 border-b border-slate-100 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">{tr("ePOD Signature")}</span>
                  <span className="font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded text-xs">
                    ✓ {signedReceiverDisplay}
                  </span>
                </div>
                {signedEpodImage && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-2 flex justify-center">
                    <img
                      src={signedEpodImage}
                      alt={tr("Signed ePOD")}
                      className="max-h-36 w-auto rounded-lg object-contain"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-between py-1.5">
              <span className="text-slate-500 font-medium">{tr("Driver Allowance")}</span>
              <span className="font-extrabold text-emerald-600 text-base">
                AED {Number(selectedJob.driverAllowanceAed || 0).toFixed(2)}
              </span>
            </div>
          </div>
        </main>

        {/* LogiXL-Connect ETC Modal (Quick Presets + Custom Date & Time Picker) */}
        {showEtcModal && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl p-5 max-w-sm w-full shadow-2xl space-y-4">
              <div className="text-center space-y-1">
                <div className="w-11 h-11 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
                  <Clock className="w-5 h-5" />
                </div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {tr("Estimated Completion Time (ETC)")}
                </h3>
                <p className="text-xs text-slate-500">
                  {tr("When do you expect warehouse loading / unloading at the ramp to finish?")}
                </p>
              </div>

              {/* Custom Date & Time Inputs */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-blue-700">
                  {tr("Custom Date & Time")}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      {tr("Date")}
                    </label>
                    <input
                      type="date"
                      value={customEtcDate}
                      onChange={(e) => setCustomEtcDate(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      {tr("Time (AM / PM)")}
                    </label>
                    <input
                      type="time"
                      value={customEtcTime}
                      onChange={(e) => setCustomEtcTime(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleConfirmCustomEtc()}
                  className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs shadow transition active:scale-95"
                >
                  {tr("Confirm Custom Date & Time")}
                </button>
              </div>

              {/* Quick Duration Presets */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 text-center">
                  {tr("Or Quick Select Duration")}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {[1, 2, 3, 4].map((hrs) => (
                    <button
                      key={hrs}
                      type="button"
                      onClick={() => void handleSelectEtcHours(hrs)}
                      className="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs shadow transition active:scale-95"
                    >
                      +{hrs} {hrs === 1 ? tr("Hr") : tr("Hrs")}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowEtcModal(false)}
                className="w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs"
              >
                {tr("Cancel")}
              </button>
            </div>
          </div>
        )}

        {/* Dual-Provision ePOD Modal: Sign-on-Glass OR Upload Signed POD Document */}
        {showSignatureModal && (
          <div key={sigModalKey} className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl p-5 max-w-md w-full shadow-2xl space-y-3.5 max-h-[92vh] overflow-y-auto">
              {/* Header */}
              <div className="flex items-start justify-between border-b border-slate-100 pb-2.5">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">
                    {tr("✍️ Post-Ramp ePOD: Sign OR Upload Signed POD (")}{epodDeliveryStatusCode})
                  </h3>
                  <p className="text-xs text-slate-500 font-semibold mt-0.5">
                    {pendingActionAfterSign?.label || epodDeliveryStatusCode} · {selectedJob.jobCode} ·{' '}
                    {selectedJob.containerNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowSignatureModal(false);
                    setPendingActionAfterSign(null);
                    setReceiverNameError(false);
                  }}
                  className="p-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Receiver Full Name (Person Signed) & Role/ID Inputs */}
              <div className="space-y-1.5">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <label
                      className={`block text-[11px] font-extrabold mb-1 ${
                        receiverNameError ? 'text-rose-600' : 'text-slate-600'
                      }`}
                    >
                      {tr("Name of Person Signed (Receiver) *")}
                    </label>
                    <input
                      ref={receiverNameInputRef}
                      type="text"
                      name={`receiver_name_${sigModalKey}`}
                      autoComplete="off"
                      value={sigReceiverName}
                      onChange={(e) => {
                        setSigReceiverName(e.target.value);
                        if (e.target.value.trim().length > 0 && receiverNameError) {
                          setReceiverNameError(false);
                        }
                      }}
                      placeholder={tr("e.g. Ahmed Al-Mansoor")}
                      className={`w-full px-3 py-2 rounded-xl text-xs font-bold focus:outline-none transition ${
                        receiverNameError
                          ? 'bg-rose-50 border-2 border-rose-500 text-rose-900 ring-4 ring-rose-500/20 animate-pulse placeholder:text-rose-400'
                          : 'bg-slate-50 border border-slate-300 text-slate-900 focus:border-blue-600'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      {tr("Role / ID (Opt)")}
                    </label>
                    <input
                      type="text"
                      name={`receiver_role_${sigModalKey}`}
                      autoComplete="off"
                      value={sigReceiverRole}
                      onChange={(e) => setSigReceiverRole(e.target.value)}
                      placeholder={tr("e.g. Ramp Supv")}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>

                {receiverNameError && (
                  <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-[11px] font-extrabold flex items-center gap-1.5">
                    <span>
                      {tr("⚠️ Required: Please enter the Name of the Person who signed the POD in the Name column above before proceeding.")}
                    </span>
                  </div>
                )}
              </div>

              {/* Dual Provision Mode Selector: Sign-on-Glass vs. Upload Signed POD */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200">
                <button
                  type="button"
                  onClick={() => setEpodCaptureTab('sign')}
                  className={`py-2 px-2.5 rounded-lg text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
                    epodCaptureTab === 'sign'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>{tr("✍️ Sign-on-Glass")}</span>
                  {allRenderSigStrokes.length > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-emerald-500 text-white text-[9px]">✓</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setEpodCaptureTab('upload')}
                  className={`py-2 px-2.5 rounded-lg text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
                    epodCaptureTab === 'upload'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>{tr("📄 Upload Signed POD")}</span>
                  {uploadedPodDataUri && (
                    <span className="px-1.5 py-0.2 rounded-full bg-emerald-500 text-white text-[9px]">✓</span>
                  )}
                </button>
              </div>

              {/* Hidden file inputs for Camera Capture & Document Upload */}
              <input
                ref={podCameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePodFileSelected}
                className="hidden"
              />
              <input
                ref={podUploadInputRef}
                type="file"
                accept="image/*,application/pdf"
                onChange={handlePodFileSelected}
                className="hidden"
              />

              {epodCaptureTab === 'sign' ? (
                /* Option 1: Touch Signature Box */
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-600">
                      {tr("Touch Signature Box (Sign with Finger)")}
                    </span>
                    <button
                      type="button"
                      onClick={clearSignaturePad}
                      className="text-xs font-extrabold text-rose-600 hover:text-rose-700"
                    >
                      {tr("Clear Pad")}
                    </button>
                  </div>

                  <div className="relative rounded-xl border-2 border-blue-500 bg-slate-50 overflow-hidden select-none touch-none">
                    <svg
                      ref={sigSvgRef}
                      viewBox="0 0 340 190"
                      className="w-full h-44 touch-none cursor-crosshair block"
                      onPointerDown={handleSigPointerDown}
                      onPointerMove={handleSigPointerMove}
                      onPointerUp={handleSigPointerUp}
                      onPointerCancel={handleSigPointerUp}
                    >
                      {/* Baseline */}
                      <line
                        x1="18"
                        y1="158"
                        x2="322"
                        y2="158"
                        stroke="#cbd5e1"
                        strokeDasharray="4,4"
                        strokeWidth="1.5"
                      />
                      {allRenderSigStrokes.length === 0 && (
                        <text
                          x="170"
                          y="102"
                          textAnchor="middle"
                          fill="#cbd5e1"
                          fontSize="24"
                          fontWeight="800"
                        >
                          {tr("Sign Here")}
                        </text>
                      )}
                      {allRenderSigStrokes.map((pts, sIdx) => {
                        if (pts.length === 0) return null;
                        if (pts.length === 1) {
                          return (
                            <circle
                              key={`dot-${sIdx}`}
                              cx={pts[0].x}
                              cy={pts[0].y}
                              r="2.2"
                              fill="#0f172a"
                            />
                          );
                        }
                        const d = pts
                          .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                          .join(' ');
                        return (
                          <path
                            key={`stroke-${sIdx}`}
                            d={d}
                            stroke="#0f172a"
                            strokeWidth="3"
                            fill="none"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        );
                      })}
                    </svg>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    {tr("By signing above, receiver acknowledges container condition & seal integrity at")}{' '}
                    {selectedJob.warehouseName || selectedJob.terminalName}.
                  </p>
                </div>
              ) : (
                /* Option 2: Upload / Capture Signed Physical POD */
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold text-slate-600">
                    {tr("Upload or Capture Stamped & Signed Physical POD")}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => podCameraInputRef.current?.click()}
                      className="py-3 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 shadow transition active:scale-95"
                    >
                      <Camera className="w-4 h-4" />
                      <span>{tr("Take POD Photo")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => podUploadInputRef.current?.click()}
                      className="py-3 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 shadow transition active:scale-95"
                    >
                      <FileText className="w-4 h-4" />
                      <span>{tr("Upload POD File")}</span>
                    </button>
                  </div>

                  {uploadedPodDataUri ? (
                    <div className="rounded-xl border-2 border-emerald-500 bg-emerald-50/60 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-emerald-800 truncate">
                          {tr("✓ Attached:")} {uploadedPodFileName || tr("Signed-POD")}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setUploadedPodDataUri(null);
                            setUploadedPodFileName(null);
                          }}
                          className="text-[11px] font-extrabold text-rose-600 hover:text-rose-700 shrink-0"
                        >
                          {tr("Remove")}
                        </button>
                      </div>
                      {uploadedPodDataUri.startsWith('data:image/') ? (
                        <div className="rounded-lg bg-white border border-emerald-200 p-1.5 flex justify-center">
                          <img
                            src={uploadedPodDataUri}
                            alt={tr("Uploaded Signed POD")}
                            className="max-h-36 w-auto rounded object-contain"
                          />
                        </div>
                      ) : (
                        <div className="text-[11px] font-semibold text-emerald-700 bg-white rounded-lg p-2 border border-emerald-200">
                          {tr("📄 PDF / Document ready for upload (")}{uploadedPodFileName})
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-5 text-center space-y-1">
                      <div className="text-xs font-bold text-slate-600">
                        {tr("No Signed POD Document Attached Yet")}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {tr("Tap \"Take POD Photo\" to photograph the stamped paper POD or \"Upload POD File\" to attach an image/PDF.")}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Action Buttons */}
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleConfirmSignaturePad()}
                  className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs shadow-md transition active:scale-95"
                >
                  {tr("✍️ Confirm & Save ePOD (Record Lifecycle Event)")}
                </button>

                {pendingActionAfterSign && !pendingActionAfterSign.podMandatory && (
                  <button
                    type="button"
                    onClick={() => void handleSkipSignatureAndProceed()}
                    className="w-full py-2.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-900 font-bold text-xs transition"
                  >
                    {tr("Confirm")} {pendingActionAfterSign.label} {tr("Without Signature →")}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowSignatureModal(false);
                    setPendingActionAfterSign(null);
                    setReceiverNameError(false);
                  }}
                  className="w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs"
                >
                  {tr("Cancel")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  // VIEW 1: SIMPLIFIED MY JOBS DASHBOARD (LogiXL-Connect DashboardScreen.js)
  // ══════════════════════════════════════════════════════════════════════════
  const displayedJobs = viewMode === 'active' ? activeJobs : historyJobs;
  const activeBroadcasts = broadcastMessages.filter(isMessageActiveAndUnacknowledged);

  return (
    <div className="min-h-screen bg-slate-100 pb-20 text-slate-900">
      {/* Blue Header Matching LogiXL-Connect DashboardScreen */}
      <header className="bg-blue-600 text-white px-5 pt-5 pb-4 shadow-md">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
          <div className="flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- static export (APK) has no image optimizer */}
          <img
            src="/logo-fleet360.png"
            alt="Fleet360"
            className="h-12 w-12 shrink-0 rounded-xl bg-white object-contain p-0.5 shadow"
          />
          <div>
            <h1 className="text-xl font-extrabold tracking-tight">{tr("My Jobs")}</h1>
            <p className="text-xs text-blue-100 mt-0.5 font-medium">
              {tr("Welcome,")} {driverName}
            </p>
            {vehiclePlate && (
              <div className="mt-2 inline-flex items-center gap-1.5 bg-blue-700/90 border border-blue-400/40 px-2.5 py-1 rounded-lg text-xs font-bold">
                <Truck className="w-3.5 h-3.5 text-amber-300" />
                <span>{tr("Vehicle:")} {vehiclePlate}</span>
              </div>
            )}
          </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => router.push('/driver-app/enroll-biometric')}
              title={tr("Biometric Sign-In (Fingerprint / Face ID)")}
              className="p-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white transition active:scale-95"
            >
              <Fingerprint className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowNotificationsPanel((prev) => !prev)}
              title={tr("Dispatcher Broadcasts & Notifications")}
              className="relative p-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white transition active:scale-95"
            >
              <Bell className="w-4 h-4" />
              {activeBroadcasts.length > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 font-black text-[10px] flex items-center justify-center shadow">
                  {activeBroadcasts.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => void fetchDriverJobs(false)}
              title={tr("Refresh Jobs")}
              className="p-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white transition active:scale-95"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            {/* Settings: My Profile, Change Password, Logout */}
            <MobileSettingsMenu
              onLogout={handleLogout}
              language={language}
              extraProfileRows={[{ label: tr('Vehicle'), value: vehiclePlate }]}
              buttonClassName="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25 text-white shadow transition active:scale-95"
            />
          </div>
        </div>
      </header>

      {toastMessage && (
        <div className="bg-emerald-600 text-white px-4 py-2.5 text-center text-xs font-bold flex items-center justify-center gap-2 shadow">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Active Jobs vs. History Tabs */}
      <div className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-lg mx-auto grid grid-cols-2">
          <button
            type="button"
            onClick={() => setViewMode('active')}
            className={`py-3.5 text-sm font-extrabold border-b-2 transition ${
              viewMode === 'active'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tr('Active Jobs')} ({activeJobs.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('history')}
            className={`py-3.5 text-sm font-extrabold border-b-2 transition ${
              viewMode === 'history'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tr('History')} ({historyJobs.length})
          </button>
        </div>
      </div>

      {/* Jobs List */}
      <main className="max-w-lg mx-auto p-4 space-y-3.5">
        {/* Fleet-Wide Broadcast Notifications Banner */}
        {(activeBroadcasts.length > 0 || showNotificationsPanel) && (
          <div className="bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 shadow-md space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-amber-900">
                <Bell className="w-4 h-4 text-amber-600" />
                <span>{tr("📢 Fleet Broadcast Notifications (")}{activeBroadcasts.length})</span>
              </div>
              {showNotificationsPanel && (
                <button
                  type="button"
                  onClick={() => setShowNotificationsPanel(false)}
                  className="text-xs font-bold text-amber-800 hover:text-amber-950"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {activeBroadcasts.length === 0 ? (
              <div className="text-xs text-amber-800 py-2">
                {tr("No active broadcast announcements from Port Operations Desk.")}
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {[...activeBroadcasts].reverse().map((b) => (
                  <div
                    key={b.id}
                    className={`rounded-xl p-3 border text-xs space-y-1 ${
                      b.isUrgent
                        ? 'bg-rose-50 border-rose-300 text-rose-950'
                        : 'bg-white border-amber-200 text-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-500">
                      <span className="text-amber-900 font-extrabold">
                        📢 {b.senderName || tr("Port Operations Desk")} {tr("· ALL DRIVERS")}
                      </span>
                      <span>
                        {b.createdAt
                          ? formatAbuDhabiTime(b.createdAt, { hour12: true })
                          : ''}
                      </span>
                    </div>
                    <p className="text-xs font-bold leading-relaxed">{b.message}</p>
                    <div className="flex items-center justify-between pt-1">
                      <div>
                        {b.isUrgent && (
                          <span className="inline-block px-2 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black uppercase">
                            {tr("URGENT BROADCAST")}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDismissBroadcast(b.id)}
                        className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-extrabold text-[10px] transition"
                      >
                        {tr('Acknowledge ✓')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {loading ? (
          <div className="bg-white rounded-2xl p-8 text-center text-sm text-slate-500 shadow-sm border border-slate-200">
            {tr("Loading your assigned jobs…")}
          </div>
        ) : displayedJobs.length === 0 ? (
          <div className="bg-white rounded-2xl p-8 text-center shadow-sm border border-slate-200 space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <Truck className="w-6 h-6" />
            </div>
            <div className="text-base font-bold text-slate-700">
              {viewMode === 'active' ? tr('No active jobs assigned') : tr('No completed jobs in history')}
            </div>
            <p className="text-xs text-slate-500">
              {viewMode === 'active'
                ? tr("Pull or tap Refresh when dispatch assigns or reassigns a job to you.")
                : tr("Jobs you detach or complete will immediately appear here.")}
            </p>
            <button
              type="button"
              onClick={() => void fetchDriverJobs(false)}
              className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-bold text-xs shadow hover:bg-blue-500 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{tr('Refresh Now')}</span>
            </button>
          </div>
        ) : (
          displayedJobs.map((job) => {
            const isInactiveL1 = viewMode === 'active' && isJobInactiveWaitingForL2(job);
            const badge = isInactiveL1
              ? {
                  bg: 'bg-slate-200 border-slate-400',
                  text: 'text-slate-700',
                  label: '⏳ INACTIVE · WAITING FOR L2',
                }
              : getStatusBadgeStyle(job);
            const nextStep = getNextStep(job);
            const { pickupName, pickupLat, pickupLng, dropoffName, dropoffLat, dropoffLng } =
              getPickupAndDropoff(job);

            return (
              <div
                key={job.id}
                className={`rounded-2xl p-4 shadow-sm border space-y-3 transition ${
                  isInactiveL1
                    ? 'bg-slate-100/90 border-slate-300 opacity-75'
                    : 'bg-white border-slate-200'
                }`}
              >
                {/* Card Header: Job Number, Token & Time Slot, Status Badge */}
                <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
                  <div>
                    <div className="text-base font-extrabold text-slate-900">{job.jobCode}</div>
                    {(job.tokenNumber || job.pcsTokenNumber) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="inline-block bg-amber-300 text-slate-900 font-extrabold text-[11px] px-2 py-0.5 rounded">
                          {tr("TOKEN:")} {job.tokenNumber || job.pcsTokenNumber}
                        </span>
                        {formatDriverTokenTimeSlot(job) && (
                          <span className="inline-flex items-center gap-1 bg-blue-100 border border-blue-300 text-blue-900 font-extrabold text-[11px] px-2 py-0.5 rounded">
                            <Clock className="w-3 h-3 text-blue-700" />
                            <span>{tr("SLOT:")} {formatDriverTokenTimeSlot(job)}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${badge.bg} ${badge.text}`}
                  >
                    {tr(badge.label)}
                  </span>
                </div>

                {isInactiveL1 && (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 text-[11px] font-bold text-amber-900">
                    {tr('🔒 Inactive until L2 Job is completed — Complete your assigned L2 Empty Return job first to activate this L1 job.')}
                  </div>
                )}

                {/* Highlighted Yellow Trailer Box (LogiXL-Connect DashboardScreen parity) */}
                <div className="bg-amber-100 border border-amber-300 rounded-xl px-3 py-2 flex items-center justify-between">
                  <span className="text-xs font-extrabold text-amber-900">
                    {tr("🚛 TRAILER:")} {job.assignedTrailerPlate || tr('Not Assigned')}
                  </span>
                  <span className="text-[11px] font-bold text-amber-800">
                    {job.jobPhase} · {job.shipmentType}
                  </span>
                </div>

                {/* Dispatcher Message Preview Banner (if Dispatcher sent instructions) */}
                {(() => {
                  const visibleCardMessages = (job.messages || []).filter(
                    isMessageActiveAndUnacknowledged,
                  );
                  if (visibleCardMessages.length === 0) return null;
                  const latestMsg = visibleCardMessages[visibleCardMessages.length - 1];
                  const hasUrgent = visibleCardMessages.some((m) => m.isUrgent);
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        if (isInactiveL1) {
                          showToast(tr("Complete your active L2 job first to activate this L1 job."));
                          return;
                        }
                        setSelectedJobId(job.id);
                      }}
                      className={`w-full text-left rounded-xl px-3 py-2.5 border transition flex items-start justify-between gap-2 ${
                        hasUrgent
                          ? 'bg-rose-50 border-rose-300 text-rose-950'
                          : 'bg-blue-50 border-blue-200 text-blue-950'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-blue-700">
                          <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                          <span>{latestMsg.senderName || tr("Port Operations Desk")}</span>
                          {hasUrgent && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black">
                              URGENT
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-bold truncate">
                          &ldquo;{latestMsg.message}&rdquo;
                        </p>
                      </div>
                      <span className="shrink-0 px-2 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-extrabold">
                        {visibleCardMessages.length} {visibleCardMessages.length === 1 ? tr("Msg") : tr("Msgs")} →
                      </span>
                    </button>
                  );
                })()}

                {/* Core Details */}
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-semibold">{tr('Customer:')}</span>
                    <span className="font-bold text-slate-900 text-right">
                      {job.customerName || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-semibold">{tr('Client:')}</span>
                    <span className="font-bold text-slate-900 text-right">
                      {job.clientName || job.warehouseName || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-semibold">{tr('Client Destination:')}</span>
                    <span className="font-bold text-slate-900 text-right">
                      {job.clientDestination || job.warehouseName || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-semibold">{tr('Container:')}</span>
                    <span className="font-extrabold text-blue-700 font-mono">
                      {job.containerNumber} ({job.containerSize} {job.containerType})
                    </span>
                  </div>
                  {(job.tokenNumber || job.pcsTokenNumber || formatDriverTokenTimeSlot(job)) && (
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500 font-semibold">{tr('Port Token & Slot:')}</span>
                      <span className="font-extrabold text-amber-800 text-right">
                        {job.tokenNumber || job.pcsTokenNumber || tr("Token")}
                        {formatDriverTokenTimeSlot(job)
                          ? ` • ${formatDriverTokenTimeSlot(job)}`
                          : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-semibold">{tr('Allowance:')}</span>
                    <span className="font-extrabold text-emerald-600">
                      AED {Number(job.driverAllowanceAed || 0).toFixed(2)}
                    </span>
                  </div>
                </div>

                {/* Pickup & Dropoff with Direct Turn-by-Turn Google Maps Navigation Buttons */}
                <div className="space-y-2 pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2 bg-slate-50 rounded-xl p-2.5 border border-slate-200/80">
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase text-slate-400">{tr('Pickup')}</div>
                      <div className="text-xs font-bold text-slate-800 truncate">{pickupName}</div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openGoogleMapsNavigation(pickupName, pickupLat, pickupLng);
                      }}
                      className="shrink-0 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-[11px] flex items-center gap-1 shadow-sm transition active:scale-95"
                    >
                      <MapPin className="w-3 h-3" />
                      <span>{tr('Navigate')}</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 bg-slate-50 rounded-xl p-2.5 border border-slate-200/80">
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase text-slate-400">{tr('Dropoff')}</div>
                      <div className="text-xs font-bold text-slate-800 truncate">{dropoffName}</div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openGoogleMapsNavigation(dropoffName, dropoffLat, dropoffLng);
                      }}
                      className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1 shadow-sm transition active:scale-95"
                    >
                      <MapPin className="w-3 h-3" />
                      <span>{tr('Navigate')}</span>
                    </button>
                  </div>
                </div>

                {/* Newly assigned job: Accept (green) + Reject (red; disabled unless the company allows it).
                    Accepting happens right here (one tap) and then opens the job. */}
                {!isInactiveL1 && nextStep?.nextStatus === 'ACCEPTED' ? (
                  <div className="grid grid-cols-2 gap-2.5" data-testid="driver-accept-reject">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setSelectedJobId(job.id);
                        handleActionWithEpodCheck(job, 'ACCEPTED', nextStep.label);
                      }}
                      className="py-3 rounded-xl font-extrabold text-sm shadow transition flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white active:scale-95 disabled:opacity-50"
                    >
                      ✓ {tr('Accept')}
                    </button>
                    <button
                      type="button"
                      disabled={submitting || !driverJobRejectEnabled}
                      onClick={() => void handleRejectJob(job)}
                      title={driverJobRejectEnabled ? undefined : tr('Rejecting jobs is turned off for your company')}
                      className="py-3 rounded-xl font-extrabold text-sm shadow transition flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
                    >
                      ✕ {tr('Reject')}
                    </button>
                  </div>
                ) : (
                <button
                  type="button"
                  disabled={submitting && nextStep?.nextStatus === 'ACCEPTED'}
                  onClick={() => {
                    if (isInactiveL1) {
                      showToast(tr("Complete your active L2 job first to activate this L1 job."));
                      return;
                    }
                    setSelectedJobId(job.id);
                    if (nextStep?.nextStatus === 'ACCEPTED') {
                      handleActionWithEpodCheck(job, 'ACCEPTED', nextStep.label);
                    }
                  }}
                  className={`w-full py-3 rounded-xl font-extrabold text-sm shadow transition flex items-center justify-center gap-2 ${
                    isInactiveL1
                      ? 'bg-slate-300 text-slate-600 cursor-not-allowed'
                      : 'bg-blue-600 hover:bg-blue-500 text-white active:scale-95'
                  }`}
                >
                  <span>
                    {isInactiveL1
                      ? tr('🔒 Inactive — Complete L2 Job First')
                      : nextStep?.nextStatus === 'ACCEPTED'
                      ? tr('✓ Accept Job →')
                      : nextStep
                      ? `${tr('Next Action:')} ${tr(nextStep.label)} →`
                      : tr('View Completed Job Details →')}
                  </span>
                </button>
                )}
              </div>
            );
          })
        )}
      </main>
    </div>
  );
}
