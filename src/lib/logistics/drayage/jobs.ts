/**
 * Port & Drayage — Jobs: batch create, edit, assign, itinerary legs, alerts and DO extensions.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient } from './types';
import {
  hasAnyDrayageInspectionFlag,
  resolveDrayageInspectionStatus,
  isDrayageL2AwaitingDispatchToken,
  isDrayageReassignStatus,
  assertCoupledJobKeepsTruck,
} from './status-rules';
import { ensureDrayageSchema, detectShippingLine, recordDrayageStatusLog } from './shared';
import { allocateDrayageJobCodes } from './job-codes';
import { isDrayageL2Code } from './job-code';
import { computeDriverAllowanceComponents } from './allowances';
import { dispatchDrayageCustomerMilestoneAlert } from './public-tracking';

export interface CreateDrayageJobBatchInput {
  tenantId: string;
  shipmentType: 'IMPORT' | 'EXPORT';
  priority?: 'STANDARD' | 'HIGH' | 'URGENT';
  customerId?: string | null;
  customerName: string;
  warehouseId?: string | null;
  warehouseName: string;
  terminalId?: string | null;
  terminalName: string;
  rateAmountAed?: number;
  driverAllowanceAed?: number;
  notes?: string | null;
  containers: Array<{
    containerNumber: string;
    size: string;
    containerType: string;
    warehouseId?: string | null;
    warehouseName?: string | null;
    rateAmountAed?: number;
    driverAllowanceAed?: number;
    doExpiryDate?: string | null;
    dischargeDate?: string | null;
    sealNumber?: string | null;
    weightKg?: number;
    customsInspection?: boolean;
    municipalityInspection?: boolean;
    cpipInspection?: boolean;
    mercInspection?: boolean;
    boxcareInspection?: boolean;
    podRequired?: boolean;
  }>;
}

export async function createDrayageJobsBatch(db: DrayageDbClient, input: CreateDrayageJobBatchInput) {
  await ensureDrayageSchema(db);
  const createdJobs: string[] = [];

  const safeFinite = (val: unknown, fallback: number): number => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };
  const safeIsoOrNull = (val: unknown): string | null => {
    if (!val || typeof val !== 'string' || !val.trim()) return null;
    const d = new Date(val.trim());
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };

  // Resolve terminal coordinates for initial pin
  const termRows = input.terminalId
    ? await db.$queryRawUnsafe<Array<{ lat: number; lng: number }>>(
        `SELECT lat, lng FROM logistics_drayage_terminals WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        input.terminalId, input.tenantId,
      )
    : [];
  const startLat = safeFinite(termRows[0]?.lat, 25.0112);
  const startLng = safeFinite(termRows[0]?.lng, 55.0612);

  const safeCustomerName = String(input.customerName || 'Enterprise Shipper').trim() || 'Enterprise Shipper';
  const safeTerminalName = String(input.terminalName || 'Jebel Ali Port - Terminal 1').trim() || 'Jebel Ali Port - Terminal 1';
  const defaultWarehouseName = String(input.warehouseName || 'JAFZA South Bonded Hub').trim() || 'JAFZA South Bonded Hub';
  const safeShipmentType = input.shipmentType === 'EXPORT' ? 'EXPORT' : 'IMPORT';
  const safePriority = String(input.priority || 'STANDARD').trim() || 'STANDARD';

  const newCodes = await allocateDrayageJobCodes(db, {
    tenantId: input.tenantId,
    customerId: input.customerId,
    customerName: safeCustomerName,
    count: input.containers.filter((c) => String(c.containerNumber ?? '').trim()).length,
  });

  for (const item of input.containers) {
    const cntNum = String(item.containerNumber ?? '').trim().toUpperCase();
    if (!cntNum) continue;

    const existingCnt = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM logistics_drayage_containers WHERE tenant_id = $1 AND UPPER(container_number) = $2 ORDER BY created_at DESC LIMIT 1`,
      input.tenantId,
      cntNum,
    ).catch(() => []);

    const containerId = existingCnt[0]?.id || `cnt-${crypto.randomUUID().slice(0, 12)}`;
    const jobId = `job-${crypto.randomUUID().slice(0, 12)}`;
    const jobCode = newCodes[createdJobs.length];
    const dischargeIso = safeIsoOrNull(item.dischargeDate) ?? new Date().toISOString();
    const doExpiryIso = safeIsoOrNull(item.doExpiryDate);
    const safeSize = String(item.size || '40HC').trim() || '40HC';
    const safeCntType = String(item.containerType || 'DRY').trim() || 'DRY';
    const safeWeightKg = safeFinite(item.weightKg, 22000) > 0 ? safeFinite(item.weightKg, 22000) : 22000;
    const itemWarehouseId = item.warehouseId || input.warehouseId || null;
    const itemWarehouseName =
      String(item.warehouseName || defaultWarehouseName).trim() || defaultWarehouseName;
    const safeRateAed = safeFinite(
      item.rateAmountAed ?? input.rateAmountAed,
      safeCntType === 'REEFER' ? 2100 : 1550,
    );
    const safeDriverAllowAed = safeFinite(
      item.driverAllowanceAed ?? input.driverAllowanceAed,
      150,
    );
    const itemHasInspectionHold = hasAnyDrayageInspectionFlag({
      customsInspection: Boolean(item.customsInspection),
      municipalityInspection: Boolean(item.municipalityInspection),
      cpipInspection: Boolean(item.cpipInspection),
      mercInspection: Boolean(item.mercInspection),
      boxcareInspection: Boolean(item.boxcareInspection),
    });
    const initialInspectionStatus = itemHasInspectionHold ? 'HOLD_PENDING' : 'CLEARED';

    if (existingCnt[0]?.id) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_containers
            SET size = $3,
                container_type = $4,
                shipment_type = $5,
                customer_id = $6,
                customer_name = $7,
                terminal_id = $8,
                terminal_name = $9,
                warehouse_id = $10,
                warehouse_name = $11,
                do_expiry_date = COALESCE($12::timestamptz, do_expiry_date),
                discharge_date = COALESCE($13::timestamptz, discharge_date),
                seal_number = COALESCE($14, seal_number),
                weight_kg = COALESCE($15, weight_kg),
                customs_inspection = $16,
                municipality_inspection = $17,
                cpip_inspection = $18,
                merc_inspection = $19,
                boxcare_inspection = $20,
                inspection_status = $21,
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        containerId,
        input.tenantId,
        safeSize,
        safeCntType,
        safeShipmentType,
        input.customerId ?? null,
        safeCustomerName,
        input.terminalId ?? null,
        safeTerminalName,
        itemWarehouseId,
        itemWarehouseName,
        doExpiryIso,
        dischargeIso,
        item.sealNumber ? String(item.sealNumber).trim() : null,
        safeWeightKg,
        Boolean(item.customsInspection),
        Boolean(item.municipalityInspection),
        Boolean(item.cpipInspection),
        Boolean(item.mercInspection),
        Boolean(item.boxcareInspection),
        initialInspectionStatus,
      );
    } else {
      await db.$executeRawUnsafe(
        `INSERT INTO logistics_drayage_containers (
          id, tenant_id, container_number, size, container_type, shipment_type, status,
          customer_id, customer_name, terminal_id, terminal_name, warehouse_id, warehouse_name,
          do_expiry_date, discharge_date, seal_number, weight_kg,
          customs_inspection, municipality_inspection, cpip_inspection, merc_inspection, boxcare_inspection,
          inspection_status
        ) VALUES (
          $1,$2,$3,$4,$5,$6,'AT_PORT_DISCHARGED',$7,$8,$9,$10,$11,$12,
          $13::timestamptz,$14::timestamptz,$15,$16,$17,$18,$19,$20,$21,$22
        )`,
        containerId,
        input.tenantId,
        cntNum,
        safeSize,
        safeCntType,
        safeShipmentType,
        input.customerId ?? null,
        safeCustomerName,
        input.terminalId ?? null,
        safeTerminalName,
        itemWarehouseId,
        itemWarehouseName,
        doExpiryIso,
        dischargeIso,
        item.sealNumber && String(item.sealNumber).trim()
          ? String(item.sealNumber).trim()
          : `SL-${Math.floor(100000 + Math.random() * 900000)}`,
        safeWeightKg,
        Boolean(item.customsInspection),
        Boolean(item.municipalityInspection),
        Boolean(item.cpipInspection),
        Boolean(item.mercInspection),
        Boolean(item.boxcareInspection),
        initialInspectionStatus,
      );
    }

    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_jobs (
        id, tenant_id, job_code, job_phase, shipment_type, status, priority,
        customer_id, customer_name, warehouse_id, warehouse_name, terminal_id, terminal_name,
        container_id, container_number, container_size, container_type, do_expiry_date,
        rate_amount_aed, driver_allowance_aed,
        customs_inspection, municipality_inspection, cpip_inspection, merc_inspection, boxcare_inspection,
        inspection_status,
        current_lat, current_lng, notes
      ) VALUES (
        $1,$2,$3,'L1',$4,'PENDING',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::timestamptz,
        $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
      )`,
      jobId,
      input.tenantId,
      jobCode,
      safeShipmentType,
      safePriority,
      input.customerId ?? null,
      safeCustomerName,
      itemWarehouseId,
      itemWarehouseName,
      input.terminalId ?? null,
      safeTerminalName,
      containerId,
      cntNum,
      safeSize,
      safeCntType,
      doExpiryIso,
      safeRateAed,
      safeDriverAllowAed,
      Boolean(item.customsInspection),
      Boolean(item.municipalityInspection),
      Boolean(item.cpipInspection),
      Boolean(item.mercInspection),
      Boolean(item.boxcareInspection),
      initialInspectionStatus,
      startLat,
      startLng,
      input.notes ?? null,
    );

    // Optional L2 POD stage flag (separate write keeps the positional INSERTs above untouched)
    const itemPodRequired = Boolean(item.podRequired);
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers SET pod_required = $3 WHERE id = $1 AND tenant_id = $2`,
      containerId,
      input.tenantId,
      itemPodRequired,
    );
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET pod_required = $3 WHERE id = $1 AND tenant_id = $2`,
      jobId,
      input.tenantId,
      itemPodRequired,
    );

    createdJobs.push(jobCode);
  }

  return { createdCount: createdJobs.length, jobCodes: createdJobs };
}

export interface UpdateDrayageJobInput {
  tenantId: string;
  jobId: string;
  containerNumber?: string;
  containerSize?: string;
  containerType?: string;
  sealNumber?: string | null;
  weightKg?: number | null;
  shipmentType?: 'IMPORT' | 'EXPORT';
  priority?: 'STANDARD' | 'HIGH' | 'URGENT';
  customerId?: string | null;
  customerName?: string;
  terminalId?: string | null;
  terminalName?: string;
  warehouseId?: string | null;
  warehouseName?: string;
  doExpiryDate?: string | null;
  dischargeDate?: string | null;
  tokenNumber?: string | null;
  rateAmountAed?: number;
  driverAllowanceAed?: number;
  customsInspection?: boolean;
  municipalityInspection?: boolean;
  cpipInspection?: boolean;
  mercInspection?: boolean;
  boxcareInspection?: boolean;
  podRequired?: boolean;
  notes?: string | null;
  actor?: string;
}

export async function updateDrayageJobDetails(
  db: DrayageDbClient,
  input: UpdateDrayageJobInput,
) {
  await ensureDrayageSchema(db);

  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    input.jobId,
    input.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const safeIsoOrNull = (val: unknown): string | null => {
    if (!val || typeof val !== 'string' || !val.trim()) return null;
    const d = new Date(val.trim());
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };

  const oldContainerNumber = String(job.container_number ?? '').trim().toUpperCase();
  const nextContainerNumber =
    input.containerNumber && String(input.containerNumber).trim()
      ? String(input.containerNumber).trim().toUpperCase()
      : oldContainerNumber;
  const nextContainerSize =
    input.containerSize && String(input.containerSize).trim()
      ? String(input.containerSize).trim().toUpperCase()
      : String(job.container_size ?? '40HC');
  const nextContainerType =
    input.containerType && String(input.containerType).trim()
      ? String(input.containerType).trim().toUpperCase()
      : String(job.container_type ?? 'DRY');
  const nextShipmentType =
    input.shipmentType === 'EXPORT' || input.shipmentType === 'IMPORT'
      ? input.shipmentType
      : String(job.shipment_type) === 'EXPORT'
      ? 'EXPORT'
      : 'IMPORT';
  const nextPriority =
    input.priority && ['STANDARD', 'HIGH', 'URGENT'].includes(String(input.priority).toUpperCase())
      ? (String(input.priority).toUpperCase() as 'STANDARD' | 'HIGH' | 'URGENT')
      : (String(job.priority ?? 'STANDARD') as 'STANDARD' | 'HIGH' | 'URGENT');

  const nextCustomerId =
    input.customerId !== undefined ? (input.customerId || null) : (job.customer_id ? String(job.customer_id) : null);
  const nextCustomerName =
    input.customerName && String(input.customerName).trim()
      ? String(input.customerName).trim()
      : String(job.customer_name ?? 'Enterprise Shipper');

  const nextTerminalId =
    input.terminalId !== undefined ? (input.terminalId || null) : (job.terminal_id ? String(job.terminal_id) : null);
  const nextTerminalName =
    input.terminalName && String(input.terminalName).trim()
      ? String(input.terminalName).trim()
      : String(job.terminal_name ?? 'DPW-Jebel Ali-T1');

  const nextWarehouseId =
    input.warehouseId !== undefined ? (input.warehouseId || null) : (job.warehouse_id ? String(job.warehouse_id) : null);
  const nextWarehouseName =
    input.warehouseName && String(input.warehouseName).trim()
      ? String(input.warehouseName).trim()
      : String(job.warehouse_name ?? 'Consignee Warehouse');

  const nextDoExpiryIso =
    input.doExpiryDate !== undefined
      ? safeIsoOrNull(input.doExpiryDate)
      : job.do_expiry_date
      ? new Date(String(job.do_expiry_date)).toISOString()
      : null;

  const nextDischargeIso =
    input.dischargeDate !== undefined ? safeIsoOrNull(input.dischargeDate) : null;

  const nextTokenNumber =
    input.tokenNumber !== undefined
      ? (input.tokenNumber && String(input.tokenNumber).trim()
          ? String(input.tokenNumber).trim().toUpperCase()
          : null)
      : job.token_number
      ? String(job.token_number)
      : null;

  const nextRateAed =
    input.rateAmountAed !== undefined && Number.isFinite(Number(input.rateAmountAed)) && Number(input.rateAmountAed) >= 0
      ? Number(input.rateAmountAed)
      : Number(job.rate_amount_aed ?? 1550);

  const nextDriverAllowanceAed =
    input.driverAllowanceAed !== undefined &&
    Number.isFinite(Number(input.driverAllowanceAed)) &&
    Number(input.driverAllowanceAed) >= 0
      ? Number(input.driverAllowanceAed)
      : Number(job.driver_allowance_aed ?? 150);

  const nextWeightKg =
    input.weightKg !== undefined && Number.isFinite(Number(input.weightKg)) && Number(input.weightKg) > 0
      ? Number(input.weightKg)
      : Number(job.cargo_weight_kg ?? 22000);

  const nextSealNumber =
    input.sealNumber !== undefined
      ? (input.sealNumber && String(input.sealNumber).trim() ? String(input.sealNumber).trim() : null)
      : undefined;

  const nextCustomsInspection =
    input.customsInspection !== undefined ? Boolean(input.customsInspection) : Boolean(job.customs_inspection);
  const nextMunicipalityInspection =
    input.municipalityInspection !== undefined
      ? Boolean(input.municipalityInspection)
      : Boolean(job.municipality_inspection);
  const nextCpipInspection =
    input.cpipInspection !== undefined ? Boolean(input.cpipInspection) : Boolean(job.cpip_inspection);
  const nextMercInspection =
    input.mercInspection !== undefined ? Boolean(input.mercInspection) : Boolean(job.merc_inspection);
  const nextBoxcareInspection =
    input.boxcareInspection !== undefined ? Boolean(input.boxcareInspection) : Boolean(job.boxcare_inspection);

  const nextNotes =
    input.notes !== undefined
      ? (input.notes && String(input.notes).trim() ? String(input.notes).trim() : null)
      : job.notes
      ? String(job.notes)
      : null;

  const nextShippingLine = detectShippingLine(nextContainerNumber);

  // Build concise summary of changes for audit log
  const changes: string[] = [];
  if (nextContainerNumber !== oldContainerNumber) {
    changes.push(`Container: ${oldContainerNumber} → ${nextContainerNumber}`);
  }
  if (nextContainerSize !== String(job.container_size ?? '') || nextContainerType !== String(job.container_type ?? '')) {
    changes.push(`Spec: ${nextContainerSize} ${nextContainerType}`);
  }
  if (nextCustomerName !== String(job.customer_name ?? '')) {
    changes.push(`Customer: ${nextCustomerName}`);
  }
  if (nextTerminalName !== String(job.terminal_name ?? '')) {
    changes.push(`Terminal: ${nextTerminalName}`);
  }
  if (nextWarehouseName !== String(job.warehouse_name ?? '')) {
    changes.push(`Consignee: ${nextWarehouseName}`);
  }
  if (nextRateAed !== Number(job.rate_amount_aed ?? 0)) {
    changes.push(`Rate: AED ${nextRateAed}`);
  }
  if (nextDriverAllowanceAed !== Number(job.driver_allowance_aed ?? 0)) {
    changes.push(`Allowance: AED ${nextDriverAllowanceAed}`);
  }
  if (nextPriority !== String(job.priority ?? '')) {
    changes.push(`Priority: ${nextPriority}`);
  }

  // 1. Update main job row
  const nextHasInspectionHold = hasAnyDrayageInspectionFlag({
    customsInspection: nextCustomsInspection,
    municipalityInspection: nextMunicipalityInspection,
    cpipInspection: nextCpipInspection,
    mercInspection: nextMercInspection,
    boxcareInspection: nextBoxcareInspection,
  });
  const nextInspectionStatus = resolveDrayageInspectionStatus({
    inspectionStatus: job.inspection_status ? String(job.inspection_status) : null,
    customsInspection: nextCustomsInspection,
    municipalityInspection: nextMunicipalityInspection,
    cpipInspection: nextCpipInspection,
    mercInspection: nextMercInspection,
    boxcareInspection: nextBoxcareInspection,
    status: String(job.status ?? 'PENDING'),
    jobPhase: String(job.job_phase ?? 'L1'),
    jobCode: String(job.job_code ?? ''),
    trailerDetached: Boolean(job.trailer_detached),
    forceClearWhenNoFlags: true,
  });

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET container_number = $3,
            container_size = $4,
            container_type = $5,
            shipment_type = $6,
            priority = $7,
            customer_id = $8,
            customer_name = $9,
            terminal_id = $10,
            terminal_name = $11,
            warehouse_id = $12,
            warehouse_name = $13,
            do_expiry_date = $14::timestamptz,
            token_number = $15,
            pcs_token_number = COALESCE($15, pcs_token_number),
            rate_amount_aed = $16,
            driver_allowance_aed = $17,
            cargo_weight_kg = $18,
            shipping_line = $19,
            customs_inspection = $20,
            municipality_inspection = $21,
            cpip_inspection = $22,
            merc_inspection = $23,
            boxcare_inspection = $24,
            notes = $25,
            inspection_status = $26,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    input.jobId,
    input.tenantId,
    nextContainerNumber,
    nextContainerSize,
    nextContainerType,
    nextShipmentType,
    nextPriority,
    nextCustomerId,
    nextCustomerName,
    nextTerminalId,
    nextTerminalName,
    nextWarehouseId,
    nextWarehouseName,
    nextDoExpiryIso,
    nextTokenNumber,
    nextRateAed,
    nextDriverAllowanceAed,
    nextWeightKg,
    nextShippingLine,
    nextCustomsInspection,
    nextMunicipalityInspection,
    nextCpipInspection,
    nextMercInspection,
    nextBoxcareInspection,
    nextNotes,
    nextInspectionStatus,
  );

  // 2. Sync container / route metadata to any linked L1/L2 paired job
  const parentJobId = job.parent_job_id ? String(job.parent_job_id) : null;
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET container_number = $3,
            container_size = $4,
            container_type = $5,
            customer_id = $6,
            customer_name = $7,
            terminal_id = $8,
            terminal_name = $9,
            warehouse_id = $10,
            warehouse_name = $11,
            do_expiry_date = COALESCE($12::timestamptz, do_expiry_date),
            shipping_line = $13,
            updated_at = NOW()
      WHERE tenant_id = $1
        AND id <> $2
        AND (parent_job_id = $2 OR ($14::text IS NOT NULL AND id = $14::text))`,
    input.tenantId,
    input.jobId,
    nextContainerNumber,
    nextContainerSize,
    nextContainerType,
    nextCustomerId,
    nextCustomerName,
    nextTerminalId,
    nextTerminalName,
    nextWarehouseId,
    nextWarehouseName,
    nextDoExpiryIso,
    nextShippingLine,
    parentJobId,
  ).catch(() => {});

  // 3. Update linked Container record in `logistics_drayage_containers`
  const containerId = job.container_id ? String(job.container_id) : null;
  if (containerId || oldContainerNumber) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET container_number = $4,
              size = $5,
              container_type = $6,
              shipment_type = $7,
              customer_id = $8,
              customer_name = $9,
              terminal_id = $10,
              terminal_name = $11,
              warehouse_id = $12,
              warehouse_name = $13,
              do_expiry_date = COALESCE($14::timestamptz, do_expiry_date),
              discharge_date = COALESCE($15::timestamptz, discharge_date),
              seal_number = CASE WHEN $16::boolean THEN $17 ELSE seal_number END,
              weight_kg = $18,
              customs_inspection = $19,
              municipality_inspection = $20,
              cpip_inspection = $21,
              merc_inspection = $22,
              boxcare_inspection = $23,
              inspection_status = $24,
              updated_at = NOW()
        WHERE tenant_id = $1
          AND ((id = $2 AND $2 IS NOT NULL) OR UPPER(container_number) = UPPER($3))`,
      input.tenantId,
      containerId,
      oldContainerNumber,
      nextContainerNumber,
      nextContainerSize,
      nextContainerType,
      nextShipmentType,
      nextCustomerId,
      nextCustomerName,
      nextTerminalId,
      nextTerminalName,
      nextWarehouseId,
      nextWarehouseName,
      nextDoExpiryIso,
      nextDischargeIso,
      nextSealNumber !== undefined,
      nextSealNumber ?? null,
      nextWeightKg,
      nextCustomsInspection,
      nextMunicipalityInspection,
      nextCpipInspection,
      nextMercInspection,
      nextBoxcareInspection,
      nextHasInspectionHold ? nextInspectionStatus : 'CLEARED',
    ).catch(() => {});
  }

  // 3b. Optional L2 POD stage flag: applies to this job, its paired L1/L2 job and the container
  if (input.podRequired !== undefined) {
    const nextPodRequired = Boolean(input.podRequired);
    if (nextPodRequired !== Boolean(job.pod_required)) {
      changes.push(`POD Required: ${nextPodRequired ? 'Yes' : 'No'}`);
    }
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs
          SET pod_required = $3,
              updated_at = NOW()
        WHERE tenant_id = $1
          AND (id = $2 OR parent_job_id = $2 OR ($4::text IS NOT NULL AND id = $4::text))`,
      input.tenantId,
      input.jobId,
      nextPodRequired,
      parentJobId,
    );
    if (containerId || nextContainerNumber) {
      await db.$executeRawUnsafe(
        `UPDATE logistics_drayage_containers
            SET pod_required = $4,
                updated_at = NOW()
          WHERE tenant_id = $1
            AND ((id = $2 AND $2 IS NOT NULL) OR UPPER(container_number) = UPPER($3))`,
        input.tenantId,
        containerId,
        nextContainerNumber,
        nextPodRequired,
      );
    }
  }

  // 4. Sync trailer linked_container_number if container number changed
  if (nextContainerNumber !== oldContainerNumber) {
    const trailerId = job.assigned_trailer_id ? String(job.assigned_trailer_id) : null;
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_trailers
          SET linked_container_number = $4,
              updated_at = NOW()
        WHERE tenant_id = $1
          AND ((id = $2 AND $2 IS NOT NULL) OR UPPER(linked_container_number) = UPPER($3))`,
      input.tenantId,
      trailerId,
      oldContainerNumber,
      nextContainerNumber,
    ).catch(() => {});
  }

  // 5. Sync pending driver allowance if allowance or container number changed
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_allowances
        SET container_number = $3,
            route_summary = $4,
            allowance_amount_aed = CASE WHEN status = 'PENDING' THEN $5 ELSE allowance_amount_aed END,
            total_amount_aed = CASE
              WHEN status = 'PENDING' THEN
                $5 + COALESCE(port_gate_fee_aed, 0) + COALESCE(overnight_halt_aed, 0) +
                COALESCE(bogie_bonus_aed, 0) + COALESCE(street_turn_bonus_aed, 0) + COALESCE(inspection_bonus_aed, 0)
              ELSE total_amount_aed
            END
      WHERE tenant_id = $1 AND job_id = $2`,
    input.tenantId,
    input.jobId,
    nextContainerNumber,
    `${nextTerminalName} → ${nextWarehouseName}`,
    nextDriverAllowanceAed,
  ).catch(() => {});

  // 6. Record audit log entry
  const logSummary =
    changes.length > 0
      ? `Job details edited (${changes.join(' · ')})`
      : `Job details updated for ${nextContainerNumber}`;

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'JOB_EDITED', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    input.tenantId,
    input.jobId,
    String(job.job_code),
    logSummary,
    input.actor || 'dispatcher',
  ).catch(() => {});

  return {
    ok: true,
    jobId: input.jobId,
    jobCode: String(job.job_code),
    containerNumber: nextContainerNumber,
    changes,
  };
}

export async function assignDrayageJob(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    vehicleId: string;
    vehiclePlate: string;
    driverId: string;
    driverName: string;
    trailerId: string;
    trailerPlate: string;
    tokenNumber: string;
    pcsSlotStart?: string | null;
    pcsSlotEnd?: string | null;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);

  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');
  assertCoupledJobKeepsTruck(job);
  if (job.reserved_for_job_id) {
    const srcRows = await db
      .$queryRawUnsafe<Array<{ job_code: string }>>(
        `SELECT job_code FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        String(job.reserved_for_job_id),
        args.tenantId,
      )
      .catch(() => []);
    throw new Error(
      `${String(job.job_code)} is reserved as the planned next job of ${srcRows[0]?.job_code ?? 'another job'}. Clear that plan first to assign it to another truck.`,
    );
  }

  if (isDrayageL2AwaitingDispatchToken(job) && !args.tokenNumber?.trim()) {
    throw new Error(
      `${String(job.job_code || 'This L2')} is waiting for its port token: the container is in the customer's yard. Book the port token (or enter it here) before assigning a truck.`,
    );
  }
  const token = args.tokenNumber?.trim() || `DPW-TKN-${Math.floor(1000 + Math.random() * 9000)}`;
  let resolvedSlotStart: string | null = null;
  let resolvedSlotEnd: string | null = null;
  if (args.pcsSlotStart && String(args.pcsSlotStart).trim()) {
    const startDt = new Date(String(args.pcsSlotStart).trim());
    if (!Number.isNaN(startDt.getTime())) {
      resolvedSlotStart = startDt.toISOString();
      const endDt =
        args.pcsSlotEnd && String(args.pcsSlotEnd).trim()
          ? new Date(String(args.pcsSlotEnd).trim())
          : new Date(startDt.getTime() + 2 * 60 * 60 * 1000);
      resolvedSlotEnd = !Number.isNaN(endDt.getTime())
        ? endDt.toISOString()
        : new Date(startDt.getTime() + 2 * 60 * 60 * 1000).toISOString();
    }
  } else if (job.pcs_slot_start) {
    const existingStart = new Date(String(job.pcs_slot_start));
    if (!Number.isNaN(existingStart.getTime())) {
      resolvedSlotStart = existingStart.toISOString();
      const existingEnd = job.pcs_slot_end
        ? new Date(String(job.pcs_slot_end))
        : new Date(existingStart.getTime() + 2 * 60 * 60 * 1000);
      resolvedSlotEnd = !Number.isNaN(existingEnd.getTime())
        ? existingEnd.toISOString()
        : new Date(existingStart.getTime() + 2 * 60 * 60 * 1000).toISOString();
    }
  } else {
    // Default 2-hour UAE (UTC+4) gate slot window when assigning a token without an explicit slot
    const uaeNow = new Date(Date.now() + 4 * 60 * 60 * 1000);
    const uaeHour = uaeNow.getUTCHours();
    const defaultStartDt = new Date(
      Date.UTC(
        uaeNow.getUTCFullYear(),
        uaeNow.getUTCMonth(),
        uaeNow.getUTCDate(),
        uaeHour - 4,
        0,
        0,
        0,
      ),
    );
    const defaultEndDt = new Date(defaultStartDt.getTime() + 2 * 60 * 60 * 1000);
    resolvedSlotStart = defaultStartDt.toISOString();
    resolvedSlotEnd = defaultEndDt.toISOString();
  }
  const prevStatusRaw = String(job.status || '').trim();
  const prevStatus = prevStatusRaw.toUpperCase();
  const isL2AssignJob =
    String(job.job_phase || '').toUpperCase() === 'L2' ||
    isDrayageL2Code(job.job_code);
  // An L1 job at TRAILER_ATTACHED is mid-shunt (MT/FCL Reassign: the reassign tractor has coupled at the
  // ramp/yard). Attaching sets trailer_detached = false, so without this check a (re)assignment here was
  // treated as a brand-new L1 and the empty container restarted the port pickup flow.
  // L2 jobs also pass through TRAILER_ATTACHED in their own flow, so they're excluded.
  const isMidReassignShunt = !isL2AssignJob && prevStatus === 'TRAILER_ATTACHED';
  const isReassignment =
    Boolean(job.trailer_detached) ||
    isMidReassignShunt ||
    isDrayageReassignStatus(prevStatusRaw) ||
    [
      'PLACED_AT_YARD',
      'PLACED_AT_RAMP',
      'TRAILER_DETACHED',
      'CONTAINER_DETACHED',
      'REASSIGN_PLACED_AT_YARD',
      'REASSIGN_PLACED_AT_RAMP',
      'REASSIGN_TRAILER_DETACHED',
      'READY_FOR_PICKUP',
      'FCL_REASSIGN',
      'MT_REASSIGN',
      'RE-ASSIGNED',
    ].includes(prevStatus);
  const nextAssignStatus = isReassignment ? 'RE-ASSIGNED' : 'ASSIGNED';

  let resolvedPlacementLocation = job.placement_location ? String(job.placement_location).toUpperCase() : null;
  if (isReassignment) {
    if (
      prevStatus === 'PLACED_AT_YARD' ||
      prevStatus.includes('TO RAMP') ||
      prevStatus.includes('TO_RAMP') ||
      resolvedPlacementLocation === 'YARD'
    ) {
      resolvedPlacementLocation = 'YARD';
    } else if (
      prevStatus === 'PLACED_AT_RAMP' ||
      prevStatus === 'REASSIGN_PLACED_AT_RAMP' ||
      prevStatus.includes('TO YARD') ||
      prevStatus.includes('TO_YARD') ||
      resolvedPlacementLocation === 'RAMP'
    ) {
      resolvedPlacementLocation = 'RAMP';
    }
  }

  // If the assigned vehicle already has live GPS coordinates from a logged-in driver,
  // copy those coordinates onto the job immediately upon assignment.
  let liveVehLat: number | null = null;
  let liveVehLng: number | null = null;
  if (args.vehicleId) {
    const vehCoordRows = await db
      .$queryRawUnsafe<Array<{ current_lat: number | null; current_lng: number | null }>>(
        `SELECT current_lat, current_lng
           FROM vehicles
          WHERE id::text = $1 AND tenant_id::text = $2
          LIMIT 1`,
        args.vehicleId,
        args.tenantId,
      )
      .catch(() => []);
    const candLat = vehCoordRows[0]?.current_lat != null ? Number(vehCoordRows[0].current_lat) : NaN;
    const candLng = vehCoordRows[0]?.current_lng != null ? Number(vehCoordRows[0].current_lng) : NaN;
    if (!isNaN(candLat) && !isNaN(candLng) && (candLat !== 0 || candLng !== 0)) {
      liveVehLat = candLat;
      liveVehLng = candLng;
    }
  }

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = $10,
            placement_location = COALESCE($11, placement_location),
            trailer_detached = FALSE,
            assigned_vehicle_id = $3,
            assigned_vehicle_plate = $4,
            assigned_driver_id = $5,
            assigned_driver_name = $6,
            assigned_trailer_id = $7,
            assigned_trailer_plate = $8,
            token_number = $9,
            pcs_token_number = $9,
            pcs_slot_start = COALESCE($12::timestamptz, pcs_slot_start),
            pcs_slot_end = COALESCE($13::timestamptz, pcs_slot_end),
            pcs_token_status = 'BOOKED',
            current_lat = COALESCE($14::double precision, current_lat),
            current_lng = COALESCE($15::double precision, current_lng),
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    args.vehicleId,
    args.vehiclePlate,
    args.driverId,
    args.driverName,
    args.trailerId,
    args.trailerPlate,
    token,
    nextAssignStatus,
    resolvedPlacementLocation,
    resolvedSlotStart,
    resolvedSlotEnd,
    liveVehLat,
    liveVehLng,
  );

  // Update trailer operational status
  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_trailers
        SET master_status = 'IN_USE',
             operational_status = $3,
            linked_container_number = $4,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.trailerId,
    args.tenantId,
    String(job.job_phase) === 'L2' ? 'EN_ROUTE_MT' : 'LOADED_FCL',
    String(job.container_number),
  );

  // Update container linked trailer & PCS token window
  if (job.container_id) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET linked_trailer_plate = $3,
              status = $4,
              pcs_token_number = $5,
              pcs_slot_start = COALESCE($6::timestamptz, pcs_slot_start),
              pcs_slot_end = COALESCE($7::timestamptz, pcs_slot_end),
              pcs_token_status = 'BOOKED',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(job.container_id),
      args.tenantId,
      args.trailerPlate,
      String(job.job_phase) === 'L2' ? 'EMPTY_RETURN_ASSIGNED' : 'TOKEN_ASSIGNED',
      token,
      resolvedSlotStart,
      resolvedSlotEnd,
    );
  }

  // Create or update Driver Trip Allowance entry with Port Gate Fee, Bogie, Street-Turn & Inspection bonuses
  const allowanceCalc = computeDriverAllowanceComponents(job);

  const existingAlwRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM logistics_drayage_allowances WHERE job_id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );

  if (existingAlwRows.length > 0) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_allowances
          SET driver_id = $3,
              driver_name = $4,
              vehicle_plate = $5,
              route_summary = $6,
              allowance_amount_aed = $7,
              port_gate_fee_aed = $8,
              bogie_bonus_aed = $9,
              street_turn_bonus_aed = $10,
              inspection_bonus_aed = $11,
              total_amount_aed = $12
        WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING'`,
      existingAlwRows[0].id,
      args.tenantId,
      args.driverId,
      args.driverName,
      args.vehiclePlate,
      allowanceCalc.routeSummary,
      allowanceCalc.allowanceAmountAed,
      allowanceCalc.portGateFeeAed,
      allowanceCalc.bogieBonusAed,
      allowanceCalc.streetTurnBonusAed,
      allowanceCalc.inspectionBonusAed,
      allowanceCalc.totalAmountAed,
    );
  } else {
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_allowances (
        id, tenant_id, job_id, job_code, driver_id, driver_name, vehicle_plate,
        container_number, trip_phase, route_summary, allowance_amount_aed, port_gate_fee_aed,
        overnight_halt_aed, bogie_bonus_aed, street_turn_bonus_aed, inspection_bonus_aed,
        total_amount_aed, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'PENDING')`,
      `alw-${crypto.randomUUID().slice(0, 12)}`,
      args.tenantId,
      args.jobId,
      String(job.job_code),
      args.driverId,
      args.driverName,
      args.vehiclePlate,
      String(job.container_number),
      String(job.job_phase ?? 'L1'),
      allowanceCalc.routeSummary,
      allowanceCalc.allowanceAmountAed,
      allowanceCalc.portGateFeeAed,
      allowanceCalc.overnightHaltAed,
      allowanceCalc.bogieBonusAed,
      allowanceCalc.streetTurnBonusAed,
      allowanceCalc.inspectionBonusAed,
      allowanceCalc.totalAmountAed,
    );
  }

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    nextAssignStatus,
    '',
    args.actor || 'dispatcher',
  );

  // Automatically dispatch Customer & Client tracking links upon Vehicle & Driver Assignment (ASSIGNED status)
  await dispatchDrayageCustomerMilestoneAlert(db, {
    tenantId: args.tenantId,
    jobId: args.jobId,
    milestoneStatus: nextAssignStatus,
    triggerSource: 'AUTO_STAGE_TRANSITION',
  }).catch((err) => {
    console.warn('[assignDrayageJob] milestone alert warning:', err);
  });

  return {
    ok: true,
    tokenNumber: token,
    pcsSlotStart: resolvedSlotStart,
    pcsSlotEnd: resolvedSlotEnd,
  };
}

export async function appendDrayageItineraryLeg(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    legType: string;
    pickupLocation: string;
    dropoffLocation: string;
    rateAed: number;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Job not found');

  const addedRate = Math.max(0, Number(args.rateAed ?? 250));
  const currentNotes = job.notes ? String(job.notes) : '';
  const legNote = `[Leg: ${args.legType} | ${args.pickupLocation} → ${args.dropoffLocation} | +AED ${addedRate}]`;
  const updatedNotes = currentNotes ? `${currentNotes}\n${legNote}` : legNote;

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET rate_amount_aed = rate_amount_aed + $3,
            notes = $4,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    addedRate,
    updatedNotes,
  );

  await recordDrayageStatusLog(db, {
    tenantId: args.tenantId,
    jobId: args.jobId,
    jobCode: String(job.job_code),
    status: `LEG_${args.legType}`,
    notes: `Appended ${args.legType}: ${args.pickupLocation} → ${args.dropoffLocation} (+AED ${addedRate})`,
    actor: 'Dispatch Console',
  });

  return { ok: true, addedRateAed: addedRate };
}

export async function acknowledgeDrayageAlert(
  db: DrayageDbClient,
  args: { tenantId: string; alertKey: string },
) {
  await ensureDrayageSchema(db);
  const id = `ack-${crypto.createHash('sha256').update(args.tenantId).digest('hex').slice(0, 12)}-${args.alertKey}`;
  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_alerts (id, tenant_id, alert_key, acknowledged, updated_at)
     VALUES ($1, $2, $3, TRUE, NOW())
     ON CONFLICT (id) DO UPDATE SET acknowledged = TRUE, updated_at = NOW() WHERE logistics_drayage_alerts.tenant_id = EXCLUDED.tenant_id`,
    id,
    args.tenantId,
    args.alertKey,
  );
  return { ok: true };
}

export async function extendContainerDeliveryOrder(
  db: DrayageDbClient,
  args: { tenantId: string; containerId: string; daysToAdd?: number },
) {
  await ensureDrayageSchema(db);
  const days = Math.max(1, Number(args.daysToAdd ?? 3));
  const newExpiryIso = new Date(Date.now() + days * 86400000).toISOString();

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_containers
        SET do_expiry_date = $3::timestamptz,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.containerId,
    args.tenantId,
    newExpiryIso,
  );

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET do_expiry_date = $3::timestamptz,
            updated_at = NOW()
      WHERE container_id = $1 AND tenant_id = $2`,
    args.containerId,
    args.tenantId,
    newExpiryIso,
  );

  await acknowledgeDrayageAlert(db, {
    tenantId: args.tenantId,
    alertKey: `do-exp-${args.containerId}`,
  });

  return { ok: true, newDoExpiryDate: newExpiryIso };
}
