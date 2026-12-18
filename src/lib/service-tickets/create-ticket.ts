/**
 * Creates a service ticket / Field Service request. Shared by the staff API
 * (POST /api/service-tickets) and the Customer Portal
 * (POST /api/customer-portal/fsm/requests) so both validate and number
 * requests the same way.
 *
 * Portal mode (`portal` set): the request is locked to the signed-in
 * customer, only Field Service catalogue types are allowed, the channel is
 * Customer Portal, and fields the server owns (department, source, SLA,
 * priority, vehicle) cannot be supplied by the caller.
 *
 * Returns the NextResponse to send (201 with the ticket, or an error).
 */

import { NextResponse } from 'next/server';
import type { TxClient } from '@/lib/rls';
import { nextReadableId } from '@/lib/service-tickets/schema';
import { resolveHistoryActors } from '@/lib/service-tickets/history-actors';
import {
  CustomerContextError, getCustomer, getCustomerAsset, getCustomerSite,
  isEntitlementType, isRequestChannel, nextServiceRequestNumber,
} from '@/lib/service-tickets/customer-context';
import { TICKET_TYPE_KEY_RE, isTicketPriority, type TicketType, type TicketPriority } from '@/types/service-tickets';
import { listEnabledTicketTypes } from '@/lib/service-tickets/catalogue';
import { loadServiceConfig } from '@/lib/service-config/load';
import { pickSlaHours, resolveTicketInitialStatus, resolveTicketSlaMatrixBatch } from '@/lib/service-config/resolvers';
import { sendRequestConfirmationEmail, sendTicketAssignmentAlertEmail } from '@/lib/service-tickets/email-alerts';
import {
  resolveTechnicianAlertTarget,
  sendTicketAssignmentInstantAlerts,
} from '@/lib/service-tickets/dispatch-notifications';
import { customerAllowedFsmTypes } from '@/lib/customer-portal/users';
import { isFsmTypeAllowedForCustomer } from '@/lib/customer-portal/fsm-types';
import { listDepartments } from '@/lib/service-tickets/departments';
import {
  classifyTicketWithAi,
  computeAutoStatusOnCreate,
  dispatchTicketAutomationNotifications,
  maxPriority,
  resolveAutomationRouting,
  resolveAutomationRules,
  type TicketAutomationMeta,
} from '@/lib/service-tickets/automation-engine';
import { logAudit } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { captureException } from '@/lib/sentry';
import { recordContractUsage, resolveTicketEntitlement } from '@/lib/service-tickets/entitlements-db';
import { FSM_REQUEST_COLS, TICKET_BASE_COLS, ticketRowToApi, type TicketRow } from './ticket-row';

export interface CreateTicketBody {
  ticketType?: string; title?: string; description?: string;
  priority?: string; vehicleId?: string; relatedDriverId?: string;
  dueDate?: string; requestorName?: string;
  customFields?: Record<string, unknown>;
  customerId?: string; customerSiteId?: string; assetId?: string;
  requestChannel?: string; serviceNeededAt?: string; entitlementType?: string;
}

/** customFields keys only the server may set. */
const SERVER_OWNED_FIELDS = [
  'assignedDepartment', 'source', 'trackingToken', 'sla', 'customerName', 'customerCode',
  'siteName', 'siteAddress', 'contactPerson', 'contactMobile', 'contactEmail',
  'assetNo', 'assetName', 'serialNumber', 'automation', 'aiTags', 'aiClassification',
];

const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

export async function createServiceTicket(
  tx: TxClient,
  args: {
    tenantId: string;
    /** Staff user id, or the portal user id in portal mode. */
    actorId: string | null;
    /** Name shown on the ticket and its first lifecycle stage. */
    actorName?: string | null;
    body: CreateTicketBody;
    portal?: { customerId: string };
    /** True when invoked by server-side webhook ingestion (Inbound Email / IoT BMS), bypassing interactive web-form required field checks. */
    automatedIngestion?: boolean;
  },
): Promise<NextResponse> {
  const { tenantId, actorId, portal, automatedIngestion = false } = args;
  const body: CreateTicketBody = portal
    ? {
        ticketType: args.body.ticketType, title: args.body.title, description: args.body.description,
        dueDate: args.body.dueDate, customFields: args.body.customFields,
        customerId: portal.customerId, customerSiteId: args.body.customerSiteId, assetId: args.body.assetId,
        requestChannel: 'CUSTOMER_PORTAL', serviceNeededAt: args.body.serviceNeededAt,
        entitlementType: args.body.entitlementType,
      }
    : args.body;
  const requestorName = portal ? (args.actorName ?? null) : (body.requestorName ?? args.actorName ?? null);

  const ticketType = body.ticketType as TicketType | undefined;
  const title = String(body.title ?? '').trim();
  const description = String(body.description ?? '').trim();

  if (!ticketType || !TICKET_TYPE_KEY_RE.test(ticketType)) return bad('Invalid or missing ticketType.');
  if (!title) return bad('Title is required.');
  if (title.length > 200) return bad('Title must be 200 characters or fewer.');

  // Central service config (auto-seeds the tenant on first call).
  const cfg = await loadServiceConfig(tenantId, ticketType);
  if (!cfg || cfg.mapping?.linkedModule !== 'SERVICE_TICKETING') return bad(`Unknown service type ${ticketType}.`);
  const longLabel = cfg.type.name;

  const enabled = await listEnabledTicketTypes(tenantId);
  if (!enabled.some((e) => e.key === ticketType)) {
    return bad(`${longLabel} is not enabled for your tenant. Ask your administrator to enable it.`, 403);
  }

  // Field Service catalogue types carry an on-site arrival SLA; their priority
  // comes from the master and the SLA timers are recorded on the request.
  const slaRules = cfg.rules.sla;
  const catalogSla = typeof slaRules?.onSiteArrivalHours === 'number'
    ? {
        responseHours: slaRules.responseSlaMinutes != null ? slaRules.responseSlaMinutes / 60 : null,
        onSiteHours: slaRules.onSiteArrivalHours,
        resolutionHours: slaRules.resolutionSlaHours ?? null,
      }
    : null;
  if (portal && (!catalogSla || cfg.rules.vehicle.vehicleRequired)) {
    return bad(`${longLabel} cannot be requested from the Customer Portal.`, 403);
  }
  const scopedCustomerId = portal?.customerId ?? (body.customerId ? String(body.customerId) : null);
  if (scopedCustomerId && (portal || (catalogSla && !automatedIngestion))) {
    const allowedFsmTypes = await customerAllowedFsmTypes(tenantId, scopedCustomerId, tx);
    if (!isFsmTypeAllowedForCustomer(ticketType, allowedFsmTypes)) {
      return bad(
        portal
          ? `${longLabel} is not enabled for your account. Ask your administrator to grant access.`
          : `${longLabel} is not enabled for this customer's assigned service categories.`,
        403,
      );
    }
  }

  const priority: TicketPriority = catalogSla && !automatedIngestion
    ? cfg.type.defaultPriority
    : isTicketPriority(body.priority) ? body.priority : cfg.type.defaultPriority;

  if (!automatedIngestion && cfg.rules.vehicle.vehicleRequired && !body.vehicleId) {
    return bad(`${longLabel} requires a vehicle.`);
  }
  // A supplied vehicleId must be a real vehicle of this tenant.
  if (body.vehicleId) {
    const [vehicleRow] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id::text FROM vehicles WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      body.vehicleId, tenantId,
    ).catch(() => []);
    if (!vehicleRow) return bad('Vehicle not found for this tenant.');
  }

  const customFields: Record<string, unknown> = (body.customFields && typeof body.customFields === 'object')
    ? { ...body.customFields }
    : {};
  if (portal) for (const k of SERVER_OWNED_FIELDS) delete customFields[k];
  if (!customFields.assignedDepartment) customFields.assignedDepartment = 'OPERATIONS_TRIAGE';
  if (portal) customFields.source = 'CUSTOMER_PORTAL';
  else if (!customFields.source) customFields.source = body.requestChannel || 'WEB';
  if (!customFields.trackingToken) customFields.trackingToken = crypto.randomUUID().replace(/-/g, '');
  if (catalogSla) customFields.sla = catalogSla;
  else delete customFields.sla;

  if (!automatedIngestion) {
    for (const f of cfg.rules.formFields.fields ?? []) {
      if (!f.required) continue;
      const v = customFields[f.key];
      if ((v === undefined || v === null || v === '' || v === false) && f.type !== 'checkbox') {
        return bad(`${f.label} is required for ${longLabel}.`);
      }
    }
  }

  const { status: initialStatus, source: statusSource } = await resolveTicketInitialStatus(tenantId, ticketType, priority);

  // Customer → entity/site → asset, all in this tenant and consistent.
  let fsm: null | {
    customer: Awaited<ReturnType<typeof getCustomer>>;
    siteId: string | null; assetId: string | null;
    channel: string; serviceNeededAt: string | null; entitlement: string | null;
  } = null;
  if (body.customerId) {
    try {
      const customer = await getCustomer(tx, tenantId, String(body.customerId));
      let siteId: string | null = null;
      if (body.customerSiteId) {
        const site = await getCustomerSite(tx, tenantId, String(body.customerSiteId));
        if (site.customerId !== customer.id) return bad('That entity / site belongs to another customer.');
        siteId = site.id;
        Object.assign(customFields, {
          siteName: site.name, siteAddress: site.address ?? undefined,
          contactPerson: site.contactPerson ?? undefined, contactMobile: site.contactMobile ?? undefined,
          contactEmail: site.contactEmail ?? undefined,
        });
      } else if (portal) {
        return bad('Select the entity / site where the service is needed.');
      }
      let assetId: string | null = null;
      if (body.assetId) {
        const asset = await getCustomerAsset(tx, tenantId, String(body.assetId));
        if (asset.customerId !== customer.id || (siteId && asset.customerSiteId && asset.customerSiteId !== siteId)) {
          return bad('That asset is not registered at this customer / site.');
        }
        assetId = asset.id;
        Object.assign(customFields, {
          assetNo: asset.assetNo, assetName: asset.name,
          serialNumber: asset.serialNumber ?? asset.tagId ?? undefined,
        });
      }
      let serviceNeededAt: string | null = null;
      if (body.serviceNeededAt) {
        const t = new Date(String(body.serviceNeededAt));
        if (Number.isNaN(t.getTime())) return bad('Service needed date & time is not valid.');
        serviceNeededAt = t.toISOString();
      }
      if (body.entitlementType && !isEntitlementType(body.entitlementType)) return bad('Unknown entitlement / billing type.');
      fsm = {
        customer, siteId, assetId, serviceNeededAt,
        channel: isRequestChannel(body.requestChannel) ? body.requestChannel : 'CUSTOMER_PORTAL',
        entitlement: body.entitlementType ? String(body.entitlementType) : null,
      };
      Object.assign(customFields, { customerName: customer.name, customerCode: customer.code });
    } catch (err) {
      if (err instanceof CustomerContextError) return bad(err.message, err.status);
      throw err;
    }
  }

  try {
    // ── Runtime Automation Engine (intake: AI Classification, AI Routing, Auto Status) ──
    const automationRules = resolveAutomationRules(cfg.rules.automation);
    let effectivePriority: TicketPriority = priority;
    let effectiveStatus: string = initialStatus;
    let autoAssignedTo: string | null = null;
    const automationHistoryNotes: Array<{ status: string; date: string; actor: string; note: string }> = [];
    const automationMeta: TicketAutomationMeta = {};

    const needsDepartments = Boolean(
      automationRules.aiClassification || automationRules.aiRouting || cfg.rules.ticketing?.autoAssignment,
    );
    const activeDepartments = needsDepartments ? await listDepartments(tenantId, { tx }) : [];

    let aiSuggestedDepartment: string | null = null;
    if (automationRules.aiClassification) {
      const classified = await classifyTicketWithAi({
        tenantId,
        ticketType,
        title,
        description,
        currentPriority: effectivePriority,
        availableDepartments: activeDepartments.map((d) => d.key),
      });
      aiSuggestedDepartment = classified.suggestedDepartment;
      automationMeta.aiTags = classified.tags;
      automationMeta.aiMethod = classified.method;
      automationMeta.aiConfidence = classified.confidence;
      automationMeta.aiSuggestedPriority = classified.suggestedPriority;
      automationMeta.aiSuggestedDepartment = classified.suggestedDepartment;
      customFields.aiTags = classified.tags;
      const upgraded = maxPriority(effectivePriority, classified.suggestedPriority);
      if (upgraded !== effectivePriority) {
        automationHistoryNotes.push({
          status: effectiveStatus,
          date: new Date().toISOString(),
          actor: 'Automation Engine',
          note: `AI Classification upgraded priority from ${effectivePriority} to ${upgraded} (tags: ${classified.tags.join(', ')})`,
        });
        effectivePriority = upgraded;
      }
    }

    if (automationRules.aiRouting || cfg.rules.ticketing?.autoAssignment) {
      const routed = resolveAutomationRouting({
        ticketType,
        currentDepartment: String(customFields.assignedDepartment ?? 'OPERATIONS_TRIAGE'),
        currentAssignee: null,
        availableDepartments: activeDepartments,
        ticketingRules: cfg.rules.ticketing,
        aiRoutingEnabled: automationRules.aiRouting,
        aiSuggestedDepartment,
      });
      if (routed.routed) {
        customFields.assignedDepartment = routed.department;
        automationMeta.autoRoutedDepartment = routed.department;
        automationHistoryNotes.push({
          status: effectiveStatus,
          date: new Date().toISOString(),
          actor: 'Automation Engine',
          note: routed.reason ?? `Auto-routed to ${routed.department}`,
        });
      }
      if (routed.autoAssigned && routed.assignedTo) {
        autoAssignedTo = routed.assignedTo;
        automationMeta.autoAssignedTo = routed.assignedTo;
        automationHistoryNotes.push({
          status: effectiveStatus,
          date: new Date().toISOString(),
          actor: 'Automation Engine',
          note: `Auto-assigned to ${routed.assignedTo}`,
        });
      }
    }

    if (automationRules.autoStatusUpdate) {
      const advanced = computeAutoStatusOnCreate({
        initialStatus: effectiveStatus,
        assignedDepartment: String(customFields.assignedDepartment ?? 'OPERATIONS_TRIAGE'),
        assignedTo: autoAssignedTo,
        autoStatusUpdate: true,
      });
      if (advanced !== effectiveStatus) {
        effectiveStatus = advanced;
        automationMeta.autoStatusAdvancedTo = advanced;
        automationHistoryNotes.push({
          status: advanced,
          date: new Date().toISOString(),
          actor: 'Automation Engine',
          note: `Auto-advanced status to ${advanced}`,
        });
      }
    }

    if (Object.keys(automationMeta).length > 0) {
      customFields.automation = automationMeta;
    }

    // Field Service requests are numbered FSM-SRQ-YYMM-001 (one atomic monthly
    // series per tenant); non-FSM fleet tickets keep the type prefix.
    const resolvedPrefix = (cfg.rules.ticketing.ticketPrefix?.trim()) || 'GEN';
    const readableId = (fsm || catalogSla)
      ? await nextServiceRequestNumber(tx, tenantId)
      : await nextReadableId(tenantId, ticketType, resolvedPrefix, tx);

    const effectiveRequestorId =
      actorId?.trim() ||
      (automatedIngestion ? `system:${(body.requestChannel || 'webhook').toLowerCase()}` : 'system');

    const initialHistory = [
      {
        status: initialStatus,
        date: new Date().toISOString(),
        actor: portal
          ? (requestorName ? `${requestorName} (customer)` : 'Customer')
          : (requestorName ?? effectiveRequestorId),
        note: initialStatus === 'Awaiting Approval' ? 'Submitted — awaiting approval' : 'Submitted',
      },
      ...automationHistoryNotes,
    ];

    const inserted = await tx.$queryRawUnsafe<TicketRow[]>(
      `INSERT INTO service_tickets (
         tenant_id, ticket_type, readable_id, requestor_id, requestor_name,
         vehicle_id, related_driver_id, title, description, priority, status, due_date,
         history, custom_fields
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date, $13::jsonb, $14::jsonb
       )
       RETURNING ${TICKET_BASE_COLS}`,
      tenantId, ticketType, readableId, effectiveRequestorId, requestorName,
      body.vehicleId ?? null, body.relatedDriverId ?? null,
      title, description || null, effectivePriority, effectiveStatus, body.dueDate ?? null,
      JSON.stringify(initialHistory), JSON.stringify(customFields),
    );

    let ticket = inserted[0];
    if (!ticket) throw new Error('Insert returned no row');

    if (autoAssignedTo) {
      const [withAssignee] = await tx.$queryRawUnsafe<TicketRow[]>(
        `UPDATE service_tickets
            SET assigned_to = $3
          WHERE id = $1::uuid AND tenant_id = $2
          RETURNING ${TICKET_BASE_COLS}`,
        ticket.id, tenantId, autoAssignedTo,
      );
      if (withAssignee) ticket = withAssignee;
    }

    if (fsm) {
      // Auto-resolve AMC / Warranty entitlement in a savepoint so zero-downtime holds even pre-migration.
      const resolvedEntitlement = await bestEffortInTx(tx, 'service-tickets.entitlement-resolve', () =>
        resolveTicketEntitlement(tx, tenantId, {
          customerId: fsm.customer.id,
          customerSiteId: fsm.siteId,
          assetId: fsm.assetId,
          serviceTypeKey: ticketType,
          usageCategory: effectivePriority === 'Critical' ? 'EMERGENCY' : 'REACTIVE',
        }),
      );
      const finalEntitlementType = fsm.entitlement ?? resolvedEntitlement?.entitlementType ?? null;

      const [withFsm] = await tx.$queryRawUnsafe<TicketRow[]>(
        `UPDATE service_tickets
            SET customer_id = $3, customer_site_id = $4::uuid, asset_id = $5::uuid,
                request_channel = $6, service_needed_at = $7::timestamptz, entitlement_type = $8
          WHERE id = $1::uuid AND tenant_id = $2
          RETURNING ${TICKET_BASE_COLS}, ${FSM_REQUEST_COLS}`,
        ticket.id, tenantId, fsm.customer.id, fsm.siteId, fsm.assetId,
        fsm.channel, fsm.serviceNeededAt, finalEntitlementType,
      );
      if (withFsm) ticket = withFsm;

      if (resolvedEntitlement) {
        const linked = await bestEffortInTx(tx, 'service-tickets.entitlement-bind', async () => {
          const histEntry = JSON.stringify([
            {
              status: effectiveStatus,
              date: new Date().toISOString(),
              actor: 'Entitlement Engine',
              note: resolvedEntitlement.reason,
            },
          ]);
          const [bound] = await tx.$queryRawUnsafe<TicketRow[]>(
            `UPDATE service_tickets
                SET contract_id = $3::uuid,
                    entitlement_resolution = $4::jsonb,
                    history = COALESCE(history, '[]'::jsonb) || $5::jsonb
              WHERE id = $1::uuid AND tenant_id = $2
              RETURNING ${TICKET_BASE_COLS}, ${FSM_REQUEST_COLS}`,
            ticket.id,
            tenantId,
            resolvedEntitlement.contractId,
            JSON.stringify(resolvedEntitlement),
            histEntry,
          );
          if (resolvedEntitlement.covered && resolvedEntitlement.contractId) {
            await recordContractUsage(tx, tenantId, {
              contractId: resolvedEntitlement.contractId,
              ticketId: ticket.id,
              usageCategory: resolvedEntitlement.quotaCategory,
              visitsConsumed: 1,
              notes: `Auto-entitled on ticket ${readableId}`,
            });
          }
          return bound ?? null;
        });
        if (linked) ticket = linked;
      }
    }

    void logAudit({
      tenantId,
      userId: actorId ?? undefined,
      userRole: portal ? 'CUSTOMER_PORTAL' : 'USER',
      entityType: 'ServiceTicket',
      entityId: ticket.id,
      entityName: readableId,
      action: 'CREATE',
      details: `Created ${longLabel} ${readableId}: ${title} (${effectivePriority}) — initial status ${effectiveStatus} via ${statusSource}${portal ? ' from the Customer Portal' : ''}`,
    });

    const matrices = await resolveTicketSlaMatrixBatch(tenantId, [ticketType]);
    const slaTargetHours = matrices.get(ticketType)
      ? pickSlaHours(matrices.get(ticketType)!, effectivePriority)
      : null;

    // Resolve customer email (best-effort) so Portal / Staff / Inbound Email
    // requests always send a branded Request Confirmation email.
    let customerRecordEmail: string | null = null;
    if (fsm?.customer.id) {
      customerRecordEmail = await bestEffortInTx(tx, 'service-tickets.customer-email', async () => {
        const [row] = await tx.$queryRawUnsafe<Array<{ email: string | null }>>(
          `SELECT COALESCE(to_jsonb(c) ->> 'email', to_jsonb(c) ->> 'contact_email') AS email
             FROM customers c
            WHERE c.id = $1 AND c.tenant_id = $2
            LIMIT 1`,
          fsm.customer.id,
          tenantId,
        );
        return row?.email ?? null;
      }) ?? null;
    }

    const notificationsAllowed = cfg.mapping?.notificationEngineEnabled !== false;
    const requestorEmails = [
      typeof customFields.contactEmail === 'string' ? customFields.contactEmail : null,
      typeof customFields.inboundEmailFrom === 'string' ? customFields.inboundEmailFrom : null,
      customerRecordEmail,
      typeof requestorName === 'string' && requestorName.includes('@') ? requestorName : null,
    ];

    if (notificationsAllowed) {
      void sendRequestConfirmationEmail({
        readableId,
        title,
        serviceTypeName: longLabel,
        priority: effectivePriority,
        status: effectiveStatus,
        requestChannel: body.requestChannel ?? fsm?.channel ?? 'WEB',
        assignedDepartment: String(customFields.assignedDepartment ?? 'OPERATIONS_TRIAGE'),
        assignedTo: autoAssignedTo,
        requestorName,
        slaTargetHours,
        recipientEmails: requestorEmails,
      });

      if (autoAssignedTo) {
        const techTarget = await resolveTechnicianAlertTarget(tx, tenantId, { email: autoAssignedTo });
        void sendTicketAssignmentAlertEmail({
          readableId,
          title,
          serviceTypeName: longLabel,
          priority: effectivePriority,
          status: effectiveStatus,
          assignedDepartment: String(customFields.assignedDepartment ?? 'OPERATIONS_TRIAGE'),
          assigneeEmail: autoAssignedTo,
          assigneeName: techTarget?.fullName ?? null,
        });
        if (techTarget) {
          void sendTicketAssignmentInstantAlerts({
            tenantId,
            ticketId: ticket.id,
            readableId,
            title,
            serviceTypeName: longLabel,
            priority: effectivePriority,
            status: effectiveStatus,
            assigneeName: techTarget.fullName,
            assigneeMobile: techTarget.mobile,
            pushTokens: techTarget.tokens,
          });
        }
      }
    }

    if (
      automationRules.whatsappNotifications ||
      automationRules.smsNotifications
    ) {
      void dispatchTicketAutomationNotifications({
        event: 'CREATED',
        rules: { ...automationRules, emailNotifications: false },
        notificationEngineEnabled: cfg.mapping?.notificationEngineEnabled,
        readableId,
        title,
        status: effectiveStatus,
        priority: effectivePriority,
        serviceTypeName: longLabel,
        assignedDepartment: String(customFields.assignedDepartment ?? 'OPERATIONS_TRIAGE'),
        assignedTo: autoAssignedTo,
        recipientEmails: requestorEmails,
        recipientPhone:
          (typeof customFields.contactMobile === 'string' ? customFields.contactMobile : null) ??
          fsm?.customer.contactPhone ??
          null,
      });
    }

    const [created] = await resolveHistoryActors(tx, [ticketRowToApi(ticket, matrices.get(ticketType))]);
    return NextResponse.json({ ok: true, ticket: created }, { status: 201 });
  } catch (err) {
    captureException(err, { context: 'service-tickets.create', tags: { tenantId, ticketType } });
    return NextResponse.json({ ok: false, error: 'Failed to create ticket' }, { status: 500 });
  }
}
