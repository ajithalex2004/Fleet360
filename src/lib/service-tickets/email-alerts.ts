/**
 * Branded HTML + Plain-Text FSM Email Alerts:
 *   1. Request Confirmation Email — sent to the requestor / inbound email sender /
 *      customer contact whenever a new service request or ticket is created.
 *   2. Technician / Ticket Assignment Alert — sent to the assigned technician or
 *      assignee when a ticket is assigned/reassigned.
 *   3. Field Visit Dispatch Alert — sent to every assigned crew member (LEAD /
 *      HELPER / SUPERVISOR) when a visit is scheduled or rescheduled, plus an
 *      optional customer appointment notice.
 *
 * All helpers are best-effort (never throw into HTTP handlers) and use the
 * platform email transport in `@/lib/email` (`alert@fleet360.ae`).
 */

import { sendEmail, type EmailSendResult } from '@/lib/email';
import { bestEffortInTx } from '@/lib/db/best-effort';
import type { TxClient } from '@/lib/rls';
import type { FsmWorkVisit } from '@/lib/service-tickets/dispatch';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IGNORED_SENDER_RE = /^(no-?reply|donotreply|mailer-daemon|postmaster)@/i;

export interface FsmEmailDeps {
  sendEmailFn?: typeof sendEmail;
  appUrl?: string;
}

export interface FsmEmailDispatchOutcome {
  attempted: boolean;
  sent: boolean;
  recipients: string[];
  reason?: string;
}

function getAppBaseUrl(override?: string): string {
  const raw =
    override ||
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
    'https://fleet360-app-production.up.railway.app';
  return raw.replace(/\/+$/, '');
}

/** Deduplicate and validate email addresses, skipping empty/malformed/no-reply addresses. */
export function collectValidEmails(
  candidates: ReadonlyArray<string | null | undefined>,
  exclude: ReadonlyArray<string | null | undefined> = [],
): string[] {
  const excluded = new Set(
    exclude
      .map((e) => (typeof e === 'string' ? e.trim().toLowerCase() : ''))
      .filter(Boolean),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!EMAIL_RE.test(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (IGNORED_SENDER_RE.test(lower)) continue;
    if (excluded.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDubaiWindow(startIso: string, endIso: string): string {
  try {
    const start = new Date(startIso);
    const end = new Date(endIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return `${startIso} – ${endIso}`;
    }
    const dateFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dubai',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    const timeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dubai',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const sDate = dateFmt.format(start);
    const eDate = dateFmt.format(end);
    if (sDate === eDate) {
      return `${sDate}, ${timeFmt.format(start)} – ${timeFmt.format(end)} (UAE)`;
    }
    return `${sDate} ${timeFmt.format(start)} – ${eDate} ${timeFmt.format(end)} (UAE)`;
  } catch {
    return `${startIso} – ${endIso}`;
  }
}

function channelDisplay(channel?: string | null): string {
  switch ((channel || '').toUpperCase()) {
    case 'EMAIL':
      return 'Inbound Email';
    case 'PORTAL':
    case 'CUSTOMER_PORTAL':
      return 'Customer Portal';
    case 'IOT':
      return 'IoT / BMS Alert';
    case 'WHATSAPP':
      return 'WhatsApp';
    case 'PHONE':
      return 'Phone Desk';
    default:
      return 'Web Desk';
  }
}

function renderBrandedEmail(opts: {
  badge: string;
  accentHex?: string;
  heading: string;
  intro: string;
  rows: Array<{ label: string; value: string }>;
  note?: string | null;
  ctaLabel?: string;
  ctaUrl?: string;
  footerHint?: string;
}): { html: string; text: string } {
  const accent = opts.accentHex || '#059669';
  const rowsHtml = opts.rows
    .filter((r) => r.value.trim().length > 0)
    .map(
      (r) =>
        `<tr>` +
        `<td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:13px;width:36%;font-weight:600;">${escapeHtml(r.label)}</td>` +
        `<td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:500;">${escapeHtml(r.value)}</td>` +
        `</tr>`,
    )
    .join('');

  const noteHtml = opts.note?.trim()
    ? `<div style="margin-top:16px;padding:12px 14px;background:#f8fafc;border-left:3px solid ${accent};border-radius:6px;color:#334155;font-size:13px;line-height:1.5;">${escapeHtml(opts.note.trim())}</div>`
    : '';

  const ctaHtml =
    opts.ctaLabel && opts.ctaUrl
      ? `<div style="margin-top:20px;"><a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:10px 18px;background:${accent};color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:700;">${escapeHtml(opts.ctaLabel)}</a></div>`
      : '';

  const html =
    `<!doctype html><html><body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">` +
    `<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">` +
    `<div style="background:#0f172a;padding:18px 24px;color:#ffffff;">` +
    `<div style="display:inline-block;padding:3px 10px;border-radius:999px;background:${accent};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;">${escapeHtml(opts.badge)}</div>` +
    `<h1 style="margin:10px 0 0;font-size:18px;line-height:1.3;color:#ffffff;">${escapeHtml(opts.heading)}</h1>` +
    `</div>` +
    `<div style="padding:22px 24px;">` +
    `<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">${escapeHtml(opts.intro)}</p>` +
    `<table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;">${rowsHtml}</table>` +
    noteHtml +
    ctaHtml +
    `</div>` +
    `<div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;color:#64748b;font-size:11px;line-height:1.5;">` +
    `${escapeHtml(opts.footerHint || 'Fleet360 Field Service Management — Automated Notification')}` +
    `</div>` +
    `</div></body></html>`;

  const textLines = [
    `${opts.badge}: ${opts.heading}`,
    '',
    opts.intro,
    '',
    ...opts.rows.filter((r) => r.value.trim()).map((r) => `- ${r.label}: ${r.value}`),
    ...(opts.note?.trim() ? ['', `Notes: ${opts.note.trim()}`] : []),
    ...(opts.ctaLabel && opts.ctaUrl ? ['', `${opts.ctaLabel}: ${opts.ctaUrl}`] : []),
    '',
    opts.footerHint || 'Fleet360 Field Service Management',
  ];

  return { html, text: textLines.join('\n') };
}

async function safeDispatch(
  recipients: string[],
  subject: string,
  rendered: { html: string; text: string },
  deps: FsmEmailDeps = {},
): Promise<FsmEmailDispatchOutcome> {
  if (recipients.length === 0) {
    return { attempted: false, sent: false, recipients: [], reason: 'no_recipient' };
  }
  const sender = deps.sendEmailFn ?? sendEmail;
  try {
    const res: EmailSendResult = await sender({
      to: recipients,
      subject,
      html: rendered.html,
      text: rendered.text,
    });
    return {
      attempted: true,
      sent: res.sent,
      recipients,
      reason: res.reason ?? res.error,
    };
  } catch (err) {
    return {
      attempted: true,
      sent: false,
      recipients,
      reason: err instanceof Error ? err.message : 'send_error',
    };
  }
}

/**
 * 1. Request Confirmation Email — sent to the requestor / inbound email sender /
 *    customer contact whenever a new service request or ticket is created.
 */
export async function sendRequestConfirmationEmail(
  input: {
    readableId: string;
    title: string;
    serviceTypeName: string;
    priority: string;
    status: string;
    requestChannel?: string | null;
    assignedDepartment?: string | null;
    assignedTo?: string | null;
    requestorName?: string | null;
    slaTargetHours?: number | null;
    recipientEmails: ReadonlyArray<string | null | undefined>;
  },
  deps: FsmEmailDeps = {},
): Promise<FsmEmailDispatchOutcome> {
  const recipients = collectValidEmails(input.recipientEmails);
  if (recipients.length === 0) {
    return { attempted: false, sent: false, recipients: [], reason: 'no_recipient' };
  }

  const appUrl = getAppBaseUrl(deps.appUrl);
  const greeting = input.requestorName ? `Hello ${input.requestorName},` : 'Hello,';
  const subject = `[Fleet360 FSM] Request Confirmed — ${input.readableId}: ${input.title}`;
  const rendered = renderBrandedEmail({
    badge: 'Request Confirmation',
    accentHex: '#059669',
    heading: `Service Request ${input.readableId} Received`,
    intro: `${greeting} Your service request has been logged in Fleet360 and routed to our field operations team.`,
    rows: [
      { label: 'Reference #', value: input.readableId },
      { label: 'Subject', value: input.title },
      { label: 'Service Category', value: input.serviceTypeName },
      { label: 'Priority', value: input.priority },
      { label: 'Current Status', value: input.status },
      { label: 'Channel', value: channelDisplay(input.requestChannel) },
      ...(input.assignedDepartment ? [{ label: 'Owning Department', value: input.assignedDepartment }] : []),
      ...(input.assignedTo ? [{ label: 'Assigned To', value: input.assignedTo }] : []),
      ...(typeof input.slaTargetHours === 'number' && Number.isFinite(input.slaTargetHours)
        ? [{ label: 'Target SLA', value: `${input.slaTargetHours} hour(s)` }]
        : []),
    ],
    note: `Keep reference ${input.readableId} in the subject line if replying by email so your message threads directly onto this request.`,
    ctaLabel: 'View Service Portal',
    ctaUrl: `${appUrl}/service-tickets`,
    footerHint: `Fleet360 Field Service Management · Reference ${input.readableId}`,
  });

  return safeDispatch(recipients, subject, rendered, deps);
}

/**
 * 2. Request Assignment Email Alert — sent to the newly assigned technician /
 *    assignee (and optionally a clean assignment notice to the requestor).
 */
export async function sendTicketAssignmentAlertEmail(
  input: {
    readableId: string;
    title: string;
    serviceTypeName: string;
    priority: string;
    status: string;
    assignedDepartment?: string | null;
    assigneeEmail?: string | null;
    assigneeName?: string | null;
    customerEmails?: ReadonlyArray<string | null | undefined>;
    note?: string | null;
  },
  deps: FsmEmailDeps = {},
): Promise<{ technician: FsmEmailDispatchOutcome; customer: FsmEmailDispatchOutcome }> {
  const appUrl = getAppBaseUrl(deps.appUrl);
  const techRecipients = collectValidEmails([input.assigneeEmail]);
  const customerRecipients = collectValidEmails(input.customerEmails ?? [], techRecipients);

  const techPromise =
    techRecipients.length === 0
      ? Promise.resolve<FsmEmailDispatchOutcome>({ attempted: false, sent: false, recipients: [], reason: 'no_recipient' })
      : safeDispatch(
          techRecipients,
          `[Fleet360 FSM] Request Assigned — ${input.readableId} (${input.priority})`,
          renderBrandedEmail({
            badge: 'Work Order Assigned',
            accentHex: '#4f46e5',
            heading: `${input.readableId}: ${input.title}`,
            intro: `${input.assigneeName ? `Hi ${input.assigneeName}, ` : ''}A field service request has been assigned to you.`,
            rows: [
              { label: 'Request #', value: input.readableId },
              { label: 'Title', value: input.title },
              { label: 'Service Type', value: input.serviceTypeName },
              { label: 'Priority', value: input.priority },
              { label: 'Status', value: input.status },
              ...(input.assignedDepartment ? [{ label: 'Department', value: input.assignedDepartment }] : []),
            ],
            note: input.note,
            ctaLabel: 'Open Technician App',
            ctaUrl: `${appUrl}/technician-app`,
            footerHint: `Fleet360 Dispatch · Request ${input.readableId}`,
          }),
          deps,
        );

  const custPromise =
    customerRecipients.length === 0
      ? Promise.resolve<FsmEmailDispatchOutcome>({ attempted: false, sent: false, recipients: [], reason: 'no_recipient' })
      : safeDispatch(
          customerRecipients,
          `[Fleet360 FSM] Technician Assigned — ${input.readableId}`,
          renderBrandedEmail({
            badge: 'Assignment Update',
            accentHex: '#0284c7',
            heading: `Technician Assigned to ${input.readableId}`,
            intro: `Your service request "${input.title}" has been assigned to ${input.assigneeName || input.assigneeEmail || 'a field technician'}.`,
            rows: [
              { label: 'Reference #', value: input.readableId },
              { label: 'Assigned Specialist', value: input.assigneeName || input.assigneeEmail || 'Field Technician' },
              { label: 'Status', value: input.status },
              { label: 'Priority', value: input.priority },
            ],
            footerHint: `Fleet360 Field Service Management · Reference ${input.readableId}`,
          }),
          deps,
        );

  const [technician, customer] = await Promise.all([techPromise, custPromise]);
  return { technician, customer };
}

/**
 * 3. Field Visit Dispatch & Assignment Alert — sent to every assigned crew
 *    member when a visit is scheduled or rescheduled, plus an optional
 *    appointment notice to the customer/requestor.
 */
export async function sendVisitAssignmentAlertEmail(
  input: {
    visit: FsmWorkVisit;
    isReschedule?: boolean;
    customerEmails?: ReadonlyArray<string | null | undefined>;
  },
  deps: FsmEmailDeps = {},
): Promise<{ crew: FsmEmailDispatchOutcome; customer: FsmEmailDispatchOutcome }> {
  const { visit } = input;
  const appUrl = getAppBaseUrl(deps.appUrl);
  const ref = visit.ticketReadableId ?? visit.ticketId.slice(0, 8);
  const windowLabel = formatDubaiWindow(visit.scheduledStartAt, visit.scheduledEndAt);
  const crewEmails = collectValidEmails(visit.crew.map((c) => c.email));
  const crewSummary = visit.crew.map((c) => `${c.fullName} (${c.role})`).join(', ');
  const lead = visit.crew.find((c) => c.role === 'LEAD') ?? visit.crew[0] ?? null;

  const crewPromise =
    crewEmails.length === 0
      ? Promise.resolve<FsmEmailDispatchOutcome>({ attempted: false, sent: false, recipients: [], reason: 'no_recipient' })
      : safeDispatch(
          crewEmails,
          `[Fleet360 FSM] ${input.isReschedule ? 'Updated Dispatch' : 'Visit Assigned'} — ${ref} Visit #${visit.visitNumber} (${visit.ticketPriority})`,
          renderBrandedEmail({
            badge: input.isReschedule ? 'Dispatch Updated' : 'New Field Visit Assigned',
            accentHex: '#059669',
            heading: `${ref} · Visit #${visit.visitNumber} — ${visit.ticketTitle}`,
            intro: input.isReschedule
              ? 'Your scheduled field visit details or crew assignment have been updated.'
              : 'You have been dispatched to a new field service visit. Open the Technician App to view Job Details, checklists, and van stock.',
            rows: [
              { label: 'Work Order', value: `${ref} (Visit #${visit.visitNumber})` },
              { label: 'Job Title', value: visit.ticketTitle },
              { label: 'Priority', value: visit.ticketPriority },
              { label: 'Scheduled Window', value: windowLabel },
              { label: 'Assigned Crew', value: crewSummary || 'Assigned Technician' },
              ...(visit.siteName ? [{ label: 'Site', value: visit.siteName }] : []),
              ...(visit.siteAddress ? [{ label: 'Address', value: visit.siteAddress }] : []),
            ],
            note: visit.dispatchNotes,
            ctaLabel: 'Open Job Details in Technician App',
            ctaUrl: `${appUrl}/technician-app`,
            footerHint: `Fleet360 Field Dispatch · ${ref} Visit #${visit.visitNumber}`,
          }),
          deps,
        );

  const customerEmails = collectValidEmails(input.customerEmails ?? [], crewEmails);
  const customerPromise =
    customerEmails.length === 0
      ? Promise.resolve<FsmEmailDispatchOutcome>({ attempted: false, sent: false, recipients: [], reason: 'no_recipient' })
      : safeDispatch(
          customerEmails,
          `[Fleet360 FSM] Field Visit ${input.isReschedule ? 'Rescheduled' : 'Scheduled'} — ${ref}`,
          renderBrandedEmail({
            badge: input.isReschedule ? 'Visit Rescheduled' : 'Visit Scheduled',
            accentHex: '#0284c7',
            heading: `Field Visit #${visit.visitNumber} for ${ref}`,
            intro: `A field technician visit has been ${input.isReschedule ? 'rescheduled' : 'scheduled'} for your service request "${visit.ticketTitle}".`,
            rows: [
              { label: 'Reference #', value: ref },
              { label: 'Lead Technician', value: lead ? `${lead.fullName} (${lead.employeeCode})` : 'Field Operations Team' },
              { label: 'Scheduled Window', value: windowLabel },
              ...(visit.siteName ? [{ label: 'Site', value: visit.siteName }] : []),
            ],
            footerHint: `Fleet360 Field Service Management · Reference ${ref}`,
          }),
          deps,
        );

  const [crew, customer] = await Promise.all([crewPromise, customerPromise]);
  return { crew, customer };
}

/**
 * Best-effort lookup of all customer / requestor email addresses linked to a
 * ticket (from custom_fields.contactEmail, custom_fields.inboundEmailFrom,
 * customers.email, and email-shaped requestor_name). Safe inside any RLS tx.
 */
export async function resolveTicketCustomerEmails(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
): Promise<string[]> {
  const row = await bestEffortInTx(tx, 'service-tickets.email-recipients', async () => {
    const [r] = await tx.$queryRawUnsafe<
      Array<{
        contact_email: string | null;
        inbound_email: string | null;
        customer_email: string | null;
        requestor_name: string | null;
      }>
    >(
      `SELECT st.custom_fields ->> 'contactEmail' AS contact_email,
              st.custom_fields ->> 'inboundEmailFrom' AS inbound_email,
              COALESCE(to_jsonb(c) ->> 'email', to_jsonb(c) ->> 'contact_email') AS customer_email,
              st.requestor_name
         FROM service_tickets st
         LEFT JOIN customers c
           ON c.id = (to_jsonb(st) ->> 'customer_id')
          AND c.tenant_id = st.tenant_id
        WHERE st.id = $1::uuid
          AND st.tenant_id = $2
          AND st.deleted_at IS NULL
        LIMIT 1`,
      ticketId,
      tenantId,
    );
    return r ?? null;
  });

  if (!row) return [];
  return collectValidEmails([
    row.contact_email,
    row.inbound_email,
    row.customer_email,
    row.requestor_name && row.requestor_name.includes('@') ? row.requestor_name : null,
  ]);
}
