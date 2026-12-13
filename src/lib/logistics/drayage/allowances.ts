/**
 * Port & Drayage — Driver allowances, expense receipts and payouts.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient } from './types';
import { ensureDrayageSchema, purgeLegacySampleDrayageRecords } from './shared';

export function computeDriverAllowanceComponents(job: Record<string, unknown>) {
  const allowanceAmountAed = Number(job.driver_allowance_aed ?? 150);
  const notes = String(job.notes ?? '');
  const status = String(job.status ?? '');
  const phase = String(job.job_phase ?? 'L1');

  // Port Gate Pass Fee defaults to 0 AED (decided by the operations team)
  const portGateFeeAed = 0;

  // Efficiency & Inspection bonuses default to 0 AED (configured per item by the operations team)
  const isBogie = Boolean(job.bogie_job_id) || notes.toLowerCase().includes('bogie');
  const bogieBonusAed = 0;

  const isStreetTurn =
    Boolean(job.street_turn_job_id) ||
    status === 'STREET_TURNED' ||
    notes.toLowerCase().includes('street-turn') ||
    notes.toLowerCase().includes('street turn');
  const streetTurnBonusAed = 0;

  const inspectionBonusAed = 0;
  const overnightHaltAed = 0;

  const totalAmountAed =
    allowanceAmountAed +
    portGateFeeAed +
    bogieBonusAed +
    streetTurnBonusAed +
    inspectionBonusAed +
    overnightHaltAed;

  let routeSummary =
    phase === 'L2'
      ? `${job.warehouse_name} → ${job.terminal_name} (Empty Return)`
      : `${job.terminal_name} → ${job.warehouse_name}`;
  if (isStreetTurn) {
    routeSummary = `${job.warehouse_name} ⇄ Inland Street-Turn → ${job.terminal_name}`;
  } else if (isBogie) {
    routeSummary = `${job.terminal_name} → ${job.warehouse_name} (2x20FT Bogie)`;
  }

  return {
    allowanceAmountAed,
    portGateFeeAed,
    overnightHaltAed,
    bogieBonusAed,
    streetTurnBonusAed,
    inspectionBonusAed,
    totalAmountAed,
    routeSummary,
  };
}

export async function calculateMissingAllowances(db: DrayageDbClient, tenantId: string) {
  await ensureDrayageSchema(db);
  await purgeLegacySampleDrayageRecords(db, tenantId);

  // Also remove any PENDING allowances whose assigned driver or job no longer exists
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_allowances a
      WHERE a.tenant_id = $1
        AND a.status = 'PENDING'
        AND (
          NOT EXISTS (
            SELECT 1 FROM logistics_drayage_jobs j
             WHERE j.id = a.job_id AND j.tenant_id = a.tenant_id
          )
          OR NOT EXISTS (
            SELECT 1 FROM drivers d
             WHERE d.id::text = a.driver_id
               AND d.tenant_id = a.tenant_id
               AND d.deleted_at IS NULL
               AND COALESCE(d.status, 'ACTIVE') = 'ACTIVE'
          )
        )`,
    tenantId,
  ).catch(() => {});

  const jobsWithoutAllowance = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT j.*
       FROM logistics_drayage_jobs j
       INNER JOIN drivers d
         ON d.id::text = j.assigned_driver_id
        AND d.tenant_id = j.tenant_id
        AND d.deleted_at IS NULL
        AND COALESCE(d.status, 'ACTIVE') = 'ACTIVE'
       LEFT JOIN logistics_drayage_allowances a
         ON a.job_id = j.id AND a.tenant_id = j.tenant_id
      WHERE j.tenant_id = $1
        AND j.assigned_driver_id IS NOT NULL
        AND j.job_code NOT IN (
          'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
          'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
          'DRY-EXP-1001'
        )
        AND a.id IS NULL`,
    tenantId,
  );

  let createdCount = 0;
  for (const job of jobsWithoutAllowance) {
    const calc = computeDriverAllowanceComponents(job);

    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_allowances (
        id, tenant_id, job_id, job_code, driver_id, driver_name, vehicle_plate,
        container_number, trip_phase, route_summary, allowance_amount_aed, port_gate_fee_aed,
        overnight_halt_aed, bogie_bonus_aed, street_turn_bonus_aed, inspection_bonus_aed,
        total_amount_aed, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'PENDING')`,
      `alw-${crypto.randomUUID().slice(0, 12)}`,
      tenantId,
      String(job.id),
      String(job.job_code),
      String(job.assigned_driver_id),
      String(job.assigned_driver_name ?? 'Assigned Driver'),
      job.assigned_vehicle_plate ? String(job.assigned_vehicle_plate) : null,
      String(job.container_number),
      String(job.job_phase ?? 'L1'),
      calc.routeSummary,
      calc.allowanceAmountAed,
      calc.portGateFeeAed,
      calc.overnightHaltAed,
      calc.bogieBonusAed,
      calc.streetTurnBonusAed,
      calc.inspectionBonusAed,
      calc.totalAmountAed,
    );
    createdCount++;
  }

  return { ok: true, createdCount, syncedCount: 0 };
}

export async function adjustDriverAllowance(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    allowanceId: string;
    allowanceAmountAed: number;
    portGateFeeAed: number;
    overnightHaltAed: number;
    bogieBonusAed: number;
    streetTurnBonusAed: number;
    inspectionBonusAed: number;
    adjustmentNotes?: string | null;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);
  const totalAmountAed =
    Number(args.allowanceAmountAed || 0) +
    Number(args.portGateFeeAed || 0) +
    Number(args.overnightHaltAed || 0) +
    Number(args.bogieBonusAed || 0) +
    Number(args.streetTurnBonusAed || 0) +
    Number(args.inspectionBonusAed || 0);

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_allowances
        SET allowance_amount_aed = $3,
            port_gate_fee_aed = $4,
            overnight_halt_aed = $5,
            bogie_bonus_aed = $6,
            street_turn_bonus_aed = $7,
            inspection_bonus_aed = $8,
            total_amount_aed = $9,
            adjustment_notes = $10
      WHERE id = $1 AND tenant_id = $2`,
    args.allowanceId,
    args.tenantId,
    Number(args.allowanceAmountAed || 0),
    Number(args.portGateFeeAed || 0),
    Number(args.overnightHaltAed || 0),
    Number(args.bogieBonusAed || 0),
    Number(args.streetTurnBonusAed || 0),
    Number(args.inspectionBonusAed || 0),
    totalAmountAed,
    args.adjustmentNotes ? String(args.adjustmentNotes).trim() : null,
  );

  return {
    ok: true,
    allowanceId: args.allowanceId,
    totalAmountAed,
  };
}

export async function submitDriverExpenseReceipt(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    driverName?: string;
    receiptCategory:
      | 'PORT_GATE_PASS'
      | 'WEIGHBRIDGE_SLIP'
      | 'CUSTOMS_INSPECTION'
      | 'TIRE_ROADSIDE_REPAIR'
      | 'TOLL_SALIK_DARB'
      | 'OVERNIGHT_HALT'
      | string;
    receiptLabel: string;
    amountAed: number;
    receiptNumber?: string;
    notes?: string;
    receiptPhotoUrl?: string | null;
    voiceNoteDataUrl?: string | null;
    voiceNoteDurationSec?: number;
  },
) {
  await ensureDrayageSchema(db);

  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) {
    throw new Error('Assigned drayage job not found');
  }

  let alwRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_allowances WHERE job_id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );

  if (alwRows.length === 0) {
    const calc = computeDriverAllowanceComponents(job);
    const newAlwId = `alw-${crypto.randomUUID().slice(0, 12)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_allowances (
        id, tenant_id, job_id, job_code, driver_id, driver_name, vehicle_plate,
        container_number, trip_phase, route_summary, allowance_amount_aed, port_gate_fee_aed,
        overnight_halt_aed, bogie_bonus_aed, street_turn_bonus_aed, inspection_bonus_aed,
        total_amount_aed, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'PENDING')`,
      newAlwId,
      args.tenantId,
      String(job.id),
      String(job.job_code),
      String(job.assigned_driver_id ?? 'DRV-MOBILE'),
      String(args.driverName || job.assigned_driver_name || 'Assigned Driver'),
      job.assigned_vehicle_plate ? String(job.assigned_vehicle_plate) : null,
      String(job.container_number),
      String(job.job_phase ?? 'L1'),
      calc.routeSummary,
      calc.allowanceAmountAed,
      calc.portGateFeeAed,
      calc.overnightHaltAed,
      calc.bogieBonusAed,
      calc.streetTurnBonusAed,
      calc.inspectionBonusAed,
      calc.totalAmountAed,
    );
    alwRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_allowances WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      newAlwId,
      args.tenantId,
    );
  }

  const alw = alwRows[0];
  const allowanceId = String(alw.id);
  const amount = Math.max(0, Number(args.amountAed || 0));
  const category = String(args.receiptCategory || 'PORT_GATE_PASS').toUpperCase();
  const label = String(args.receiptLabel || 'Port Gate Pass Receipt').trim();

  let portGateFeeAed = Number(alw.port_gate_fee_aed || 0);
  let overnightHaltAed = Number(alw.overnight_halt_aed || 0);
  let inspectionBonusAed = Number(alw.inspection_bonus_aed || 0);
  const allowanceAmountAed = Number(alw.allowance_amount_aed || 150);
  const bogieBonusAed = Number(alw.bogie_bonus_aed || 0);
  const streetTurnBonusAed = Number(alw.street_turn_bonus_aed || 0);

  if (category === 'PORT_GATE_PASS') {
    portGateFeeAed += amount;
  } else if (category === 'OVERNIGHT_HALT') {
    overnightHaltAed += amount;
  } else {
    inspectionBonusAed += amount;
  }

  const totalAmountAed =
    allowanceAmountAed +
    portGateFeeAed +
    overnightHaltAed +
    bogieBonusAed +
    streetTurnBonusAed +
    inspectionBonusAed;

  // Parse existing [ITEMS:...] and [RECEIPTS:...] from adjustment_notes
  const rawNotes = String(alw.adjustment_notes || '');
  const itemsRe = /\s*\[ITEMS:(\[[\s\S]*?\])\]/;
  const receiptsRe = /\s*\[RECEIPTS:(\[[\s\S]*?\])\]/;

  let existingItems: Array<Record<string, unknown>> = [];
  const itemsMatch = rawNotes.match(itemsRe);
  if (itemsMatch && itemsMatch[1]) {
    try {
      const parsed = JSON.parse(itemsMatch[1]);
      if (Array.isArray(parsed)) existingItems = parsed;
    } catch {
      existingItems = [];
    }
  }

  let existingReceipts: Array<Record<string, unknown>> = [];
  const receiptsMatch = rawNotes.match(receiptsRe);
  if (receiptsMatch && receiptsMatch[1]) {
    try {
      const parsed = JSON.parse(receiptsMatch[1]);
      if (Array.isArray(parsed)) existingReceipts = parsed;
    } catch {
      existingReceipts = [];
    }
  }

  const receiptId = `rcpt-${Date.now().toString(36)}`;
  if (category !== 'PORT_GATE_PASS' && category !== 'OVERNIGHT_HALT' && amount > 0) {
    existingItems.push({
      id: receiptId,
      category: category === 'CUSTOMS_INSPECTION' ? 'CUSTOMS_BAY' : 'CUSTOM',
      label,
      amountAed: amount,
    });
  }

  const newReceiptEntry = {
    id: receiptId,
    category,
    label,
    amountAed: amount,
    receiptNumber: args.receiptNumber ? String(args.receiptNumber).trim() : '',
    notes: args.notes ? String(args.notes).trim() : '',
    receiptPhotoUrl: args.receiptPhotoUrl || null,
    voiceNoteDataUrl: args.voiceNoteDataUrl || null,
    voiceNoteDurationSec: Number(args.voiceNoteDurationSec || 0),
    driverName: String(args.driverName || job.assigned_driver_name || 'Assigned Driver'),
    submittedAt: new Date().toISOString(),
  };
  existingReceipts.push(newReceiptEntry);

  const cleanHumanNotes = rawNotes
    .replace(itemsRe, '')
    .replace(receiptsRe, '')
    .trim();
  const receiptHumanLine = `Driver Receipt (${label}: AED ${amount}${args.receiptNumber ? ` #${args.receiptNumber}` : ''}${args.notes ? ` - ${args.notes}` : ''}${args.voiceNoteDataUrl ? ' + Voice Note' : ''})`;
  const mergedHuman = cleanHumanNotes
    ? `${cleanHumanNotes} | ${receiptHumanLine}`
    : receiptHumanLine;

  const itemsTag = existingItems.length > 0 ? ` [ITEMS:${JSON.stringify(existingItems)}]` : '';
  const receiptsTag = ` [RECEIPTS:${JSON.stringify(existingReceipts)}]`;
  const finalAdjustmentNotes = `${mergedHuman}${itemsTag}${receiptsTag}`.trim();

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_allowances
        SET port_gate_fee_aed = $3,
            overnight_halt_aed = $4,
            inspection_bonus_aed = $5,
            total_amount_aed = $6,
            adjustment_notes = $7
      WHERE id = $1 AND tenant_id = $2`,
    allowanceId,
    args.tenantId,
    portGateFeeAed,
    overnightHaltAed,
    inspectionBonusAed,
    totalAmountAed,
    finalAdjustmentNotes,
  );

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, 'DRIVER_EXPENSE_RECEIPT', $5, $6)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    `${receiptHumanLine} synced to Driver Payments Approval Ledger.`,
    String(args.driverName || job.assigned_driver_name || 'Driver Mobile App'),
  );

  return {
    ok: true,
    allowanceId,
    receipt: newReceiptEntry,
    totalAmountAed,
  };
}

export async function settleDriverAllowancesPayout(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    allowanceIds: string[];
    paymentMethod: 'WPS_PAYROLL' | 'BANK_TRANSFER' | 'FUEL_CASH_CARD' | 'DRIVER_WALLET' | string;
    paymentRef?: string;
    notes?: string;
    actor?: string;
  },
) {
  await ensureDrayageSchema(db);
  if (!args.allowanceIds || args.allowanceIds.length === 0) {
    throw new Error('At least one allowance must be selected for settlement');
  }

  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix =
    args.paymentMethod === 'WPS_PAYROLL'
      ? 'WPS'
      : args.paymentMethod === 'BANK_TRANSFER'
      ? 'BNK'
      : args.paymentMethod === 'FUEL_CASH_CARD'
      ? 'CRD'
      : 'WLT';
  const batchRef =
    args.paymentRef && args.paymentRef.trim()
      ? args.paymentRef.trim().toUpperCase()
      : `${prefix}-${dateStr}-${Math.floor(1000 + Math.random() * 9000)}`;

  let totalSettledAed = 0;
  let settledCount = 0;

  for (const id of args.allowanceIds) {
    const rows = await db.$queryRawUnsafe<Array<{ total_amount_aed: number }>>(
      `SELECT total_amount_aed FROM logistics_drayage_allowances WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      id,
      args.tenantId,
    );
    if (rows.length === 0) continue;
    totalSettledAed += Number(rows[0].total_amount_aed ?? 0);

    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_allowances
          SET status = 'PAID',
              payment_ref = $3,
              payment_method = $4,
              paid_at = NOW(),
              paid_by = $5,
              approved_by = COALESCE(approved_by, $5),
              approved_at = COALESCE(approved_at, NOW()),
              adjustment_notes = CASE WHEN $6::text IS NOT NULL AND $6::text != '' THEN COALESCE(adjustment_notes || ' | ', '') || $6::text ELSE adjustment_notes END
        WHERE id = $1 AND tenant_id = $2`,
      id,
      args.tenantId,
      batchRef,
      args.paymentMethod || 'WPS_PAYROLL',
      args.actor || 'Finance Settlement Desk',
      args.notes ? String(args.notes).trim() : null,
    );
    settledCount++;
  }

  return {
    ok: true,
    settledCount,
    totalSettledAed,
    paymentRef: batchRef,
    paymentMethod: args.paymentMethod || 'WPS_PAYROLL',
    paidAt: new Date().toISOString(),
  };
}
