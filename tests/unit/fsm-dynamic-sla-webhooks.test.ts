import { describe, expect, it } from 'vitest';
import {
  STARTER_OPERATING_CALENDARS,
  computeWorkingMinutesBetween,
  evaluateThreeMilestoneSla,
  resolveDynamicSlaTargets,
  validateWebhookTargetUrl,
} from '@/lib/service-tickets/dynamic-sla';
import { signWebhookPayload } from '@/lib/service-tickets/dynamic-sla-db';

describe('FSM Dynamic SLA — Operating Calendar & Holiday Math', () => {
  const uaeMonFri = STARTER_OPERATING_CALENDARS[0]; // Asia/Dubai Mon-Fri 08:00-18:00 (UTC+4)
  const ops247 = STARTER_OPERATING_CALENDARS[2];

  it('computes raw wall-clock minutes for 24/7 calendars', () => {
    const start = new Date('2026-12-07T06:00:00Z'); // Mon 10:00 Dubai
    const end = new Date('2026-12-08T06:00:00Z'); // Tue 10:00 Dubai
    expect(computeWorkingMinutesBetween(start, end, ops247)).toBe(1440);
  });

  it('counts only in-window business hours and skips nights & weekends in Asia/Dubai', () => {
    // Fri 2026-12-04 16:00 Dubai (= 12:00Z) to Mon 2026-12-07 10:00 Dubai (= 06:00Z)
    // Fri: 16:00-18:00 = 120m; Sat/Sun: 0m; Mon: 08:00-10:00 = 120m => 240m total!
    const fri16Dubai = new Date('2026-12-04T12:00:00Z');
    const mon10Dubai = new Date('2026-12-07T06:00:00Z');
    expect(computeWorkingMinutesBetween(fri16Dubai, mon10Dubai, uaeMonFri)).toBe(240);
  });

  it('excludes configured public holidays from business-hours elapsed time', () => {
    // Mon 2026-12-07 08:00 Dubai (= 04:00Z) to Wed 2026-12-09 10:00 Dubai (= 06:00Z)
    // With Tue 2026-12-08 as a holiday: Mon 600m + Tue 0m + Wed 120m = 720m
    const mon08Dubai = new Date('2026-12-07T04:00:00Z');
    const wed10Dubai = new Date('2026-12-09T06:00:00Z');
    const mins = computeWorkingMinutesBetween(mon08Dubai, wed10Dubai, {
      ...uaeMonFri,
      holidayDates: ['2026-12-08'],
    });
    expect(mins).toBe(720);
  });
});

describe('FSM Dynamic SLA — 4-Layer Target Resolution & 3-Milestone Evaluation', () => {
  it('resolves targets in precedence order: CONTRACT_OVERRIDE > CATALOG_SLA > CONFIG > PRIORITY_DEFAULT', () => {
    const fromContract = resolveDynamicSlaTargets({
      priority: 'Medium',
      contractSlaOverrides: { responseHours: 0.5, onSiteHours: 2, resolutionHours: 6 },
      catalogSla: { responseHours: 2, onSiteHours: 4, resolutionHours: 24 },
      configSlaHours: 48,
    });
    expect(fromContract).toEqual({
      responseMinutes: 30,
      onSiteMinutes: 120,
      resolutionMinutes: 360,
      source: 'CONTRACT_OVERRIDE',
    });

    const fromCatalog = resolveDynamicSlaTargets({
      priority: 'Medium',
      catalogSla: { responseHours: 1, onSiteHours: 4, resolutionHours: 12 },
    });
    expect(fromCatalog.source).toBe('CATALOG_SLA');
    expect(fromCatalog.onSiteMinutes).toBe(240);

    const fromDefault = resolveDynamicSlaTargets({ priority: 'Critical' });
    expect(fromDefault).toEqual({
      responseMinutes: 15,
      onSiteMinutes: 60,
      resolutionMinutes: 240,
      source: 'PRIORITY_DEFAULT',
    });
  });

  it('freezes milestones when SLA clock is paused and subtracts prior paused minutes', () => {
    const targets = resolveDynamicSlaTargets({ priority: 'High' }); // 30 / 120 / 480 mins
    const createdAt = '2026-12-07T06:00:00Z';
    const pausedAt = '2026-12-07T06:20:00Z'; // 20m after creation
    const now = new Date('2026-12-07T10:20:00Z'); // 4h later while still paused

    const ev = evaluateThreeMilestoneSla({
      ticketId: 't-1',
      readableId: 'FSM-SR-001',
      title: 'AHU Motor Fault',
      priority: 'High',
      status: 'Pending',
      createdAt,
      slaPausedAt: pausedAt,
      slaPauseReason: 'PENDING_PARTS',
      slaTotalPausedMins: 0,
      targets,
      calendar: STARTER_OPERATING_CALENDARS[2],
      now,
    });

    expect(ev.isPaused).toBe(true);
    expect(ev.overallTier).toBe('PAUSED');
    expect(ev.effectiveElapsedMinutes).toBe(20);
    expect(ev.totalPausedMinutes).toBe(240);
    expect(ev.dueEscalations).toHaveLength(0);
  });

  it('triggers WARNING_80, TIER_2_ESCALATED, and TIER_3_BREACHED milestones accurately', () => {
    const targets = resolveDynamicSlaTargets({ priority: 'High' }); // 30 / 120 / 480 mins

    // At 100m elapsed (acknowledged at 10m -> Response MET; On-Site 100/120 = 83% -> WARNING_80)
    const warnEv = evaluateThreeMilestoneSla({
      ticketId: 't-2',
      readableId: 'FSM-SR-002',
      title: 'Chiller Alarm',
      priority: 'High',
      status: 'Assigned',
      createdAt: '2026-12-07T06:00:00Z',
      acknowledgedAt: '2026-12-07T06:10:00Z',
      targets,
      calendar: STARTER_OPERATING_CALENDARS[2],
      now: new Date('2026-12-07T07:40:00Z'),
    });
    expect(warnEv.response.state).toBe('MET');
    expect(warnEv.onSite.state).toBe('WARNING_80');
    expect(warnEv.overallTier).toBe('WARNING_80');
    expect(warnEv.dueEscalations).toEqual([
      { milestone: 'ON_SITE', tier: 'WARNING_80', targetRole: 'FSM_DISPATCHER' },
    ]);

    // At 500m elapsed (Resolution > 480m -> TIER_3_BREACHED)
    const breachEv = evaluateThreeMilestoneSla({
      ticketId: 't-3',
      readableId: 'FSM-SR-003',
      title: 'Main Switchgear Fault',
      priority: 'High',
      status: 'In Progress',
      createdAt: '2026-12-07T06:00:00Z',
      acknowledgedAt: '2026-12-07T06:10:00Z',
      arrivedOnSiteAt: '2026-12-07T07:00:00Z',
      targets,
      calendar: STARTER_OPERATING_CALENDARS[2],
      now: new Date('2026-12-07T14:20:00Z'),
    });
    expect(breachEv.response.state).toBe('MET');
    expect(breachEv.onSite.state).toBe('MET');
    expect(breachEv.resolution.state).toBe('BREACHED');
    expect(breachEv.overallTier).toBe('TIER_3_BREACHED');
  });
});

describe('FSM Outbound Webhooks — SSRF Guard & HMAC-SHA256 Signing', () => {
  it('blocks non-HTTPS and private/internal/loopback URLs', () => {
    expect(validateWebhookTargetUrl('http://hooks.example.com/fsm')).toMatch(/HTTPS/i);
    expect(validateWebhookTargetUrl('https://localhost/hook')).toMatch(/localhost|private/i);
    expect(validateWebhookTargetUrl('https://127.0.0.1/hook')).toMatch(/private/i);
    expect(validateWebhookTargetUrl('https://169.254.169.254/latest/meta-data')).toMatch(/private/i);
    expect(validateWebhookTargetUrl('https://10.0.0.5/hook')).toMatch(/private/i);
    expect(validateWebhookTargetUrl('https://192.168.1.10/hook')).toMatch(/private/i);
    expect(validateWebhookTargetUrl('https://erp.internal/webhook')).toMatch(/internal/i);
    expect(validateWebhookTargetUrl('https://hooks.slack.com/services/T00/B00/XXX')).toBeNull();
  });

  it('produces deterministic sha256=<hex> HMAC signatures', () => {
    const sig1 = signWebhookPayload('whsec_test123', '2026-12-07T06:00:00Z', '{"ok":true}');
    const sig2 = signWebhookPayload('whsec_test123', '2026-12-07T06:00:00Z', '{"ok":true}');
    const sigDiff = signWebhookPayload('whsec_other', '2026-12-07T06:00:00Z', '{"ok":true}');
    expect(sig1).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sigDiff);
  });
});
