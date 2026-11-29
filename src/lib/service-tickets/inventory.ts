/**
 * Browser-safe domain logic, validation, replenishment alerts, AMC/Warranty
 * parts pricing calculator, and RMA lifecycle rules for Field Service Management
 * Inventory & Technician Van Spare Parts (Phase 2A — PR 7).
 */

import { normalizeCode } from './workforce';

export const WAREHOUSE_TYPES = ['CENTRAL', 'REGIONAL', 'VAN'] as const;
export type WarehouseType = (typeof WAREHOUSE_TYPES)[number];

export const PART_CATEGORIES = ['SPARE_PART', 'CONSUMABLE', 'TOOL', 'ASSEMBLY', 'SAFETY'] as const;
export type PartCategory = (typeof PART_CATEGORIES)[number];

export const PART_UOMS = ['EA', 'M', 'KG', 'L', 'BOX', 'SET', 'ROLL'] as const;
export type PartUom = (typeof PART_UOMS)[number];

export const WORK_ORDER_PART_STATUSES = ['RESERVED', 'CONSUMED', 'RETURNED', 'CANCELLED'] as const;
export type WorkOrderPartStatus = (typeof WORK_ORDER_PART_STATUSES)[number];

export const STOCK_MOVEMENT_TYPES = [
  'RECEIPT',
  'ISSUE_TO_WO',
  'VAN_TRANSFER',
  'RETURN_TO_STOCK',
  'ADJUSTMENT',
  'RMA_OUT',
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const RMA_STATUSES = [
  'PENDING',
  'APPROVED',
  'SHIPPED',
  'CREDITED',
  'REPLACED',
  'REJECTED',
] as const;
export type RmaStatus = (typeof RMA_STATUSES)[number];

export interface FsmWarehouse {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  warehouseType: WarehouseType;
  technicianId: string | null;
  technicianName: string | null;
  technicianCode: string | null;
  vehicleId: string | null;
  territoryId: string | null;
  territoryName: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  isActive: boolean;
  skuCount: number;
  totalUnits: number;
  totalValueCost: number;
  lowStockCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FsmPart {
  id: string;
  tenantId: string;
  sku: string;
  name: string;
  description: string | null;
  category: PartCategory;
  uom: PartUom;
  isSerialized: boolean;
  unitCost: number;
  unitSellPrice: number;
  currency: string;
  defaultSupplierName: string | null;
  manufacturer: string | null;
  manufacturerPartNo: string | null;
  warrantyMonths: number | null;
  isActive: boolean;
  totalOnHand: number;
  totalReserved: number;
  totalAvailable: number;
  createdAt: string;
  updatedAt: string;
}

export type ReplenishmentSeverity = 'OUT_OF_STOCK' | 'CRITICAL' | 'LOW' | 'OK';

export interface FsmStockBalance {
  id: string;
  tenantId: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseType: WarehouseType;
  technicianId: string | null;
  technicianName: string | null;
  partId: string;
  partSku: string;
  partName: string;
  partCategory: PartCategory;
  partUom: PartUom;
  isSerialized: boolean;
  unitCost: number;
  unitSellPrice: number;
  currency: string;
  qtyOnHand: number;
  qtyReserved: number;
  qtyAvailable: number;
  minParLevel: number;
  maxParLevel: number;
  binLocation: string | null;
  lastCountedAt: string | null;
  updatedAt: string;
  alertSeverity: ReplenishmentSeverity;
  suggestedRestockQty: number;
}

export interface FsmWorkOrderPart {
  id: string;
  tenantId: string;
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string | null;
  visitId: string | null;
  partId: string;
  partSku: string;
  partName: string;
  partCategory: PartCategory;
  partUom: PartUom;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseType: WarehouseType;
  status: WorkOrderPartStatus;
  serialNumber: string | null;
  qtyReserved: number;
  qtyConsumed: number;
  qtyReturned: number;
  unitCost: number;
  unitPrice: number;
  discountPct: number;
  billableAmount: number;
  currency: string;
  coveredByContract: boolean;
  contractId: string | null;
  contractNumber: string | null;
  costLedgerLineId: string | null;
  consumedByTechId: string | null;
  consumedByTechName: string | null;
  notes: string | null;
  consumedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FsmStockMovement {
  id: string;
  tenantId: string;
  movementType: StockMovementType;
  partId: string;
  partSku: string;
  partName: string;
  partUom: PartUom;
  fromWarehouseId: string | null;
  fromWarehouseName: string | null;
  toWarehouseId: string | null;
  toWarehouseName: string | null;
  ticketId: string | null;
  ticketReadableId: string | null;
  visitId: string | null;
  workOrderPartId: string | null;
  rmaId: string | null;
  qty: number;
  unitCost: number;
  serialNumber: string | null;
  referenceNo: string | null;
  notes: string | null;
  performedBy: string | null;
  createdAt: string;
}

export interface FsmRmaReturn {
  id: string;
  tenantId: string;
  rmaNumber: string;
  ticketId: string | null;
  ticketReadableId: string | null;
  visitId: string | null;
  assetId: string | null;
  partId: string;
  partSku: string;
  partName: string;
  warehouseId: string | null;
  warehouseName: string | null;
  serialNumber: string | null;
  qty: number;
  defectReason: string;
  vendorName: string | null;
  vendorRmaNo: string | null;
  status: RmaStatus;
  creditAmount: number | null;
  currency: string;
  shippedAt: string | null;
  resolvedAt: string | null;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InventorySummary {
  totalWarehouses: number;
  centralCount: number;
  vanCount: number;
  activeSkus: number;
  totalOnHandUnits: number;
  totalReservedUnits: number;
  totalStockCostValue: number;
  totalStockRetailValue: number;
  lowStockAlerts: number;
  outOfStockAlerts: number;
  consumedLast30dUnits: number;
  consumedLast30dValue: number;
  openRmaCount: number;
  currency: string;
}

// ── Stock Availability & Par-Level Replenishment ─────────────────────────────

export function roundQty(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function roundMoney(v: number): number {
  return Math.round(v * 100) / 100;
}

export function computeAvailableQty(qtyOnHand: number, qtyReserved: number): number {
  return Math.max(0, roundQty(qtyOnHand - qtyReserved));
}

/**
 * Evaluates replenishment severity and suggested restock quantity against min/max par levels.
 * Only triggers alerts when `minParLevel > 0` (explicitly stocked SKU).
 */
export function evaluateReplenishmentAlert(input: {
  qtyOnHand: number;
  qtyReserved: number;
  minParLevel: number;
  maxParLevel: number;
}): {
  qtyAvailable: number;
  severity: ReplenishmentSeverity;
  deficit: number;
  suggestedRestockQty: number;
  belowPar: boolean;
} {
  const qtyAvailable = computeAvailableQty(input.qtyOnHand, input.qtyReserved);
  const minPar = Math.max(0, input.minParLevel);
  const maxPar = Math.max(minPar, input.maxParLevel);

  if (minPar <= 0) {
    return {
      qtyAvailable,
      severity: 'OK',
      deficit: 0,
      suggestedRestockQty: 0,
      belowPar: false,
    };
  }

  if (qtyAvailable >= minPar) {
    return {
      qtyAvailable,
      severity: 'OK',
      deficit: 0,
      suggestedRestockQty: 0,
      belowPar: false,
    };
  }

  const deficit = roundQty(minPar - qtyAvailable);
  const target = maxPar > minPar ? maxPar : minPar;
  const suggestedRestockQty = Math.max(deficit, roundQty(target - qtyAvailable));

  let severity: ReplenishmentSeverity;
  if (qtyAvailable <= 0) {
    severity = 'OUT_OF_STOCK';
  } else if (qtyAvailable <= minPar * 0.5) {
    severity = 'CRITICAL';
  } else {
    severity = 'LOW';
  }

  return {
    qtyAvailable,
    severity,
    deficit,
    suggestedRestockQty,
    belowPar: true,
  };
}

// ── AMC & Warranty Parts Pricing Engine ──────────────────────────────────────

export interface ContractPartsCoverageInput {
  contractId: string;
  contractType: string;
  status: string;
  partsCovered: boolean;
  consumablesCovered: boolean;
  partsDiscountPct: number;
}

export interface WorkOrderPartPricingResult {
  unitCost: number;
  unitPrice: number;
  grossAmount: number;
  discountPct: number;
  billableAmount: number;
  coveredByContract: boolean;
  payerType: 'TENANT' | 'CUSTOMER' | 'WARRANTY';
  customerRechargeStatus: 'PENDING' | 'NOT_APPLICABLE';
}

/**
 * Calculates customer billability, AMC/Warranty coverage, and `service_case_costs`
 * payer routing for a part consumed on a work order.
 */
export function computeWorkOrderPartPricing(input: {
  partCategory: PartCategory;
  unitCost: number;
  unitSellPrice: number;
  qty: number;
  overrideUnitPrice?: number | null;
  contract?: ContractPartsCoverageInput | null;
}): WorkOrderPartPricingResult {
  const qty = Math.max(0, input.qty);
  const unitCost = Math.max(0, roundMoney(input.unitCost));
  const unitPrice =
    input.overrideUnitPrice !== undefined && input.overrideUnitPrice !== null && Number.isFinite(input.overrideUnitPrice)
      ? Math.max(0, roundMoney(input.overrideUnitPrice))
      : Math.max(0, roundMoney(input.unitSellPrice));
  const grossAmount = roundMoney(unitPrice * qty);

  const contract = input.contract && input.contract.status === 'ACTIVE' ? input.contract : null;
  const isConsumable = input.partCategory === 'CONSUMABLE';
  const isWarrantyContract =
    contract?.contractType === 'OEM_WARRANTY' || contract?.contractType === 'EXTENDED_WARRANTY';

  if (contract) {
    const covered = isConsumable ? contract.consumablesCovered : contract.partsCovered;
    if (covered) {
      return {
        unitCost,
        unitPrice,
        grossAmount,
        discountPct: 100,
        billableAmount: 0,
        coveredByContract: true,
        payerType: isWarrantyContract ? 'WARRANTY' : 'TENANT',
        customerRechargeStatus: 'NOT_APPLICABLE',
      };
    }

    const discountPct = Math.max(0, Math.min(100, roundMoney(contract.partsDiscountPct || 0)));
    const billableAmount = roundMoney(grossAmount * (1 - discountPct / 100));
    return {
      unitCost,
      unitPrice,
      grossAmount,
      discountPct,
      billableAmount,
      coveredByContract: false,
      payerType: 'CUSTOMER',
      customerRechargeStatus: billableAmount > 0 ? 'PENDING' : 'NOT_APPLICABLE',
    };
  }

  return {
    unitCost,
    unitPrice,
    grossAmount,
    discountPct: 0,
    billableAmount: grossAmount,
    coveredByContract: false,
    payerType: 'CUSTOMER',
    customerRechargeStatus: grossAmount > 0 ? 'PENDING' : 'NOT_APPLICABLE',
  };
}

// ── RMA State Machine ────────────────────────────────────────────────────────

const RMA_ALLOWED_TRANSITIONS: Record<RmaStatus, readonly RmaStatus[]> = {
  PENDING: ['APPROVED', 'SHIPPED', 'REJECTED'],
  APPROVED: ['SHIPPED', 'CREDITED', 'REPLACED', 'REJECTED'],
  SHIPPED: ['CREDITED', 'REPLACED', 'REJECTED'],
  CREDITED: [],
  REPLACED: [],
  REJECTED: [],
};

export function canTransitionRmaStatus(from: RmaStatus, to: RmaStatus): boolean {
  if (from === to) return true;
  return RMA_ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

// ── Validators ───────────────────────────────────────────────────────────────

export function validateWarehouseInput(input: {
  name?: unknown;
  code?: unknown;
  warehouseType?: unknown;
  technicianId?: unknown;
}): string | null {
  const name = String(input.name ?? '').trim();
  if (!name) return 'Warehouse or van name is required.';
  if (name.length > 120) return 'Warehouse name must be 120 characters or fewer.';

  const codeRaw = String(input.code ?? '').trim();
  if (codeRaw && !normalizeCode(codeRaw)) {
    return 'Warehouse code must contain letters or digits.';
  }

  const whType = String(input.warehouseType ?? 'CENTRAL').toUpperCase();
  if (!(WAREHOUSE_TYPES as readonly string[]).includes(whType)) {
    return `Warehouse type must be one of: ${WAREHOUSE_TYPES.join(', ')}.`;
  }
  return null;
}

export function validatePartInput(input: {
  sku?: unknown;
  name?: unknown;
  category?: unknown;
  uom?: unknown;
  unitCost?: unknown;
  unitSellPrice?: unknown;
}): string | null {
  const name = String(input.name ?? '').trim();
  if (!name) return 'Part name is required.';
  if (name.length > 160) return 'Part name must be 160 characters or fewer.';

  const sku = normalizeCode(String(input.sku ?? ''), 60);
  if (!sku) return 'A valid alphanumeric SKU is required.';

  const cat = String(input.category ?? 'SPARE_PART').toUpperCase();
  if (!(PART_CATEGORIES as readonly string[]).includes(cat)) {
    return `Category must be one of: ${PART_CATEGORIES.join(', ')}.`;
  }

  const uom = String(input.uom ?? 'EA').toUpperCase();
  if (!(PART_UOMS as readonly string[]).includes(uom)) {
    return `Unit of measure must be one of: ${PART_UOMS.join(', ')}.`;
  }

  const cost = Number(input.unitCost ?? 0);
  const price = Number(input.unitSellPrice ?? 0);
  if (!Number.isFinite(cost) || cost < 0) return 'Unit cost must be zero or greater.';
  if (!Number.isFinite(price) || price < 0) return 'Unit sell price must be zero or greater.';

  return null;
}

export function validateTransferInput(input: {
  fromWarehouseId?: unknown;
  toWarehouseId?: unknown;
  partId?: unknown;
  qty?: unknown;
}): string | null {
  const fromId = String(input.fromWarehouseId ?? '').trim();
  const toId = String(input.toWarehouseId ?? '').trim();
  const partId = String(input.partId ?? '').trim();
  const qty = Number(input.qty ?? 0);

  if (!fromId || !toId) return 'Both source and destination warehouses are required.';
  if (fromId === toId) return 'Source and destination warehouses must be different.';
  if (!partId) return 'Part selection is required.';
  if (!Number.isFinite(qty) || qty <= 0) return 'Transfer quantity must be greater than zero.';
  return null;
}

// ── Starter Parts Catalog (1-click onboarding) ───────────────────────────────

export interface StarterPartDef {
  sku: string;
  name: string;
  description: string;
  category: PartCategory;
  uom: PartUom;
  isSerialized: boolean;
  unitCost: number;
  unitSellPrice: number;
  defaultSupplierName: string;
  warrantyMonths: number | null;
}

export const STARTER_PARTS_CATALOG: readonly StarterPartDef[] = [
  {
    sku: 'HVAC-CAP-45UF',
    name: 'Dual Run Capacitor 45/5 µF 440V',
    description: 'Heavy-duty HVAC condenser compressor & fan motor dual run capacitor.',
    category: 'SPARE_PART',
    uom: 'EA',
    isSerialized: false,
    unitCost: 32,
    unitSellPrice: 85,
    defaultSupplierName: 'Emirates HVAC Supply LLC',
    warrantyMonths: 12,
  },
  {
    sku: 'HVAC-CONT-40A',
    name: '2-Pole 40A Contactor Relay (24V Coil)',
    description: 'Sealed electromagnetic contactor for commercial chiller & split AC units.',
    category: 'SPARE_PART',
    uom: 'EA',
    isSerialized: false,
    unitCost: 48,
    unitSellPrice: 120,
    defaultSupplierName: 'Emirates HVAC Supply LLC',
    warrantyMonths: 12,
  },
  {
    sku: 'HVAC-GAS-R410A',
    name: 'R-410A Refrigerant Gas (1 kg charge)',
    description: 'High-purity R-410A refrigerant billed per kilogram topped up.',
    category: 'CONSUMABLE',
    uom: 'KG',
    isSerialized: false,
    unitCost: 45,
    unitSellPrice: 110,
    defaultSupplierName: 'Gulf Cooling Gases FZCO',
    warrantyMonths: null,
  },
  {
    sku: 'TEL-ONT-GPON4',
    name: 'GPON Optical Network Terminal (4-Port Wi-Fi 6)',
    description: 'Serialized customer-premise fiber ONT unit with dual-band AX3000.',
    category: 'ASSEMBLY',
    uom: 'EA',
    isSerialized: true,
    unitCost: 210,
    unitSellPrice: 390,
    defaultSupplierName: 'MENA Fiber Systems',
    warrantyMonths: 24,
  },
  {
    sku: 'TEL-PATCH-SC3M',
    name: 'Single-Mode Fiber Patch Cord SC/APC 3m',
    description: 'Low-loss OS2 simplex fiber optic patch cable for CPE termination.',
    category: 'CONSUMABLE',
    uom: 'EA',
    isSerialized: false,
    unitCost: 11,
    unitSellPrice: 30,
    defaultSupplierName: 'MENA Fiber Systems',
    warrantyMonths: null,
  },
  {
    sku: 'ELEC-RCBO-32A',
    name: '32A 30mA RCBO Circuit Breaker',
    description: 'DIN-rail residual current circuit breaker with overload protection.',
    category: 'SPARE_PART',
    uom: 'EA',
    isSerialized: false,
    unitCost: 75,
    unitSellPrice: 165,
    defaultSupplierName: 'Al Noor Electrical Distribution',
    warrantyMonths: 24,
  },
  {
    sku: 'GEN-FILT-OIL01',
    name: 'Spin-On Diesel Generator Oil Filter',
    description: 'OEM-grade oil filter for standby 50–250 kVA diesel generators.',
    category: 'CONSUMABLE',
    uom: 'EA',
    isSerialized: false,
    unitCost: 55,
    unitSellPrice: 125,
    defaultSupplierName: 'Gulf Power Systems',
    warrantyMonths: 6,
  },
  {
    sku: 'FLT-BATT-12V95',
    name: '12V 95Ah AGM Fleet Starter Battery',
    description: 'Serialized heavy-duty AGM automotive battery for roadside recovery.',
    category: 'ASSEMBLY',
    uom: 'EA',
    isSerialized: true,
    unitCost: 340,
    unitSellPrice: 580,
    defaultSupplierName: 'Arabian Battery & Auto Parts',
    warrantyMonths: 18,
  },
];
