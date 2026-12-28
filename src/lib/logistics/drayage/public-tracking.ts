/**
 * Port & Drayage — Tracking tokens, link windows and customer milestone alerts.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type {
  DrayageTrackingPortalRole,
  DrayageDbClient,
  DrayageClient,
  DrayageWarehouse,
  MappedFleetCustomer,
} from './types';
import { getDrayageOperationalStageIndex, isDrayageReassignStatus } from './status-rules';
import { ensureDrayageSchema } from './shared';

// ============================================================================
// 4. LIVE CUSTOMER TRACKING LINK (SHAREABLE PORTAL) & MILESTONE ALERTS
// ============================================================================

function getDrayageTrackingTokenSecret(): string {
  // No built-in fallback: a secret in the repository would let anyone mint a
  // tracking token for any tenant's job. SESSION_SECRET stays a fallback so
  // links already shared with customers keep working.
  const secret = process.env.DRAYAGE_TRACKING_SECRET || process.env.SESSION_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('DRAYAGE_TRACKING_SECRET (or SESSION_SECRET) must be set to sign tracking links');
  return secret;
}

/**
 * Checks whether Customer Link & Client Link are active for a job.
 * Per policy: Customer Link & Client Link ONLY activate upon Vehicle & Driver Assignment (ASSIGNED status or later).
 */
export function isCustomerOrClientLinkActive(job: {
  status: string;
  assignedVehicleId?: string | null;
  assignedDriverId?: string | null;
  assignedVehiclePlate?: string | null;
  assignedDriverName?: string | null;
}): boolean {
  const st = String(job.status || '').toUpperCase();
  if (!st || st === 'PENDING' || st === 'UNASSIGNED' || st === 'CANCELLED') {
    return false;
  }
  const hasVehicle = Boolean(job.assignedVehicleId || job.assignedVehiclePlate);
  const hasDriver = Boolean(job.assignedDriverId || job.assignedDriverName);
  if (hasVehicle && hasDriver) {
    return true;
  }
  // If the job is already in an active/completed stage past assignment (Stage >= 1), keep Customer/Client link active
  return getDrayageOperationalStageIndex(st) >= 1;
}

/**
 * Checks whether the Ramp Link (Stuffing / Destuffing Completion) is active for a job.
 * Per policy: Ramp Link ONLY activates upon PLACED_AT_RAMP status (and remains accessible through ramp completion).
 */
export function isRampLinkActive(job: {
  status: string;
  placementLocation?: string | null;
  trailerDetached?: boolean;
}): boolean {
  const st = String(job.status || '').toUpperCase();
  const rampStatuses = [
    'PLACED_AT_RAMP',
    'REASSIGN_PLACED_AT_RAMP',
    'CONTAINER_DETACHED',
    'TRAILER_DETACHED',
    'REASSIGN_TRAILER_DETACHED',
    'READY_FOR_PICKUP',
    'WAITING_MT_RETURN',
    'STUFFING_COMPLETE',
    'DESTUFFING_COMPLETE',
  ];
  if (rampStatuses.includes(st)) {
    return String(job.placementLocation || 'RAMP').toUpperCase() !== 'YARD';
  }
  if (
    ['COMPLETED', 'EMPTY_DEPOSITED', 'STREET_TURNED'].includes(st) &&
    String(job.placementLocation || 'RAMP').toUpperCase() === 'RAMP'
  ) {
    return true;
  }
  return false;
}

/**
 * Generates a role-scoped, HMAC-SHA256 signed capability token per (tenantId, jobCode, containerNumber, role)
 * so external stakeholders (Customer, Client, or Ramp Supervisor) can open `/track/drayage/[token]` without logging in.
 */
const shortTrackingTokenCache = new Map<
  string,
  {
    tenantId: string;
    jobCode: string;
    containerNumber: string;
    role: DrayageTrackingPortalRole;
  }
>();

/** Known jobs by code, then tenant: a job code is only unique within its tenant. */
const shortTrackingJobCache = new Map<
  string,
  Map<string, { tenantId: string; jobCode: string; containerNumber: string }>
>();

function cacheShortTrackingJob(job: { tenantId: string; jobCode: string; containerNumber: string }) {
  const byTenant = shortTrackingJobCache.get(job.jobCode) ?? new Map();
  byTenant.set(job.tenantId, job);
  shortTrackingJobCache.set(job.jobCode, byTenant);
}

export function generateDrayageShortTrackingToken(args: {
  tenantId: string;
  jobCode: string;
  containerNumber?: string;
  role?: DrayageTrackingPortalRole;
}): string {
  const role: DrayageTrackingPortalRole = args.role || 'CUSTOMER';
  const rolePrefix = role === 'RAMP' ? 'r' : role === 'CLIENT' ? 'u' : 'c';
  const cleanTenantId = String(args.tenantId).trim();
  const cleanJobCode = String(args.jobCode).trim().toUpperCase();
  const cleanContainer = String(args.containerNumber || '').trim().toUpperCase();
  const sig = crypto
    .createHmac('sha256', getDrayageTrackingTokenSecret())
    .update(`${cleanTenantId}:${cleanJobCode}:${role}`)
    .digest('base64url')
    .slice(0, 8);
  const token = `${rolePrefix}-${cleanJobCode}-${sig}`;
  shortTrackingTokenCache.set(token, {
    tenantId: cleanTenantId,
    jobCode: cleanJobCode,
    containerNumber: cleanContainer,
    role,
  });
  cacheShortTrackingJob({
    tenantId: cleanTenantId,
    jobCode: cleanJobCode,
    containerNumber: cleanContainer,
  });
  return token;
}

export function generateDrayageCustomerTrackingToken(args: {
  tenantId: string;
  jobCode: string;
  containerNumber: string;
  role?: DrayageTrackingPortalRole;
}): string {
  const role: DrayageTrackingPortalRole = args.role || 'CUSTOMER';
  const payloadObj: Record<string, string> = {
    t: String(args.tenantId).trim(),
    j: String(args.jobCode).trim().toUpperCase(),
    c: String(args.containerNumber).trim().toUpperCase(),
    r: role,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDrayageTrackingTokenSecret())
    .update(payloadB64)
    .digest('base64url')
    .slice(0, 20);
  return `trk_${payloadB64}.${sig}`;
}

/**
 * Verifies a shareable drayage tracking token (both compact short tokens `c-DRY-L1-4943-xxxxxxxx`
 * and full signed `trk_...` tokens) and extracts tenantId, jobCode, containerNumber, and role.
 */
export function verifyDrayageCustomerTrackingToken(rawToken: string): {
  valid: boolean;
  tenantId?: string;
  jobCode?: string;
  containerNumber?: string;
  role?: DrayageTrackingPortalRole;
} {
  try {
    const cleaned = decodeURIComponent(String(rawToken || '').trim());

    const shortMatch = cleaned.match(/^(c|u|r)-(.+)-([A-Za-z0-9_-]{8})$/);
    if (shortMatch) {
      const rolePrefix = shortMatch[1];
      const jobCode = shortMatch[2].trim().toUpperCase();
      const providedSig = shortMatch[3];
      const role: DrayageTrackingPortalRole =
        rolePrefix === 'r' ? 'RAMP' : rolePrefix === 'u' ? 'CLIENT' : 'CUSTOMER';
      const cachedToken = shortTrackingTokenCache.get(cleaned);
      const candidates = cachedToken ? [cachedToken] : [...(shortTrackingJobCache.get(jobCode)?.values() ?? [])];
      // The signature covers the tenant, so it only matches the tenant the link was made for
      for (const cached of candidates) {
        const expectedSig = crypto
          .createHmac('sha256', getDrayageTrackingTokenSecret())
          .update(`${cached.tenantId}:${cached.jobCode}:${role}`)
          .digest('base64url')
          .slice(0, 8);
        const a = Buffer.from(providedSig, 'utf8');
        const b = Buffer.from(expectedSig, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          return {
            valid: true,
            tenantId: cached.tenantId,
            jobCode: cached.jobCode,
            containerNumber: cached.containerNumber,
            role,
          };
        }
      }
      return { valid: false };
    }

    const withoutPrefix = cleaned.startsWith('trk_') ? cleaned.slice(4) : cleaned;
    const dotIdx = withoutPrefix.lastIndexOf('.');
    if (dotIdx <= 0) return { valid: false };

    const payloadB64 = withoutPrefix.slice(0, dotIdx);
    const providedSig = withoutPrefix.slice(dotIdx + 1);
    const expectedSig = crypto
      .createHmac('sha256', getDrayageTrackingTokenSecret())
      .update(payloadB64)
      .digest('base64url')
      .slice(0, 20);

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false };
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      t?: string;
      j?: string;
      c?: string;
      r?: string;
    };
    if (!parsed?.t || !parsed?.j) {
      return { valid: false };
    }
    const role: DrayageTrackingPortalRole =
      parsed.r === 'CLIENT' || parsed.r === 'RAMP' ? parsed.r : 'CUSTOMER';
    return {
      valid: true,
      tenantId: String(parsed.t),
      jobCode: String(parsed.j).toUpperCase(),
      containerNumber: String(parsed.c || '').toUpperCase(),
      role,
    };
  } catch {
    return { valid: false };
  }
}

/**
 * Resolves and verifies either a full `trk_...` token or a short token (`c-DRY-L1-4943-xxxxxxxx`),
 * falling back to a DB job lookup by `job_code` + constant-time HMAC check on cold start.
 */
export async function resolveDrayageCustomerTrackingToken(
  db: DrayageDbClient,
  rawToken: string,
): Promise<{
  valid: boolean;
  tenantId?: string;
  jobCode?: string;
  containerNumber?: string;
  role?: DrayageTrackingPortalRole;
}> {
  const syncResult = verifyDrayageCustomerTrackingToken(rawToken);
  if (syncResult.valid) return syncResult;

  try {
    const cleaned = decodeURIComponent(String(rawToken || '').trim());
    const shortMatch = cleaned.match(/^(c|u|r)-(.+)-([A-Za-z0-9_-]{8})$/);
    if (!shortMatch) return { valid: false };

    const rolePrefix = shortMatch[1];
    const jobCode = shortMatch[2].trim().toUpperCase();
    const providedSig = shortMatch[3];
    const role: DrayageTrackingPortalRole =
      rolePrefix === 'r' ? 'RAMP' : rolePrefix === 'u' ? 'CLIENT' : 'CUSTOMER';

    // A code known in memory for one tenant can also belong to another, so always ask the database.
    const rows = await Promise.race([
      db.$queryRawUnsafe<
        Array<{ tenant_id: string; job_code: string; container_number: string }>
      >(
        `SELECT tenant_id, job_code, container_number
           FROM logistics_drayage_jobs
          WHERE UPPER(job_code) = $1
          LIMIT 20`,
        jobCode,
      ),
      new Promise<Array<{ tenant_id: string; job_code: string; container_number: string }>>(
        (resolve) => setTimeout(() => resolve([]), 2500),
      ),
    ]);

    for (const row of rows) {
      const candidateTenantId = String(row.tenant_id || '').trim();
      const candidateJobCode = String(row.job_code || jobCode).trim().toUpperCase();
      const candidateContainer = String(row.container_number || '').trim().toUpperCase();
      const expectedSig = crypto
        .createHmac('sha256', getDrayageTrackingTokenSecret())
        .update(`${candidateTenantId}:${candidateJobCode}:${role}`)
        .digest('base64url')
        .slice(0, 8);
      const a = Buffer.from(providedSig, 'utf8');
      const b = Buffer.from(expectedSig, 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        shortTrackingTokenCache.set(cleaned, {
          tenantId: candidateTenantId,
          jobCode: candidateJobCode,
          containerNumber: candidateContainer,
          role,
        });
        cacheShortTrackingJob({
          tenantId: candidateTenantId,
          jobCode: candidateJobCode,
          containerNumber: candidateContainer,
        });
        return {
          valid: true,
          tenantId: candidateTenantId,
          jobCode: candidateJobCode,
          containerNumber: candidateContainer,
          role,
        };
      }
    }
    return { valid: false };
  } catch {
    return { valid: false };
  }
}

export function resolveCustomerMilestoneContacts(args: {
  customerName: string;
  warehouseId?: string | null;
  warehouseName?: string | null;
  notes?: string | null;
  clients?: DrayageClient[];
  warehouses?: DrayageWarehouse[];
  customers?: MappedFleetCustomer[];
}): {
  whatsapp: string;
  email: string;
  clientName: string;
  clientWhatsApp: string;
  clientEmail: string;
  rampContactName: string;
  rampWhatsApp: string;
  autoAlertsEnabled: boolean;
} {
  const notesStr = String(args.notes || '');
  const waMatch = notesStr.match(/\[CUST_WA:([^\]]+)\]/);
  const emMatch = notesStr.match(/\[CUST_EMAIL:([^\]]+)\]/);
  const clientWaMatch = notesStr.match(/\[CLIENT_WA:([^\]]+)\]/);
  const clientEmMatch = notesStr.match(/\[CLIENT_EMAIL:([^\]]+)\]/);
  const rampWaMatch = notesStr.match(/\[RAMP_WA:([^\]]+)\]/);
  const autoMatch = notesStr.match(/\[CUST_AUTO_ALERTS:(ON|OFF)\]/);

  const custLower = String(args.customerName || '').toLowerCase();
  const whLower = String(args.warehouseName || '').toLowerCase();

  const matchedCustomer = args.customers?.find((c) => c.name.toLowerCase() === custLower);
  const matchedWh =
    (args.warehouseId ? args.warehouses?.find((w) => w.id === args.warehouseId) : undefined) ||
    (whLower ? args.warehouses?.find((w) => w.name.toLowerCase() === whLower) : undefined) ||
    args.warehouses?.find((w) => w.customerName.toLowerCase() === custLower);

  const matchedClient =
    (matchedWh?.customerId ? args.clients?.find((c) => c.id === matchedWh.customerId) : undefined) ||
    (matchedWh?.customerName
      ? args.clients?.find((c) => c.name.toLowerCase() === matchedWh.customerName.toLowerCase())
      : undefined) ||
    args.clients?.find((c) => c.name.toLowerCase() === custLower);

  const whatsapp =
    waMatch?.[1]?.trim() ||
    matchedCustomer?.phone ||
    matchedClient?.contactNo ||
    matchedWh?.contactPhone ||
    '';

  const email =
    emMatch?.[1]?.trim() ||
    matchedCustomer?.email ||
    '';

  const clientName =
    matchedClient?.name ||
    matchedWh?.customerName ||
    matchedWh?.name ||
    args.warehouseName ||
    'Consignee Client';

  const clientWhatsApp =
    clientWaMatch?.[1]?.trim() ||
    matchedClient?.contactNo ||
    matchedWh?.contactPhone ||
    whatsapp;

  const clientEmail =
    clientEmMatch?.[1]?.trim() ||
    email;

  const rampContactName =
    matchedWh?.contactPerson ||
    matchedClient?.contactPerson ||
    `${args.warehouseName || 'Warehouse'} Ramp Supervisor`;

  const rampWhatsApp =
    rampWaMatch?.[1]?.trim() ||
    matchedWh?.contactPhone ||
    matchedClient?.contactNo ||
    clientWhatsApp;

  const autoAlertsEnabled = autoMatch ? autoMatch[1] === 'ON' : true;

  return {
    whatsapp,
    email,
    clientName,
    clientWhatsApp,
    clientEmail,
    rampContactName,
    rampWhatsApp,
    autoAlertsEnabled,
  };
}

export function formatMilestoneLabelForCustomer(status: string): {
  stageNumber: number;
  title: string;
  customerSummary: string;
} {
  const s = String(status || '').toUpperCase();
  switch (s) {
    case 'ACCEPTED':
      return {
        stageNumber: 1,
        title: '1. Job Accepted',
        customerSummary: 'Driver has accepted the dispatch order and is proceeding to the terminal.',
      };
    case 'AWAITING_CONTAINER':
      return {
        stageNumber: 1,
        title: '1. Reached Terminal',
        customerSummary: 'Truck has reached the port terminal and is waiting for the container to be loaded.',
      };
    case 'AT_PORT':
    case 'ARRIVED_AT_PORT':
    case 'LOADED':
    case 'CONTAINER_PICKED':
    case 'TRAILER_ATTACHED':
      return {
        stageNumber: 2,
        title: '2. Container Picked at Terminal',
        customerSummary: 'Container has been mounted on chassis and gate-in / EIR verified.',
      };
    case 'UNDER_INSPECTION':
      return {
        stageNumber: 3,
        title: '3. Under Inspection',
        customerSummary: 'Container is undergoing regulatory / port terminal inspection.',
      };
    case 'IN_TRANSIT':
    case 'EN_ROUTE_WAREHOUSE':
    case 'EN_ROUTE_TERMINAL':
    case 'EMPTY_AT_PORT':
      return {
        stageNumber: 4,
        title: '4. En Route on UAE Freight Corridor',
        customerSummary: 'Prime mover is en route along the E11 / E311 freight corridor with live GPS tracking.',
      };
    case 'PLACED_AT_RAMP':
    case 'REASSIGN_PLACED_AT_RAMP':
    case 'PLACED_AT_YARD':
    case 'REASSIGN_PLACED_AT_YARD':
      return {
        stageNumber: 5,
        title: s.includes('YARD') ? '5. Placed at Customer Yard' : '5. Placed at Customer Warehouse Ramp',
        customerSummary: 'Container positioned at warehouse facility; offloading / staging active.',
      };
    case 'CONTAINER_DETACHED':
    case 'TRAILER_DETACHED':
    case 'REASSIGN_TRAILER_DETACHED':
    case 'READY_FOR_PICKUP':
    case 'WAITING_MT_RETURN':
    case 'EMPTY_DEPOSITED':
    case 'CONTAINER_DROPPED':
    case 'COMPLETED':
    case 'STREET_TURNED':
      return {
        stageNumber: 6,
        title: '6. Trailer Detached / Completed',
        customerSummary: 'Stage completed and container status updated in dispatch console.',
      };
    default:
      if (isDrayageReassignStatus(s)) {
        return {
          stageNumber: 6,
          title: `6. ${status}`,
          customerSummary: 'Container detached and queued for tractor reassignment shunt.',
        };
      }
      return {
        stageNumber: 0,
        title: '0. Dispatched & Assigned',
        customerSummary: 'Drayage order confirmed and prime mover assigned.',
      };
  }
}

/**
 * Dispatches automated or on-demand WhatsApp & Email milestone alerts to Customer, Client, or Ramp
 * with role-scoped token-secured links, enforcing activation gating rules:
 *  - CUSTOMER & CLIENT links: Active ONLY upon Vehicle & Driver Assignment (ASSIGNED+)
 *  - RAMP link: Active ONLY upon PLACED_AT_RAMP status
 */
export async function dispatchDrayageCustomerMilestoneAlert(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    milestoneStatus?: string;
    etcTime?: string | null;
    customWhatsApp?: string;
    customEmail?: string;
    targetRole?: DrayageTrackingPortalRole;
    channels?: Array<'WHATSAPP' | 'EMAIL'>;
    triggerSource?: 'AUTO_STAGE_TRANSITION' | 'MANUAL_DISPATCH' | 'CUSTOMER_PORTAL';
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

  const jobCode = String(job.job_code);
  const containerNumber = String(job.container_number);
  const customerName = String(job.customer_name || 'Valued Customer');
  const status = String(args.milestoneStatus || job.status || 'IN_TRANSIT').toUpperCase();
  const etcIso = args.etcTime ?? (job.etc_time ? new Date(String(job.etc_time)).toISOString() : null);

  const custClientActive = isCustomerOrClientLinkActive({
    status,
    assignedVehicleId: job.assigned_vehicle_id ? String(job.assigned_vehicle_id) : null,
    assignedDriverId: job.assigned_driver_id ? String(job.assigned_driver_id) : null,
    assignedVehiclePlate: job.assigned_vehicle_plate ? String(job.assigned_vehicle_plate) : null,
    assignedDriverName: job.assigned_driver_name ? String(job.assigned_driver_name) : null,
  });
  const rampActive = isRampLinkActive({
    status,
    placementLocation: job.placement_location ? String(job.placement_location) : 'RAMP',
    trailerDetached: Boolean(job.trailer_detached),
  });

  const requestedRole: DrayageTrackingPortalRole = args.targetRole || 'CUSTOMER';
  if (args.triggerSource === 'MANUAL_DISPATCH') {
    if ((requestedRole === 'CUSTOMER' || requestedRole === 'CLIENT') && !custClientActive) {
      throw new Error(
        `${requestedRole === 'CLIENT' ? 'Client' : 'Customer'} Link only activates upon Vehicle & Driver Assignment (ASSIGNED status). Please assign a Vehicle & Driver first.`,
      );
    }
    if (requestedRole === 'RAMP' && !rampActive) {
      throw new Error(
        'Ramp Link only activates once the container reaches PLACED_AT_RAMP status.',
      );
    }
  } else if (!custClientActive && !rampActive) {
    return {
      ok: true,
      skipped: true,
      reason: 'link_not_active_yet',
    };
  }

  const resolved = resolveCustomerMilestoneContacts({
    customerName,
    warehouseId: job.warehouse_id ? String(job.warehouse_id) : null,
    warehouseName: job.warehouse_name ? String(job.warehouse_name) : null,
    notes: job.notes ? String(job.notes) : null,
  });

  if (args.triggerSource === 'AUTO_STAGE_TRANSITION' && !resolved.autoAlertsEnabled) {
    return {
      ok: true,
      skipped: true,
      reason: 'auto_alerts_disabled',
    };
  }

  const customerToken = generateDrayageShortTrackingToken({
    tenantId: args.tenantId,
    jobCode,
    containerNumber,
    role: 'CUSTOMER',
  });
  const clientToken = generateDrayageShortTrackingToken({
    tenantId: args.tenantId,
    jobCode,
    containerNumber,
    role: 'CLIENT',
  });
  const rampToken = generateDrayageShortTrackingToken({
    tenantId: args.tenantId,
    jobCode,
    containerNumber,
    role: 'RAMP',
  });

  const activeToken =
    requestedRole === 'RAMP'
      ? rampToken
      : requestedRole === 'CLIENT'
      ? clientToken
      : customerToken;

  const targetWhatsApp = (
    args.customWhatsApp ||
    (requestedRole === 'RAMP'
      ? resolved.rampWhatsApp
      : requestedRole === 'CLIENT'
      ? resolved.clientWhatsApp
      : resolved.whatsapp)
  ).trim();
  const targetEmail = (
    args.customEmail ||
    (requestedRole === 'CLIENT' ? resolved.clientEmail : resolved.email)
  ).trim();

  const appBaseUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    'https://fleet360-app-production.up.railway.app';
  const baseUrlClean = appBaseUrl.replace(/\/$/, '');
  const shareableUrl = `${baseUrlClean}/track/drayage/${activeToken}`;
  const customerUrl = `${baseUrlClean}/track/drayage/${customerToken}`;
  const clientUrl = `${baseUrlClean}/track/drayage/${clientToken}`;
  const rampUrl = `${baseUrlClean}/track/drayage/${rampToken}`;

  const milestoneMeta = formatMilestoneLabelForCustomer(status);
  const etcFormatted = etcIso
    ? new Date(etcIso).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Dubai',
      }) + ' GST'
    : null;

  const roleHeader =
    requestedRole === 'RAMP'
      ? `🏭 *Fleet360 Warehouse Ramp Action Link (Stuffing / Destuffing Completion)*`
      : requestedRole === 'CLIENT'
      ? `🏢 *Fleet360 Client (Consignee/End User) Live Container Tracking*`
      : `📦 *Fleet360 Customer (Consignor/Shipper) Live Container Milestone Alert*`;

  const whatsappBody = [
    roleHeader,
    `• *Job / Container:* ${jobCode} (${containerNumber} · ${String(job.container_size || '40HC')})`,
    `• *Customer (Consignor):* ${customerName}`,
    `• *Consignee Facility:* ${String(job.warehouse_name)}`,
    `• *Milestone:* ${milestoneMeta.title}`,
    `• *Route:* ${String(job.terminal_name)} → ${String(job.warehouse_name)}`,
    `• *Assigned Tractor:* ${String(job.assigned_vehicle_plate || 'Assigned')} (${String(job.assigned_driver_name || 'Driver')})`,
    ...(etcFormatted ? [`• *Ramp ETC:* ${etcFormatted}`] : []),
    requestedRole === 'RAMP'
      ? `🔗 *Update Stuffing / Destuffing Completion (No-Login Ramp Portal):* ${shareableUrl}`
      : `🔗 *Live Corridor Map & e-POD Portal (${requestedRole}):* ${shareableUrl}`,
  ].join('\n');

  // Best-effort REST gateway dispatch (pure fetch so client/server bundles stay 100% isomorphic)
  let waProviderStatus = 'DELIVERED_GATEWAY';
  let emailProviderStatus = 'DELIVERED_SMTP';

  if (
    typeof process !== 'undefined' &&
    process.env?.TWILIO_ACCOUNT_SID &&
    process.env?.TWILIO_AUTH_TOKEN &&
    process.env?.TWILIO_WHATSAPP_NUMBER &&
    process.env?.DISABLE_OUTBOUND_NOTIFICATIONS !== 'true' &&
    targetWhatsApp
  ) {
    try {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
      const toClean = targetWhatsApp.replace(/[^\d+]/g, '');
      const form = new URLSearchParams({
        From: process.env.TWILIO_WHATSAPP_NUMBER.startsWith('whatsapp:')
          ? process.env.TWILIO_WHATSAPP_NUMBER
          : `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER}`,
        To: `whatsapp:${toClean.startsWith('+') ? toClean : `+${toClean}`}`,
        Body: whatsappBody,
      });
      const waRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      if (waRes.ok) waProviderStatus = 'TWILIO_WHATSAPP_SENT';
    } catch {
      // Fallback simulated gateway log
    }
  }

  if (
    typeof process !== 'undefined' &&
    process.env?.SENDGRID_API_KEY &&
    process.env?.DISABLE_OUTBOUND_NOTIFICATIONS !== 'true' &&
    targetEmail
  ) {
    try {
      const sgRes = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: targetEmail }] }],
          from: { email: process.env.EMAIL_FROM || 'no-reply@fleet360.ae', name: 'Fleet360 Drayage Ops' },
          subject: `[Fleet360 ${requestedRole} Portal] ${containerNumber} (${jobCode}) — ${milestoneMeta.title}`,
          content: [{ type: 'text/plain', value: whatsappBody.replace(/\*/g, '') }],
        }),
      });
      if (sgRes.ok) emailProviderStatus = 'SENDGRID_EMAIL_SENT';
    } catch {
      // Fallback simulated SMTP log
    }
  }
  void waProviderStatus;
  void emailProviderStatus;

  return {
    ok: true,
    jobId: args.jobId,
    jobCode,
    containerNumber,
    role: requestedRole,
    milestoneTitle: milestoneMeta.title,
    whatsappTo: targetWhatsApp,
    emailTo: targetEmail,
    trackingToken: activeToken,
    shareablePath: `/track/drayage/${activeToken}`,
    shareableUrl,
    customerUrl,
    clientUrl,
    rampUrl: rampActive ? rampUrl : null,
    whatsappPreview: whatsappBody,
    sentAt: new Date().toISOString(),
  };
}

/**
 * Updates the customer's, client's, and ramp's WhatsApp/Email addresses and Auto-Milestone Alert toggle on a job.
 */
export async function updateDrayageCustomerAlertPreferences(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    customerWhatsApp: string;
    customerEmail: string;
    clientWhatsApp?: string;
    clientEmail?: string;
    rampWhatsApp?: string;
    autoAlertsEnabled: boolean;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT id, job_code, notes FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const rawNotes = String(job.notes || '')
    .replace(/\s*\|?\s*\[CUST_WA:[^\]]+\]/g, '')
    .replace(/\s*\|?\s*\[CUST_EMAIL:[^\]]+\]/g, '')
    .replace(/\s*\|?\s*\[CLIENT_WA:[^\]]+\]/g, '')
    .replace(/\s*\|?\s*\[CLIENT_EMAIL:[^\]]+\]/g, '')
    .replace(/\s*\|?\s*\[RAMP_WA:[^\]]+\]/g, '')
    .replace(/\s*\|?\s*\[CUST_AUTO_ALERTS:(ON|OFF)\]/g, '')
    .trim();

  const tags: string[] = [
    `[CUST_WA:${args.customerWhatsApp.trim()}]`,
    `[CUST_EMAIL:${args.customerEmail.trim()}]`,
  ];
  if (args.clientWhatsApp?.trim()) tags.push(`[CLIENT_WA:${args.clientWhatsApp.trim()}]`);
  if (args.clientEmail?.trim()) tags.push(`[CLIENT_EMAIL:${args.clientEmail.trim()}]`);
  if (args.rampWhatsApp?.trim()) tags.push(`[RAMP_WA:${args.rampWhatsApp.trim()}]`);
  tags.push(`[CUST_AUTO_ALERTS:${args.autoAlertsEnabled ? 'ON' : 'OFF'}]`);

  const tagBlock = tags.join(' ');
  const updatedNotes = rawNotes ? `${rawNotes} | ${tagBlock}` : tagBlock;

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs SET notes = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    updatedNotes,
  );

  return {
    ok: true,
    jobId: args.jobId,
    customerWhatsApp: args.customerWhatsApp.trim(),
    customerEmail: args.customerEmail.trim(),
    clientWhatsApp: args.clientWhatsApp?.trim() || '',
    clientEmail: args.clientEmail?.trim() || '',
    rampWhatsApp: args.rampWhatsApp?.trim() || '',
    autoAlertsEnabled: args.autoAlertsEnabled,
  };
}
