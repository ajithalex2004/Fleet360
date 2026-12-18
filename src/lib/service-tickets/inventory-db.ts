/**
 * Server-side PostgreSQL repository for Field Service Management Inventory,
 * Central Warehouses, Technician Van Stock, Work Order Parts Consumption,
 * Automatic Cost-Ledger Posting, and Defective Part RMA Returns (Phase 2A — PR 7).
 *
 * Every function runs inside `withTenantRls(prisma, tenantId, ...)` and explicitly
 * scopes queries by `tenant_id` for defense-in-depth.
 */

import type { TxClient } from '@/lib/rls';
import { addCaseCost } from './cost-ledger';
import { normalizeCode } from './workforce';
import { WorkforceError } from './workforce-db';
import {
  PART_CATEGORIES,
  PART_UOMS,
  RMA_STATUSES,
  STARTER_PARTS_CATALOG,
  WAREHOUSE_TYPES,
  canTransitionRmaStatus,
  computeAvailableQty,
  computeWorkOrderPartPricing,
  evaluateReplenishmentAlert,
  roundMoney,
  roundQty,
  validatePartInput,
  validateTransferInput,
  validateWarehouseInput,
  type ContractPartsCoverageInput,
  type FsmPart,
  type FsmRmaReturn,
  type FsmStockBalance,
  type FsmStockMovement,
  type FsmWarehouse,
  type FsmWorkOrderPart,
  type InventorySummary,
  type PartCategory,
  type PartUom,
  type RmaStatus,
  type StockMovementType,
  type WarehouseType,
  type WorkOrderPartStatus,
} from './inventory';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function optText(v: unknown, max = 500): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

function toNum(v: string | number | null | undefined, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function optCoord(v: unknown, limit: number): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > limit) {
    throw new WorkforceError('Coordinate is out of range.', 400);
  }
  return n;
}

function assertPositiveQty(v: unknown, label = 'Quantity'): number {
  const n = roundQty(Number(v));
  if (!Number.isFinite(n) || n <= 0) {
    throw new WorkforceError(`${label} must be greater than zero.`, 400);
  }
  return n;
}

function assertNonNegativeNum(v: unknown, label: string): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0) {
    throw new WorkforceError(`${label} must be zero or greater.`, 400);
  }
  return n;
}

// ── Pending Webhook Descriptor (dispatched post-commit by API routes) ────────

export interface PendingInventoryWebhook {
  eventType: 'fsm.parts.consumed' | 'fsm.inventory.low_stock';
  ticketId?: string | null;
  data: Record<string, unknown>;
}

// ── Warehouses & Technician Vans ─────────────────────────────────────────────

interface WarehouseRow {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  warehouse_type: string;
  technician_id: string | null;
  technician_name: string | null;
  technician_code: string | null;
  vehicle_id: string | null;
  territory_id: string | null;
  territory_name: string | null;
  address: string | null;
  latitude: string | number | null;
  longitude: string | number | null;
  is_active: boolean;
  sku_count: string | number;
  total_units: string | number;
  total_value_cost: string | number;
  low_stock_count: string | number;
  created_at: string;
  updated_at: string;
}

function mapWarehouse(r: WarehouseRow): FsmWarehouse {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    code: r.code,
    name: r.name,
    warehouseType: (r.warehouse_type as WarehouseType) || 'CENTRAL',
    technicianId: r.technician_id,
    technicianName: r.technician_name,
    technicianCode: r.technician_code,
    vehicleId: r.vehicle_id,
    territoryId: r.territory_id,
    territoryName: r.territory_name,
    address: r.address,
    latitude: r.latitude !== null ? Number(r.latitude) : null,
    longitude: r.longitude !== null ? Number(r.longitude) : null,
    isActive: r.is_active,
    skuCount: Number(r.sku_count ?? 0),
    totalUnits: roundQty(Number(r.total_units ?? 0)),
    totalValueCost: roundMoney(Number(r.total_value_cost ?? 0)),
    lowStockCount: Number(r.low_stock_count ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listWarehouses(
  tx: TxClient,
  tenantId: string,
  filters?: { warehouseType?: string; technicianId?: string },
): Promise<FsmWarehouse[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.warehouseType && (WAREHOUSE_TYPES as readonly string[]).includes(filters.warehouseType.toUpperCase())) {
    params.push(filters.warehouseType.toUpperCase());
    extra += ` AND w.warehouse_type = $${params.length}`;
  }
  if (filters?.technicianId && UUID_RE.test(filters.technicianId)) {
    params.push(filters.technicianId);
    extra += ` AND w.technician_id = $${params.length}::uuid`;
  }

  const rows = await tx.$queryRawUnsafe<WarehouseRow[]>(
    `SELECT w.id::text, w.tenant_id, w.code, w.name, w.warehouse_type,
            w.technician_id::text, tech.full_name AS technician_name, tech.employee_code AS technician_code,
            w.vehicle_id, w.territory_id::text, terr.name AS territory_name,
            w.address, w.latitude, w.longitude, w.is_active,
            w.created_at::text, w.updated_at::text,
            COALESCE(agg.sku_count, 0) AS sku_count,
            COALESCE(agg.total_units, 0) AS total_units,
            COALESCE(agg.total_value_cost, 0) AS total_value_cost,
            COALESCE(agg.low_stock_count, 0) AS low_stock_count
       FROM fsm_warehouses w
       LEFT JOIN fsm_technicians tech ON tech.id = w.technician_id AND tech.tenant_id = w.tenant_id
       LEFT JOIN fsm_territories terr ON terr.id = w.territory_id AND terr.tenant_id = w.tenant_id
       LEFT JOIN (
         SELECT sb.warehouse_id,
                COUNT(*) FILTER (WHERE sb.qty_on_hand > 0 OR sb.min_par_level > 0) AS sku_count,
                COALESCE(SUM(sb.qty_on_hand), 0) AS total_units,
                COALESCE(SUM(sb.qty_on_hand * p.unit_cost), 0) AS total_value_cost,
                COUNT(*) FILTER (WHERE sb.min_par_level > 0 AND (sb.qty_on_hand - sb.qty_reserved) < sb.min_par_level) AS low_stock_count
           FROM fsm_stock_balances sb
           JOIN fsm_part_catalog p ON p.id = sb.part_id AND p.tenant_id = sb.tenant_id AND p.deleted_at IS NULL
          WHERE sb.tenant_id = $1
          GROUP BY sb.warehouse_id
       ) agg ON agg.warehouse_id = w.id
      WHERE w.tenant_id = $1 AND w.deleted_at IS NULL${extra}
      ORDER BY CASE w.warehouse_type WHEN 'CENTRAL' THEN 0 WHEN 'REGIONAL' THEN 1 ELSE 2 END, w.name ASC`,
    ...params,
  );
  return rows.map(mapWarehouse);
}

export async function createWarehouse(
  tx: TxClient,
  tenantId: string,
  body: Record<string, unknown>,
): Promise<FsmWarehouse> {
  const err = validateWarehouseInput(body);
  if (err) throw new WorkforceError(err, 400);

  const name = String(body.name).trim().slice(0, 120);
  const warehouseType = String(body.warehouseType ?? 'CENTRAL').toUpperCase() as WarehouseType;
  const code =
    normalizeCode(String(body.code ?? ''), 40) ||
    normalizeCode(`${warehouseType === 'VAN' ? 'VAN' : 'WH'}_${name}`, 40) ||
    `WH_${Date.now().toString(36).toUpperCase()}`;
  const technicianId = optUuid(body.technicianId);
  const vehicleId = optText(body.vehicleId, 80);
  const territoryId = optUuid(body.territoryId);
  const address = optText(body.address, 300);
  const latitude = optCoord(body.latitude, 90);
  const longitude = optCoord(body.longitude, 180);
  const isActive = body.isActive !== false;

  if (technicianId) {
    const [tech] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id::text FROM fsm_technicians WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
      tenantId,
      technicianId,
    );
    if (!tech) throw new WorkforceError('Linked technician not found.', 404);
  }

  try {
    const [inserted] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fsm_warehouses (
         tenant_id, code, name, warehouse_type, technician_id, vehicle_id,
         territory_id, address, latitude, longitude, is_active
       ) VALUES ($1, $2, $3, $4, $5::uuid, $6, $7::uuid, $8, $9, $10, $11)
       RETURNING id::text`,
      tenantId,
      code,
      name,
      warehouseType,
      technicianId,
      vehicleId,
      territoryId,
      address,
      latitude,
      longitude,
      isActive,
    );
    const list = await listWarehouses(tx, tenantId);
    const created = list.find((w) => w.id === inserted.id);
    if (!created) throw new WorkforceError('Failed to hydrate created warehouse.', 500);
    return created;
  } catch (e: unknown) {
    const msg = String((e as { message?: string })?.message ?? '');
    if (msg.includes('uq_fsm_warehouses_tenant_code')) {
      throw new WorkforceError(`Warehouse code "${code}" already exists.`, 409);
    }
    if (msg.includes('uq_fsm_warehouses_tech_van')) {
      throw new WorkforceError('This technician already has a dedicated Van Stock location.', 409);
    }
    throw e;
  }
}

export async function updateWarehouse(
  tx: TxClient,
  tenantId: string,
  warehouseId: string,
  body: Record<string, unknown>,
): Promise<FsmWarehouse> {
  const id = assertUuid(warehouseId, 'warehouse');
  const existing = (await listWarehouses(tx, tenantId)).find((w) => w.id === id);
  if (!existing) throw new WorkforceError('Warehouse not found.', 404);

  const name = body.name !== undefined ? String(body.name).trim().slice(0, 120) : existing.name;
  if (!name) throw new WorkforceError('Warehouse name is required.', 400);
  const warehouseType =
    body.warehouseType !== undefined ? (String(body.warehouseType).toUpperCase() as WarehouseType) : existing.warehouseType;
  if (!(WAREHOUSE_TYPES as readonly string[]).includes(warehouseType)) {
    throw new WorkforceError('Invalid warehouse type.', 400);
  }
  const technicianId = body.technicianId !== undefined ? optUuid(body.technicianId) : existing.technicianId;
  const vehicleId = body.vehicleId !== undefined ? optText(body.vehicleId, 80) : existing.vehicleId;
  const territoryId = body.territoryId !== undefined ? optUuid(body.territoryId) : existing.territoryId;
  const address = body.address !== undefined ? optText(body.address, 300) : existing.address;
  const latitude = body.latitude !== undefined ? optCoord(body.latitude, 90) : existing.latitude;
  const longitude = body.longitude !== undefined ? optCoord(body.longitude, 180) : existing.longitude;
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive;

  try {
    await tx.$executeRawUnsafe(
      `UPDATE fsm_warehouses
          SET name = $3,
              warehouse_type = $4,
              technician_id = $5::uuid,
              vehicle_id = $6,
              territory_id = $7::uuid,
              address = $8,
              latitude = $9,
              longitude = $10,
              is_active = $11,
              updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
      tenantId,
      id,
      name,
      warehouseType,
      technicianId,
      vehicleId,
      territoryId,
      address,
      latitude,
      longitude,
      isActive,
    );
  } catch (e: unknown) {
    const msg = String((e as { message?: string })?.message ?? '');
    if (msg.includes('uq_fsm_warehouses_tech_van')) {
      throw new WorkforceError('This technician already has a dedicated Van Stock location.', 409);
    }
    throw e;
  }

  const updated = (await listWarehouses(tx, tenantId)).find((w) => w.id === id);
  if (!updated) throw new WorkforceError('Warehouse not found.', 404);
  return updated;
}

export async function softDeleteWarehouse(tx: TxClient, tenantId: string, warehouseId: string): Promise<void> {
  const id = assertUuid(warehouseId, 'warehouse');
  const [bal] = await tx.$queryRawUnsafe<Array<{ total: string | number }>>(
    `SELECT COALESCE(SUM(qty_on_hand), 0) AS total
       FROM fsm_stock_balances
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid`,
    tenantId,
    id,
  );
  if (Number(bal?.total ?? 0) > 0) {
    throw new WorkforceError(
      'Cannot delete a warehouse/van that still holds on-hand stock. Transfer or adjust stock to zero first.',
      409,
    );
  }
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_warehouses SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    id,
  );
  if (count === 0) throw new WorkforceError('Warehouse not found.', 404);
}

// ── Parts Catalog ────────────────────────────────────────────────────────────

interface PartRow {
  id: string;
  tenant_id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string;
  uom: string;
  is_serialized: boolean;
  unit_cost: string | number;
  unit_sell_price: string | number;
  currency: string;
  default_supplier_name: string | null;
  manufacturer: string | null;
  manufacturer_part_no: string | null;
  warranty_months: number | null;
  is_active: boolean;
  total_on_hand: string | number;
  total_reserved: string | number;
  created_at: string;
  updated_at: string;
}

function mapPart(r: PartRow): FsmPart {
  const totalOnHand = roundQty(Number(r.total_on_hand ?? 0));
  const totalReserved = roundQty(Number(r.total_reserved ?? 0));
  return {
    id: r.id,
    tenantId: r.tenant_id,
    sku: r.sku,
    name: r.name,
    description: r.description,
    category: (r.category as PartCategory) || 'SPARE_PART',
    uom: (r.uom as PartUom) || 'EA',
    isSerialized: r.is_serialized,
    unitCost: roundMoney(Number(r.unit_cost ?? 0)),
    unitSellPrice: roundMoney(Number(r.unit_sell_price ?? 0)),
    currency: r.currency || 'AED',
    defaultSupplierName: r.default_supplier_name,
    manufacturer: r.manufacturer,
    manufacturerPartNo: r.manufacturer_part_no,
    warrantyMonths: r.warranty_months,
    isActive: r.is_active,
    totalOnHand,
    totalReserved,
    totalAvailable: computeAvailableQty(totalOnHand, totalReserved),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listParts(
  tx: TxClient,
  tenantId: string,
  filters?: { search?: string; category?: string },
): Promise<FsmPart[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.category && (PART_CATEGORIES as readonly string[]).includes(filters.category.toUpperCase())) {
    params.push(filters.category.toUpperCase());
    extra += ` AND p.category = $${params.length}`;
  }
  if (filters?.search?.trim()) {
    params.push(`%${filters.search.trim()}%`);
    extra += ` AND (p.sku ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(p.manufacturer_part_no, '') ILIKE $${params.length})`;
  }

  const rows = await tx.$queryRawUnsafe<PartRow[]>(
    `SELECT p.id::text, p.tenant_id, p.sku, p.name, p.description, p.category, p.uom,
            p.is_serialized, p.unit_cost, p.unit_sell_price, p.currency,
            p.default_supplier_name, p.manufacturer, p.manufacturer_part_no,
            p.warranty_months, p.is_active, p.created_at::text, p.updated_at::text,
            COALESCE(agg.total_on_hand, 0) AS total_on_hand,
            COALESCE(agg.total_reserved, 0) AS total_reserved
       FROM fsm_part_catalog p
       LEFT JOIN (
         SELECT sb.part_id,
                COALESCE(SUM(sb.qty_on_hand), 0) AS total_on_hand,
                COALESCE(SUM(sb.qty_reserved), 0) AS total_reserved
           FROM fsm_stock_balances sb
           JOIN fsm_warehouses w ON w.id = sb.warehouse_id AND w.tenant_id = sb.tenant_id AND w.deleted_at IS NULL
          WHERE sb.tenant_id = $1
          GROUP BY sb.part_id
       ) agg ON agg.part_id = p.id
      WHERE p.tenant_id = $1 AND p.deleted_at IS NULL${extra}
      ORDER BY p.sku ASC`,
    ...params,
  );
  return rows.map(mapPart);
}

export async function createPart(
  tx: TxClient,
  tenantId: string,
  body: Record<string, unknown>,
): Promise<FsmPart> {
  const err = validatePartInput(body);
  if (err) throw new WorkforceError(err, 400);

  const sku = normalizeCode(String(body.sku), 60);
  const name = String(body.name).trim().slice(0, 160);
  const description = optText(body.description, 1000);
  const category = String(body.category ?? 'SPARE_PART').toUpperCase() as PartCategory;
  const uom = String(body.uom ?? 'EA').toUpperCase() as PartUom;
  const isSerialized = Boolean(body.isSerialized);
  const unitCost = roundMoney(assertNonNegativeNum(body.unitCost, 'Unit cost'));
  const unitSellPrice = roundMoney(assertNonNegativeNum(body.unitSellPrice, 'Unit sell price'));
  const currency = optText(body.currency, 8)?.toUpperCase() || 'AED';
  const defaultSupplierName = optText(body.defaultSupplierName, 160);
  const manufacturer = optText(body.manufacturer, 120);
  const manufacturerPartNo = optText(body.manufacturerPartNo, 120);
  const warrantyMonths =
    body.warrantyMonths !== undefined && body.warrantyMonths !== null && body.warrantyMonths !== ''
      ? Math.max(0, Math.floor(Number(body.warrantyMonths)))
      : null;

  try {
    const [inserted] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fsm_part_catalog (
         tenant_id, sku, name, description, category, uom, is_serialized,
         unit_cost, unit_sell_price, currency, default_supplier_name,
         manufacturer, manufacturer_part_no, warranty_months
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id::text`,
      tenantId,
      sku,
      name,
      description,
      category,
      uom,
      isSerialized,
      unitCost,
      unitSellPrice,
      currency,
      defaultSupplierName,
      manufacturer,
      manufacturerPartNo,
      warrantyMonths,
    );
    const created = (await listParts(tx, tenantId)).find((p) => p.id === inserted.id);
    if (!created) throw new WorkforceError('Failed to load created part.', 500);
    return created;
  } catch (e: unknown) {
    const msg = String((e as { message?: string })?.message ?? '');
    if (msg.includes('uq_fsm_part_catalog_tenant_sku')) {
      throw new WorkforceError(`Part SKU "${sku}" already exists.`, 409);
    }
    throw e;
  }
}

export async function updatePart(
  tx: TxClient,
  tenantId: string,
  partId: string,
  body: Record<string, unknown>,
): Promise<FsmPart> {
  const id = assertUuid(partId, 'part');
  const existing = (await listParts(tx, tenantId)).find((p) => p.id === id);
  if (!existing) throw new WorkforceError('Part not found.', 404);

  const name = body.name !== undefined ? String(body.name).trim().slice(0, 160) : existing.name;
  if (!name) throw new WorkforceError('Part name is required.', 400);
  const description = body.description !== undefined ? optText(body.description, 1000) : existing.description;
  const category =
    body.category !== undefined ? (String(body.category).toUpperCase() as PartCategory) : existing.category;
  if (!(PART_CATEGORIES as readonly string[]).includes(category)) {
    throw new WorkforceError('Invalid part category.', 400);
  }
  const uom = body.uom !== undefined ? (String(body.uom).toUpperCase() as PartUom) : existing.uom;
  if (!(PART_UOMS as readonly string[]).includes(uom)) {
    throw new WorkforceError('Invalid unit of measure.', 400);
  }
  const isSerialized = body.isSerialized !== undefined ? Boolean(body.isSerialized) : existing.isSerialized;
  const unitCost =
    body.unitCost !== undefined ? roundMoney(assertNonNegativeNum(body.unitCost, 'Unit cost')) : existing.unitCost;
  const unitSellPrice =
    body.unitSellPrice !== undefined
      ? roundMoney(assertNonNegativeNum(body.unitSellPrice, 'Unit sell price'))
      : existing.unitSellPrice;
  const currency = body.currency !== undefined ? optText(body.currency, 8)?.toUpperCase() || 'AED' : existing.currency;
  const defaultSupplierName =
    body.defaultSupplierName !== undefined ? optText(body.defaultSupplierName, 160) : existing.defaultSupplierName;
  const manufacturer = body.manufacturer !== undefined ? optText(body.manufacturer, 120) : existing.manufacturer;
  const manufacturerPartNo =
    body.manufacturerPartNo !== undefined ? optText(body.manufacturerPartNo, 120) : existing.manufacturerPartNo;
  const warrantyMonths =
    body.warrantyMonths !== undefined
      ? body.warrantyMonths === null || body.warrantyMonths === ''
        ? null
        : Math.max(0, Math.floor(Number(body.warrantyMonths)))
      : existing.warrantyMonths;
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive;

  await tx.$executeRawUnsafe(
    `UPDATE fsm_part_catalog
        SET name = $3, description = $4, category = $5, uom = $6,
            is_serialized = $7, unit_cost = $8, unit_sell_price = $9,
            currency = $10, default_supplier_name = $11, manufacturer = $12,
            manufacturer_part_no = $13, warranty_months = $14, is_active = $15,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    id,
    name,
    description,
    category,
    uom,
    isSerialized,
    unitCost,
    unitSellPrice,
    currency,
    defaultSupplierName,
    manufacturer,
    manufacturerPartNo,
    warrantyMonths,
    isActive,
  );

  const updated = (await listParts(tx, tenantId)).find((p) => p.id === id);
  if (!updated) throw new WorkforceError('Part not found.', 404);
  return updated;
}

export async function softDeletePart(tx: TxClient, tenantId: string, partId: string): Promise<void> {
  const id = assertUuid(partId, 'part');
  const [bal] = await tx.$queryRawUnsafe<Array<{ total: string | number }>>(
    `SELECT COALESCE(SUM(qty_on_hand), 0) AS total
       FROM fsm_stock_balances
      WHERE tenant_id = $1 AND part_id = $2::uuid`,
    tenantId,
    id,
  );
  if (Number(bal?.total ?? 0) > 0) {
    throw new WorkforceError('Cannot delete a part SKU that still has stock on hand across warehouses.', 409);
  }
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_part_catalog SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    id,
  );
  if (count === 0) throw new WorkforceError('Part not found.', 404);
}

export async function seedStarterInventory(
  tx: TxClient,
  tenantId: string,
  performedBy: string,
): Promise<{ warehousesCreated: number; partsCreated: number; stockedLines: number }> {
  let warehousesCreated = 0;
  let partsCreated = 0;
  let stockedLines = 0;

  let warehouses = await listWarehouses(tx, tenantId);
  let central = warehouses.find((w) => w.warehouseType === 'CENTRAL');
  if (!central) {
    central = await createWarehouse(tx, tenantId, {
      code: 'WH_CENTRAL_MAIN',
      name: 'Central Parts Depot',
      warehouseType: 'CENTRAL',
      address: 'Main Operations Hub',
    });
    warehousesCreated++;
    warehouses = [central, ...warehouses];
  }

  const existingParts = await listParts(tx, tenantId);
  const existingSkus = new Set(existingParts.map((p) => p.sku.toUpperCase()));

  for (const tpl of STARTER_PARTS_CATALOG) {
    if (existingSkus.has(tpl.sku.toUpperCase())) continue;
    const part = await createPart(tx, tenantId, { ...tpl, currency: 'AED' });
    partsCreated++;
    const initialQty = tpl.isSerialized ? 6 : 25;
    const minPar = tpl.isSerialized ? 3 : 8;
    const maxPar = tpl.isSerialized ? 10 : 40;
    await receiveStock(tx, tenantId, performedBy, {
      warehouseId: central.id,
      partId: part.id,
      qty: initialQty,
      minParLevel: minPar,
      maxParLevel: maxPar,
      referenceNo: 'INIT-SEED',
      notes: 'Starter catalog opening stock',
    });
    stockedLines++;
  }

  return { warehousesCreated, partsCreated, stockedLines };
}

// ── Stock Balances, Receipts, Adjustments & Atomic Van Transfers ─────────────

interface StockBalanceRow {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  warehouse_type: string;
  technician_id: string | null;
  technician_name: string | null;
  part_id: string;
  part_sku: string;
  part_name: string;
  part_category: string;
  part_uom: string;
  is_serialized: boolean;
  unit_cost: string | number;
  unit_sell_price: string | number;
  currency: string;
  qty_on_hand: string | number;
  qty_reserved: string | number;
  min_par_level: string | number;
  max_par_level: string | number;
  bin_location: string | null;
  last_counted_at: string | null;
  updated_at: string;
}

function mapStockBalance(r: StockBalanceRow): FsmStockBalance {
  const qtyOnHand = roundQty(Number(r.qty_on_hand ?? 0));
  const qtyReserved = roundQty(Number(r.qty_reserved ?? 0));
  const minParLevel = roundQty(Number(r.min_par_level ?? 0));
  const maxParLevel = roundQty(Number(r.max_par_level ?? 0));
  const alert = evaluateReplenishmentAlert({ qtyOnHand, qtyReserved, minParLevel, maxParLevel });

  return {
    id: r.id,
    tenantId: r.tenant_id,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    warehouseType: (r.warehouse_type as WarehouseType) || 'CENTRAL',
    technicianId: r.technician_id,
    technicianName: r.technician_name,
    partId: r.part_id,
    partSku: r.part_sku,
    partName: r.part_name,
    partCategory: (r.part_category as PartCategory) || 'SPARE_PART',
    partUom: (r.part_uom as PartUom) || 'EA',
    isSerialized: r.is_serialized,
    unitCost: roundMoney(Number(r.unit_cost ?? 0)),
    unitSellPrice: roundMoney(Number(r.unit_sell_price ?? 0)),
    currency: r.currency || 'AED',
    qtyOnHand,
    qtyReserved,
    qtyAvailable: alert.qtyAvailable,
    minParLevel,
    maxParLevel,
    binLocation: r.bin_location,
    lastCountedAt: r.last_counted_at,
    updatedAt: r.updated_at,
    alertSeverity: alert.severity,
    suggestedRestockQty: alert.suggestedRestockQty,
  };
}

export async function listStockBalances(
  tx: TxClient,
  tenantId: string,
  filters?: { warehouseId?: string; partId?: string; technicianId?: string; lowStockOnly?: boolean },
): Promise<FsmStockBalance[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.warehouseId && UUID_RE.test(filters.warehouseId)) {
    params.push(filters.warehouseId);
    extra += ` AND sb.warehouse_id = $${params.length}::uuid`;
  }
  if (filters?.partId && UUID_RE.test(filters.partId)) {
    params.push(filters.partId);
    extra += ` AND sb.part_id = $${params.length}::uuid`;
  }
  if (filters?.technicianId && UUID_RE.test(filters.technicianId)) {
    params.push(filters.technicianId);
    extra += ` AND w.technician_id = $${params.length}::uuid`;
  }
  if (filters?.lowStockOnly) {
    extra += ` AND sb.min_par_level > 0 AND (sb.qty_on_hand - sb.qty_reserved) < sb.min_par_level`;
  }

  const rows = await tx.$queryRawUnsafe<StockBalanceRow[]>(
    `SELECT sb.id::text, sb.tenant_id,
            sb.warehouse_id::text, w.code AS warehouse_code, w.name AS warehouse_name, w.warehouse_type,
            w.technician_id::text, tech.full_name AS technician_name,
            sb.part_id::text, p.sku AS part_sku, p.name AS part_name,
            p.category AS part_category, p.uom AS part_uom, p.is_serialized,
            p.unit_cost, p.unit_sell_price, p.currency,
            sb.qty_on_hand, sb.qty_reserved, sb.min_par_level, sb.max_par_level,
            sb.bin_location, sb.last_counted_at::text, sb.updated_at::text
       FROM fsm_stock_balances sb
       JOIN fsm_warehouses w ON w.id = sb.warehouse_id AND w.tenant_id = sb.tenant_id AND w.deleted_at IS NULL
       JOIN fsm_part_catalog p ON p.id = sb.part_id AND p.tenant_id = sb.tenant_id AND p.deleted_at IS NULL
       LEFT JOIN fsm_technicians tech ON tech.id = w.technician_id AND tech.tenant_id = w.tenant_id
      WHERE sb.tenant_id = $1${extra}
      ORDER BY CASE w.warehouse_type WHEN 'CENTRAL' THEN 0 WHEN 'REGIONAL' THEN 1 ELSE 2 END,
               w.name ASC, p.sku ASC`,
    ...params,
  );
  return rows.map(mapStockBalance);
}

async function ensureAndLockBalance(
  tx: TxClient,
  tenantId: string,
  warehouseId: string,
  partId: string,
): Promise<{ id: string; qtyOnHand: number; qtyReserved: number; minParLevel: number; maxParLevel: number }> {
  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_stock_balances (tenant_id, warehouse_id, part_id, qty_on_hand, qty_reserved)
     VALUES ($1, $2::uuid, $3::uuid, 0, 0)
     ON CONFLICT (tenant_id, warehouse_id, part_id) DO NOTHING`,
    tenantId,
    warehouseId,
    partId,
  );
  const [row] = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      qty_on_hand: string | number;
      qty_reserved: string | number;
      min_par_level: string | number;
      max_par_level: string | number;
    }>
  >(
    `SELECT id::text, qty_on_hand, qty_reserved, min_par_level, max_par_level
       FROM fsm_stock_balances
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid
      FOR UPDATE`,
    tenantId,
    warehouseId,
    partId,
  );
  if (!row) throw new WorkforceError('Failed to lock stock balance row.', 500);
  return {
    id: row.id,
    qtyOnHand: roundQty(Number(row.qty_on_hand ?? 0)),
    qtyReserved: roundQty(Number(row.qty_reserved ?? 0)),
    minParLevel: roundQty(Number(row.min_par_level ?? 0)),
    maxParLevel: roundQty(Number(row.max_par_level ?? 0)),
  };
}

async function assertWarehouseAndPartExist(
  tx: TxClient,
  tenantId: string,
  warehouseId: string,
  partId: string,
): Promise<{
  warehouseName: string;
  warehouseCode: string;
  partSku: string;
  partName: string;
  partCategory: PartCategory;
  isSerialized: boolean;
  unitCost: number;
  unitSellPrice: number;
  currency: string;
}> {
  const [wh] = await tx.$queryRawUnsafe<Array<{ id: string; code: string; name: string }>>(
    `SELECT id::text, code, name FROM fsm_warehouses WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    warehouseId,
  );
  if (!wh) throw new WorkforceError('Warehouse not found.', 404);

  const [part] = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      sku: string;
      name: string;
      category: string;
      is_serialized: boolean;
      unit_cost: string | number;
      unit_sell_price: string | number;
      currency: string;
    }>
  >(
    `SELECT id::text, sku, name, category, is_serialized, unit_cost, unit_sell_price, currency
       FROM fsm_part_catalog
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    partId,
  );
  if (!part) throw new WorkforceError('Part SKU not found.', 404);

  return {
    warehouseName: wh.name,
    warehouseCode: wh.code,
    partSku: part.sku,
    partName: part.name,
    partCategory: (part.category as PartCategory) || 'SPARE_PART',
    isSerialized: part.is_serialized,
    unitCost: roundMoney(Number(part.unit_cost ?? 0)),
    unitSellPrice: roundMoney(Number(part.unit_sell_price ?? 0)),
    currency: part.currency || 'AED',
  };
}

export async function receiveStock(
  tx: TxClient,
  tenantId: string,
  performedBy: string,
  body: Record<string, unknown>,
): Promise<FsmStockBalance> {
  const warehouseId = assertUuid(body.warehouseId, 'warehouse');
  const partId = assertUuid(body.partId, 'part');
  const qty = assertPositiveQty(body.qty, 'Receipt quantity');
  const meta = await assertWarehouseAndPartExist(tx, tenantId, warehouseId, partId);
  const unitCost =
    body.unitCost !== undefined && body.unitCost !== null && body.unitCost !== ''
      ? roundMoney(assertNonNegativeNum(body.unitCost, 'Unit cost'))
      : meta.unitCost;
  const minParLevel =
    body.minParLevel !== undefined && body.minParLevel !== null && body.minParLevel !== ''
      ? roundQty(assertNonNegativeNum(body.minParLevel, 'Min par level'))
      : null;
  const maxParLevel =
    body.maxParLevel !== undefined && body.maxParLevel !== null && body.maxParLevel !== ''
      ? roundQty(assertNonNegativeNum(body.maxParLevel, 'Max par level'))
      : null;
  const binLocation = body.binLocation !== undefined ? optText(body.binLocation, 80) : undefined;
  const referenceNo = optText(body.referenceNo, 120);
  const notes = optText(body.notes, 500);

  const locked = await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
  const nextOnHand = roundQty(locked.qtyOnHand + qty);

  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances
        SET qty_on_hand = $4,
            min_par_level = COALESCE($5, min_par_level),
            max_par_level = COALESCE($6, max_par_level),
            bin_location = CASE WHEN $7::boolean THEN $8 ELSE bin_location END,
            updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    warehouseId,
    partId,
    nextOnHand,
    minParLevel,
    maxParLevel,
    binLocation !== undefined,
    binLocation ?? null,
  );

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_stock_movements (
       tenant_id, movement_type, part_id, to_warehouse_id, qty, unit_cost,
       reference_no, notes, performed_by
     ) VALUES ($1, 'RECEIPT', $2::uuid, $3::uuid, $4, $5, $6, $7, $8)`,
    tenantId,
    partId,
    warehouseId,
    qty,
    unitCost,
    referenceNo,
    notes,
    performedBy,
  );

  const [bal] = await listStockBalances(tx, tenantId, { warehouseId, partId });
  if (!bal) throw new WorkforceError('Stock balance not found after receipt.', 500);
  return bal;
}

export async function setStockParLevels(
  tx: TxClient,
  tenantId: string,
  body: Record<string, unknown>,
): Promise<FsmStockBalance> {
  const warehouseId = assertUuid(body.warehouseId, 'warehouse');
  const partId = assertUuid(body.partId, 'part');
  await assertWarehouseAndPartExist(tx, tenantId, warehouseId, partId);

  const minParLevel = roundQty(assertNonNegativeNum(body.minParLevel, 'Min par level'));
  const maxParLevel = roundQty(assertNonNegativeNum(body.maxParLevel ?? minParLevel, 'Max par level'));
  if (maxParLevel > 0 && maxParLevel < minParLevel) {
    throw new WorkforceError('Max par level must be greater than or equal to min par level.', 400);
  }
  const binLocation = body.binLocation !== undefined ? optText(body.binLocation, 80) : undefined;

  await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances
        SET min_par_level = $4,
            max_par_level = $5,
            bin_location = CASE WHEN $6::boolean THEN $7 ELSE bin_location END,
            updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    warehouseId,
    partId,
    minParLevel,
    maxParLevel,
    binLocation !== undefined,
    binLocation ?? null,
  );

  const [bal] = await listStockBalances(tx, tenantId, { warehouseId, partId });
  if (!bal) throw new WorkforceError('Stock balance not found.', 500);
  return bal;
}

export async function adjustStock(
  tx: TxClient,
  tenantId: string,
  performedBy: string,
  body: Record<string, unknown>,
): Promise<{ balance: FsmStockBalance; pendingWebhooks: PendingInventoryWebhook[] }> {
  const warehouseId = assertUuid(body.warehouseId, 'warehouse');
  const partId = assertUuid(body.partId, 'part');
  const newQtyOnHand = roundQty(assertNonNegativeNum(body.newQtyOnHand, 'New on-hand quantity'));
  const meta = await assertWarehouseAndPartExist(tx, tenantId, warehouseId, partId);
  const notes = optText(body.notes, 500) || 'Cycle count stock adjustment';
  const referenceNo = optText(body.referenceNo, 120);

  const locked = await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
  if (newQtyOnHand < locked.qtyReserved) {
    throw new WorkforceError(
      `Cannot adjust on-hand quantity below reserved quantity (${locked.qtyReserved}). Release work order reservations first.`,
      409,
    );
  }

  const delta = roundQty(newQtyOnHand - locked.qtyOnHand);
  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances
        SET qty_on_hand = $4, last_counted_at = NOW(), updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    warehouseId,
    partId,
    newQtyOnHand,
  );

  if (delta !== 0) {
    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_stock_movements (
         tenant_id, movement_type, part_id, from_warehouse_id, to_warehouse_id,
         qty, unit_cost, reference_no, notes, performed_by
       ) VALUES ($1, 'ADJUSTMENT', $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9)`,
      tenantId,
      partId,
      delta < 0 ? warehouseId : null,
      delta > 0 ? warehouseId : null,
      Math.abs(delta),
      meta.unitCost,
      referenceNo,
      `${notes} (${locked.qtyOnHand} -> ${newQtyOnHand})`,
      performedBy,
    );
  }

  const [balance] = await listStockBalances(tx, tenantId, { warehouseId, partId });
  if (!balance) throw new WorkforceError('Stock balance not found.', 500);

  const pendingWebhooks: PendingInventoryWebhook[] = [];
  if (balance.alertSeverity !== 'OK') {
    pendingWebhooks.push({
      eventType: 'fsm.inventory.low_stock',
      data: {
        warehouseId: balance.warehouseId,
        warehouseName: balance.warehouseName,
        partId: balance.partId,
        partSku: balance.partSku,
        partName: balance.partName,
        qtyAvailable: balance.qtyAvailable,
        minParLevel: balance.minParLevel,
        severity: balance.alertSeverity,
        suggestedRestockQty: balance.suggestedRestockQty,
      },
    });
  }
  return { balance, pendingWebhooks };
}

/**
 * Atomically transfers stock between any two warehouses/vans (e.g. Central -> Technician Van).
 * Locks balance rows in deterministic warehouse UUID order to eliminate deadlocks.
 */
export async function transferStock(
  tx: TxClient,
  tenantId: string,
  performedBy: string,
  body: Record<string, unknown>,
): Promise<{
  fromBalance: FsmStockBalance;
  toBalance: FsmStockBalance;
  pendingWebhooks: PendingInventoryWebhook[];
}> {
  const err = validateTransferInput(body);
  if (err) throw new WorkforceError(err, 400);

  const fromWarehouseId = assertUuid(body.fromWarehouseId, 'source warehouse');
  const toWarehouseId = assertUuid(body.toWarehouseId, 'destination warehouse');
  const partId = assertUuid(body.partId, 'part');
  const qty = assertPositiveQty(body.qty, 'Transfer quantity');
  const referenceNo = optText(body.referenceNo, 120);
  const notes = optText(body.notes, 500);

  const fromMeta = await assertWarehouseAndPartExist(tx, tenantId, fromWarehouseId, partId);
  await assertWarehouseAndPartExist(tx, tenantId, toWarehouseId, partId);

  // Lock in canonical UUID order to prevent deadlocks under concurrent opposite transfers.
  const firstWh = fromWarehouseId < toWarehouseId ? fromWarehouseId : toWarehouseId;
  const secondWh = fromWarehouseId < toWarehouseId ? toWarehouseId : fromWarehouseId;
  const firstLock = await ensureAndLockBalance(tx, tenantId, firstWh, partId);
  const secondLock = await ensureAndLockBalance(tx, tenantId, secondWh, partId);

  const srcLock = fromWarehouseId === firstWh ? firstLock : secondLock;
  const dstLock = toWarehouseId === firstWh ? firstLock : secondLock;

  const srcAvailable = computeAvailableQty(srcLock.qtyOnHand, srcLock.qtyReserved);
  if (srcAvailable < qty) {
    throw new WorkforceError(
      `Insufficient available stock in ${fromMeta.warehouseName}: ${srcAvailable} available, ${qty} requested.`,
      409,
    );
  }

  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances SET qty_on_hand = $4, updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    fromWarehouseId,
    partId,
    roundQty(srcLock.qtyOnHand - qty),
  );
  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances SET qty_on_hand = $4, updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    toWarehouseId,
    partId,
    roundQty(dstLock.qtyOnHand + qty),
  );

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_stock_movements (
       tenant_id, movement_type, part_id, from_warehouse_id, to_warehouse_id,
       qty, unit_cost, reference_no, notes, performed_by
     ) VALUES ($1, 'VAN_TRANSFER', $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9)`,
    tenantId,
    partId,
    fromWarehouseId,
    toWarehouseId,
    qty,
    fromMeta.unitCost,
    referenceNo,
    notes,
    performedBy,
  );

  const [fromBalance] = await listStockBalances(tx, tenantId, { warehouseId: fromWarehouseId, partId });
  const [toBalance] = await listStockBalances(tx, tenantId, { warehouseId: toWarehouseId, partId });
  if (!fromBalance || !toBalance) throw new WorkforceError('Transfer completed but failed to read balances.', 500);

  const pendingWebhooks: PendingInventoryWebhook[] = [];
  if (fromBalance.alertSeverity !== 'OK') {
    pendingWebhooks.push({
      eventType: 'fsm.inventory.low_stock',
      data: {
        warehouseId: fromBalance.warehouseId,
        warehouseName: fromBalance.warehouseName,
        partId: fromBalance.partId,
        partSku: fromBalance.partSku,
        partName: fromBalance.partName,
        qtyAvailable: fromBalance.qtyAvailable,
        minParLevel: fromBalance.minParLevel,
        severity: fromBalance.alertSeverity,
        suggestedRestockQty: fromBalance.suggestedRestockQty,
      },
    });
  }

  return { fromBalance, toBalance, pendingWebhooks };
}

// ── Work Order Parts (Reserve, Consume + Auto Cost-Ledger, Return) ───────────

interface WorkOrderPartRow {
  id: string;
  tenant_id: string;
  ticket_id: string;
  ticket_readable_id: string | null;
  ticket_title: string | null;
  visit_id: string | null;
  part_id: string;
  part_sku: string;
  part_name: string;
  part_category: string;
  part_uom: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  warehouse_type: string;
  status: string;
  serial_number: string | null;
  qty_reserved: string | number;
  qty_consumed: string | number;
  qty_returned: string | number;
  unit_cost: string | number;
  unit_price: string | number;
  discount_pct: string | number;
  billable_amount: string | number;
  currency: string;
  covered_by_contract: boolean;
  contract_id: string | null;
  contract_number: string | null;
  cost_ledger_line_id: string | null;
  consumed_by_tech_id: string | null;
  consumed_by_tech_name: string | null;
  notes: string | null;
  consumed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function mapWorkOrderPart(r: WorkOrderPartRow): FsmWorkOrderPart {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    ticketId: r.ticket_id,
    ticketReadableId: r.ticket_readable_id,
    ticketTitle: r.ticket_title,
    visitId: r.visit_id,
    partId: r.part_id,
    partSku: r.part_sku,
    partName: r.part_name,
    partCategory: (r.part_category as PartCategory) || 'SPARE_PART',
    partUom: (r.part_uom as PartUom) || 'EA',
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    warehouseType: (r.warehouse_type as WarehouseType) || 'CENTRAL',
    status: (r.status as WorkOrderPartStatus) || 'RESERVED',
    serialNumber: r.serial_number,
    qtyReserved: roundQty(Number(r.qty_reserved ?? 0)),
    qtyConsumed: roundQty(Number(r.qty_consumed ?? 0)),
    qtyReturned: roundQty(Number(r.qty_returned ?? 0)),
    unitCost: roundMoney(Number(r.unit_cost ?? 0)),
    unitPrice: roundMoney(Number(r.unit_price ?? 0)),
    discountPct: roundMoney(Number(r.discount_pct ?? 0)),
    billableAmount: roundMoney(Number(r.billable_amount ?? 0)),
    currency: r.currency || 'AED',
    coveredByContract: r.covered_by_contract,
    contractId: r.contract_id,
    contractNumber: r.contract_number,
    costLedgerLineId: r.cost_ledger_line_id,
    consumedByTechId: r.consumed_by_tech_id,
    consumedByTechName: r.consumed_by_tech_name,
    notes: r.notes,
    consumedAt: r.consumed_at,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listWorkOrderParts(
  tx: TxClient,
  tenantId: string,
  filters?: { ticketId?: string; visitId?: string; limit?: number },
): Promise<FsmWorkOrderPart[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.ticketId && UUID_RE.test(filters.ticketId)) {
    params.push(filters.ticketId);
    extra += ` AND wop.ticket_id = $${params.length}::uuid`;
  }
  if (filters?.visitId && UUID_RE.test(filters.visitId)) {
    params.push(filters.visitId);
    extra += ` AND wop.visit_id = $${params.length}::uuid`;
  }
  const limit = Math.max(1, Math.min(200, Math.floor(filters?.limit ?? 100)));
  params.push(limit);

  const rows = await tx.$queryRawUnsafe<WorkOrderPartRow[]>(
    `SELECT wop.id::text, wop.tenant_id, wop.ticket_id::text,
            st.readable_id AS ticket_readable_id, st.title AS ticket_title,
            wop.visit_id::text, wop.part_id::text,
            p.sku AS part_sku, p.name AS part_name, p.category AS part_category, p.uom AS part_uom,
            wop.warehouse_id::text, w.code AS warehouse_code, w.name AS warehouse_name, w.warehouse_type,
            wop.status, wop.serial_number,
            wop.qty_reserved, wop.qty_consumed, wop.qty_returned,
            wop.unit_cost, wop.unit_price, wop.discount_pct, wop.billable_amount, wop.currency,
            wop.covered_by_contract, wop.contract_id::text, sc.contract_number,
            wop.cost_ledger_line_id::text, wop.consumed_by_tech_id::text,
            tech.full_name AS consumed_by_tech_name,
            wop.notes, wop.consumed_at::text, wop.created_by,
            wop.created_at::text, wop.updated_at::text
       FROM fsm_work_order_parts wop
       JOIN fsm_part_catalog p ON p.id = wop.part_id AND p.tenant_id = wop.tenant_id
       JOIN fsm_warehouses w ON w.id = wop.warehouse_id AND w.tenant_id = wop.tenant_id
       LEFT JOIN service_tickets st ON st.id = wop.ticket_id AND st.tenant_id = wop.tenant_id
       LEFT JOIN fsm_service_contracts sc ON sc.id = wop.contract_id AND sc.tenant_id = wop.tenant_id
       LEFT JOIN fsm_technicians tech ON tech.id = wop.consumed_by_tech_id AND tech.tenant_id = wop.tenant_id
      WHERE wop.tenant_id = $1${extra}
      ORDER BY wop.created_at DESC
      LIMIT $${params.length}`,
    ...params,
  );
  return rows.map(mapWorkOrderPart);
}

async function loadTicketContractCoverage(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
): Promise<{
  ticketReadableId: string | null;
  contract: ContractPartsCoverageInput | null;
}> {
  const [row] = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      readable_id: string | null;
      contract_id: string | null;
      contract_type: string | null;
      contract_status: string | null;
      parts_covered: boolean | null;
      consumables_covered: boolean | null;
      parts_discount_pct: string | number | null;
    }>
  >(
    `SELECT st.id::text, st.readable_id, st.contract_id::text,
            sc.contract_type, sc.status AS contract_status,
            sc.parts_covered, sc.consumables_covered, sc.parts_discount_pct
       FROM service_tickets st
       LEFT JOIN fsm_service_contracts sc
         ON sc.id = st.contract_id AND sc.tenant_id = st.tenant_id AND sc.deleted_at IS NULL
      WHERE st.tenant_id = $1 AND st.id = $2::uuid AND st.deleted_at IS NULL`,
    tenantId,
    ticketId,
  );
  if (!row) throw new WorkforceError('Service ticket not found.', 404);

  const contract: ContractPartsCoverageInput | null = row.contract_id
    ? {
        contractId: row.contract_id,
        contractType: row.contract_type || 'AMC_NON_COMPREHENSIVE',
        status: row.contract_status || 'INACTIVE',
        partsCovered: Boolean(row.parts_covered),
        consumablesCovered: Boolean(row.consumables_covered),
        partsDiscountPct: Number(row.parts_discount_pct ?? 0),
      }
    : null;

  return { ticketReadableId: row.readable_id, contract };
}

export async function reserveWorkOrderPart(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<FsmWorkOrderPart> {
  const ticketId = assertUuid(body.ticketId, 'ticket');
  const visitId = optUuid(body.visitId);
  const warehouseId = assertUuid(body.warehouseId, 'warehouse');
  const partId = assertUuid(body.partId, 'part');
  const qty = assertPositiveQty(body.qty, 'Reservation quantity');
  const serialNumber = optText(body.serialNumber, 120);
  const notes = optText(body.notes, 500);

  const { contract } = await loadTicketContractCoverage(tx, tenantId, ticketId);
  const meta = await assertWarehouseAndPartExist(tx, tenantId, warehouseId, partId);

  const locked = await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
  const available = computeAvailableQty(locked.qtyOnHand, locked.qtyReserved);
  if (available < qty) {
    throw new WorkforceError(
      `Insufficient stock in ${meta.warehouseName}: ${available} available, ${qty} requested.`,
      409,
    );
  }

  await tx.$executeRawUnsafe(
    `UPDATE fsm_stock_balances SET qty_reserved = $4, updated_at = NOW()
      WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
    tenantId,
    warehouseId,
    partId,
    roundQty(locked.qtyReserved + qty),
  );

  const pricing = computeWorkOrderPartPricing({
    partCategory: meta.partCategory,
    unitCost: meta.unitCost,
    unitSellPrice: meta.unitSellPrice,
    qty,
    overrideUnitPrice: body.unitPrice !== undefined ? Number(body.unitPrice) : null,
    contract,
  });

  const [inserted] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO fsm_work_order_parts (
       tenant_id, ticket_id, visit_id, part_id, warehouse_id, status, serial_number,
       qty_reserved, qty_consumed, unit_cost, unit_price, discount_pct, billable_amount,
       currency, covered_by_contract, contract_id, notes, created_by
     ) VALUES (
       $1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'RESERVED', $6,
       $7, 0, $8, $9, $10, $11, $12, $13, $14::uuid, $15, $16
     ) RETURNING id::text`,
    tenantId,
    ticketId,
    visitId,
    partId,
    warehouseId,
    serialNumber,
    qty,
    pricing.unitCost,
    pricing.unitPrice,
    pricing.discountPct,
    pricing.billableAmount,
    meta.currency,
    pricing.coveredByContract,
    contract?.contractId ?? null,
    notes,
    actor,
  );

  const list = await listWorkOrderParts(tx, tenantId, { ticketId });
  const row = list.find((r) => r.id === inserted.id);
  if (!row) throw new WorkforceError('Failed to hydrate reserved part line.', 500);
  return row;
}

/**
 * Consumes parts on a work order/visit (either converting an existing reservation
 * via `workOrderPartId` OR directly issuing from van/warehouse stock with `idempotencyKey`),
 * decrements stock balances, auto-posts a `PARTS` line into `service_case_costs`,
 * and records an immutable `ISSUE_TO_WO` stock movement.
 */
export async function consumeWorkOrderPart(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<{
  workOrderPart: FsmWorkOrderPart;
  idempotentReplay: boolean;
  pendingWebhooks: PendingInventoryWebhook[];
}> {
  const idempotencyKey = optUuid(body.idempotencyKey);
  if (idempotencyKey) {
    const [existingIdemp] = await tx.$queryRawUnsafe<Array<{ id: string; ticket_id: string }>>(
      `SELECT id::text, ticket_id::text FROM fsm_work_order_parts
        WHERE tenant_id = $1 AND idempotency_key = $2::uuid`,
      tenantId,
      idempotencyKey,
    );
    if (existingIdemp) {
      const list = await listWorkOrderParts(tx, tenantId, { ticketId: existingIdemp.ticket_id });
      const found = list.find((r) => r.id === existingIdemp.id);
      if (found) return { workOrderPart: found, idempotentReplay: true, pendingWebhooks: [] };
    }
  }

  const workOrderPartId = optUuid(body.workOrderPartId);
  const consumedByTechId = optUuid(body.consumedByTechId);
  const serialNumberInput = optText(body.serialNumber, 120);
  const notesInput = optText(body.notes, 500);

  let ticketId: string;
  let visitId: string | null;
  let warehouseId: string;
  let partId: string;
  let qty: number;
  let fromReservation = false;
  let existingSerial: string | null = null;

  if (workOrderPartId) {
    const [resRow] = await tx.$queryRawUnsafe<
      Array<{
        id: string;
        ticket_id: string;
        visit_id: string | null;
        part_id: string;
        warehouse_id: string;
        status: string;
        qty_reserved: string | number;
        serial_number: string | null;
      }>
    >(
      `SELECT id::text, ticket_id::text, visit_id::text, part_id::text, warehouse_id::text,
              status, qty_reserved, serial_number
         FROM fsm_work_order_parts
        WHERE tenant_id = $1 AND id = $2::uuid
        FOR UPDATE`,
      tenantId,
      workOrderPartId,
    );
    if (!resRow) throw new WorkforceError('Reserved work order part line not found.', 404);
    if (resRow.status !== 'RESERVED') {
      throw new WorkforceError(`Work order part is already in status ${resRow.status}.`, 409);
    }
    ticketId = resRow.ticket_id;
    visitId = optUuid(body.visitId) ?? resRow.visit_id;
    warehouseId = resRow.warehouse_id;
    partId = resRow.part_id;
    qty = body.qty !== undefined ? assertPositiveQty(body.qty, 'Consumed quantity') : roundQty(Number(resRow.qty_reserved));
    if (qty > roundQty(Number(resRow.qty_reserved))) {
      throw new WorkforceError('Consumed quantity cannot exceed reserved quantity on this reservation.', 400);
    }
    fromReservation = true;
    existingSerial = resRow.serial_number;
  } else {
    ticketId = assertUuid(body.ticketId, 'ticket');
    visitId = optUuid(body.visitId);
    warehouseId = assertUuid(body.warehouseId, 'warehouse');
    partId = assertUuid(body.partId, 'part');
    qty = assertPositiveQty(body.qty, 'Consumed quantity');
  }

  const { ticketReadableId, contract } = await loadTicketContractCoverage(tx, tenantId, ticketId);
  const meta = await assertWarehouseAndPartExist(tx, tenantId, warehouseId, partId);
  const finalSerial = serialNumberInput ?? existingSerial;
  if (meta.isSerialized && !finalSerial) {
    throw new WorkforceError(`Part ${meta.partSku} is serialized — a serial number is required upon consumption.`, 400);
  }

  const locked = await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
  if (fromReservation) {
    if (locked.qtyOnHand < qty || locked.qtyReserved < qty) {
      throw new WorkforceError('Stock balance changed unexpectedly; cannot consume reservation.', 409);
    }
    await tx.$executeRawUnsafe(
      `UPDATE fsm_stock_balances
          SET qty_on_hand = $4, qty_reserved = $5, updated_at = NOW()
        WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
      tenantId,
      warehouseId,
      partId,
      roundQty(locked.qtyOnHand - qty),
      roundQty(locked.qtyReserved - qty),
    );
  } else {
    const available = computeAvailableQty(locked.qtyOnHand, locked.qtyReserved);
    if (available < qty) {
      throw new WorkforceError(
        `Insufficient stock in ${meta.warehouseName}: ${available} available, ${qty} requested.`,
        409,
      );
    }
    await tx.$executeRawUnsafe(
      `UPDATE fsm_stock_balances
          SET qty_on_hand = $4, updated_at = NOW()
        WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
      tenantId,
      warehouseId,
      partId,
      roundQty(locked.qtyOnHand - qty),
    );
  }

  const pricing = computeWorkOrderPartPricing({
    partCategory: meta.partCategory,
    unitCost: meta.unitCost,
    unitSellPrice: meta.unitSellPrice,
    qty,
    overrideUnitPrice: body.unitPrice !== undefined ? Number(body.unitPrice) : null,
    contract,
  });

  // Auto-post to service_case_costs so Financial / AR & Contract Profitability dashboards stay exact.
  const ledgerAmount = pricing.coveredByContract
    ? roundMoney(pricing.unitCost * qty)
    : pricing.billableAmount;
  const costLine = await addCaseCost(
    {
      tenantId,
      ticketId,
      costType: 'PARTS',
      estimatedAmount: pricing.grossAmount,
      approvedAmount: ledgerAmount,
      actualAmount: ledgerAmount,
      currency: meta.currency,
      payerType: pricing.payerType,
      customerRechargeStatus: pricing.customerRechargeStatus,
      notes: `${meta.partSku} (${meta.partName}) x${qty} from ${meta.warehouseName}${finalSerial ? ` [S/N: ${finalSerial}]` : ''}${pricing.coveredByContract ? ' — Covered by AMC/Warranty' : pricing.discountPct > 0 ? ` (${pricing.discountPct}% contract discount)` : ''}`,
    },
    tx,
  );

  let wopId: string;
  if (workOrderPartId) {
    await tx.$executeRawUnsafe(
      `UPDATE fsm_work_order_parts
          SET status = 'CONSUMED',
              visit_id = COALESCE($3::uuid, visit_id),
              serial_number = $4,
              qty_reserved = GREATEST(0, qty_reserved - $5),
              qty_consumed = qty_consumed + $5,
              unit_cost = $6,
              unit_price = $7,
              discount_pct = $8,
              billable_amount = $9,
              covered_by_contract = $10,
              contract_id = $11::uuid,
              cost_ledger_line_id = $12::uuid,
              consumed_by_tech_id = COALESCE($13::uuid, consumed_by_tech_id),
              notes = COALESCE($14, notes),
              idempotency_key = COALESCE($15::uuid, idempotency_key),
              consumed_at = NOW(),
              updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2::uuid`,
      tenantId,
      workOrderPartId,
      visitId,
      finalSerial,
      qty,
      pricing.unitCost,
      pricing.unitPrice,
      pricing.discountPct,
      pricing.billableAmount,
      pricing.coveredByContract,
      contract?.contractId ?? null,
      costLine.id,
      consumedByTechId,
      notesInput,
      idempotencyKey,
    );
    wopId = workOrderPartId;
  } else {
    const [ins] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fsm_work_order_parts (
         tenant_id, ticket_id, visit_id, part_id, warehouse_id, status, serial_number,
         qty_reserved, qty_consumed, unit_cost, unit_price, discount_pct, billable_amount,
         currency, covered_by_contract, contract_id, cost_ledger_line_id,
         consumed_by_tech_id, notes, idempotency_key, consumed_at, created_by
       ) VALUES (
         $1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'CONSUMED', $6,
         0, $7, $8, $9, $10, $11, $12, $13, $14::uuid, $15::uuid,
         $16::uuid, $17, $18::uuid, NOW(), $19
       ) RETURNING id::text`,
      tenantId,
      ticketId,
      visitId,
      partId,
      warehouseId,
      finalSerial,
      qty,
      pricing.unitCost,
      pricing.unitPrice,
      pricing.discountPct,
      pricing.billableAmount,
      meta.currency,
      pricing.coveredByContract,
      contract?.contractId ?? null,
      costLine.id,
      consumedByTechId,
      notesInput,
      idempotencyKey,
      actor,
    );
    wopId = ins.id;
  }

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_stock_movements (
       tenant_id, movement_type, part_id, from_warehouse_id, ticket_id, visit_id,
       work_order_part_id, qty, unit_cost, serial_number, reference_no, notes, performed_by
     ) VALUES ($1, 'ISSUE_TO_WO', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12)`,
    tenantId,
    partId,
    warehouseId,
    ticketId,
    visitId,
    wopId,
    qty,
    pricing.unitCost,
    finalSerial,
    ticketReadableId,
    notesInput ?? 'Issued to field service work order',
    actor,
  );

  const [updatedBal] = await listStockBalances(tx, tenantId, { warehouseId, partId });
  const list = await listWorkOrderParts(tx, tenantId, { ticketId });
  const workOrderPart = list.find((r) => r.id === wopId);
  if (!workOrderPart) throw new WorkforceError('Failed to hydrate consumed part line.', 500);

  const pendingWebhooks: PendingInventoryWebhook[] = [
    {
      eventType: 'fsm.parts.consumed',
      ticketId,
      data: {
        workOrderPartId: workOrderPart.id,
        ticketId,
        ticketReadableId,
        visitId,
        partSku: workOrderPart.partSku,
        partName: workOrderPart.partName,
        warehouseName: workOrderPart.warehouseName,
        qtyConsumed: workOrderPart.qtyConsumed,
        billableAmount: workOrderPart.billableAmount,
        coveredByContract: workOrderPart.coveredByContract,
        costLedgerLineId: workOrderPart.costLedgerLineId,
      },
    },
  ];
  if (updatedBal && updatedBal.alertSeverity !== 'OK') {
    pendingWebhooks.push({
      eventType: 'fsm.inventory.low_stock',
      ticketId,
      data: {
        warehouseId: updatedBal.warehouseId,
        warehouseName: updatedBal.warehouseName,
        partId: updatedBal.partId,
        partSku: updatedBal.partSku,
        partName: updatedBal.partName,
        qtyAvailable: updatedBal.qtyAvailable,
        minParLevel: updatedBal.minParLevel,
        severity: updatedBal.alertSeverity,
        suggestedRestockQty: updatedBal.suggestedRestockQty,
      },
    });
  }

  return { workOrderPart, idempotentReplay: false, pendingWebhooks };
}

export async function returnWorkOrderPart(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<FsmWorkOrderPart> {
  const workOrderPartId = assertUuid(body.workOrderPartId, 'work order part');
  const notes = optText(body.notes, 500) || 'Returned unused part to stock';

  const [row] = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      ticket_id: string;
      visit_id: string | null;
      part_id: string;
      warehouse_id: string;
      status: string;
      qty_reserved: string | number;
      qty_consumed: string | number;
      unit_cost: string | number;
      serial_number: string | null;
    }>
  >(
    `SELECT id::text, ticket_id::text, visit_id::text, part_id::text, warehouse_id::text,
            status, qty_reserved, qty_consumed, unit_cost, serial_number
       FROM fsm_work_order_parts
      WHERE tenant_id = $1 AND id = $2::uuid
      FOR UPDATE`,
    tenantId,
    workOrderPartId,
  );
  if (!row) throw new WorkforceError('Work order part line not found.', 404);
  if (row.status === 'RETURNED' || row.status === 'CANCELLED') {
    throw new WorkforceError(`Part line is already ${row.status}.`, 409);
  }

  const locked = await ensureAndLockBalance(tx, tenantId, row.warehouse_id, row.part_id);
  const qtyReserved = roundQty(Number(row.qty_reserved ?? 0));
  const qtyConsumed = roundQty(Number(row.qty_consumed ?? 0));

  if (row.status === 'RESERVED') {
    await tx.$executeRawUnsafe(
      `UPDATE fsm_stock_balances
          SET qty_reserved = GREATEST(0, qty_reserved - $4), updated_at = NOW()
        WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
      tenantId,
      row.warehouse_id,
      row.part_id,
      qtyReserved,
    );
    await tx.$executeRawUnsafe(
      `UPDATE fsm_work_order_parts
          SET status = 'CANCELLED', qty_reserved = 0, notes = $3, updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2::uuid`,
      tenantId,
      row.id,
      notes,
    );
  } else {
    const returnQty =
      body.qty !== undefined ? assertPositiveQty(body.qty, 'Return quantity') : qtyConsumed;
    if (returnQty > qtyConsumed) {
      throw new WorkforceError('Return quantity cannot exceed consumed quantity.', 400);
    }
    await tx.$executeRawUnsafe(
      `UPDATE fsm_stock_balances
          SET qty_on_hand = $4, updated_at = NOW()
        WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
      tenantId,
      row.warehouse_id,
      row.part_id,
      roundQty(locked.qtyOnHand + returnQty),
    );
    await tx.$executeRawUnsafe(
      `UPDATE fsm_work_order_parts
          SET status = CASE WHEN qty_consumed - $3 <= 0 THEN 'RETURNED' ELSE 'CONSUMED' END,
              qty_consumed = GREATEST(0, qty_consumed - $3),
              qty_returned = qty_returned + $3,
              notes = $4,
              updated_at = NOW()
        WHERE tenant_id = $1 AND id = $2::uuid`,
      tenantId,
      row.id,
      returnQty,
      notes,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_stock_movements (
         tenant_id, movement_type, part_id, to_warehouse_id, ticket_id, visit_id,
         work_order_part_id, qty, unit_cost, serial_number, notes, performed_by
       ) VALUES ($1, 'RETURN_TO_STOCK', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11)`,
      tenantId,
      row.part_id,
      row.warehouse_id,
      row.ticket_id,
      row.visit_id,
      row.id,
      returnQty,
      toNum(row.unit_cost, 0),
      row.serial_number,
      notes,
      actor,
    );
  }

  const list = await listWorkOrderParts(tx, tenantId, { ticketId: row.ticket_id });
  const updated = list.find((r) => r.id === row.id);
  if (!updated) throw new WorkforceError('Work order part line not found after return.', 500);
  return updated;
}

// ── Stock Movements Audit Ledger ─────────────────────────────────────────────

interface MovementRow {
  id: string;
  tenant_id: string;
  movement_type: string;
  part_id: string;
  part_sku: string;
  part_name: string;
  part_uom: string;
  from_warehouse_id: string | null;
  from_warehouse_name: string | null;
  to_warehouse_id: string | null;
  to_warehouse_name: string | null;
  ticket_id: string | null;
  ticket_readable_id: string | null;
  visit_id: string | null;
  work_order_part_id: string | null;
  rma_id: string | null;
  qty: string | number;
  unit_cost: string | number;
  serial_number: string | null;
  reference_no: string | null;
  notes: string | null;
  performed_by: string | null;
  created_at: string;
}

export async function listStockMovements(
  tx: TxClient,
  tenantId: string,
  filters?: { warehouseId?: string; partId?: string; movementType?: string; limit?: number },
): Promise<FsmStockMovement[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.warehouseId && UUID_RE.test(filters.warehouseId)) {
    params.push(filters.warehouseId);
    extra += ` AND (m.from_warehouse_id = $${params.length}::uuid OR m.to_warehouse_id = $${params.length}::uuid)`;
  }
  if (filters?.partId && UUID_RE.test(filters.partId)) {
    params.push(filters.partId);
    extra += ` AND m.part_id = $${params.length}::uuid`;
  }
  if (filters?.movementType) {
    params.push(filters.movementType.toUpperCase());
    extra += ` AND m.movement_type = $${params.length}`;
  }
  const limit = Math.max(1, Math.min(200, Math.floor(filters?.limit ?? 80)));
  params.push(limit);

  const rows = await tx.$queryRawUnsafe<MovementRow[]>(
    `SELECT m.id::text, m.tenant_id, m.movement_type,
            m.part_id::text, p.sku AS part_sku, p.name AS part_name, p.uom AS part_uom,
            m.from_warehouse_id::text, fw.name AS from_warehouse_name,
            m.to_warehouse_id::text, tw.name AS to_warehouse_name,
            m.ticket_id::text, st.readable_id AS ticket_readable_id,
            m.visit_id::text, m.work_order_part_id::text, m.rma_id::text,
            m.qty, m.unit_cost, m.serial_number, m.reference_no,
            m.notes, m.performed_by, m.created_at::text
       FROM fsm_stock_movements m
       JOIN fsm_part_catalog p ON p.id = m.part_id AND p.tenant_id = m.tenant_id
       LEFT JOIN fsm_warehouses fw ON fw.id = m.from_warehouse_id AND fw.tenant_id = m.tenant_id
       LEFT JOIN fsm_warehouses tw ON tw.id = m.to_warehouse_id AND tw.tenant_id = m.tenant_id
       LEFT JOIN service_tickets st ON st.id = m.ticket_id AND st.tenant_id = m.tenant_id
      WHERE m.tenant_id = $1${extra}
      ORDER BY m.created_at DESC
      LIMIT $${params.length}`,
    ...params,
  );

  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    movementType: r.movement_type as StockMovementType,
    partId: r.part_id,
    partSku: r.part_sku,
    partName: r.part_name,
    partUom: (r.part_uom as PartUom) || 'EA',
    fromWarehouseId: r.from_warehouse_id,
    fromWarehouseName: r.from_warehouse_name,
    toWarehouseId: r.to_warehouse_id,
    toWarehouseName: r.to_warehouse_name,
    ticketId: r.ticket_id,
    ticketReadableId: r.ticket_readable_id,
    visitId: r.visit_id,
    workOrderPartId: r.work_order_part_id,
    rmaId: r.rma_id,
    qty: roundQty(Number(r.qty ?? 0)),
    unitCost: roundMoney(Number(r.unit_cost ?? 0)),
    serialNumber: r.serial_number,
    referenceNo: r.reference_no,
    notes: r.notes,
    performedBy: r.performed_by,
    createdAt: r.created_at,
  }));
}

// ── Defective Part RMA Returns ───────────────────────────────────────────────

interface RmaRow {
  id: string;
  tenant_id: string;
  rma_number: string;
  ticket_id: string | null;
  ticket_readable_id: string | null;
  visit_id: string | null;
  asset_id: string | null;
  part_id: string;
  part_sku: string;
  part_name: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  serial_number: string | null;
  qty: string | number;
  defect_reason: string;
  vendor_name: string | null;
  vendor_rma_no: string | null;
  status: string;
  credit_amount: string | number | null;
  currency: string;
  shipped_at: string | null;
  resolved_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function mapRma(r: RmaRow): FsmRmaReturn {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    rmaNumber: r.rma_number,
    ticketId: r.ticket_id,
    ticketReadableId: r.ticket_readable_id,
    visitId: r.visit_id,
    assetId: r.asset_id,
    partId: r.part_id,
    partSku: r.part_sku,
    partName: r.part_name,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    serialNumber: r.serial_number,
    qty: roundQty(Number(r.qty ?? 1)),
    defectReason: r.defect_reason,
    vendorName: r.vendor_name,
    vendorRmaNo: r.vendor_rma_no,
    status: (r.status as RmaStatus) || 'PENDING',
    creditAmount: r.credit_amount !== null ? roundMoney(Number(r.credit_amount)) : null,
    currency: r.currency || 'AED',
    shippedAt: r.shipped_at,
    resolvedAt: r.resolved_at,
    notes: r.notes,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listRmaReturns(
  tx: TxClient,
  tenantId: string,
  filters?: { status?: string; ticketId?: string },
): Promise<FsmRmaReturn[]> {
  const params: unknown[] = [tenantId];
  let extra = '';
  if (filters?.status && (RMA_STATUSES as readonly string[]).includes(filters.status.toUpperCase())) {
    params.push(filters.status.toUpperCase());
    extra += ` AND r.status = $${params.length}`;
  }
  if (filters?.ticketId && UUID_RE.test(filters.ticketId)) {
    params.push(filters.ticketId);
    extra += ` AND r.ticket_id = $${params.length}::uuid`;
  }

  const rows = await tx.$queryRawUnsafe<RmaRow[]>(
    `SELECT r.id::text, r.tenant_id, r.rma_number,
            r.ticket_id::text, st.readable_id AS ticket_readable_id,
            r.visit_id::text, r.asset_id::text,
            r.part_id::text, p.sku AS part_sku, p.name AS part_name,
            r.warehouse_id::text, w.name AS warehouse_name,
            r.serial_number, r.qty, r.defect_reason,
            r.vendor_name, r.vendor_rma_no, r.status,
            r.credit_amount, r.currency,
            r.shipped_at::text, r.resolved_at::text, r.notes,
            r.created_by, r.created_at::text, r.updated_at::text
       FROM fsm_rma_returns r
       JOIN fsm_part_catalog p ON p.id = r.part_id AND p.tenant_id = r.tenant_id
       LEFT JOIN fsm_warehouses w ON w.id = r.warehouse_id AND w.tenant_id = r.tenant_id
       LEFT JOIN service_tickets st ON st.id = r.ticket_id AND st.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1${extra}
      ORDER BY r.created_at DESC
      LIMIT 150`,
    ...params,
  );
  return rows.map(mapRma);
}

export async function createRmaReturn(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<FsmRmaReturn> {
  const partId = assertUuid(body.partId, 'part');
  const ticketId = optUuid(body.ticketId);
  const visitId = optUuid(body.visitId);
  const assetId = optUuid(body.assetId);
  const warehouseId = optUuid(body.warehouseId);
  const qty = assertPositiveQty(body.qty ?? 1, 'RMA quantity');
  const defectReason = optText(body.defectReason, 500);
  if (!defectReason) throw new WorkforceError('Defect reason is required to create an RMA return.', 400);

  const [part] = await tx.$queryRawUnsafe<
    Array<{ id: string; sku: string; default_supplier_name: string | null; unit_cost: string | number; currency: string }>
  >(
    `SELECT id::text, sku, default_supplier_name, unit_cost, currency
       FROM fsm_part_catalog
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    partId,
  );
  if (!part) throw new WorkforceError('Part not found.', 404);

  const deductFromStock = Boolean(body.deductFromStock) && Boolean(warehouseId);
  const serialNumber = optText(body.serialNumber, 120);
  const vendorName = optText(body.vendorName, 160) ?? part.default_supplier_name;
  const vendorRmaNo = optText(body.vendorRmaNo, 120);
  const notes = optText(body.notes, 500);
  const year = new Date().getUTCFullYear();
  const [seq] = await tx.$queryRawUnsafe<Array<{ cnt: string | number }>>(
    `SELECT COUNT(*) AS cnt FROM fsm_rma_returns WHERE tenant_id = $1`,
    tenantId,
  );
  const rmaNumber = `RMA-${year}-${String(Number(seq?.cnt ?? 0) + 1).padStart(4, '0')}`;

  if (deductFromStock && warehouseId) {
    const locked = await ensureAndLockBalance(tx, tenantId, warehouseId, partId);
    const available = computeAvailableQty(locked.qtyOnHand, locked.qtyReserved);
    if (available < qty) {
      throw new WorkforceError(`Insufficient warehouse stock (${available} available) to deduct defective unit.`, 409);
    }
    await tx.$executeRawUnsafe(
      `UPDATE fsm_stock_balances SET qty_on_hand = $4, updated_at = NOW()
        WHERE tenant_id = $1 AND warehouse_id = $2::uuid AND part_id = $3::uuid`,
      tenantId,
      warehouseId,
      partId,
      roundQty(locked.qtyOnHand - qty),
    );
  }

  const [ins] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO fsm_rma_returns (
       tenant_id, rma_number, ticket_id, visit_id, asset_id, part_id, warehouse_id,
       serial_number, qty, defect_reason, vendor_name, vendor_rma_no, currency, notes, created_by
     ) VALUES (
       $1, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
       $8, $9, $10, $11, $12, $13, $14, $15
     ) RETURNING id::text`,
    tenantId,
    rmaNumber,
    ticketId,
    visitId,
    assetId,
    partId,
    warehouseId,
    serialNumber,
    qty,
    defectReason,
    vendorName,
    vendorRmaNo,
    part.currency || 'AED',
    notes,
    actor,
  );

  if (deductFromStock && warehouseId) {
    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_stock_movements (
         tenant_id, movement_type, part_id, from_warehouse_id, ticket_id, visit_id,
         rma_id, qty, unit_cost, serial_number, reference_no, notes, performed_by
       ) VALUES ($1, 'RMA_OUT', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12)`,
      tenantId,
      partId,
      warehouseId,
      ticketId,
      visitId,
      ins.id,
      qty,
      roundMoney(Number(part.unit_cost ?? 0)),
      serialNumber,
      rmaNumber,
      defectReason,
      actor,
    );
  }

  const created = (await listRmaReturns(tx, tenantId)).find((r) => r.id === ins.id);
  if (!created) throw new WorkforceError('Failed to hydrate created RMA.', 500);
  return created;
}

export async function updateRmaReturn(
  tx: TxClient,
  tenantId: string,
  rmaId: string,
  body: Record<string, unknown>,
): Promise<FsmRmaReturn> {
  const id = assertUuid(rmaId, 'RMA');
  const existing = (await listRmaReturns(tx, tenantId)).find((r) => r.id === id);
  if (!existing) throw new WorkforceError('RMA return not found.', 404);

  const nextStatus =
    body.status !== undefined ? (String(body.status).toUpperCase() as RmaStatus) : existing.status;
  if (!(RMA_STATUSES as readonly string[]).includes(nextStatus)) {
    throw new WorkforceError(`Invalid RMA status "${nextStatus}".`, 400);
  }
  if (!canTransitionRmaStatus(existing.status, nextStatus)) {
    throw new WorkforceError(`Cannot transition RMA from ${existing.status} to ${nextStatus}.`, 409);
  }

  const vendorName = body.vendorName !== undefined ? optText(body.vendorName, 160) : existing.vendorName;
  const vendorRmaNo = body.vendorRmaNo !== undefined ? optText(body.vendorRmaNo, 120) : existing.vendorRmaNo;
  const notes = body.notes !== undefined ? optText(body.notes, 500) : existing.notes;
  const creditAmount =
    body.creditAmount !== undefined
      ? body.creditAmount === null || body.creditAmount === ''
        ? null
        : roundMoney(assertNonNegativeNum(body.creditAmount, 'Credit amount'))
      : existing.creditAmount;

  const isShipped = nextStatus === 'SHIPPED' && !existing.shippedAt;
  const isResolved =
    (nextStatus === 'CREDITED' || nextStatus === 'REPLACED' || nextStatus === 'REJECTED') && !existing.resolvedAt;

  await tx.$executeRawUnsafe(
    `UPDATE fsm_rma_returns
        SET status = $3,
            vendor_name = $4,
            vendor_rma_no = $5,
            credit_amount = $6,
            notes = $7,
            shipped_at = CASE WHEN $8::boolean THEN NOW() ELSE shipped_at END,
            resolved_at = CASE WHEN $9::boolean THEN NOW() ELSE resolved_at END,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid`,
    tenantId,
    id,
    nextStatus,
    vendorName,
    vendorRmaNo,
    creditAmount,
    notes,
    isShipped,
    isResolved,
  );

  const updated = (await listRmaReturns(tx, tenantId)).find((r) => r.id === id);
  if (!updated) throw new WorkforceError('RMA return not found.', 404);
  return updated;
}

// ── Executive Inventory KPI Summary ──────────────────────────────────────────

export async function getInventorySummary(tx: TxClient, tenantId: string): Promise<InventorySummary> {
  const [whAgg] = await tx.$queryRawUnsafe<
    Array<{ total: string | number; central: string | number; vans: string | number }>
  >(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE warehouse_type IN ('CENTRAL', 'REGIONAL')) AS central,
            COUNT(*) FILTER (WHERE warehouse_type = 'VAN') AS vans
       FROM fsm_warehouses
      WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active`,
    tenantId,
  );

  const [partAgg] = await tx.$queryRawUnsafe<Array<{ active_skus: string | number; currency: string | null }>>(
    `SELECT COUNT(*) AS active_skus, MIN(currency) AS currency
       FROM fsm_part_catalog
      WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active`,
    tenantId,
  );

  const [stockAgg] = await tx.$queryRawUnsafe<
    Array<{
      on_hand: string | number;
      reserved: string | number;
      cost_val: string | number;
      retail_val: string | number;
      low_alerts: string | number;
      oos_alerts: string | number;
    }>
  >(
    `SELECT COALESCE(SUM(sb.qty_on_hand), 0) AS on_hand,
            COALESCE(SUM(sb.qty_reserved), 0) AS reserved,
            COALESCE(SUM(sb.qty_on_hand * p.unit_cost), 0) AS cost_val,
            COALESCE(SUM(sb.qty_on_hand * p.unit_sell_price), 0) AS retail_val,
            COUNT(*) FILTER (WHERE sb.min_par_level > 0 AND (sb.qty_on_hand - sb.qty_reserved) < sb.min_par_level) AS low_alerts,
            COUNT(*) FILTER (WHERE sb.min_par_level > 0 AND (sb.qty_on_hand - sb.qty_reserved) <= 0) AS oos_alerts
       FROM fsm_stock_balances sb
       JOIN fsm_warehouses w ON w.id = sb.warehouse_id AND w.tenant_id = sb.tenant_id AND w.deleted_at IS NULL
       JOIN fsm_part_catalog p ON p.id = sb.part_id AND p.tenant_id = sb.tenant_id AND p.deleted_at IS NULL
      WHERE sb.tenant_id = $1`,
    tenantId,
  );

  const [consumedAgg] = await tx.$queryRawUnsafe<
    Array<{ units: string | number; value: string | number }>
  >(
    `SELECT COALESCE(SUM(qty_consumed), 0) AS units,
            COALESCE(SUM(CASE WHEN covered_by_contract THEN qty_consumed * unit_cost ELSE billable_amount END), 0) AS value
       FROM fsm_work_order_parts
      WHERE tenant_id = $1
        AND status = 'CONSUMED'
        AND consumed_at >= NOW() - INTERVAL '30 days'`,
    tenantId,
  );

  const [rmaAgg] = await tx.$queryRawUnsafe<Array<{ open_cnt: string | number }>>(
    `SELECT COUNT(*) AS open_cnt
       FROM fsm_rma_returns
      WHERE tenant_id = $1 AND status IN ('PENDING', 'APPROVED', 'SHIPPED')`,
    tenantId,
  );

  return {
    totalWarehouses: Number(whAgg?.total ?? 0),
    centralCount: Number(whAgg?.central ?? 0),
    vanCount: Number(whAgg?.vans ?? 0),
    activeSkus: Number(partAgg?.active_skus ?? 0),
    totalOnHandUnits: roundQty(Number(stockAgg?.on_hand ?? 0)),
    totalReservedUnits: roundQty(Number(stockAgg?.reserved ?? 0)),
    totalStockCostValue: roundMoney(Number(stockAgg?.cost_val ?? 0)),
    totalStockRetailValue: roundMoney(Number(stockAgg?.retail_val ?? 0)),
    lowStockAlerts: Number(stockAgg?.low_alerts ?? 0),
    outOfStockAlerts: Number(stockAgg?.oos_alerts ?? 0),
    consumedLast30dUnits: roundQty(Number(consumedAgg?.units ?? 0)),
    consumedLast30dValue: roundMoney(Number(consumedAgg?.value ?? 0)),
    openRmaCount: Number(rmaAgg?.open_cnt ?? 0),
    currency: partAgg?.currency || 'AED',
  };
}
