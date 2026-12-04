/**
 * Deliver a rule-based notification now, in the event's tenant, across ALL
 * supported Fleet360 channels:
 *   - EMAIL     → canonical platform email / IntegrationConfig (`sendServerEmail`)
 *   - WHATSAPP  → Twilio WhatsApp (`@/lib/whatsapp`)
 *   - SMS       → Twilio SMS (`@/lib/sms`)
 *   - PUSH      → Unified Web Push (VAPID) + Mobile FCM (`@/lib/push/unified-dispatcher`)
 *   - IN_APP    → Already persisted by AlertEngineConsumer; recorded as Sent
 *
 * Recipients can be:
 *   - JSON object (`{"email":…}`, `{"phone":…}`, `{"userId":…}`)
 *   - Email address (`ops@company.com`)
 *   - Phone number (`+971501234567`)
 *   - Tenant role alias / code (`ADMIN`, `TENANT_ADMIN`, `FLEET_MANAGER`,
 *     `DISPATCHER`, `FINANCE`, `MAINTENANCE_MANAGER`, `FSM_ADMIN`, etc.)
 *   - Tenant member userId
 *
 * Every outcome is recorded in NotificationLog (Sent / Quarantined / Failed /
 * Unsupported / Undeliverable) — never parked as 'Pending'.
 * Never throws so a retry cannot double-notify recipients.
 */
import { randomUUID } from 'crypto';
import { prisma } from '@/lib/prisma';
import { sendServerEmail } from '@/lib/notifications';
import { sendWhatsApp } from '@/lib/whatsapp';
import { sendSms } from '@/lib/sms';
import { sendPushToUsers } from '@/lib/push/unified-dispatcher';
import {
  getMemberContactById,
  getMemberEmailById,
  getRoleHolders,
  getRoleHoldersWithContacts,
  type TenantMemberContact,
} from '@/lib/workflow-db';

/** Legacy role aliases mapped to canonical tenant role codes. */
const ROLE_ALIASES: Record<string, string> = {
  FLEET_MANAGER: 'FLEET_MANAGER',
  ADMIN: 'TENANT_ADMIN',
  TENANT_ADMIN: 'TENANT_ADMIN',
  DISPATCHER: 'DISPATCHER',
  FINANCE: 'FINANCE_MANAGER',
  FINANCE_MANAGER: 'FINANCE_MANAGER',
  MAINTENANCE_MANAGER: 'MAINTENANCE_MANAGER',
  FSM_ADMIN: 'FSM_ADMIN',
  LEASING_MANAGER: 'LEASING_MANAGER',
  OPS_MANAGER: 'OPS_MANAGER',
  OPERATIONS_MANAGER: 'OPERATIONS_MANAGER',
  DRIVER: 'DRIVER',
  FIELD_TECHNICIAN: 'FIELD_TECHNICIAN',
};

const EMAIL_RE = /^[^\s@"'{}<>]+@[^\s@"'{}<>]+\.[^\s@"'{}<>]+$/;
const PHONE_RE = /^\+?[0-9][0-9\s()-]{6,18}$/;
/** Uppercase role code (e.g. CUSTOM_APPROVER, SAFETY_OFFICER). */
const ROLE_CODE_RE = /^[A-Z][A-Z0-9_]{2,40}$/;
/** User ids (uuid / cuid-style): no '@', no spaces, no braces. */
const USER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function resolveRoleCode(token: string): string | null {
  const upper = token.toUpperCase();
  if (ROLE_ALIASES[upper]) return ROLE_ALIASES[upper];
  // Treat ALL_CAPS tokens with underscore (or explicit known role words) as role codes,
  // avoiding collision with lowercase user IDs like "user-0000001".
  if (token === upper && token.includes('_') && ROLE_CODE_RE.test(token)) return token;
  return null;
}

/** Email addresses for one rule recipient: `{"email":…}`, an address, a role, or a user id. */
export async function resolveRecipient(tenantId: string, recipient: string): Promise<string[]> {
  const r = recipient.trim();
  if (r.startsWith('{')) {
    try {
      const parsed = JSON.parse(r) as { email?: unknown };
      if (typeof parsed?.email === 'string' && EMAIL_RE.test(parsed.email.trim())) {
        return [parsed.email.trim().toLowerCase()];
      }
    } catch { /* not JSON */ }
    return [];
  }
  if (EMAIL_RE.test(r)) return [r.toLowerCase()];
  const role = resolveRoleCode(r);
  if (role) return (await getRoleHolders(tenantId, role)).map((h) => h.email);
  if (USER_ID_RE.test(r)) {
    const email = await getMemberEmailById(tenantId, r);
    return email ? [email] : [];
  }
  return [];
}

/** Resolve a recipient string into structured tenant contacts (for WhatsApp, SMS, Push). */
async function resolveRecipientContacts(
  tenantId: string,
  recipient: string,
): Promise<{ contacts: TenantMemberContact[]; directPhones: string[] }> {
  const r = recipient.trim();
  if (!r) return { contacts: [], directPhones: [] };

  if (r.startsWith('{')) {
    try {
      const parsed = JSON.parse(r) as { email?: unknown; phone?: unknown; mobile?: unknown; userId?: unknown };
      const directPhones: string[] = [];
      const phone = typeof parsed.phone === 'string' ? parsed.phone : typeof parsed.mobile === 'string' ? parsed.mobile : '';
      if (phone && PHONE_RE.test(phone.trim())) directPhones.push(phone.trim());
      if (typeof parsed.userId === 'string' && USER_ID_RE.test(parsed.userId.trim())) {
        const contact = await getMemberContactById(tenantId, parsed.userId.trim());
        return { contacts: contact ? [contact] : [], directPhones };
      }
      if (directPhones.length > 0) return { contacts: [], directPhones };
    } catch { /* not JSON */ }
    return { contacts: [], directPhones: [] };
  }

  if (PHONE_RE.test(r)) {
    return { contacts: [], directPhones: [r] };
  }

  const role = resolveRoleCode(r);
  if (role) {
    const contacts = await getRoleHoldersWithContacts(tenantId, role);
    return { contacts, directPhones: [] };
  }

  if (USER_ID_RE.test(r)) {
    const contact = await getMemberContactById(tenantId, r);
    return { contacts: contact ? [contact] : [], directPhones: [] };
  }

  return { contacts: [], directPhones: [] };
}

export type DeliveryOutcome = 'Sent' | 'Failed' | 'Unsupported' | 'Undeliverable' | 'Quarantined';

async function record(
  recipient: string,
  channel: string,
  subject: string,
  body: string,
  triggerReason: string,
  status: string,
) {
  await prisma.notificationLog.create({
    data: { id: randomUUID(), recipient, type: channel, subject, body, triggerReason, status },
  }).catch((e) => console.error('[notification-delivery] could not record outcome:', e));
}

export async function deliverNotification(args: {
  tenantId: string;
  channel: string;
  recipient: string;
  subject: string;
  body: string;
  triggerReason: string;
  url?: string;
}): Promise<DeliveryOutcome[]> {
  const { tenantId, channel, recipient, subject, body, triggerReason, url } = args;
  const normalizedChannel = channel.trim().toUpperCase();

  // ── 1. IN_APP (Alert row already written by AlertEngineConsumer) ───────────
  if (normalizedChannel === 'IN_APP' || normalizedChannel === 'INAPP') {
    await record(recipient, normalizedChannel, subject, body, triggerReason, 'Sent');
    return ['Sent'];
  }

  // ── 2. EMAIL ───────────────────────────────────────────────────────────────
  if (normalizedChannel === 'EMAIL') {
    let addresses: string[];
    try {
      addresses = await resolveRecipient(tenantId, recipient);
    } catch (e) {
      console.error(`[notification-delivery] could not resolve ${recipient}:`, e);
      await record(recipient, channel, subject, body, triggerReason, 'Failed');
      return ['Failed'];
    }
    if (addresses.length === 0) {
      await record(recipient, channel, subject, body, triggerReason, 'Undeliverable');
      return ['Undeliverable'];
    }

    const outcomes: DeliveryOutcome[] = [];
    for (const address of addresses) {
      // sendServerEmail records its own NotificationLog row and never throws.
      outcomes.push((await sendServerEmail(address, subject, body, triggerReason)) ? 'Sent' : 'Failed');
    }
    return outcomes;
  }

  // ── 3. WHATSAPP ────────────────────────────────────────────────────────────
  if (normalizedChannel === 'WHATSAPP') {
    let resolved: { contacts: TenantMemberContact[]; directPhones: string[] };
    try {
      resolved = await resolveRecipientContacts(tenantId, recipient);
    } catch (e) {
      console.error(`[notification-delivery] could not resolve WhatsApp ${recipient}:`, e);
      await record(recipient, channel, subject, body, triggerReason, 'Failed');
      return ['Failed'];
    }
    const phones = Array.from(
      new Set([
        ...resolved.directPhones,
        ...resolved.contacts.map((c) => c.mobileNumber).filter((p): p is string => Boolean(p)),
      ]),
    );
    if (phones.length === 0) {
      await record(recipient, channel, subject, body, triggerReason, 'Undeliverable');
      return ['Undeliverable'];
    }

    const text = `*${subject}*\n\n${stripHtmlToPlainText(body)}`.slice(0, 1500);
    const outcomes: DeliveryOutcome[] = [];
    for (const phone of phones) {
      const res = await sendWhatsApp({ to: phone, body: text });
      const status: DeliveryOutcome = res.sent
        ? 'Sent'
        : res.reason === 'quarantined_in_staging'
          ? 'Quarantined'
          : 'Failed';
      await record(phone, 'WHATSAPP', subject, text, triggerReason, status);
      outcomes.push(status);
    }
    return outcomes;
  }

  // ── 4. SMS ─────────────────────────────────────────────────────────────────
  if (normalizedChannel === 'SMS') {
    let resolved: { contacts: TenantMemberContact[]; directPhones: string[] };
    try {
      resolved = await resolveRecipientContacts(tenantId, recipient);
    } catch (e) {
      console.error(`[notification-delivery] could not resolve SMS ${recipient}:`, e);
      await record(recipient, channel, subject, body, triggerReason, 'Failed');
      return ['Failed'];
    }
    const phones = Array.from(
      new Set([
        ...resolved.directPhones,
        ...resolved.contacts.map((c) => c.mobileNumber).filter((p): p is string => Boolean(p)),
      ]),
    );
    if (phones.length === 0) {
      await record(recipient, channel, subject, body, triggerReason, 'Undeliverable');
      return ['Undeliverable'];
    }

    const text = `${subject}: ${stripHtmlToPlainText(body)}`.slice(0, 480);
    const outcomes: DeliveryOutcome[] = [];
    for (const phone of phones) {
      const res = await sendSms({ to: phone, body: text });
      const status: DeliveryOutcome = res.sent
        ? 'Sent'
        : res.reason === 'quarantined_in_staging'
          ? 'Quarantined'
          : 'Failed';
      await record(phone, 'SMS', subject, text, triggerReason, status);
      outcomes.push(status);
    }
    return outcomes;
  }

  // ── 5. PUSH (Unified Web Push VAPID + Mobile FCM) ──────────────────────────
  if (normalizedChannel === 'PUSH' || normalizedChannel === 'MOBILE_PUSH' || normalizedChannel === 'WEB_PUSH') {
    let resolved: { contacts: TenantMemberContact[]; directPhones: string[] };
    try {
      resolved = await resolveRecipientContacts(tenantId, recipient);
    } catch (e) {
      console.error(`[notification-delivery] could not resolve Push ${recipient}:`, e);
      await record(recipient, channel, subject, body, triggerReason, 'Failed');
      return ['Failed'];
    }
    const userIds = Array.from(new Set(resolved.contacts.map((c) => c.userId).filter(Boolean)));
    if (userIds.length === 0) {
      await record(recipient, channel, subject, body, triggerReason, 'Undeliverable');
      return ['Undeliverable'];
    }

    const plainBody = stripHtmlToPlainText(body).slice(0, 220);
    const summary = await sendPushToUsers(tenantId, userIds, {
      title: subject.slice(0, 120),
      body: plainBody,
      url: url || '/platform',
      tag: `alert-${triggerReason.slice(0, 48)}`,
      data: { type: 'RULE_NOTIFICATION', triggerReason },
    });

    const status: DeliveryOutcome =
      summary.sent > 0
        ? 'Sent'
        : summary.reason === 'quarantined_in_staging'
          ? 'Quarantined'
          : summary.reason === 'no_devices' || summary.reason === 'muted_by_preference'
            ? 'Undeliverable'
            : 'Failed';
    await record(recipient, 'PUSH', subject, plainBody, triggerReason, status);
    return [status];
  }

  // ── Unknown channel ────────────────────────────────────────────────────────
  await record(recipient, channel, subject, body, triggerReason, 'Unsupported');
  return ['Unsupported'];
}
