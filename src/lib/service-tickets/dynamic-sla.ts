/**
 * Browser-safe Dynamic SLA Engine, Business-Hours/Holiday Calendar Math,
 * 4-Layer SLA Target Resolver, 3-Milestone Evaluator (Response / On-Site / Resolution),
 * Pause/Resume semantics, and SSRF-safe Outbound Webhook validation.
 */

export const SLA_PAUSE_REASON_CODES = [
  'PENDING_CUSTOMER_APPROVAL',
  'PENDING_PARTS',
  'SITE_ACCESS_DENIED',
  'CUSTOMER_RESCHEDULED',
  'FORCE_MAJEURE',
  'OTHER',
] as const;
export type SlaPauseReasonCode = (typeof SLA_PAUSE_REASON_CODES)[number];

export const SLA_PAUSE_REASON_LABELS: Record<SlaPauseReasonCode, string> = {
  PENDING_CUSTOMER_APPROVAL: 'Pending Customer Quote / Approval',
  PENDING_PARTS: 'Pending Spare Parts Procurement',
  SITE_ACCESS_DENIED: 'Site Access / Permit Unavailable',
  CUSTOMER_RESCHEDULED: 'Customer Requested Reschedule',
  FORCE_MAJEURE: 'Weather / Force Majeure',
  OTHER: 'Other Valid Pause Reason',
};

export const SLA_MILESTONES = ['RESPONSE', 'ON_SITE', 'RESOLUTION'] as const;
export type SlaMilestone = (typeof SLA_MILESTONES)[number];

export const SLA_ESCALATION_TIERS = ['WARNING_80', 'TIER_2_ESCALATED', 'TIER_3_BREACHED'] as const;
export type SlaEscalationTier = (typeof SLA_ESCALATION_TIERS)[number];

export const FSM_WEBHOOK_EVENTS = [
  'fsm.ticket.created',
  'fsm.ticket.sla_warning',
  'fsm.ticket.sla_breached',
  'fsm.ticket.sla_paused',
  'fsm.ticket.sla_resumed',
  'fsm.visit.dispatched',
  'fsm.visit.en_route',
  'fsm.visit.completed',
  'fsm.fsr.signed',
  'fsm.parts.consumed',
  'fsm.inventory.low_stock',
  'fsm.route.committed',
  'fsm.invoice.pushed',
  'fsm.webhook.test',
] as const;
export type FsmWebhookEventType = (typeof FSM_WEBHOOK_EVENTS)[number];

export interface DayTimeWindow {
  start: string; // "HH:MM"
  end: string;   // "HH:MM"
}

/** Keys "0" (Sun) .. "6" (Sat) -> list of working time windows. */
export type WeeklyHoursSchedule = Partial<Record<'0' | '1' | '2' | '3' | '4' | '5' | '6', DayTimeWindow[]>>;

export interface FsmCalendarHoliday {
  id: string;
  calendarId: string;
  holidayDate: string; // YYYY-MM-DD
  name: string;
}

export interface FsmOperatingCalendar {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  timezone: string;
  is24_7: boolean;
  isDefault: boolean;
  weeklyHours: WeeklyHoursSchedule;
  holidays: FsmCalendarHoliday[];
  createdAt: string;
  updatedAt: string;
}

export interface FsmSlaPause {
  id: string;
  ticketId: string;
  reasonCode: SlaPauseReasonCode;
  reasonNotes: string | null;
  pausedBy: string | null;
  pausedAt: string;
  resumedBy: string | null;
  resumedAt: string | null;
  pausedMinutes: number | null;
}

export interface FsmSlaEscalationLog {
  id: string;
  ticketId: string;
  ticketReadableId?: string | null;
  ticketTitle?: string | null;
  milestone: SlaMilestone;
  tier: SlaEscalationTier;
  targetRole: string;
  channel: 'IN_APP' | 'EMAIL' | 'WHATSAPP' | 'SMS' | 'WEBHOOK';
  recipient: string | null;
  sentAt: string;
}

export interface FsmWebhookEndpoint {
  id: string;
  tenantId: string;
  name: string;
  targetUrl: string;
  signingSecret: string;
  events: string[];
  isActive: boolean;
  lastDeliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FsmWebhookDelivery {
  id: string;
  endpointId: string;
  endpointName?: string | null;
  eventType: string;
  ticketId: string | null;
  httpStatus: number | null;
  responseExcerpt: string | null;
  durationMs: number | null;
  deliveredAt: string;
}

export interface DynamicSlaTargets {
  responseMinutes: number;
  onSiteMinutes: number;
  resolutionMinutes: number;
  source: 'CONTRACT_OVERRIDE' | 'CATALOG_SLA' | 'SERVICE_CONFIG_MATRIX' | 'PRIORITY_DEFAULT';
}

export type MilestoneState = 'MET' | 'PAUSED' | 'ON_TRACK' | 'WARNING_80' | 'BREACHED';

export interface MilestoneStatus {
  milestone: SlaMilestone;
  targetMinutes: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  pctConsumed: number;
  state: MilestoneState;
  metAt: string | null;
}

export interface ThreeMilestoneEvaluation {
  ticketId: string;
  readableId: string | null;
  title: string;
  priority: string;
  status: string;
  calendarName: string;
  is24_7: boolean;
  isPaused: boolean;
  pauseReason: string | null;
  totalPausedMinutes: number;
  effectiveElapsedMinutes: number;
  targetSource: DynamicSlaTargets['source'];
  response: MilestoneStatus;
  onSite: MilestoneStatus;
  resolution: MilestoneStatus;
  overallTier: 'MET' | 'PAUSED' | 'ON_TRACK' | 'WARNING_80' | 'TIER_2_ESCALATED' | 'TIER_3_BREACHED';
  dueEscalations: Array<{
    milestone: SlaMilestone;
    tier: SlaEscalationTier;
    targetRole: string;
  }>;
}

// ── Starter Operating Calendars ──────────────────────────────────────────────

export const STARTER_OPERATING_CALENDARS: Array<{
  code: string;
  name: string;
  timezone: string;
  is24_7: boolean;
  isDefault: boolean;
  weeklyHours: WeeklyHoursSchedule;
}> = [
  {
    code: 'UAE_MON_FRI_08_18',
    name: 'UAE Standard Business Hours (Mon–Fri 08:00–18:00)',
    timezone: 'Asia/Dubai',
    is24_7: false,
    isDefault: true,
    weeklyHours: {
      '1': [{ start: '08:00', end: '18:00' }],
      '2': [{ start: '08:00', end: '18:00' }],
      '3': [{ start: '08:00', end: '18:00' }],
      '4': [{ start: '08:00', end: '18:00' }],
      '5': [{ start: '08:00', end: '18:00' }],
    },
  },
  {
    code: 'GCC_SUN_THU_08_17',
    name: 'GCC Public Sector Hours (Sun–Thu 08:00–17:00)',
    timezone: 'Asia/Dubai',
    is24_7: false,
    isDefault: false,
    weeklyHours: {
      '0': [{ start: '08:00', end: '17:00' }],
      '1': [{ start: '08:00', end: '17:00' }],
      '2': [{ start: '08:00', end: '17:00' }],
      '3': [{ start: '08:00', end: '17:00' }],
      '4': [{ start: '08:00', end: '17:00' }],
    },
  },
  {
    code: 'OPS_24_7_EMERGENCY',
    name: '24/7 Continuous Operations & Critical Facilities',
    timezone: 'Asia/Dubai',
    is24_7: true,
    isDefault: false,
    weeklyHours: {},
  },
];

// ── Business-Hours & Holiday Calendar Math ───────────────────────────────────

function parseHmToMinutes(hm: string): number {
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(1440, h * 60 + m));
}

function getTzParts(date: Date, timeZone: string): {
  isoDate: string;
  dayOfWeek: '0' | '1' | '2' | '3' | '4' | '5' | '6';
  minuteOfDay: number;
} {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = fmt.formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = Number(get('hour')) % 24;
    const minute = Number(get('minute'));
    const wk = get('weekday').toLowerCase().slice(0, 3);
    const dowMap: Record<string, '0' | '1' | '2' | '3' | '4' | '5' | '6'> = {
      sun: '0',
      mon: '1',
      tue: '2',
      wed: '3',
      thu: '4',
      fri: '5',
      sat: '6',
    };
    return {
      isoDate: `${year}-${month}-${day}`,
      dayOfWeek: dowMap[wk] ?? '1',
      minuteOfDay: hour * 60 + minute,
    };
  } catch {
    return {
      isoDate: date.toISOString().slice(0, 10),
      dayOfWeek: String(date.getUTCDay()) as '0' | '1' | '2' | '3' | '4' | '5' | '6',
      minuteOfDay: date.getUTCHours() * 60 + date.getUTCMinutes(),
    };
  }
}

/**
 * Computes exact elapsed working minutes between `start` and `end` honoring:
 *  - 24/7 calendars (raw wall-clock elapsed minutes)
 *  - Per-weekday working windows in the calendar's IANA timezone
 *  - Public / site holidays (`holidayDates` as YYYY-MM-DD)
 *
 * Uses day-chunked intersection (O(days)), so even multi-month spans run in <1ms.
 */
export function computeWorkingMinutesBetween(
  start: Date,
  end: Date,
  calendar: Pick<FsmOperatingCalendar, 'timezone' | 'is24_7' | 'weeklyHours'> & {
    holidayDates?: ReadonlySet<string> | readonly string[];
  },
): number {
  const startMs = start.getTime();
  const endMs = end.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;

  if (calendar.is24_7) {
    return Math.round((endMs - startMs) / 60_000);
  }

  const holidaySet =
    calendar.holidayDates instanceof Set
      ? calendar.holidayDates
      : new Set(calendar.holidayDates ?? []);
  const tz = calendar.timezone || 'Asia/Dubai';

  let cursorMs = startMs;
  let totalWorkingMins = 0;
  // Cap iteration at 400 days to guarantee bounded execution on pathological timestamps
  for (let guard = 0; guard < 400 && cursorMs < endMs; guard++) {
    const p = getTzParts(new Date(cursorMs), tz);
    const minsLeftInLocalDay = Math.max(1, 1440 - p.minuteOfDay);
    const chunkEndMs = Math.min(endMs, cursorMs + minsLeftInLocalDay * 60_000);
    const chunkMins = (chunkEndMs - cursorMs) / 60_000;
    const chunkStartMod = p.minuteOfDay;
    const chunkEndMod = Math.min(1440, chunkStartMod + chunkMins);

    if (!holidaySet.has(p.isoDate)) {
      const windows = calendar.weeklyHours[p.dayOfWeek] ?? [];
      for (const w of windows) {
        const wStart = parseHmToMinutes(w.start);
        const wEnd = parseHmToMinutes(w.end);
        if (wEnd <= wStart) continue;
        const overlapStart = Math.max(chunkStartMod, wStart);
        const overlapEnd = Math.min(chunkEndMod, wEnd);
        if (overlapEnd > overlapStart) {
          totalWorkingMins += overlapEnd - overlapStart;
        }
      }
    }
    cursorMs = chunkEndMs;
  }

  return Math.round(totalWorkingMins);
}

// ── 4-Layer Dynamic SLA Target Resolver ──────────────────────────────────────

const PRIORITY_DEFAULTS_MINS: Record<string, { response: number; onSite: number; resolution: number }> = {
  Critical: { response: 15, onSite: 60, resolution: 240 },
  High: { response: 30, onSite: 120, resolution: 480 },
  Medium: { response: 120, onSite: 240, resolution: 1440 },
  Low: { response: 240, onSite: 480, resolution: 2880 },
};

export function resolveDynamicSlaTargets(input: {
  priority: string;
  contractSlaOverrides?: { responseHours?: number | null; onSiteHours?: number | null; resolutionHours?: number | null } | null;
  catalogSla?: { responseHours?: number | null; onSiteHours?: number | null; resolutionHours?: number | null } | null;
  configSlaHours?: number | null;
}): DynamicSlaTargets {
  const def = PRIORITY_DEFAULTS_MINS[input.priority] ?? PRIORITY_DEFAULTS_MINS.Medium;

  const co = input.contractSlaOverrides;
  if (co && (co.responseHours || co.onSiteHours || co.resolutionHours)) {
    return {
      responseMinutes: co.responseHours ? Math.round(co.responseHours * 60) : def.response,
      onSiteMinutes: co.onSiteHours ? Math.round(co.onSiteHours * 60) : def.onSite,
      resolutionMinutes: co.resolutionHours ? Math.round(co.resolutionHours * 60) : def.resolution,
      source: 'CONTRACT_OVERRIDE',
    };
  }

  const cat = input.catalogSla;
  if (cat && (cat.responseHours || cat.onSiteHours || cat.resolutionHours)) {
    return {
      responseMinutes: cat.responseHours ? Math.round(cat.responseHours * 60) : def.response,
      onSiteMinutes: cat.onSiteHours ? Math.round(cat.onSiteHours * 60) : def.onSite,
      resolutionMinutes: cat.resolutionHours ? Math.round(cat.resolutionHours * 60) : def.resolution,
      source: 'CATALOG_SLA',
    };
  }

  if (typeof input.configSlaHours === 'number' && input.configSlaHours > 0) {
    const resMins = Math.round(input.configSlaHours * 60);
    return {
      responseMinutes: Math.min(def.response, Math.max(15, Math.round(resMins * 0.15))),
      onSiteMinutes: Math.min(def.onSite, Math.max(30, Math.round(resMins * 0.4))),
      resolutionMinutes: resMins,
      source: 'SERVICE_CONFIG_MATRIX',
    };
  }

  return {
    responseMinutes: def.response,
    onSiteMinutes: def.onSite,
    resolutionMinutes: def.resolution,
    source: 'PRIORITY_DEFAULT',
  };
}

// ── 3-Milestone SLA Evaluator ────────────────────────────────────────────────

function buildMilestoneStatus(
  milestone: SlaMilestone,
  targetMinutes: number,
  elapsedMinutes: number,
  isPaused: boolean,
  metAt: string | null,
): MilestoneStatus {
  const pct = targetMinutes > 0 ? Math.round((elapsedMinutes / targetMinutes) * 100) : 0;
  const remainingMinutes = targetMinutes - elapsedMinutes;
  let state: MilestoneState = 'ON_TRACK';
  if (metAt) state = 'MET';
  else if (isPaused) state = 'PAUSED';
  else if (elapsedMinutes >= targetMinutes) state = 'BREACHED';
  else if (pct >= 80) state = 'WARNING_80';

  return {
    milestone,
    targetMinutes,
    elapsedMinutes,
    remainingMinutes,
    pctConsumed: Math.min(999, Math.max(0, pct)),
    state,
    metAt,
  };
}

export function evaluateThreeMilestoneSla(input: {
  ticketId: string;
  readableId: string | null;
  title: string;
  priority: string;
  status: string;
  createdAt: string;
  acknowledgedAt?: string | null;
  arrivedOnSiteAt?: string | null;
  resolvedAt?: string | null;
  slaPausedAt?: string | null;
  slaPauseReason?: string | null;
  slaTotalPausedMins?: number;
  targets: DynamicSlaTargets;
  calendar: Pick<FsmOperatingCalendar, 'name' | 'timezone' | 'is24_7' | 'weeklyHours'> & {
    holidayDates?: ReadonlySet<string> | readonly string[];
  };
  now?: Date;
}): ThreeMilestoneEvaluation {
  const now = input.now ?? new Date();
  const created = new Date(input.createdAt);
  const isPaused = Boolean(input.slaPausedAt);
  const effectiveNow = isPaused && input.slaPausedAt ? new Date(input.slaPausedAt) : now;
  const priorPausedMins = Math.max(0, input.slaTotalPausedMins ?? 0);
  const ongoingPausedMins =
    isPaused && input.slaPausedAt
      ? Math.max(0, Math.round((now.getTime() - new Date(input.slaPausedAt).getTime()) / 60_000))
      : 0;

  const calcElapsedUntil = (endDate: Date) =>
    Math.max(0, computeWorkingMinutesBetween(created, endDate, input.calendar) - priorPausedMins);

  const isClosedLike = ['Resolved', 'Completed', 'Closed'].includes(input.status);
  const responseMetAt =
    input.acknowledgedAt ??
    (input.status !== 'Pending' && input.status !== 'Awaiting Approval' ? input.createdAt : null);
  const onSiteMetAt = input.arrivedOnSiteAt ?? (isClosedLike ? input.resolvedAt ?? now.toISOString() : null);
  const resolutionMetAt = input.resolvedAt ?? (isClosedLike ? now.toISOString() : null);

  const rawElapsedNow = calcElapsedUntil(effectiveNow);
  const responseElapsed = responseMetAt ? calcElapsedUntil(new Date(responseMetAt)) : rawElapsedNow;
  const onSiteElapsed = onSiteMetAt ? calcElapsedUntil(new Date(onSiteMetAt)) : rawElapsedNow;
  const resolutionElapsed = resolutionMetAt ? calcElapsedUntil(new Date(resolutionMetAt)) : rawElapsedNow;

  const response = buildMilestoneStatus('RESPONSE', input.targets.responseMinutes, responseElapsed, isPaused, responseMetAt);
  const onSite = buildMilestoneStatus('ON_SITE', input.targets.onSiteMinutes, onSiteElapsed, isPaused, onSiteMetAt);
  const resolution = buildMilestoneStatus('RESOLUTION', input.targets.resolutionMinutes, resolutionElapsed, isPaused, resolutionMetAt);

  const dueEscalations: ThreeMilestoneEvaluation['dueEscalations'] = [];
  if (!isPaused) {
    for (const ms of [response, onSite, resolution]) {
      if (ms.state === 'WARNING_80') {
        dueEscalations.push({
          milestone: ms.milestone,
          tier: 'WARNING_80',
          targetRole: 'FSM_DISPATCHER',
        });
      } else if (ms.state === 'BREACHED') {
        const isSevere = ms.milestone === 'RESOLUTION' || input.priority === 'Critical';
        dueEscalations.push({
          milestone: ms.milestone,
          tier: isSevere ? 'TIER_3_BREACHED' : 'TIER_2_ESCALATED',
          targetRole: isSevere ? 'OPERATIONS_DIRECTOR' : 'FSM_TEAM_LEAD',
        });
      }
    }
  }

  let overallTier: ThreeMilestoneEvaluation['overallTier'] = 'ON_TRACK';
  if (isClosedLike) overallTier = 'MET';
  else if (isPaused) overallTier = 'PAUSED';
  else if (dueEscalations.some((d) => d.tier === 'TIER_3_BREACHED')) overallTier = 'TIER_3_BREACHED';
  else if (dueEscalations.some((d) => d.tier === 'TIER_2_ESCALATED')) overallTier = 'TIER_2_ESCALATED';
  else if (dueEscalations.some((d) => d.tier === 'WARNING_80')) overallTier = 'WARNING_80';

  return {
    ticketId: input.ticketId,
    readableId: input.readableId,
    title: input.title,
    priority: input.priority,
    status: input.status,
    calendarName: input.calendar.name,
    is24_7: input.calendar.is24_7,
    isPaused,
    pauseReason: input.slaPauseReason ?? null,
    totalPausedMinutes: priorPausedMins + ongoingPausedMins,
    effectiveElapsedMinutes: rawElapsedNow,
    targetSource: input.targets.source,
    response,
    onSite,
    resolution,
    overallTier,
    dueEscalations,
  };
}

// ── Outbound Webhook SSRF Guard ──────────────────────────────────────────────

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[?::1\]?$/i,
  /^\[?fe80:/i,
  /^\[?fc/i,
  /^\[?fd/i,
  /\.internal$/i,
  /\.local$/i,
];

export function validateWebhookTargetUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return 'Webhook URL is required.';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Invalid webhook URL format.';
  }
  if (parsed.protocol !== 'https:') {
    return 'Webhook URL must use HTTPS.';
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return 'Webhook URL cannot target localhost, private RFC1918, link-local, or internal hosts.';
  }
  return null;
}
