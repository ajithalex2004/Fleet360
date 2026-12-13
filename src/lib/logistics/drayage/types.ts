/**
 * Port & Drayage — Shared Port & Drayage interfaces, stage constants and status labels.
 * Re-exported by @/lib/logistics/drayage-domain.
 */

export interface DrayageDbClient {
  $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number>;
}

export interface DrayageTerminal {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  portName: string;
  emirate: string;
  lat: number;
  lng: number;
  geofenceRadiusMeters: number;
  freeDaysDry: number;
  freeDaysReefer: number;
  operatingHours: string;
  status: string;
}

export interface DrayageWarehouse {
  id: string;
  tenantId: string;
  customerId: string | null;
  customerName: string;
  name: string;
  code?: string | null;
  zone: string;
  address: string;
  lat: number;
  lng: number;
  rampsCount: number;
  contactPerson: string | null;
  contactPhone: string | null;
  geofenceConfigured?: boolean;
  geofenceType?: 'CIRCLE' | 'POLYGON';
  geofenceRadiusMeters?: number;
  geofenceCoordinatesJson?: string;
  tripAmountAed?: number | null;
  driverAllowanceAed?: number | null;
}

export interface DrayageClient {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  contactPerson: string | null;
  contactNo: string | null;
  streetAddress: string | null;
  city: string;
  trn: string | null;
  tradeLicense: string | null;
  defaultTripAmountAed: number;
  defaultDriverAllowanceAed: number;
  notes: string | null;
  warehouseCount: number;
  warehouses?: DrayageWarehouse[];
  createdAt: string;
  updatedAt: string;
}

export interface DrayageTrailer {
  id: string;
  tenantId: string;
  plateNumber: string;
  trailerType: '20FT_SKELETAL' | '40FT_SKELETAL' | '40FT_FLATBED' | '45FT_REEFER_CHASSIS' | '40FT_LOWBED' | string;
  capacityTons: number;
  masterStatus: 'AVAILABLE' | 'IN_USE' | 'MAINTENANCE';
  operationalStatus: 'EMPTY' | 'LOADED_FCL' | 'DETACHED_AT_RAMP' | 'DETACHED_AT_YARD' | 'EN_ROUTE_MT';
  linkedContainerNumber: string | null;
  currentLocation: string | null;
  lat: number | null;
  lng: number | null;
  /** Where the trailer really is, worked out from its jobs (falls back to the typed location). */
  liveLocation?: string | null;
  /** ON_JOB (coupled to a truck), CUSTOMER (left at a customer ramp/yard), PORT (last drop), TYPED (stored text). */
  liveLocationSource?: 'ON_JOB' | 'CUSTOMER' | 'PORT' | 'TYPED' | null;
}

export interface MappedFleetVehicle {
  id: string;
  plateNumber: string;
  make: string;
  model: string;
  year: number | null;
  status: string;
  vehicleUsage: string;
  type?: string | null;
  fuelType: string | null;
  fuelLevelPct?: number | null;
  currentMileage: number | null;
  nextServiceKm?: number | null;
  registrationExpiry: string | null;
  insuranceExpiry: string | null;
  assignedDriverId: string | null;
  assignedDriverName: string | null;
  activeJobCode: string | null;
  lat: number | null;
  lng: number | null;
  hasLiveGps?: boolean;
  isDriverLoggedIn?: boolean;
  gpsStatus?: 'MOVING' | 'IDLE' | 'SWITCHED_OFF';
  updatedAt?: string | null;
  assignedTripsCount?: number;
}

export interface MappedFleetDriver {
  id: string;
  employeeId: string | null;
  fullName: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  licenseNumber: string | null;
  licenseExpiry: string | null;
  status: string;
  assignmentType: string | null;
  assignedVehicleId: string | null;
  activeJobCode: string | null;
  complianceOk: boolean;
  completedTripsToday?: number;
}

export interface MappedFleetCustomer {
  id: string;
  customerCode: string | null;
  name: string;
  nameAr: string | null;
  customerType: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  tradeLicense: string | null;
}

export interface DrayageDemurrageInfo {
  containerType: string;
  freeDaysAllowed: number;
  daysInPort: number;
  freeDaysRemaining: number;
  overdueDays: number;
  status: 'SAFE' | 'WARNING' | 'CRITICAL_OVERDUE' | 'RETURNED';
  tierLabel: string;
  dailyRateAed: number;
  accruedPenaltyAed: number;
}

export interface DrayageContainer {
  id: string;
  tenantId: string;
  containerNumber: string;
  size: '20FT' | '40FT' | '40HC' | '45HC' | string;
  containerType: 'DRY' | 'REEFER' | 'OPEN_TOP' | 'FLAT_RACK' | string;
  shipmentType: 'IMPORT' | 'EXPORT' | string;
  status: string;
  customerId: string | null;
  customerName: string;
  terminalId: string | null;
  terminalName: string;
  returnTerminalId?: string | null;
  returnTerminalName?: string | null;
  warehouseId: string | null;
  warehouseName: string;
  doExpiryDate: string | null;
  dischargeDate: string;
  emptyReturnDate: string | null;
  sealNumber: string | null;
  weightKg: number;
  customsInspection: boolean;
  municipalityInspection: boolean;
  cpipInspection: boolean;
  mercInspection: boolean;
  boxcareInspection: boolean;
  /** Optional L2 POD stage: when true, the empty must not leave the ramp until a POD is captured. Default false. */
  podRequired: boolean;
  linkedTrailerPlate: string | null;
  demurrage: DrayageDemurrageInfo;
  pcsTokenNumber?: string | null;
  pcsSlotStart?: string | null;
  pcsSlotEnd?: string | null;
  pcsTokenStatus?: 'PENDING' | 'BOOKED' | 'EXPIRED' | 'GATE_ENTERED' | 'CANCELLED' | string;
  inspectionStatus?: 'NOT_REQUIRED' | 'HOLD_PENDING' | 'INSPECTION_BOOKED' | 'CLEARED' | 'REJECTED' | string;
  inspectionSealNumber?: string | null;
  inspectionClearedBy?: string | null;
  inspectionClearedAt?: string | null;
  doStatus?: 'VALID' | 'EXPIRED' | 'REVALIDATED' | string;
  doRevalidatedAt?: string | null;
}

export interface DrayageRoutePoint {
  lat: number;
  lng: number;
  timestamp: string;
  location?: string;
  status?: string;
  speedKmh?: number;
}

export interface DrayageJob {
  id: string;
  tenantId: string;
  /** L1 only: the L2 return token dispatch booked early (while the container was moved to the yard). */
  l2PrebookedToken?: string | null;
  jobCode: string;
  jobPhase: 'L1' | 'L2';
  parentJobId: string | null;
  shipmentType: 'IMPORT' | 'EXPORT';
  status: string;
  priority: 'STANDARD' | 'HIGH' | 'URGENT';
  customerId: string | null;
  customerName: string;
  warehouseId: string | null;
  warehouseName: string;
  terminalId: string | null;
  terminalName: string;
  returnTerminalId?: string | null;
  returnTerminalName?: string | null;
  originTerminalId?: string | null;
  originTerminalName?: string | null;
  containerId: string | null;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  doExpiryDate: string | null;
  tokenNumber: string | null;
  assignedVehicleId: string | null;
  assignedVehiclePlate: string | null;
  assignedDriverId: string | null;
  assignedDriverName: string | null;
  assignedTrailerId: string | null;
  assignedTrailerPlate: string | null;
  placementLocation: 'RAMP' | 'YARD' | null;
  trailerDetached: boolean;
  /** Remain Coupled: the truck stays coupled to the container at the customer (live unload / load). */
  remainCoupled?: boolean;
  coupledAt?: string | null;
  unloadCompleteAt?: string | null;
  /** Phase 2: the L1 planned to follow this job on the same truck after Return to Port. */
  plannedNextL1Id?: string | null;
  plannedNextSetAt?: string | null;
  plannedNextSetBy?: string | null;
  /** Phase 2: this pending L1 is reserved as the planned next job of that job (nobody else may assign it). */
  reservedForJobId?: string | null;
  l2Activated: boolean;
  etcTime: string | null;
  etcAlertStatus: string;
  rateAmountAed: number;
  driverAllowanceAed: number;
  customsInspection: boolean;
  municipalityInspection: boolean;
  cpipInspection: boolean;
  mercInspection: boolean;
  boxcareInspection: boolean;
  /** Optional L2 POD stage flag (copied from the container / L1 job). Default false. */
  podRequired: boolean;
  /** Resolved POD stage state: NOT_REQUIRED (no flag), PENDING (flagged, not captured), CAPTURED. */
  podStatus?: DrayagePodStatus;
  currentLat: number | null;
  currentLng: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  cargoWeightKg?: number;
  sealNumber?: string | null;
  dischargeDate?: string | null;
  shippingLine?: string;
  bogieJobId?: string | null;
  streetTurnJobId?: string | null;
  podPhotoUrl?: string | null;
  podSignatureName?: string | null;
  podSignedAt?: string | null;
  pcsTokenNumber?: string | null;
  pcsSlotStart?: string | null;
  pcsSlotEnd?: string | null;
  pcsTokenStatus?: string | null;
  inspectionStatus?: string | null;
  doStatus?: string | null;
  riskRadar?: DrayageRiskRadarInfo;
  portSlotPrediction?: DrayagePortSlotPrediction;
  customerPortal?: DrayageCustomerPortalLink;
  routePath?: DrayageRoutePoint[];
}

export type DrayageTrackingPortalRole = 'CUSTOMER' | 'CLIENT' | 'RAMP';

export interface DrayageCustomerPortalLink {
  trackingToken: string;
  shareablePath: string;
  customerToken: string;
  customerShareablePath: string;
  clientToken: string;
  clientShareablePath: string;
  rampToken: string;
  rampShareablePath: string;
  customerLinkActive: boolean;
  clientLinkActive: boolean;
  rampLinkActive: boolean;
  jobCode: string;
  containerNumber: string;
  customerName: string;
  customerWhatsApp: string;
  customerEmail: string;
  clientName: string;
  clientWhatsApp: string;
  clientEmail: string;
  rampContactName: string;
  rampWhatsApp: string;
  autoAlertsEnabled: boolean;
  lastAlertSentAt: string | null;
  lastAlertSummary: string | null;
}

export interface DrayageRiskRadarInfo {
  portFreeTimeExpiry: string;
  portDemurrageHoursRemaining: number;
  portFreeDaysAllowed: number;
  portDailyDemurrageAed: number;
  lineDetentionExpiry: string;
  lineDetentionHoursRemaining: number;
  lineFreeDaysAllowed: number;
  lineDailyDetentionAed: number;
  doExpiryDate: string;
  doHoursRemaining: number;
  minHoursRemaining: number;
  primaryRiskFactor: 'PORT_DEMURRAGE' | 'LINE_DETENTION' | 'DO_EXPIRY' | 'SAFE';
  within24hPenaltyWindow: boolean;
  autoEscalatedCritical: boolean;
  dailyCombinedPenaltyAed: number;
  accruedExposureAed: number;
  status: 'EXPIRED' | 'CRITICAL_24H' | 'WARNING_48H' | 'SAFE';
}

export interface DrayagePortSlotPrediction {
  hasActiveToken: boolean;
  tokenNumber: string | null;
  pcsProvider: 'DP_WORLD_DUBAI_TRADE' | 'AD_PORTS_MAQTA';
  slotStart: string;
  slotEnd: string;
  slotWindowLabel: string;
  corridorName: string;
  trafficCondition: 'HEAVY_CONGESTION' | 'MODERATE_FLOW' | 'FREE_FLOW';
  avgCorridorSpeedKmh: number;
  distanceToPortKm: number;
  drivingEtaMinutes: number;
  gateQueueWaitMinutes: number;
  totalEtaMinutes: number;
  predictedGateArrivalIso: string;
  predictedGateArrivalLabel: string;
  slotBufferMinutes: number;
  willMissSlot: boolean;
  slotRiskStatus: 'SLOT_MISS_RISK' | 'TIGHT_BUFFER' | 'ON_TIME';
  recommendation: string;
}

export interface DrayageAutomationConfig {
  autoL2DispatchEnabled: boolean;
  thresholdMinutes: number;
  weightProximityPct: number;
  weightIdlenessPct: number;
  weightWorkloadPct: number;
  weightAvailabilityPct: number;
  streetTurnRadiusKm: number;
  streetTurnStrictCarrierMatch: boolean;
  bogieWindowHours: number;
  bogieMaxPayloadKg: number;
  criticalRiskWindowHours: number;
  /** Driver app: show a working "Reject" next to "Accept" on newly assigned jobs. Off by default. */
  driverJobRejectEnabled: boolean;
  /** Remain Coupled: minutes after the ETC before dispatch is alerted that a truck is still coupled at the ramp. */
  coupledAlertGraceMinutes: number;
  /** Awaiting Token: minutes a truck may wait for its port token before the dispatcher's row turns red. */
  awaitingTokenAlertMinutes: number;
  /** Smart Analysis: longest chain it may propose (2–6). 2 = L2 + L1 only; 3 = 3-Leg Daisy-Chain; 4–6 = longer chains. */
  smartAnalysisMaxLegs: number;
  /** Dispatcher on-duty hours (Dubai time, "HH:MM"). A window may cross midnight (e.g. 22:00–06:00). */
  dispatcherHoursStart: string;
  dispatcherHoursEnd: string;
  /** Outside dispatcher hours, chain the best clean next L1 automatically when a driver taps Return to Port. */
  autoChainOffHours: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_DRAYAGE_AUTOMATION_CONFIG: DrayageAutomationConfig = {
  autoL2DispatchEnabled: false,
  thresholdMinutes: 15,
  weightProximityPct: 60,
  weightIdlenessPct: 25,
  weightWorkloadPct: 10,
  weightAvailabilityPct: 5,
  streetTurnRadiusKm: 15,
  streetTurnStrictCarrierMatch: true,
  bogieWindowHours: 2.0,
  bogieMaxPayloadKg: 36000,
  criticalRiskWindowHours: 24,
  driverJobRejectEnabled: false,
  coupledAlertGraceMinutes: 30,
  awaitingTokenAlertMinutes: 30,
  smartAnalysisMaxLegs: 3,
  dispatcherHoursStart: '07:00',
  dispatcherHoursEnd: '19:00',
  autoChainOffHours: false,
};

export interface StreetTurnMatch {
  id: string;
  l2Job: DrayageJob;
  exportJob: DrayageJob;
  sourcePhase?: 'L1_RAMP' | 'L2_EMPTY';
  shippingLine: string;
  carrierPrefix: string;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  containerGrade?: string;
  originWarehouse: string;
  destWarehouse: string;
  zone: string;
  interWarehouseDistanceKm: number;
  terminalName: string;
  deadheadKmSaved: number;
  co2SavedKg: number;
  fuelSavingsAed: number;
  turnaroundHoursSaved: number;
  score: number;
}

export interface BogiePairCandidate {
  id: string;
  job1: DrayageJob;
  job2: DrayageJob;
  commonTerminal: string;
  zone1: string;
  zone2: string;
  sameZone: boolean;
  windowDiffHours?: number;
  box1WeightKg: number;
  box2WeightKg: number;
  totalPayloadKg: number;
  isWeightCompliant: boolean;
  weightLimitKg: number;
  weightUtilizationPct: number;
  recommendedTrailerType: string;
  combinedRevenueAed: number;
  combinedAllowanceAed: number;
  fuelSavingPct: number;
  tasSlot: string;
  score: number;
}

export interface DrayageDriverAllowance {
  id: string;
  tenantId: string;
  jobId: string;
  jobCode: string;
  driverId: string;
  driverName: string;
  vehiclePlate: string | null;
  containerNumber: string;
  tripPhase: 'L1' | 'L2';
  routeSummary: string;
  allowanceAmountAed: number;
  portGateFeeAed: number;
  overnightHaltAed: number;
  bogieBonusAed: number;
  streetTurnBonusAed: number;
  inspectionBonusAed: number;
  totalAmountAed: number;
  status: 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED';
  approvedBy: string | null;
  approvedAt: string | null;
  paymentRef: string | null;
  paymentMethod: string | null;
  paidAt: string | null;
  paidBy: string | null;
  adjustmentNotes: string | null;
  createdAt: string;
}

export interface DrayageGeofence {
  id: string;
  tenantId: string;
  terminalId: string | null;
  terminalName: string;
  name: string;
  type: 'CIRCLE' | 'POLYGON';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  coordinatesJson: string;
  createdAt: string;
}

export interface DrayageStatusLog {
  id: string;
  tenantId: string;
  jobId: string;
  jobCode: string;
  status: string;
  notes: string;
  actor: string;
  timestamp: string;
  location?: string;
}

export const DIRECTIONAL_REASSIGN_STATUS_UPPER_SET = new Set([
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

// =============================================================================
// REMAIN COUPLED: the driver keeps the truck and chassis coupled to the container at the customer
// (live unload / load) instead of detaching. The truck stays on the job, the ETC timer never frees it,
// and the job leaves the customer with the same truck: Return to Port (becomes the L2), or a shunt.
// =============================================================================

/** Driver action: keep the trailer coupled at the current placement (status is unchanged, flag is set). */
export const DRAYAGE_REMAIN_COUPLED = 'REMAIN_COUPLED';
/** Coupled at the ramp and the customer has finished unloading (import) / loading (export). */
export const DRAYAGE_UNLOAD_LOAD_COMPLETE = 'UNLOAD_LOAD_COMPLETE';
/** Same driver moves the coupled container ramp → yard (reason recorded). */
export const DRAYAGE_SHUNTING_TO_YARD = 'SHUNTING_TO_YARD';
/** Same driver moves the coupled container yard → ramp. */
export const DRAYAGE_SHUNTING_TO_RAMP = 'SHUNTING_TO_RAMP';
/** Driver action: take the coupled container straight back to the port; the job becomes the L2 on the same truck. */
export const DRAYAGE_RETURN_TO_PORT = 'RETURN_TO_PORT';

/**
 * L2 gate after a coupled Return to Port with no port token: the container is on the truck at the customer and
 * the driver waits there until dispatch books the token. Booking it moves the L2 on to Container Picked.
 */
export const DRAYAGE_AWAITING_TOKEN = 'AWAITING_TOKEN';

/** Status log on an L1 when dispatch books its L2's return token early (while the container is still being moved). */
export const DRAYAGE_L2_TOKEN_PREBOOKED = 'L2_TOKEN_PREBOOKED';

/** Default minutes a truck may wait at Awaiting Token before the dispatcher's row turns red. */
export const DEFAULT_AWAITING_TOKEN_ALERT_MINUTES = 30;

/** Default grace after the ETC before dispatch is alerted about a truck still coupled at the ramp. */
export const DEFAULT_COUPLED_ALERT_GRACE_MINUTES = 30;

/**
 * L1 (port -> warehouse) operational stage numbers. Under Inspection is optional (flag-driven).
 * Awaiting Container is mandatory: the truck has reached the terminal and waits for the box.
 */
export const DRAYAGE_L1_STAGE = {
  PENDING: 0,
  ACCEPTED: 1,
  AWAITING_CONTAINER: 2,
  CONTAINER_PICKED: 3,
  UNDER_INSPECTION: 4,
  EN_ROUTE_WAREHOUSE: 5,
  PLACED: 6,
  DONE: 7,
} as const;

/** L2 (empty return) operational stage numbers. Stages 2 and 5 are optional (flag-driven). */
export const DRAYAGE_L2_STAGE = {
  PENDING: 0,
  CONTAINER_PICKED: 1,
  AWAITING_POD: 2,
  EN_ROUTE_TERMINAL: 3,
  AT_PORT: 4,
  UNDER_INSPECTION: 5,
  DROPPED: 6,
} as const;

export type DrayagePodStatus = 'NOT_REQUIRED' | 'PENDING' | 'CAPTURED';

// =============================================================================
// REMAIN COUPLED, PHASE 3: UNATTENDED HOURS. Outside dispatcher hours a Return to Port with no planned next
// job auto-chains the best clean L1 at the return terminal. Chained L1s arrive pre-accepted, every automatic
// decision can be undone until the L1's container is picked up, and dispatch sees trucks without a next job.
// =============================================================================

/** pcs_token_status for a job a driver or the system started without a real port token (dispatch must book it). */
export const DRAYAGE_TOKEN_MISSING = 'MISSING';

/** Status log written on the next L1 when the system chained it outside dispatcher hours. */
export const DRAYAGE_NEXT_JOB_AUTO_CHAINED = 'NEXT_JOB_AUTO_CHAINED';
