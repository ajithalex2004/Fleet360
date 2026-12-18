/**
 * Server-side PostgreSQL repository & execution engine for:
 *   - Operating Calendars & Holidays (`fsm_operating_calendars`, `fsm_calendar_holidays`)
 *   - SLA Clock Pause & Resume (`fsm_sla_pauses` + `service_tickets.sla_paused_at`)
 *   - 3-Milestone Dynamic SLA Evaluation & Deduplicated Escalation Sweep (`fsm_sla_escalation_logs`)
 *   - HMAC-SHA256 Signed Outbound FSM Webhooks (`fsm_webhook_endpoints`, `fsm_webhook_deliveries`)
 */

import crypto from 'crypto';
import type { TxClient } from '@/lib/rls';
import { normalizeCode } from './workforce';
import { WorkforceError } from './workforce-db';
import {
  FSM_WEBHOOK_EVENTS,
  SLA_PAUSE_REASON_CODES,
  STARTER_OPERATING_CALENDARS,
  evaluateThreeMilestoneSla,
  resolveDynamicSlaTargets,
  validateWebhookTargetUrl,
  type FsmCalendarHoliday,
  type FsmOperatingCalendar,
  type FsmSlaEscalationLog,
  type FsmSlaPause,
  type FsmWebhookDelivery,
  type FsmWebhookEndpoint,
  type FsmWebhookEventType,
  type SlaPauseReasonCode,
  type ThreeMilestoneEvaluation,
  type WeeklyHoursSchedule,
} from './dynamic-sla';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertUuid(v: unknown, label: string): string {
  const s = String(v ?? '').trim();
  if (!UUID_RE.test(s)) throw new WorkforceError(`Invalid ${label} ID.`, 400);
  return s;
}

function optText(v: unknown, max = 500): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

// ── Operating Calendars & Holidays ───────────────────────────────────────────

interface CalendarRow {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  timezone: string;
  is_24_7: boolean;
  is_default: boolean;
  weekly_hours: unknown;
  created_at: string;
  updated_at: string;
}

export async function listOperatingCalendars(
  tx: TxClient,
  tenantId: string,
): Promise<FsmOperatingCalendar[]> {
  const rows = await tx.$queryRawUnsafe<CalendarRow[]>(
    `SELECT id::text, tenant_id, code, name, timezone, is_24_7, is_default,
            weekly_hours, created_at::text, updated_at::text
       FROM fsm_operating_calendars
      WHERE tenant_id = $1 AND deleted_at IS NULL
      ORDER BY is_default DESC, name ASC`,
    tenantId,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const holRows = await tx.$queryRawUnsafe<
    Array<{ id: string; calendar_id: string; holiday_date: string; name: string }>
  >(
    `SELECT id::text, calendar_id::text, holiday_date::text, name
       FROM fsm_calendar_holidays
      WHERE tenant_id = $1 AND calendar_id = ANY($2::uuid[])
      ORDER BY holiday_date ASC`,
    tenantId,
    ids,
  );
  const holMap = new Map<string, FsmCalendarHoliday[]>();
  for (const h of holRows) {
    const list = holMap.get(h.calendar_id) ?? [];
    list.push({
      id: h.id,
      calendarId: h.calendar_id,
      holidayDate: h.holiday_date.slice(0, 10),
      name: h.name,
    });
    holMap.set(h.calendar_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    code: r.code,
    name: r.name,
    timezone: r.timezone || 'Asia/Dubai',
    is24_7: r.is_24_7,
    isDefault: r.is_default,
    weeklyHours:
      r.weekly_hours && typeof r.weekly_hours === 'object' ? (r.weekly_hours as WeeklyHoursSchedule) : {},
    holidays: holMap.get(r.id) ?? [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function seedStarterCalendars(tx: TxClient, tenantId: string): Promise<FsmOperatingCalendar[]> {
  const existing = await listOperatingCalendars(tx, tenantId);
  const hasDefault = existing.some((c) => c.isDefault);
  for (const cal of STARTER_OPERATING_CALENDARS) {
    await tx.$executeRawUnsafe(
      `INSERT INTO fsm_operating_calendars (tenant_id, code, name, timezone, is_24_7, is_default, weekly_hours)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (tenant_id, code) WHERE deleted_at IS NULL DO NOTHING`,
      tenantId,
      cal.code,
      cal.name,
      cal.timezone,
      cal.is24_7,
      !hasDefault && cal.isDefault,
      JSON.stringify(cal.weeklyHours),
    );
  }
  return listOperatingCalendars(tx, tenantId);
}

export async function createOperatingCalendar(
  tx: TxClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<FsmOperatingCalendar> {
  const name = optText(input.name, 140);
  if (!name) throw new WorkforceError('Calendar name is required.', 400);
  const code = normalizeCode(String(input.code || name), 48);
  if (!code) throw new WorkforceError('Valid calendar code is required.', 400);
  const timezone = optText(input.timezone, 64) ?? 'Asia/Dubai';
  const is24_7 = input.is24_7 === true;
  const isDefault = input.isDefault === true;
  const weeklyHours =
    input.weeklyHours && typeof input.weeklyHours === 'object'
      ? input.weeklyHours
      : STARTER_OPERATING_CALENDARS[0].weeklyHours;

  if (isDefault) {
    await tx.$executeRawUnsafe(
      `UPDATE fsm_operating_calendars SET is_default = FALSE, updated_at = NOW()
        WHERE tenant_id = $1 AND deleted_at IS NULL AND is_default = TRUE`,
      tenantId,
    );
  }

  try {
    const [created] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fsm_operating_calendars (tenant_id, code, name, timezone, is_24_7, is_default, weekly_hours)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id::text`,
      tenantId,
      code,
      name,
      timezone,
      is24_7,
      isDefault,
      JSON.stringify(weeklyHours),
    );
    const list = await listOperatingCalendars(tx, tenantId);
    return list.find((c) => c.id === created.id)!;
  } catch (e) {
    if (e instanceof Error && /unique/i.test(e.message)) {
      throw new WorkforceError(`Calendar code "${code}" already exists.`, 409);
    }
    throw e;
  }
}

export async function updateOperatingCalendar(
  tx: TxClient,
  tenantId: string,
  id: string,
  input: Record<string, unknown>,
): Promise<FsmOperatingCalendar> {
  const calId = assertUuid(id, 'calendar');
  const list = await listOperatingCalendars(tx, tenantId);
  const existing = list.find((c) => c.id === calId);
  if (!existing) throw new WorkforceError('Operating calendar not found.', 404);

  const isDefault = input.isDefault !== undefined ? input.isDefault === true : existing.isDefault;
  if (isDefault && !existing.isDefault) {
    await tx.$executeRawUnsafe(
      `UPDATE fsm_operating_calendars SET is_default = FALSE, updated_at = NOW()
        WHERE tenant_id = $1 AND deleted_at IS NULL AND is_default = TRUE`,
      tenantId,
    );
  }

  await tx.$executeRawUnsafe(
    `UPDATE fsm_operating_calendars
        SET name = $3,
            timezone = $4,
            is_24_7 = $5,
            is_default = $6,
            weekly_hours = $7::jsonb,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    calId,
    tenantId,
    optText(input.name ?? existing.name, 140) ?? existing.name,
    optText(input.timezone ?? existing.timezone, 64) ?? existing.timezone,
    input.is24_7 !== undefined ? input.is24_7 === true : existing.is24_7,
    isDefault,
    JSON.stringify(input.weeklyHours && typeof input.weeklyHours === 'object' ? input.weeklyHours : existing.weeklyHours),
  );
  const updated = await listOperatingCalendars(tx, tenantId);
  return updated.find((c) => c.id === calId)!;
}

export async function softDeleteOperatingCalendar(tx: TxClient, tenantId: string, id: string): Promise<void> {
  const calId = assertUuid(id, 'calendar');
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_operating_calendars SET deleted_at = NOW(), is_default = FALSE, updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
    calId,
    tenantId,
  );
  if (!count) throw new WorkforceError('Operating calendar not found.', 404);
}

export async function addCalendarHoliday(
  tx: TxClient,
  tenantId: string,
  calendarId: string,
  input: Record<string, unknown>,
): Promise<FsmCalendarHoliday> {
  const calId = assertUuid(calendarId, 'calendar');
  const dateStr = String(input.holidayDate ?? '').trim().slice(0, 10);
  if (!DATE_RE.test(dateStr)) throw new WorkforceError('Valid holiday date (YYYY-MM-DD) is required.', 400);
  const name = optText(input.name, 120);
  if (!name) throw new WorkforceError('Holiday name is required.', 400);

  const [row] = await tx.$queryRawUnsafe<Array<{ id: string; calendar_id: string; holiday_date: string; name: string }>>(
    `INSERT INTO fsm_calendar_holidays (tenant_id, calendar_id, holiday_date, name)
     VALUES ($1, $2::uuid, $3::date, $4)
     ON CONFLICT (tenant_id, calendar_id, holiday_date) DO UPDATE SET name = EXCLUDED.name
     RETURNING id::text, calendar_id::text, holiday_date::text, name`,
    tenantId,
    calId,
    dateStr,
    name,
  );
  return {
    id: row.id,
    calendarId: row.calendar_id,
    holidayDate: row.holiday_date.slice(0, 10),
    name: row.name,
  };
}

export async function deleteCalendarHoliday(
  tx: TxClient,
  tenantId: string,
  calendarId: string,
  holidayId: string,
): Promise<void> {
  const calId = assertUuid(calendarId, 'calendar');
  const hid = assertUuid(holidayId, 'holiday');
  const count = await tx.$executeRawUnsafe(
    `DELETE FROM fsm_calendar_holidays WHERE id = $1::uuid AND calendar_id = $2::uuid AND tenant_id = $3`,
    hid,
    calId,
    tenantId,
  );
  if (!count) throw new WorkforceError('Holiday not found.', 404);
}

// ── SLA Clock Pause & Resume ─────────────────────────────────────────────────

export async function listTicketSlaPauses(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
): Promise<FsmSlaPause[]> {
  const tid = assertUuid(ticketId, 'ticket');
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      ticket_id: string;
      reason_code: string;
      reason_notes: string | null;
      paused_by: string | null;
      paused_at: string;
      resumed_by: string | null;
      resumed_at: string | null;
      paused_minutes: number | null;
    }>
  >(
    `SELECT id::text, ticket_id::text, reason_code, reason_notes,
            paused_by, paused_at::text, resumed_by, resumed_at::text, paused_minutes
       FROM fsm_sla_pauses
      WHERE tenant_id = $1 AND ticket_id = $2::uuid
      ORDER BY paused_at DESC`,
    tenantId,
    tid,
  );
  return rows.map((r) => ({
    id: r.id,
    ticketId: r.ticket_id,
    reasonCode: (SLA_PAUSE_REASON_CODES as readonly string[]).includes(r.reason_code)
      ? (r.reason_code as SlaPauseReasonCode)
      : 'OTHER',
    reasonNotes: r.reason_notes,
    pausedBy: r.paused_by,
    pausedAt: r.paused_at,
    resumedBy: r.resumed_by,
    resumedAt: r.resumed_at,
    pausedMinutes: r.paused_minutes !== null ? Number(r.paused_minutes) : null,
  }));
}

export async function pauseTicketSla(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
  actor: string,
  input: { reasonCode?: string; reasonNotes?: string | null },
): Promise<FsmSlaPause> {
  const tid = assertUuid(ticketId, 'ticket');
  const reasonRaw = String(input.reasonCode ?? 'OTHER').toUpperCase();
  const reasonCode: SlaPauseReasonCode = (SLA_PAUSE_REASON_CODES as readonly string[]).includes(reasonRaw)
    ? (reasonRaw as SlaPauseReasonCode)
    : 'OTHER';
  const reasonNotes = optText(input.reasonNotes, 500);

  const [ticket] = await tx.$queryRawUnsafe<Array<{ id: string; readable_id: string | null; status: string }>>(
    `SELECT id::text, readable_id, status FROM service_tickets WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
    tid,
    tenantId,
  );
  if (!ticket) throw new WorkforceError('Ticket not found.', 404);

  const [openPause] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id::text FROM fsm_sla_pauses WHERE tenant_id = $1 AND ticket_id = $2::uuid AND resumed_at IS NULL`,
    tenantId,
    tid,
  );
  if (openPause) throw new WorkforceError('SLA clock is already paused for this ticket.', 409);

  const [created] = await tx.$queryRawUnsafe<Array<{ id: string; paused_at: string }>>(
    `INSERT INTO fsm_sla_pauses (tenant_id, ticket_id, reason_code, reason_notes, paused_by)
     VALUES ($1, $2::uuid, $3, $4, $5)
     RETURNING id::text, paused_at::text`,
    tenantId,
    tid,
    reasonCode,
    reasonNotes,
    actor,
  );

  const hist = JSON.stringify([
    {
      status: ticket.status,
      date: new Date().toISOString(),
      actor,
      note: `SLA clock paused (${reasonCode})${reasonNotes ? `: ${reasonNotes}` : ''}`,
    },
  ]);

  await tx.$executeRawUnsafe(
    `UPDATE service_tickets
        SET sla_paused_at = $3::timestamptz,
            sla_pause_reason = $4,
            history = COALESCE(history, '[]'::jsonb) || $5::jsonb,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    tid,
    tenantId,
    created.paused_at,
    reasonNotes ? `${reasonCode}: ${reasonNotes}` : reasonCode,
    hist,
  );

  void dispatchFsmWebhooks(tx, tenantId, 'fsm.ticket.sla_paused', {
    ticketId: tid,
    readableId: ticket.readable_id,
    reasonCode,
    reasonNotes,
    pausedAt: created.paused_at,
    actor,
  }, tid).catch(() => {});

  return {
    id: created.id,
    ticketId: tid,
    reasonCode,
    reasonNotes,
    pausedBy: actor,
    pausedAt: created.paused_at,
    resumedBy: null,
    resumedAt: null,
    pausedMinutes: null,
  };
}

export async function resumeTicketSla(
  tx: TxClient,
  tenantId: string,
  ticketId: string,
  actor: string,
): Promise<{ pausedMinutes: number }> {
  const tid = assertUuid(ticketId, 'ticket');
  const [openPause] = await tx.$queryRawUnsafe<Array<{ id: string; paused_at: string; reason_code: string }>>(
    `SELECT id::text, paused_at::text, reason_code
       FROM fsm_sla_pauses
      WHERE tenant_id = $1 AND ticket_id = $2::uuid AND resumed_at IS NULL`,
    tenantId,
    tid,
  );
  if (!openPause) throw new WorkforceError('SLA clock is not currently paused for this ticket.', 409);

  const now = new Date();
  const pausedMinutes = Math.max(0, Math.round((now.getTime() - new Date(openPause.paused_at).getTime()) / 60_000));

  await tx.$executeRawUnsafe(
    `UPDATE fsm_sla_pauses
        SET resumed_by = $3, resumed_at = $4::timestamptz, paused_minutes = $5
      WHERE id = $1::uuid AND tenant_id = $2`,
    openPause.id,
    tenantId,
    actor,
    now.toISOString(),
    pausedMinutes,
  );

  const [ticket] = await tx.$queryRawUnsafe<Array<{ readable_id: string | null; status: string }>>(
    `SELECT readable_id, status FROM service_tickets WHERE id = $1::uuid AND tenant_id = $2`,
    tid,
    tenantId,
  );

  const hist = JSON.stringify([
    {
      status: ticket?.status ?? 'In Progress',
      date: now.toISOString(),
      actor,
      note: `SLA clock resumed after ${pausedMinutes} min pause (${openPause.reason_code})`,
    },
  ]);

  await tx.$executeRawUnsafe(
    `UPDATE service_tickets
        SET sla_paused_at = NULL,
            sla_pause_reason = NULL,
            sla_total_paused_mins = COALESCE(sla_total_paused_mins, 0) + $3,
            sla_response_due_at = CASE WHEN sla_response_due_at IS NOT NULL THEN sla_response_due_at + ($3 || ' minutes')::interval ELSE NULL END,
            sla_onsite_due_at = CASE WHEN sla_onsite_due_at IS NOT NULL THEN sla_onsite_due_at + ($3 || ' minutes')::interval ELSE NULL END,
            sla_resolution_due_at = CASE WHEN sla_resolution_due_at IS NOT NULL THEN sla_resolution_due_at + ($3 || ' minutes')::interval ELSE NULL END,
            history = COALESCE(history, '[]'::jsonb) || $4::jsonb,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    tid,
    tenantId,
    pausedMinutes,
    hist,
  );

  void dispatchFsmWebhooks(tx, tenantId, 'fsm.ticket.sla_resumed', {
    ticketId: tid,
    readableId: ticket?.readable_id ?? null,
    pausedMinutes,
    resumedAt: now.toISOString(),
    actor,
  }, tid).catch(() => {});

  return { pausedMinutes };
}

// ── 3-Milestone Live Evaluation & Deduplicated Escalation Sweep ──────────────

interface OpenTicketSlaRow {
  id: string;
  readable_id: string | null;
  title: string;
  ticket_type: string;
  priority: string;
  status: string;
  created_at: string;
  custom_fields: unknown;
  contract_sla_overrides: unknown;
  contract_calendar_id: string | null;
  site_calendar_id: string | null;
  acknowledged_at: string | null;
  arrived_on_site_at: string | null;
  resolved_at: string | null;
  sla_paused_at: string | null;
  sla_pause_reason: string | null;
  sla_total_paused_mins: number | string | null;
}

export async function evaluateOpenTicketsDynamicSla(
  tx: TxClient,
  tenantId: string,
  opts?: { ticketId?: string; now?: Date },
): Promise<ThreeMilestoneEvaluation[]> {
  const now = opts?.now ?? new Date();
  const calendars = await listOperatingCalendars(tx, tenantId);
  const calById = new Map(calendars.map((c) => [c.id, c]));
  const defaultCal =
    calendars.find((c) => c.isDefault) ??
    calendars[0] ?? {
      id: 'fallback-24x7',
      tenantId,
      code: 'DEFAULT_24_7',
      name: 'Default 24/7 Clock',
      timezone: 'Asia/Dubai',
      is24_7: true,
      isDefault: true,
      weeklyHours: {},
      holidays: [],
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

  const where = ['st.tenant_id = $1', 'st.deleted_at IS NULL'];
  const params: unknown[] = [tenantId];
  if (opts?.ticketId) {
    where.push('st.id = $2::uuid');
    params.push(assertUuid(opts.ticketId, 'ticket'));
  } else {
    where.push(`st.status NOT IN ('Resolved', 'Completed', 'Closed', 'Rejected')`);
  }

  const rows = await tx.$queryRawUnsafe<OpenTicketSlaRow[]>(
    `SELECT st.id::text, st.readable_id, st.title, st.ticket_type, st.priority, st.status,
            st.created_at::text, st.custom_fields,
            sc.sla_overrides AS contract_sla_overrides,
            sc.operating_calendar_id::text AS contract_calendar_id,
            cs.operating_calendar_id::text AS site_calendar_id,
            st.acknowledged_at::text, st.arrived_on_site_at::text, st.resolved_at::text,
            st.sla_paused_at::text, st.sla_pause_reason, st.sla_total_paused_mins
       FROM service_tickets st
       LEFT JOIN fsm_service_contracts sc ON sc.id = st.contract_id AND sc.deleted_at IS NULL
       LEFT JOIN customer_sites cs ON cs.id = st.customer_site_id AND cs.deleted_at IS NULL
      WHERE ${where.join(' AND ')}
      ORDER BY st.created_at ASC
      LIMIT 300`,
    ...params,
  );

  return rows.map((r) => {
    const cf = r.custom_fields && typeof r.custom_fields === 'object' ? (r.custom_fields as Record<string, unknown>) : {};
    const catalogSla =
      cf.sla && typeof cf.sla === 'object'
        ? (cf.sla as { responseHours?: number | null; onSiteHours?: number | null; resolutionHours?: number | null })
        : null;
    const contractSla =
      r.contract_sla_overrides && typeof r.contract_sla_overrides === 'object'
        ? (r.contract_sla_overrides as {
            responseHours?: number | null;
            onSiteHours?: number | null;
            resolutionHours?: number | null;
          })
        : null;

    const targets = resolveDynamicSlaTargets({
      priority: r.priority,
      contractSlaOverrides: contractSla,
      catalogSla,
    });

    // Critical priority tickets use 24/7 unless a specific contract calendar overrides
    const resolvedCal =
      (r.contract_calendar_id && calById.get(r.contract_calendar_id)) ||
      (r.site_calendar_id && calById.get(r.site_calendar_id)) ||
      (r.priority === 'Critical' ? calendars.find((c) => c.is24_7) ?? defaultCal : defaultCal);

    return evaluateThreeMilestoneSla({
      ticketId: r.id,
      readableId: r.readable_id,
      title: r.title,
      priority: r.priority,
      status: r.status,
      createdAt: r.created_at,
      acknowledgedAt: r.acknowledged_at,
      arrivedOnSiteAt: r.arrived_on_site_at,
      resolvedAt: r.resolved_at,
      slaPausedAt: r.sla_paused_at,
      slaPauseReason: r.sla_pause_reason,
      slaTotalPausedMins: Number(r.sla_total_paused_mins ?? 0) || 0,
      targets,
      calendar: {
        name: resolvedCal.name,
        timezone: resolvedCal.timezone,
        is24_7: resolvedCal.is24_7,
        weeklyHours: resolvedCal.weeklyHours,
        holidayDates: resolvedCal.holidays.map((h) => h.holidayDate),
      },
      now,
    });
  });
}

export async function listRecentEscalationLogs(
  tx: TxClient,
  tenantId: string,
  limit = 60,
): Promise<FsmSlaEscalationLog[]> {
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      ticket_id: string;
      readable_id: string | null;
      title: string | null;
      milestone: string;
      tier: string;
      target_role: string;
      channel: string;
      recipient: string | null;
      sent_at: string;
    }>
  >(
    `SELECT l.id::text, l.ticket_id::text, st.readable_id, st.title,
            l.milestone, l.tier, l.target_role, l.channel, l.recipient, l.sent_at::text
       FROM fsm_sla_escalation_logs l
       LEFT JOIN service_tickets st ON st.id = l.ticket_id
      WHERE l.tenant_id = $1
      ORDER BY l.sent_at DESC
      LIMIT $2`,
    tenantId,
    limit,
  );
  return rows.map((r) => ({
    id: r.id,
    ticketId: r.ticket_id,
    ticketReadableId: r.readable_id,
    ticketTitle: r.title,
    milestone: r.milestone as FsmSlaEscalationLog['milestone'],
    tier: r.tier as FsmSlaEscalationLog['tier'],
    targetRole: r.target_role,
    channel: r.channel as FsmSlaEscalationLog['channel'],
    recipient: r.recipient,
    sentAt: r.sent_at,
  }));
}

export async function runDynamicSlaSweep(
  tx: TxClient,
  tenantId: string,
  opts?: { dryRun?: boolean; actor?: string },
): Promise<{
  evaluatedCount: number;
  pausedCount: number;
  warningsLogged: number;
  breachesLogged: number;
  autoEscalatedTickets: string[];
  webhooksDispatched: number;
}> {
  const dryRun = opts?.dryRun === true;
  const actor = opts?.actor ?? 'Dynamic SLA Engine';
  const evaluations = await evaluateOpenTicketsDynamicSla(tx, tenantId);

  let pausedCount = 0;
  let warningsLogged = 0;
  let breachesLogged = 0;
  let webhooksDispatched = 0;
  const autoEscalatedTickets: string[] = [];

  for (const ev of evaluations) {
    if (ev.isPaused) {
      pausedCount++;
      continue;
    }
    for (const esc of ev.dueEscalations) {
      if (dryRun) {
        if (esc.tier === 'WARNING_80') warningsLogged++;
        else breachesLogged++;
        continue;
      }

      const inserted = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO fsm_sla_escalation_logs (tenant_id, ticket_id, milestone, tier, target_role, channel, recipient)
         VALUES ($1, $2::uuid, $3, $4, $5, 'IN_APP', $5)
         ON CONFLICT (tenant_id, ticket_id, milestone, tier, channel) DO NOTHING
         RETURNING id::text`,
        tenantId,
        ev.ticketId,
        esc.milestone,
        esc.tier,
        esc.targetRole,
      );
      if (inserted.length === 0) continue; // Already escalated for this milestone + tier

      if (esc.tier === 'WARNING_80') warningsLogged++;
      else breachesLogged++;

      // Auto-escalate Pending tickets when Response/On-Site breaches
      if (ev.status === 'Pending' && (esc.tier === 'TIER_2_ESCALATED' || esc.tier === 'TIER_3_BREACHED')) {
        const hist = JSON.stringify([
          {
            status: 'Escalated',
            date: new Date().toISOString(),
            actor,
            note: `Auto-escalated (${esc.tier}) — ${esc.milestone} SLA exceeded (${ev.effectiveElapsedMinutes}m elapsed)`,
          },
        ]);
        await tx.$executeRawUnsafe(
          `UPDATE service_tickets
              SET status = 'Escalated',
                  history = COALESCE(history, '[]'::jsonb) || $3::jsonb,
                  updated_at = NOW()
            WHERE id = $1::uuid AND tenant_id = $2 AND status = 'Pending'`,
          ev.ticketId,
          tenantId,
          hist,
        );
        autoEscalatedTickets.push(ev.readableId ?? ev.ticketId);
      }

      const eventType: FsmWebhookEventType =
        esc.tier === 'WARNING_80' ? 'fsm.ticket.sla_warning' : 'fsm.ticket.sla_breached';
      const sent = await dispatchFsmWebhooks(
        tx,
        tenantId,
        eventType,
        {
          ticketId: ev.ticketId,
          readableId: ev.readableId,
          title: ev.title,
          priority: ev.priority,
          milestone: esc.milestone,
          tier: esc.tier,
          targetRole: esc.targetRole,
          elapsedWorkingMinutes: ev.effectiveElapsedMinutes,
        },
        ev.ticketId,
      ).catch(() => 0);
      webhooksDispatched += sent;
    }
  }

  return {
    evaluatedCount: evaluations.length,
    pausedCount,
    warningsLogged,
    breachesLogged,
    autoEscalatedTickets,
    webhooksDispatched,
  };
}

// ── Outbound FSM Webhooks (HMAC-SHA256 Signed) ───────────────────────────────

interface WebhookRow {
  id: string;
  tenant_id: string;
  name: string;
  target_url: string;
  signing_secret: string;
  events: string[] | null;
  is_active: boolean;
  last_delivered_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function mapWebhook(r: WebhookRow): FsmWebhookEndpoint {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    targetUrl: r.target_url,
    signingSecret: r.signing_secret,
    events: Array.isArray(r.events) ? r.events : [],
    isActive: r.is_active,
    lastDeliveredAt: r.last_delivered_at,
    lastStatusCode: r.last_status_code !== null ? Number(r.last_status_code) : null,
    lastError: r.last_error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listWebhookEndpoints(tx: TxClient, tenantId: string): Promise<FsmWebhookEndpoint[]> {
  const rows = await tx.$queryRawUnsafe<WebhookRow[]>(
    `SELECT id::text, tenant_id, name, target_url, signing_secret, events, is_active,
            last_delivered_at::text, last_status_code, last_error, created_at::text, updated_at::text
       FROM fsm_webhook_endpoints
      WHERE tenant_id = $1 AND deleted_at IS NULL
      ORDER BY created_at DESC`,
    tenantId,
  );
  return rows.map(mapWebhook);
}

export async function listWebhookDeliveries(
  tx: TxClient,
  tenantId: string,
  limit = 40,
): Promise<FsmWebhookDelivery[]> {
  const rows = await tx.$queryRawUnsafe<
    Array<{
      id: string;
      endpoint_id: string;
      endpoint_name: string | null;
      event_type: string;
      ticket_id: string | null;
      http_status: number | null;
      response_excerpt: string | null;
      duration_ms: number | null;
      delivered_at: string;
    }>
  >(
    `SELECT d.id::text, d.endpoint_id::text, e.name AS endpoint_name, d.event_type,
            d.ticket_id::text, d.http_status, d.response_excerpt, d.duration_ms, d.delivered_at::text
       FROM fsm_webhook_deliveries d
       LEFT JOIN fsm_webhook_endpoints e ON e.id = d.endpoint_id
      WHERE d.tenant_id = $1
      ORDER BY d.delivered_at DESC
      LIMIT $2`,
    tenantId,
    limit,
  );
  return rows.map((r) => ({
    id: r.id,
    endpointId: r.endpoint_id,
    endpointName: r.endpoint_name,
    eventType: r.event_type,
    ticketId: r.ticket_id,
    httpStatus: r.http_status !== null ? Number(r.http_status) : null,
    responseExcerpt: r.response_excerpt,
    durationMs: r.duration_ms !== null ? Number(r.duration_ms) : null,
    deliveredAt: r.delivered_at,
  }));
}

export async function createWebhookEndpoint(
  tx: TxClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<FsmWebhookEndpoint> {
  const name = optText(input.name, 120);
  if (!name) throw new WorkforceError('Webhook endpoint name is required.', 400);
  const targetUrl = String(input.targetUrl ?? '').trim();
  const urlErr = validateWebhookTargetUrl(targetUrl);
  if (urlErr) throw new WorkforceError(urlErr, 400);

  const signingSecret = optText(input.signingSecret, 128) ?? `whsec_${crypto.randomBytes(24).toString('hex')}`;
  const rawEvents = Array.isArray(input.events)
    ? (input.events as unknown[]).map((e) => String(e)).filter((e) => (FSM_WEBHOOK_EVENTS as readonly string[]).includes(e))
    : ['fsm.ticket.created', 'fsm.ticket.sla_warning', 'fsm.ticket.sla_breached', 'fsm.visit.completed', 'fsm.fsr.signed'];
  if (rawEvents.length === 0) throw new WorkforceError('Select at least one webhook event.', 400);

  const [row] = await tx.$queryRawUnsafe<WebhookRow[]>(
    `INSERT INTO fsm_webhook_endpoints (tenant_id, name, target_url, signing_secret, events, is_active)
     VALUES ($1, $2, $3, $4, $5::text[], $6)
     RETURNING id::text, tenant_id, name, target_url, signing_secret, events, is_active,
               last_delivered_at::text, last_status_code, last_error, created_at::text, updated_at::text`,
    tenantId,
    name,
    targetUrl,
    signingSecret,
    rawEvents,
    input.isActive !== false,
  );
  return mapWebhook(row);
}

export async function updateWebhookEndpoint(
  tx: TxClient,
  tenantId: string,
  id: string,
  input: Record<string, unknown>,
): Promise<FsmWebhookEndpoint> {
  const wid = assertUuid(id, 'webhook');
  const existing = (await listWebhookEndpoints(tx, tenantId)).find((w) => w.id === wid);
  if (!existing) throw new WorkforceError('Webhook endpoint not found.', 404);

  const targetUrl = input.targetUrl !== undefined ? String(input.targetUrl).trim() : existing.targetUrl;
  const urlErr = validateWebhookTargetUrl(targetUrl);
  if (urlErr) throw new WorkforceError(urlErr, 400);

  const events = Array.isArray(input.events)
    ? (input.events as unknown[]).map((e) => String(e)).filter((e) => (FSM_WEBHOOK_EVENTS as readonly string[]).includes(e))
    : existing.events;
  if (events.length === 0) throw new WorkforceError('Select at least one webhook event.', 400);

  const [row] = await tx.$queryRawUnsafe<WebhookRow[]>(
    `UPDATE fsm_webhook_endpoints
        SET name = $3,
            target_url = $4,
            events = $5::text[],
            is_active = $6,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2
      RETURNING id::text, tenant_id, name, target_url, signing_secret, events, is_active,
                last_delivered_at::text, last_status_code, last_error, created_at::text, updated_at::text`,
    wid,
    tenantId,
    optText(input.name ?? existing.name, 120) ?? existing.name,
    targetUrl,
    events,
    input.isActive !== undefined ? input.isActive === true : existing.isActive,
  );
  return mapWebhook(row);
}

export async function softDeleteWebhookEndpoint(tx: TxClient, tenantId: string, id: string): Promise<void> {
  const wid = assertUuid(id, 'webhook');
  const count = await tx.$executeRawUnsafe(
    `UPDATE fsm_webhook_endpoints SET deleted_at = NOW(), is_active = FALSE, updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
    wid,
    tenantId,
  );
  if (!count) throw new WorkforceError('Webhook endpoint not found.', 404);
}

export function signWebhookPayload(secret: string, timestampIso: string, bodyJson: string): string {
  const digest = crypto.createHmac('sha256', secret).update(`${timestampIso}.${bodyJson}`).digest('hex');
  return `sha256=${digest}`;
}

async function deliverToSingleEndpoint(
  tx: TxClient,
  tenantId: string,
  ep: FsmWebhookEndpoint,
  eventType: FsmWebhookEventType,
  data: Record<string, unknown>,
  ticketId?: string | null,
): Promise<{ status: number | null; error: string | null; durationMs: number }> {
  const urlErr = validateWebhookTargetUrl(ep.targetUrl);
  if (urlErr) {
    return { status: null, error: urlErr, durationMs: 0 };
  }

  const timestampIso = new Date().toISOString();
  const envelope = {
    id: crypto.randomUUID(),
    event: eventType,
    tenantId,
    timestamp: timestampIso,
    data,
  };
  const bodyJson = JSON.stringify(envelope);
  const signature = signWebhookPayload(ep.signingSecret, timestampIso, bodyJson);

  const startedAt = Date.now();
  let httpStatus: number | null = null;
  let responseExcerpt: string | null = null;
  let errorText: string | null = null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(ep.targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Fleet360-FSM-Webhooks/1.0',
          'X-Fleet360-Event': eventType,
          'X-Fleet360-Timestamp': timestampIso,
          'X-Fleet360-Signature': signature,
        },
        body: bodyJson,
        signal: controller.signal,
      });
      httpStatus = res.status;
      responseExcerpt = (await res.text().catch(() => '')).slice(0, 300) || res.statusText;
      if (!res.ok) errorText = `HTTP ${res.status}: ${responseExcerpt}`;
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    errorText = err instanceof Error ? err.message : 'Network error';
    responseExcerpt = errorText.slice(0, 300);
  }

  const durationMs = Date.now() - startedAt;

  await tx.$executeRawUnsafe(
    `INSERT INTO fsm_webhook_deliveries (
       tenant_id, endpoint_id, event_type, ticket_id, payload, http_status, response_excerpt, duration_ms
     ) VALUES ($1, $2::uuid, $3, $4::uuid, $5::jsonb, $6, $7, $8)`,
    tenantId,
    ep.id,
    eventType,
    ticketId && UUID_RE.test(ticketId) ? ticketId : null,
    bodyJson,
    httpStatus,
    responseExcerpt,
    durationMs,
  );

  await tx.$executeRawUnsafe(
    `UPDATE fsm_webhook_endpoints
        SET last_delivered_at = NOW(),
            last_status_code = $3,
            last_error = $4,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    ep.id,
    tenantId,
    httpStatus,
    errorText,
  );

  return { status: httpStatus, error: errorText, durationMs };
}

export async function dispatchFsmWebhooks(
  tx: TxClient,
  tenantId: string,
  eventType: FsmWebhookEventType,
  data: Record<string, unknown>,
  ticketId?: string | null,
): Promise<number> {
  const endpoints = (await listWebhookEndpoints(tx, tenantId)).filter(
    (e) => e.isActive && e.events.includes(eventType),
  );
  let sent = 0;
  for (const ep of endpoints) {
    await deliverToSingleEndpoint(tx, tenantId, ep, eventType, data, ticketId);
    sent++;
  }
  return sent;
}

export async function sendTestWebhook(
  tx: TxClient,
  tenantId: string,
  endpointId: string,
): Promise<{ status: number | null; error: string | null; durationMs: number }> {
  const id = assertUuid(endpointId, 'webhook');
  const ep = (await listWebhookEndpoints(tx, tenantId)).find((w) => w.id === id);
  if (!ep) throw new WorkforceError('Webhook endpoint not found.', 404);
  return deliverToSingleEndpoint(tx, tenantId, ep, 'fsm.webhook.test', {
    message: 'Fleet360 Field Service Management webhook connectivity test',
    endpointName: ep.name,
  });
}
