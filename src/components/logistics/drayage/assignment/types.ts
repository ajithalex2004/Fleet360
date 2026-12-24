/**
 * Shared view-model types for the Drayage Job Assignment page
 * (src/app/(app)/logistics/drayage/assignment/page.tsx) and its panels.
 */

export interface DrayageJob {
  id: string;
  jobCode: string;
  jobPhase: 'L1' | 'L2';
  shipmentType: string;
  status: string;
  priority: string;
  customerName: string;
  warehouseName: string;
  warehouseId?: string | null;
  terminalName: string;
  terminalId?: string | null;
  returnTerminalName?: string | null;
  returnTerminalId?: string | null;
  originTerminalName?: string | null;
  originTerminalId?: string | null;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  doExpiryDate?: string | null;
  tokenNumber: string | null;
  assignedVehicleId: string | null;
  assignedVehiclePlate: string | null;
  assignedDriverId: string | null;
  assignedDriverName: string | null;
  assignedTrailerId: string | null;
  assignedTrailerPlate: string | null;
  rateAmountAed: number;
  driverAllowanceAed: number;
  notes: string | null;
  createdAt: string;
  cargoWeightKg?: number;
  shippingLine?: string;
  bogieJobId?: string | null;
  parentJobId?: string | null;
  streetTurnJobId?: string | null;
  customsInspection?: boolean;
  municipalityInspection?: boolean;
  cpipInspection?: boolean;
  mercInspection?: boolean;
  boxcareInspection?: boolean;
  podRequired?: boolean;
  pcsTokenNumber?: string | null;
  pcsSlotStart?: string | null;
  pcsSlotEnd?: string | null;
  pcsTokenStatus?: string | null;
  updatedAt?: string | null;
  l2PrebookedToken?: string | null;
  inspectionStatus?: string | null;
  doStatus?: string | null;
  placementLocation?: 'RAMP' | 'YARD' | null;
  trailerDetached?: boolean;
  /** Remain Coupled: truck stays coupled to the container at the customer. */
  remainCoupled?: boolean;
  /** Phase 2: L1 planned to follow this job on the same truck after Return to Port. */
  plannedNextL1Id?: string | null;
  /** Phase 2: this pending L1 is reserved as the planned next job of that job. */
  reservedForJobId?: string | null;
  l2Activated?: boolean;
  etcTime?: string | null;
  customerPortal?: {
    trackingToken: string;
    shareablePath: string;
    customerToken?: string;
    customerShareablePath?: string;
    clientToken?: string;
    clientShareablePath?: string;
    rampToken?: string;
    rampShareablePath?: string;
    customerLinkActive?: boolean;
    clientLinkActive?: boolean;
    rampLinkActive?: boolean;
    customerWhatsApp: string;
    customerEmail: string;
    clientName?: string;
    clientWhatsApp?: string;
    clientEmail?: string;
    rampContactName?: string;
    rampWhatsApp?: string;
    autoAlertsEnabled: boolean;
  };
  riskRadar?: {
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
  };
  portSlotPrediction?: {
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
  };
}

export interface MappedVehicle {
  id: string;
  plateNumber: string;
  make: string;
  model: string;
  type?: string | null;
  vehicleUsage?: string | null;
  status: string;
  fuelLevelPct?: number | null;
  currentMileage?: number | null;
  nextServiceKm?: number | null;
  lat?: number | null;
  lng?: number | null;
  hasLiveGps?: boolean;
  isDriverLoggedIn?: boolean;
  gpsStatus?: 'MOVING' | 'IDLE' | 'SWITCHED_OFF' | string;
  updatedAt?: string | null;
  assignedTripsCount?: number;
  assignedDriverId?: string | null;
  assignedDriverName?: string | null;
}

export interface MappedDriver {
  id: string;
  fullName: string;
  phone: string | null;
  status: string;
  complianceOk: boolean;
  completedTripsToday?: number;
  assignedVehicleId?: string | null;
}

export interface DrayageTrailer {
  id: string;
  plateNumber: string;
  trailerType: string;
  masterStatus: string;
  operationalStatus: string;
  capacityTons?: number;
  currentLocation?: string | null;
  linkedContainerNumber?: string | null;
}

export interface DrayageTerminal {
  id: string;
  name: string;
  code: string;
  portName: string;
  emirate: string;
  lat?: number;
  lng?: number;
  tripAmountAed?: number;
  driverAllowanceAed?: number;
}

export interface DrayageWarehouse {
  id: string;
  name: string;
  code: string | null;
  zone: string;
  address: string;
  lat?: number;
  lng?: number;
  tripAmountAed?: number;
  driverAllowanceAed?: number;
}

export interface DemurrageRisk {
  level: 'CRITICAL' | 'MODERATE' | 'NORMAL' | 'EXPIRED';
  hoursRemaining: number;
  badgeText: string;
  colorClass: string;
  iconText: string;
  penaltyEstimateAed: number;
}

export interface BogieComboRecommendation {
  id: string;
  job1: DrayageJob;
  job2: DrayageJob;
  commonTerminal: string;
  zone1: string;
  zone2: string;
  sameZone: boolean;
  windowDiffHours: number;
  dropSequence: string[];
  combinedRevenueAed: number;
  combinedAllowanceAed: number;
  fuelSavingPct: number;
  hasUrgentDemurrage: boolean;
  tasSlot: string;
  score: number;
  box1WeightKg: number;
  box2WeightKg: number;
  totalPayloadKg: number;
  isWeightCompliant: boolean;
  weightLimitKg: number;
  weightUtilizationPct: number;
  chassisRequirement: string;
}

export interface StreetTurnRecommendation {
  id: string;
  l2Job: DrayageJob;
  exportJob: DrayageJob;
  inboundJob: DrayageJob;
  outboundJob: DrayageJob;
  matchMode: 'INLAND_STREET_TURN' | 'PORT_TERMINAL_RELOAD' | 'DAISY_CHAIN_3LEG' | 'MULTI_LEG_CHAIN';
  leg3Job?: DrayageJob | null;
  /** Legs 4..N after leg 3 (alternating L1 import / L2 empty return), shown as tentative. */
  extraLegs?: DrayageJob[];
  leg3Risk?: DemurrageRisk;
  leg3Zone?: string | null;
  leg3HasBackhaul?: boolean;
  holdLeg3Recommended?: boolean;
  sourcePhase: 'L1_RAMP' | 'L2_EMPTY';
  containerGrade: string;
  shippingLine: string;
  carrierPrefix: string;
  containerNumber: string;
  containerSize: string;
  containerType: string;
  originWarehouse: string;
  destWarehouse: string;
  zone: string;
  destZone?: string;
  interWarehouseDistanceKm: number;
  terminalName: string;
  tasSlot: string;
  combinedRevenueAed: number;
  combinedAllowanceAed: number;
  deadheadKmSaved: number;
  co2SavedKg: number;
  fuelSavingsAed: number;
  turnaroundHoursSaved: number;
  hasUrgentDemurrage: boolean;
  score: number;
}

export interface SmartBackhaulHoldItem {
  job: DrayageJob;
  risk: DemurrageRisk;
  zone: string;
  terminalName: string;
  outboundL1AtTerminal: number;
  estimatedDeadheadKmAvoided: number;
  fuelRiskAvoidedAed: number;
  isCurrentlyHeld: boolean;
  linkedDaisyChainPairId?: string;
  recommendationText: string;
}

export interface AutoPilotDispatchItem {
  id: string;
  type: 'BOGIE' | 'STREET_TURN' | 'PORT_RELOAD' | 'DAISY_CHAIN' | 'SINGLE';
  jobIds: string[];
  jobCodes: string[];
  containers: string[];
  customerNames: string[];
  heldLeg3JobId?: string;
  heldLeg3JobCode?: string;
  routeDescription: string;
  terminalName: string;
  tokenNumber: string;
  selectedVehicleId: string;
  selectedVehiclePlate: string;
  selectedDriverId: string;
  selectedDriverName: string;
  selectedTrailerId: string;
  selectedTrailerPlate: string;
  revenueAed: number;
  allowanceAed: number;
  demurrageRescue: boolean;
  tasSlot: string;
  matchScorePct?: number;
  proximityKm?: number;
}

export interface Vehicle4FactorScore {
  vehicle: MappedVehicle;
  driver?: MappedDriver;
  proximityScore: number;    // 60%
  idlenessScore: number;     // 25%
  workloadScore: number;     // 10%
  availabilityScore: number; // 5%
  totalScore: number;        // 100%
  distanceKm: number;
  hasLiveGps: boolean;
  idleHours: number;
  tripsToday: number;
  fuelPct: number;
  maintenanceBufferKm: number;
  rankBadge: string;
}
