/**
 * Server-side PostgreSQL repository for Field Service Management Enterprise Integrations
 * (Phase 2B — PR 8):
 *   1. Finance AR Auto-Invoice Push (`service_case_costs` -> `finance_invoices` with UAE 5% VAT)
 *   2. Per-Tenant SHA-256 Ingestion Key Management (`fsm_ingestion_keys`)
 *   3. IoT / BMS Alert Ingestion with Asset Auto-Match & Storm Deduplication (`fsm_ingestion_events`)
 *   4. Inbound Email-to-Ticket Parser with Reply Threading & Customer Auto-Match
 */

import crypto from 'crypto';
import type { TxClient } from '@/lib/rls';
import { createServiceTicket } from './create-ticket';
import { listEnabledTicketTypes } from './catalogue';
import { WorkforceError } from './workforce-db';
import {
  buildFsmArInvoicePreview,
  normalizeIotAlertPayload,
  parseInboundEmailPayload,
} from './route-optimizer';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(v: unknown, label: string): string {
  const s = String(v ?? '').trim();
  if (!UUID_RE.test(s)) throw new WorkforceError(`Invalid ${label} ID.`, 400);
  return s;
}

export function hashIngestionKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
}

// ── Types ────────────────────────────────────────────────────────────────────

export type IngestionSourceType = 'IOT_BMS' | 'INBOUND_EMAIL';

export interface FsmIngestionKeyRecord {
  id: string;
  tenantId: string;
  sourceType: IngestionSourceType;
  name: string;
  keyPrefix: string;
  defaultTicketType: string;
  defaultPriority: string;
  dedupWindowMins: number;
  isActive: boolean;
  lastUsedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface FsmIngestionEventRecord {
  id: string;
  sourceType: 'IOT_BMS' | 'INBOUND_EMAIL' | 'FINANCE_AR_PUSH';
  dedupKey: string | null;
  externalRef: string | null;
  senderOrDevice: string | null;
  subjectOrAlarm: string | null;
  severity: string | null;
  matchedAssetId: string | null;
  matchedCustomerId: string | null;
  ticketId: string | null;
  ticketReadableId: string | null;
  financeInvoiceId: string | null;
  outcome: string;
  errorMessage: string | null;
  createdAt: string;
}

export interface InvoiceableFsmTicket {
  ticketId: string;
  ticketReadableId: string | null;
  ticketTitle: string;
  ticketStatus: string;
  customerId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  pendingLineCount: number;
  subtotal: number;
  vatAmount: number;
  totalAmount: number;
  currency: string;
  lines: Array<{
    id: string;
    costType: string;
    amount: number;
    notes: string | null;
  }>;
}

// ── 1. Finance AR Auto-Invoice Push ──────────────────────────────────────────

export async function listInvoiceableTickets(
  tx: TxClient,
  tenantId: string,
): Promise<InvoiceableFsmTicket[]> {
  const rows = await tx.$queryRawUnsafe<
    Array<{
      cost_id: string;
      ticket_id: string;
      readable_id: string | null;
      title: string;
      status: string;
      customer_id: string | null;
      customer_name: string | null;
      customer_email: string | null;
      customer_phone: string | null;
      cost_type: string;
      estimated_amount: string | number;
      approved_amount: string | number;
      actual_amount: string | number;
      currency: string;
      notes: string | null;
    }>
  >(
    `SELECT c.id::text AS cost_id,
            c.ticket_id::text,
            st.readable_id,
            st.title,
            st.status,
            to_jsonb(st) ->> 'customer_id' AS customer_id,
            COALESCE(cu.name_en, st.requestor_name, 'Field Service Customer') AS customer_name,
            to_jsonb(cu) ->> 'email' AS customer_email,
            to_jsonb(cu) ->> 'phone' AS customer_phone,
            c.cost_type,
            c.estimated_amount,
            c.approved_amount,
            c.actual_amount,
            c.currency,
            c.notes
       FROM service_case_costs c
       JOIN service_tickets st ON st.id = c.ticket_id AND st.tenant_id = c.tenant_id AND st.deleted_at IS NULL
       LEFT JOIN customers cu ON cu.id = (to_jsonb(st) ->> 'customer_id') AND cu.tenant_id = c.tenant_id
      WHERE c.tenant_id = $1
        AND c.payer_type = 'CUSTOMER'
        AND c.customer_recharge_status = 'PENDING'
      ORDER BY c.created_at DESC
      LIMIT 250`,
    tenantId,
  );

  const grouped = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = grouped.get(r.ticket_id) ?? [];
    list.push(r);
    grouped.set(r.ticket_id, list);
  }

  const out: InvoiceableFsmTicket[] = [];
  for (const [ticketId, ticketLines] of grouped.entries()) {
    const first = ticketLines[0];
    const preview = buildFsmArInvoicePreview(
      ticketLines.map((l) => ({
        id: l.cost_id,
        costType: l.cost_type,
        actualAmount: Number(l.actual_amount ?? 0),
        approvedAmount: Number(l.approved_amount ?? 0),
        estimatedAmount: Number(l.estimated_amount ?? 0),
        notes: l.notes,
      })),
      5,
    );
    if (preview.items.length === 0) continue;

    out.push({
      ticketId,
      ticketReadableId: first.readable_id,
      ticketTitle: first.title,
      ticketStatus: first.status,
      customerId: first.customer_id,
      customerName: first.customer_name || 'Field Service Customer',
      customerEmail: first.customer_email,
      customerPhone: first.customer_phone,
      pendingLineCount: preview.items.length,
      subtotal: preview.subtotal,
      vatAmount: preview.vatAmount,
      totalAmount: preview.totalAmount,
      currency: first.currency || 'AED',
      lines: preview.items.map((it) => ({
        id: it.costLineId,
        costType: it.costType,
        amount: it.unitPrice,
        notes: it.description,
      })),
    });
  }

  return out;
}

export async function pushTicketCostsToFinanceAr(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<{
  invoiceId: string;
  invoiceNumber: string;
  subtotal: number;
  vatAmount: number;
  totalAmount: number;
  currency: string;
  linesInvoiced: number;
}> {
  const ticketId = assertUuid(body.ticketId, 'ticket');
  const vatRate = body.vatRate !== undefined ? Number(body.vatRate) : 5;
  const dueDays = Math.max(0, Math.min(180, Math.floor(Number(body.dueDays ?? 30) || 30)));
  const extraNotes = body.notes ? String(body.notes).trim().slice(0, 500) : null;

  const candidates = await listInvoiceableTickets(tx, tenantId);
  const ticket = candidates.find((c) => c.ticketId === ticketId);
  if (!ticket || ticket.lines.length === 0) {
    throw new WorkforceError('No pending customer-chargeable cost lines found on this ticket.', 404);
  }

  const preview = buildFsmArInvoicePreview(
    ticket.lines.map((l) => ({
      id: l.id,
      costType: l.costType,
      actualAmount: l.amount,
      approvedAmount: l.amount,
      estimatedAmount: l.amount,
      notes: l.notes,
    })),
    Number.isFinite(vatRate) ? vatRate : 5,
  );

  const prefix = `INV-FSM-${new Date().toISOString().slice(0, 7).replace('-', '')}`;
  const [seqRow] = await tx.$queryRawUnsafe<Array<{ seq: string | number | null }>>(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(invoice_number FROM '^INV-FSM-[0-9]{6}-([0-9]+)') AS INTEGER)), 0) AS seq
       FROM finance_invoices
      WHERE tenant_id = $1 AND invoice_number ~ $2`,
    tenantId,
    `^${prefix}-[0-9]+`,
  ).catch(() => [{ seq: 0 }]);
  const seq = String(Number(seqRow?.seq ?? 0) + 1).padStart(4, '0');
  const rnd = crypto.randomBytes(2).toString('hex').toUpperCase();
  const invoiceNumber = `${prefix}-${seq}-${rnd}`;

  const issueDate = new Date().toISOString().slice(0, 10);
  const dueDateObj = new Date();
  dueDateObj.setUTCDate(dueDateObj.getUTCDate() + dueDays);
  const dueDate = dueDateObj.toISOString().slice(0, 10);

  const lineItemsJson = preview.items.map((it) => ({
    description: it.description,
    qty: it.qty,
    unitPrice: it.unitPrice,
    taxCategoryCode: preview.vatRate > 0 ? 'S' : 'Z',
    vatRatePercent: preview.vatRate,
    costLineId: it.costLineId,
    costType: it.costType,
  }));

  const [inv] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO finance_invoices (
       invoice_number, client_name, client_email, client_phone,
       service_type, module, description, line_items,
       subtotal, discount_amount, vat_rate, vat_amount, total_amount,
       currency, issue_date, due_date, notes,
       reference_id, reference_type, created_by, source_payload, tenant_id
     ) VALUES (
       $1, $2, $3, $4,
       'FIELD_SERVICE', 'SERVICE_TICKETS', $5, $6::jsonb,
       $7, 0, $8, $9, $10,
       $11, $12::date, $13::date, $14,
       $15::uuid, 'SERVICE_TICKET', $16, $17::jsonb, $18
     ) RETURNING id::text`,
    invoiceNumber,
    ticket.customerName,
    ticket.customerEmail,
    ticket.customerPhone,
    `Field Service Billing — ${ticket.ticketReadableId ?? ticket.ticketId.slice(0, 8)}: ${ticket.ticketTitle}`,
    JSON.stringify(lineItemsJson),
    preview.subtotal,
    preview.vatRate,
    preview.vatAmount,
    preview.totalAmount,
    ticket.currency,
    issueDate,
    dueDate,
    extraNotes ?? `Auto-generated from FSM cost ledger (${preview.items.length} line item(s)).`,
    ticket.ticketId,
    actor,
    JSON.stringify({
      source: 'FSM_AR_AUTO_PUSH',
      ticketId: ticket.ticketId,
      ticketReadableId: ticket.ticketReadableId,
      customerId: ticket.customerId,
      peppolStatus: 'READY',
    }),
    tenantId,
  );

  const costLineIds = preview.items.map((i) => i.costLineId);
  await tx.$executeRawUnsafe(
    `UPDATE service_case_costs
        SET customer_recharge_status = 'INVOICED',
            invoice_reference = $3,
            updated_at = NOW()
      WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    tenantId,
    costLineIds,
    invoiceNumber,
  );

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_ingestion_events (
       tenant_id, source_type, external_ref, sender_or_device, subject_or_alarm,
       matched_customer_id, ticket_id, finance_invoice_id, outcome, payload_summary
     ) VALUES ($1, 'FINANCE_AR_PUSH', $2, $3, $4, $5, $6::uuid, $7, 'INVOICED', $8::jsonb)`,
    tenantId,
    invoiceNumber,
    ticket.customerName,
    ticket.ticketTitle,
    ticket.customerId,
    ticket.ticketId,
    inv.id,
    JSON.stringify({
      subtotal: preview.subtotal,
      vatAmount: preview.vatAmount,
      totalAmount: preview.totalAmount,
      currency: ticket.currency,
      linesInvoiced: costLineIds.length,
    }),
  );

  return {
    invoiceId: inv.id,
    invoiceNumber,
    subtotal: preview.subtotal,
    vatAmount: preview.vatAmount,
    totalAmount: preview.totalAmount,
    currency: ticket.currency,
    linesInvoiced: costLineIds.length,
  };
}

// ── 2. Ingestion API Key Management ──────────────────────────────────────────

export async function listIngestionKeys(
  tx: TxClient,
  tenantId: string,
): Promise<FsmIngestionKeyRecord[]> {
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      tenant_id: string;
      source_type: string;
      name: string;
      key_prefix: string;
      default_ticket_type: string;
      default_priority: string;
      dedup_window_mins: number;
      is_active: boolean;
      last_used_at: string | null;
      created_by: string | null;
      created_at: string;
    }>
  >(
    `SELECT id::text, tenant_id, source_type, name, key_prefix,
            default_ticket_type, default_priority, dedup_window_mins,
            is_active, last_used_at::text, created_by, created_at::text
       FROM fsm_ingestion_keys
      WHERE tenant_id = $1 AND deleted_at IS NULL
      ORDER BY created_at DESC`,
    tenantId,
  );

  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    sourceType: r.source_type as IngestionSourceType,
    name: r.name,
    keyPrefix: r.key_prefix,
    defaultTicketType: r.default_ticket_type,
    defaultPriority: r.default_priority,
    dedupWindowMins: Number(r.dedup_window_mins ?? 60),
    isActive: r.is_active,
    lastUsedAt: r.last_used_at,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

export async function createIngestionKey(
  tx: TxClient,
  tenantId: string,
  actor: string,
  body: Record<string, unknown>,
): Promise<{ key: FsmIngestionKeyRecord; rawSecret: string }> {
  const sourceType = String(body.sourceType ?? 'IOT_BMS').toUpperCase();
  if (sourceType !== 'IOT_BMS' && sourceType !== 'INBOUND_EMAIL') {
    throw new WorkforceError('sourceType must be IOT_BMS or INBOUND_EMAIL.', 400);
  }
  const name = String(body.name ?? '').trim().slice(0, 120);
  if (!name) throw new WorkforceError('Integration key name is required.', 400);

  const defaultTicketType = String(body.defaultTicketType ?? 'MAINTENANCE').trim().toUpperCase().slice(0, 60);
  const defaultPriority = ['Critical', 'High', 'Medium', 'Low'].includes(String(body.defaultPriority ?? ''))
    ? String(body.defaultPriority)
    : 'High';
  const dedupWindowMins = Math.max(0, Math.min(1440, Math.floor(Number(body.dedupWindowMins ?? 60) || 60)));

  const prefixTag = sourceType === 'IOT_BMS' ? 'f360_iot' : 'f360_eml';
  const rawSecret = `${prefixTag}_${crypto.randomBytes(24).toString('hex')}`;
  const keyPrefix = `${rawSecret.slice(0, 14)}...`;
  const keyHash = hashIngestionKey(rawSecret);

  const [ins] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO fsm_ingestion_keys (
       tenant_id, source_type, name, key_prefix, key_hash,
       default_ticket_type, default_priority, dedup_window_mins, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id::text`,
    tenantId,
    sourceType,
    name,
    keyPrefix,
    keyHash,
    defaultTicketType,
    defaultPriority,
    dedupWindowMins,
    actor,
  );

  const key = (await listIngestionKeys(tx, tenantId)).find((k) => k.id === ins.id);
  if (!key) throw new WorkforceError('Failed to hydrate created ingestion key.', 500);
  return { key, rawSecret };
}

export async function revokeIngestionKey(tx: TxClient, tenantId: string, keyId: string): Promise<void> {
  const id = assertUuid(keyId, 'ingestion key');
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_ingestion_keys
        SET is_active = FALSE, deleted_at = NOW(), updated_at = NOW()
      WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    id,
  );
  if (count === 0) throw new WorkforceError('Ingestion key not found.', 404);
}

export async function listIngestionEvents(
  tx: TxClient,
  tenantId: string,
  limit = 60,
): Promise<FsmIngestionEventRecord[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      source_type: string;
      dedup_key: string | null;
      external_ref: string | null;
      sender_or_device: string | null;
      subject_or_alarm: string | null;
      severity: string | null;
      matched_asset_id: string | null;
      matched_customer_id: string | null;
      ticket_id: string | null;
      ticket_readable_id: string | null;
      finance_invoice_id: string | null;
      outcome: string;
      error_message: string | null;
      created_at: string;
    }>
  >(
    `SELECT e.id::text, e.source_type, e.dedup_key, e.external_ref,
            e.sender_or_device, e.subject_or_alarm, e.severity,
            e.matched_asset_id::text, e.matched_customer_id,
            e.ticket_id::text, st.readable_id AS ticket_readable_id,
            e.finance_invoice_id, e.outcome, e.error_message, e.created_at::text
       FROM fsm_ingestion_events e
       LEFT JOIN service_tickets st ON st.id = e.ticket_id AND st.tenant_id = e.tenant_id
      WHERE e.tenant_id = $1
      ORDER BY e.created_at DESC
      LIMIT $2`,
    tenantId,
    safeLimit,
  );

  return rows.map((r) => ({
    id: r.id,
    sourceType: r.source_type as FsmIngestionEventRecord['sourceType'],
    dedupKey: r.dedup_key,
    externalRef: r.external_ref,
    senderOrDevice: r.sender_or_device,
    subjectOrAlarm: r.subject_or_alarm,
    severity: r.severity,
    matchedAssetId: r.matched_asset_id,
    matchedCustomerId: r.matched_customer_id,
    ticketId: r.ticket_id,
    ticketReadableId: r.ticket_readable_id,
    financeInvoiceId: r.finance_invoice_id,
    outcome: r.outcome,
    errorMessage: r.error_message,
    createdAt: r.created_at,
  }));
}

async function resolveEnabledTicketType(tenantId: string, preferred: string): Promise<string> {
  const enabled = await listEnabledTicketTypes(tenantId).catch(() => []);
  if (enabled.some((e) => e.key === preferred)) return preferred;
  return enabled[0]?.key ?? 'MAINTENANCE';
}

// ── 3. IoT / BMS Alert Ingestion ─────────────────────────────────────────────

export async function ingestIotAlert(
  tx: TxClient,
  tenantId: string,
  opts: {
    defaultTicketType?: string;
    dedupWindowMins?: number;
    actorId?: string | null;
  },
  rawPayload: Record<string, unknown>,
): Promise<{
  outcome: 'CREATED' | 'DEDUPLICATED';
  ticketId: string | null;
  ticketReadableId: string | null;
  matchedAssetId: string | null;
  dedupKey: string;
}> {
  const normalized = normalizeIotAlertPayload(rawPayload);
  if ('error' in normalized) {
    throw new WorkforceError(normalized.error, 400);
  }

  const dedupWindowMins = Math.max(0, Math.min(1440, opts.dedupWindowMins ?? 60));

  // Deduplication check against open/recent alarms within window
  if (dedupWindowMins > 0) {
    const [recent] = await tx.$queryRawUnsafe<
      Array<{ ticket_id: string | null; readable_id: string | null; matched_asset_id: string | null }>
    >(
      `SELECT e.ticket_id::text, st.readable_id, e.matched_asset_id::text
         FROM fsm_ingestion_events e
         LEFT JOIN service_tickets st ON st.id = e.ticket_id AND st.tenant_id = e.tenant_id
        WHERE e.tenant_id = $1
          AND e.source_type = 'IOT_BMS'
          AND e.dedup_key = $2
          AND e.outcome = 'CREATED'
          AND e.created_at >= NOW() - ($3::int * INTERVAL '1 minute')
          AND COALESCE(st.status, 'Pending') NOT IN ('Resolved', 'Completed', 'Closed')
        ORDER BY e.created_at DESC
        LIMIT 1`,
      tenantId,
      normalized.dedupKey,
      dedupWindowMins,
    );
    if (recent?.ticket_id) {
      await tx.$executeRawUnsafe(
        `INSERT INTO fsm_ingestion_events (
           tenant_id, source_type, dedup_key, sender_or_device, subject_or_alarm,
           severity, matched_asset_id, ticket_id, outcome, payload_summary
         ) VALUES ($1, 'IOT_BMS', $2, $3, $4, $5, $6::uuid, $7::uuid, 'DEDUPLICATED', $8::jsonb)`,
        tenantId,
        normalized.dedupKey,
        normalized.deviceId,
        normalized.title,
        normalized.severity,
        recent.matched_asset_id,
        recent.ticket_id,
        JSON.stringify({ alarmCode: normalized.alarmCode, metricValue: normalized.metricValue }),
      );
      return {
        outcome: 'DEDUPLICATED',
        ticketId: recent.ticket_id,
        ticketReadableId: recent.readable_id,
        matchedAssetId: recent.matched_asset_id,
        dedupKey: normalized.dedupKey,
      };
    }
  }

  // Auto-match installed equipment in asset_registry by asset_no / serial_number
  let matchedAssetId: string | null = null;
  let matchedCustomerId: string | null = null;
  let matchedSiteId: string | null = null;
  const searchTag = normalized.assetTag || normalized.deviceId;
  try {
    const [reg] = await tx.$queryRawUnsafe<Array<{ reg: string | null }>>(
      `SELECT to_regclass('public.asset_registry')::text AS reg`,
    );
    if (reg?.reg && searchTag) {
      const [asset] = await tx.$queryRawUnsafe<
        Array<{ id: string; customer_id: string | null; customer_site_id: string | null }>
      >(
        `SELECT id::text,
                to_jsonb(a) ->> 'customer_id' AS customer_id,
                to_jsonb(a) ->> 'customer_site_id' AS customer_site_id
           FROM asset_registry a
          WHERE a.tenant_id = $1
            AND (UPPER(COALESCE(to_jsonb(a) ->> 'asset_no', '')) = UPPER($2)
                 OR UPPER(COALESCE(to_jsonb(a) ->> 'serial_number', '')) = UPPER($2))
          LIMIT 1`,
        tenantId,
        searchTag,
      );
      if (asset) {
        matchedAssetId = UUID_RE.test(asset.id) ? asset.id : null;
        matchedCustomerId = asset.customer_id;
        matchedSiteId = asset.customer_site_id && UUID_RE.test(asset.customer_site_id) ? asset.customer_site_id : null;
      }
    }
  } catch {
    // Asset auto-match is best-effort
  }

  const ticketType = await resolveEnabledTicketType(tenantId, opts.defaultTicketType ?? 'MAINTENANCE');
  const notifyEmail =
    typeof rawPayload.notifyEmail === 'string' && rawPayload.notifyEmail.trim()
      ? rawPayload.notifyEmail.trim()
      : typeof rawPayload.contactEmail === 'string' && rawPayload.contactEmail.trim()
        ? rawPayload.contactEmail.trim()
        : undefined;
  const res = await createServiceTicket(tx, {
    tenantId,
    actorId: opts.actorId ?? 'system:iot-ingest',
    actorName: `IoT/BMS (${normalized.deviceId})`,
    automatedIngestion: true,
    body: {
      ticketType,
      title: normalized.title,
      description: normalized.description,
      priority: normalized.priority,
      requestorName: `IoT Sensor ${normalized.deviceId}`,
      requestChannel: 'IOT',
      customerId: matchedCustomerId ?? undefined,
      customerSiteId: matchedSiteId ?? undefined,
      assetId: matchedAssetId ?? undefined,
      customFields: {
        iotDeviceId: normalized.deviceId,
        iotAlarmCode: normalized.alarmCode,
        iotSeverity: normalized.severity,
        iotMetric: normalized.metricName,
        iotValue: normalized.metricValue,
        ...(notifyEmail ? { contactEmail: notifyEmail } : {}),
      },
    },
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ticket?.id) {
    throw new WorkforceError(payload.error || 'Failed to create ticket from IoT alert.', res.status || 500);
  }

  const ticketId = String(payload.ticket.id);
  const ticketReadableId = payload.ticket.readableId ? String(payload.ticket.readableId) : null;

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_ingestion_events (
       tenant_id, source_type, dedup_key, external_ref, sender_or_device,
       subject_or_alarm, severity, matched_asset_id, matched_customer_id,
       ticket_id, outcome, payload_summary
     ) VALUES ($1, 'IOT_BMS', $2, $3, $4, $5, $6, $7::uuid, $8, $9::uuid, 'CREATED', $10::jsonb)`,
    tenantId,
    normalized.dedupKey,
    normalized.alarmCode,
    normalized.deviceId,
    normalized.title,
    normalized.severity,
    matchedAssetId,
    matchedCustomerId,
    ticketId,
    JSON.stringify({ metricName: normalized.metricName, metricValue: normalized.metricValue }),
  );

  return {
    outcome: 'CREATED',
    ticketId,
    ticketReadableId,
    matchedAssetId,
    dedupKey: normalized.dedupKey,
  };
}

// ── 4. Inbound Email-to-Ticket Parser & Threading ────────────────────────────

export async function ingestInboundEmail(
  tx: TxClient,
  tenantId: string,
  opts: {
    defaultTicketType?: string;
    actorId?: string | null;
  },
  rawPayload: Record<string, unknown>,
): Promise<{
  outcome: 'CREATED' | 'THREADED';
  ticketId: string;
  ticketReadableId: string | null;
  matchedCustomerId: string | null;
}> {
  const parsed = parseInboundEmailPayload(rawPayload);
  if ('error' in parsed) {
    throw new WorkforceError(parsed.error, 400);
  }

  // 1. Thread onto an existing ticket if subject/body references TKT-xxxx or FSM-SR-xxxx
  if (parsed.existingTicketRef) {
    const [existing] = await tx.$queryRawUnsafe<
      Array<{ id: string; readable_id: string | null; status: string; customer_id: string | null }>
    >(
      `SELECT id::text, readable_id, status, to_jsonb(service_tickets) ->> 'customer_id' AS customer_id
         FROM service_tickets
        WHERE tenant_id = $1 AND deleted_at IS NULL
          AND UPPER(COALESCE(readable_id, '')) = UPPER($2)
        LIMIT 1`,
      tenantId,
      parsed.existingTicketRef,
    );
    if (existing) {
      const historyEntry = {
        timestamp: new Date().toISOString(),
        status: existing.status,
        actor: parsed.senderName ? `${parsed.senderName} <${parsed.senderEmail}>` : parsed.senderEmail,
        note: `[Inbound Email Reply] ${parsed.subject}\n\n${parsed.bodyText.slice(0, 1200)}`,
      };
      await tx.$executeRawUnsafe(
        `UPDATE service_tickets
            SET history = COALESCE(history, '[]'::jsonb) || $3::jsonb,
                updated_at = NOW()
          WHERE tenant_id = $1 AND id = $2::uuid`,
        tenantId,
        existing.id,
        JSON.stringify([historyEntry]),
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO fsm_ingestion_events (
           tenant_id, source_type, dedup_key, external_ref, sender_or_device,
           subject_or_alarm, matched_customer_id, ticket_id, outcome, payload_summary
         ) VALUES ($1, 'INBOUND_EMAIL', $2, $3, $4, $5, $6, $7::uuid, 'THREADED', $8::jsonb)`,
        tenantId,
        parsed.messageId ?? parsed.existingTicketRef,
        parsed.messageId,
        parsed.senderEmail,
        parsed.subject,
        existing.customer_id,
        existing.id,
        JSON.stringify({ matchedRef: parsed.existingTicketRef }),
      );

      return {
        outcome: 'THREADED',
        ticketId: existing.id,
        ticketReadableId: existing.readable_id,
        matchedCustomerId: existing.customer_id,
      };
    }
  }

  // 2. Auto-match customer by exact email or corporate domain
  let matchedCustomerId: string | null = null;
  try {
    const [cu] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id
         FROM customers
        WHERE tenant_id = $1
          AND (LOWER(COALESCE(to_jsonb(customers) ->> 'email', '')) = $2
               OR LOWER(COALESCE(to_jsonb(customers) ->> 'email', '')) LIKE $3)
        LIMIT 1`,
      tenantId,
      parsed.senderEmail,
      `%@${parsed.senderDomain}`,
    );
    if (cu) matchedCustomerId = cu.id;
  } catch {
    // Customer auto-match is optional
  }

  const ticketType = await resolveEnabledTicketType(tenantId, opts.defaultTicketType ?? 'MAINTENANCE');
  const res = await createServiceTicket(tx, {
    tenantId,
    actorId: opts.actorId ?? 'system:email-ingest',
    actorName: parsed.senderName ?? parsed.senderEmail,
    automatedIngestion: true,
    body: {
      ticketType,
      title: parsed.subject,
      description: `From: ${parsed.senderName ? `${parsed.senderName} <${parsed.senderEmail}>` : parsed.senderEmail}\n\n${parsed.bodyText}`,
      priority: parsed.inferredPriority,
      requestorName: parsed.senderName ?? parsed.senderEmail,
      requestChannel: 'EMAIL',
      customerId: matchedCustomerId ?? undefined,
      customFields: {
        contactEmail: parsed.senderEmail,
        inboundEmailFrom: parsed.senderEmail,
        inboundEmailMessageId: parsed.messageId,
      },
    },
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ticket?.id) {
    throw new WorkforceError(payload.error || 'Failed to create ticket from inbound email.', res.status || 500);
  }

  const ticketId = String(payload.ticket.id);
  const ticketReadableId = payload.ticket.readableId ? String(payload.ticket.readableId) : null;

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_ingestion_events (
       tenant_id, source_type, dedup_key, external_ref, sender_or_device,
       subject_or_alarm, severity, matched_customer_id, ticket_id, outcome, payload_summary
     ) VALUES ($1, 'INBOUND_EMAIL', $2, $3, $4, $5, $6, $7, $8::uuid, 'CREATED', $9::jsonb)`,
    tenantId,
    parsed.messageId,
    parsed.messageId,
    parsed.senderEmail,
    parsed.subject,
    parsed.inferredPriority.toUpperCase(),
    matchedCustomerId,
    ticketId,
    JSON.stringify({ senderDomain: parsed.senderDomain }),
  );

  return {
    outcome: 'CREATED',
    ticketId,
    ticketReadableId,
    matchedCustomerId,
  };
}
