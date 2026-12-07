'use client';

/**
 * /service-tickets/sla/config — Dynamic SLA Engine, Operating Calendars,
 * Holidays, Escalation Logs & Outbound FSM Webhooks Console.
 */

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatAbuDhabiDateTime } from '@/lib/time/abu-dhabi';
import {
  Bell,
  Calendar,
  Clock,
  Webhook,
  Plus,
  Trash2,
  Zap,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Send,
  Copy,
  X,
  Pause,
  ExternalLink,
} from 'lucide-react';
import { PageHeader, KpiCard, StatGrid } from '@/components/ui/page-theme';
import {
  FSM_WEBHOOK_EVENTS,
  type FsmOperatingCalendar,
  type FsmSlaEscalationLog,
  type FsmWebhookDelivery,
  type FsmWebhookEndpoint,
  type ThreeMilestoneEvaluation,
} from '@/lib/service-tickets/dynamic-sla';

type TabKey = 'monitor' | 'calendars' | 'webhooks';

const DAY_LABELS: Array<{ key: '0' | '1' | '2' | '3' | '4' | '5' | '6'; label: string }> = [
  { key: '0', label: 'Sun' },
  { key: '1', label: 'Mon' },
  { key: '2', label: 'Tue' },
  { key: '3', label: 'Wed' },
  { key: '4', label: 'Thu' },
  { key: '5', label: 'Fri' },
  { key: '6', label: 'Sat' },
];

export default function FsmSlaCalendarsAndWebhooksPage() {
  const [tab, setTab] = useState<TabKey>('monitor');
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [evaluations, setEvaluations] = useState<ThreeMilestoneEvaluation[]>([]);
  const [escalationLogs, setEscalationLogs] = useState<FsmSlaEscalationLog[]>([]);
  const [calendars, setCalendars] = useState<FsmOperatingCalendar[]>([]);
  const [endpoints, setEndpoints] = useState<FsmWebhookEndpoint[]>([]);
  const [deliveries, setDeliveries] = useState<FsmWebhookDelivery[]>([]);

  // Calendar form modal
  const [showCalModal, setShowCalModal] = useState(false);
  const [calName, setCalName] = useState('');
  const [calTz, setCalTz] = useState('Asia/Dubai');
  const [calIs247, setCalIs247] = useState(false);
  const [calIsDefault, setCalIsDefault] = useState(false);
  const [calStart, setCalStart] = useState('08:00');
  const [calEnd, setCalEnd] = useState('18:00');
  const [calDays, setCalDays] = useState<Array<'0' | '1' | '2' | '3' | '4' | '5' | '6'>>(['1', '2', '3', '4', '5']);

  // Holiday quick-add state per calendar
  const [holCalendarId, setHolCalendarId] = useState<string | null>(null);
  const [holDate, setHolDate] = useState('');
  const [holName, setHolName] = useState('');

  // Webhook form modal
  const [showWhModal, setShowWhModal] = useState(false);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState<string[]>([
    'fsm.ticket.sla_warning',
    'fsm.ticket.sla_breached',
    'fsm.ticket.sla_paused',
    'fsm.ticket.sla_resumed',
    'fsm.visit.completed',
    'fsm.fsr.signed',
  ]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sweepRes, calRes, whRes] = await Promise.all([
        fetch('/api/service-tickets/sla/dynamic-sweep', { cache: 'no-store' }),
        fetch('/api/service-tickets/sla/calendars', { cache: 'no-store' }),
        fetch('/api/service-tickets/webhooks', { cache: 'no-store' }),
      ]);
      const [sweepData, calData, whData] = await Promise.all([
        sweepRes.ok ? sweepRes.json() : { evaluations: [], escalationLogs: [] },
        calRes.ok ? calRes.json() : { calendars: [] },
        whRes.ok ? whRes.json() : { endpoints: [], deliveries: [] },
      ]);
      setEvaluations(Array.isArray(sweepData.evaluations) ? sweepData.evaluations : []);
      setEscalationLogs(Array.isArray(sweepData.escalationLogs) ? sweepData.escalationLogs : []);
      setCalendars(Array.isArray(calData.calendars) ? calData.calendars : []);
      setEndpoints(Array.isArray(whData.endpoints) ? whData.endpoints : []);
      setDeliveries(Array.isArray(whData.deliveries) ? whData.deliveries : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunDynamicSweep = async () => {
    setSweeping(true);
    setBanner(null);
    try {
      const res = await fetch('/api/service-tickets/sla/dynamic-sweep', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: 'error', text: data.error ?? 'Dynamic SLA sweep failed.' });
        return;
      }
      const rep = data.report;
      setBanner({
        kind: 'success',
        text: `3-Milestone Sweep complete: evaluated ${rep?.evaluatedCount ?? 0} request(s) (${rep?.pausedCount ?? 0} paused) · ${rep?.warningsLogged ?? 0} warnings · ${rep?.breachesLogged ?? 0} breaches · ${rep?.webhooksDispatched ?? 0} webhooks dispatched.`,
      });
      await loadAll();
    } finally {
      setSweeping(false);
    }
  };

  const handleSeedCalendars = async () => {
    const res = await fetch('/api/service-tickets/sla/calendars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seedDefaults: true }),
    });
    if (res.ok) {
      setBanner({ kind: 'success', text: 'Installed UAE Mon–Fri, GCC Sun–Thu, and 24/7 Operating Calendars.' });
      await loadAll();
    }
  };

  const handleCreateCalendar = async (e: React.FormEvent) => {
    e.preventDefault();
    const weeklyHours: Record<string, Array<{ start: string; end: string }>> = {};
    if (!calIs247) {
      for (const d of calDays) weeklyHours[d] = [{ start: calStart, end: calEnd }];
    }
    const res = await fetch('/api/service-tickets/sla/calendars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: calName,
        timezone: calTz,
        is24_7: calIs247,
        isDefault: calIsDefault,
        weeklyHours,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner({ kind: 'error', text: data.error ?? 'Failed to create calendar.' });
      return;
    }
    setShowCalModal(false);
    setCalName('');
    setBanner({ kind: 'success', text: `Created operating calendar "${data.calendar?.name ?? ''}".` });
    await loadAll();
  };

  const handleSetDefaultCal = async (cal: FsmOperatingCalendar) => {
    await fetch('/api/service-tickets/sla/calendars', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cal.id, isDefault: true }),
    });
    await loadAll();
  };

  const handleDeleteCal = async (cal: FsmOperatingCalendar) => {
    if (!window.confirm(`Delete operating calendar "${cal.name}"?`)) return;
    await fetch(`/api/service-tickets/sla/calendars?id=${cal.id}`, { method: 'DELETE' });
    await loadAll();
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holCalendarId || !holDate || !holName.trim()) return;
    const res = await fetch(`/api/service-tickets/sla/calendars/${holCalendarId}/holidays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holidayDate: holDate, name: holName.trim() }),
    });
    if (res.ok) {
      setHolDate('');
      setHolName('');
      setHolCalendarId(null);
      await loadAll();
    }
  };

  const handleDeleteHoliday = async (calId: string, holidayId: string) => {
    await fetch(`/api/service-tickets/sla/calendars/${calId}/holidays?holidayId=${holidayId}`, {
      method: 'DELETE',
    });
    await loadAll();
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/service-tickets/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: whName, targetUrl: whUrl, events: whEvents }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner({ kind: 'error', text: data.error ?? 'Failed to create webhook.' });
      return;
    }
    setShowWhModal(false);
    setWhName('');
    setWhUrl('');
    setBanner({ kind: 'success', text: `Created webhook "${data.endpoint?.name ?? ''}" with HMAC-SHA256 signing secret.` });
    await loadAll();
  };

  const handleTestWebhook = async (ep: FsmWebhookEndpoint) => {
    const res = await fetch(`/api/service-tickets/webhooks/${ep.id}/test`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner({ kind: 'error', text: data.error ?? 'Webhook test failed.' });
      return;
    }
    const r = data.result;
    setBanner({
      kind: r?.error ? 'error' : 'success',
      text: r?.error
        ? `Test ping to ${ep.name} failed: ${r.error}`
        : `Test ping to ${ep.name} succeeded (HTTP ${r?.status} in ${r?.durationMs}ms).`,
    });
    await loadAll();
  };

  const handleToggleWebhook = async (ep: FsmWebhookEndpoint) => {
    await fetch('/api/service-tickets/webhooks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ep.id, isActive: !ep.isActive }),
    });
    await loadAll();
  };

  const handleDeleteWebhook = async (ep: FsmWebhookEndpoint) => {
    if (!window.confirm(`Delete webhook "${ep.name}"?`)) return;
    await fetch(`/api/service-tickets/webhooks?id=${ep.id}`, { method: 'DELETE' });
    await loadAll();
  };

  const pausedCount = evaluations.filter((e) => e.isPaused).length;
  const breachedCount = evaluations.filter((e) => e.overallTier === 'TIER_3_BREACHED').length;

  return (
    <div className="space-y-6 max-w-7xl">
      <PageHeader
        title="Dynamic SLA Engine, Calendars & Webhooks"
        subtitle="Business-hours & holiday SLA clocks · Response / On-Site / Resolution milestones · Pause/Resume · HMAC-signed outbound FSM webhooks"
        icon={Bell}
        accent="cyan"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/service-tickets/sla"
              className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-main)]"
            >
              SLA Control Tower
            </Link>
            <button
              type="button"
              onClick={() => void handleRunDynamicSweep()}
              disabled={sweeping}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold shadow-sm"
            >
              <Zap className={`w-3.5 h-3.5 ${sweeping ? 'animate-spin' : ''}`} />
              {sweeping ? 'Running Sweep…' : 'Run 3-Milestone Sweep'}
            </button>
          </div>
        }
      />

      {banner && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium flex items-center justify-between border ${
            banner.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span className="flex items-center gap-2">
            {banner.kind === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            {banner.text}
          </span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <StatGrid cols={4}>
        <KpiCard label="Tracked Open Requests" value={evaluations.length} sub={`${pausedCount} SLA paused`} accent="cyan" icon={Clock} />
        <KpiCard label="Breached (Tier 3)" value={breachedCount} sub={`${escalationLogs.length} escalations logged`} accent="rose" icon={AlertTriangle} />
        <KpiCard label="Operating Calendars" value={calendars.length} sub="business hours & 24/7" accent="violet" icon={Calendar} />
        <KpiCard
          label="Active Webhooks"
          value={endpoints.filter((e) => e.isActive).length}
          sub={`${deliveries.length} recent deliveries`}
          accent="emerald"
          icon={Webhook}
        />
      </StatGrid>

      {/* Tabs */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1 gap-1">
          {(
            [
              { key: 'monitor', label: `3-Milestone SLA Monitor (${evaluations.length})`, icon: Clock },
              { key: 'calendars', label: `Operating Calendars (${calendars.length})`, icon: Calendar },
              { key: 'webhooks', label: `Outbound Webhooks (${endpoints.length})`, icon: Webhook },
            ] as const
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === key ? 'bg-violet-600 text-white' : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-main)]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* TAB 1: 3-Milestone Monitor & Escalation Log */}
      {tab === 'monitor' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-xs font-bold text-[var(--text-main)]">
              Open Requests — Live Response / On-Site / Resolution Clocks
            </div>
            {evaluations.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">No open requests to monitor right now.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-main)] border-b border-[var(--border-subtle)] text-[11px] uppercase text-[var(--text-muted)]">
                    <tr>
                      <th className="px-4 py-2.5">Request</th>
                      <th className="px-4 py-2.5">Calendar</th>
                      <th className="px-4 py-2.5">Response</th>
                      <th className="px-4 py-2.5">On-Site</th>
                      <th className="px-4 py-2.5">Resolution</th>
                      <th className="px-4 py-2.5">Overall</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {evaluations.map((ev) => (
                      <tr key={ev.ticketId} className="hover:bg-[var(--bg-surface-hover)]">
                        <td className="px-4 py-3">
                          <Link
                            href={`/service-tickets/${ev.ticketId}`}
                            className="font-semibold text-[var(--text-main)] hover:text-violet-600 dark:hover:text-violet-300 inline-flex items-center gap-1"
                          >
                            <span className="font-mono text-[11px] text-violet-700 dark:text-violet-300">
                              {ev.readableId ?? ev.ticketId.slice(0, 8)}
                            </span>
                            <ExternalLink className="w-3 h-3" />
                          </Link>
                          <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[240px]">{ev.title}</div>
                        </td>
                        <td className="px-4 py-3 text-[11px] text-[var(--text-muted)]">
                          <div>{ev.calendarName}</div>
                          {ev.isPaused && (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-semibold">
                              <Pause className="w-3 h-3" /> {ev.pauseReason || 'Paused'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 tabular-nums">
                          <span className="font-semibold text-[var(--text-main)]">{ev.response.state}</span>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {ev.response.elapsedMinutes}m / {ev.response.targetMinutes}m
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums">
                          <span className="font-semibold text-[var(--text-main)]">{ev.onSite.state}</span>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {ev.onSite.elapsedMinutes}m / {ev.onSite.targetMinutes}m
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums">
                          <span className="font-semibold text-[var(--text-main)]">{ev.resolution.state}</span>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {ev.resolution.elapsedMinutes}m / {ev.resolution.targetMinutes}m
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              ev.overallTier === 'TIER_3_BREACHED'
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                : ev.overallTier === 'TIER_2_ESCALATED' || ev.overallTier === 'WARNING_80'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                  : ev.overallTier === 'PAUSED'
                                    ? 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30'
                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            }`}
                          >
                            {ev.overallTier.replace(/_/g, ' ')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Deduplicated Escalation Log */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-xs font-bold text-[var(--text-main)]">
              Recent SLA Escalations ({escalationLogs.length})
            </div>
            {escalationLogs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                No SLA escalations triggered yet. Run a 3-milestone sweep to evaluate open requests.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                {escalationLogs.map((l) => (
                  <div key={l.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-violet-700 dark:text-violet-300">
                        {l.ticketReadableId ?? l.ticketId.slice(0, 8)}
                      </span>
                      <span className="font-semibold text-[var(--text-main)]">{l.milestone}</span>
                      <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                        {l.tier}
                      </span>
                      <span className="text-[var(--text-muted)]">→ {l.targetRole}</span>
                    </div>
                    <span className="text-[11px] text-[var(--text-faint)] tabular-nums">
                      {formatAbuDhabiDateTime(l.sentAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Operating Calendars & Holidays */}
      {tab === 'calendars' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--text-muted)]">
              SLA clocks pause automatically outside business hours and on public holidays unless marked 24/7.
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSeedCalendars()}
                className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-main)]"
              >
                Install Starter UAE / GCC / 24x7 Calendars
              </button>
              <button
                type="button"
                onClick={() => setShowCalModal(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-violet-600 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> New Calendar
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {calendars.map((cal) => (
              <div
                key={cal.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-[var(--text-main)]">{cal.name}</span>
                      {cal.isDefault && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          Default
                        </span>
                      )}
                      {cal.is24_7 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30">
                          24/7
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] font-mono mt-0.5">
                      {cal.code} · {cal.timezone}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!cal.isDefault && (
                      <button
                        type="button"
                        onClick={() => void handleSetDefaultCal(cal)}
                        className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-main)]"
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteCal(cal)}
                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {!cal.is24_7 && (
                  <div className="flex flex-wrap gap-1.5">
                    {DAY_LABELS.map((d) => {
                      const wins = cal.weeklyHours[d.key] ?? [];
                      return (
                        <span
                          key={d.key}
                          className={`px-2 py-1 rounded-lg border text-[10px] font-medium ${
                            wins.length > 0
                              ? 'bg-violet-500/10 border-violet-500/30 text-violet-700 dark:text-violet-300'
                              : 'bg-[var(--bg-main)] border-[var(--border-subtle)] text-[var(--text-faint)]'
                          }`}
                        >
                          {d.label}: {wins.length > 0 ? `${wins[0].start}–${wins[0].end}` : 'Off'}
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Holidays */}
                <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-muted)]">
                      Public Holidays ({cal.holidays.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setHolCalendarId(holCalendarId === cal.id ? null : cal.id)}
                      className="text-violet-600 dark:text-violet-300 font-semibold hover:underline"
                    >
                      + Add Holiday
                    </button>
                  </div>
                  {holCalendarId === cal.id && (
                    <form onSubmit={handleAddHoliday} className="flex flex-wrap items-center gap-2">
                      <input
                        type="date"
                        value={holDate}
                        onChange={(e) => setHolDate(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 py-1 text-[var(--text-main)]"
                      />
                      <input
                        value={holName}
                        onChange={(e) => setHolName(e.target.value)}
                        placeholder="UAE National Day…"
                        className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1 text-[var(--text-main)]"
                      />
                      <button type="submit" className="px-2.5 py-1 rounded-lg bg-violet-600 text-white font-semibold">
                        Save
                      </button>
                    </form>
                  )}
                  {cal.holidays.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {cal.holidays.map((h) => (
                        <span
                          key={h.id}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-main)]"
                        >
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">{h.holidayDate}</span>
                          {h.name}
                          <button
                            type="button"
                            onClick={() => void handleDeleteHoliday(cal.id, h.id)}
                            className="text-rose-500 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Outbound FSM Webhooks */}
      {tab === 'webhooks' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between">
            <p className="text-xs text-[var(--text-muted)]">
              Every delivery is signed with <code>X-Fleet360-Signature: sha256=&lt;hmac&gt;</code> over{' '}
              <code>&lt;timestamp&gt;.&lt;body&gt;</code>. HTTPS only; private/RFC1918 targets blocked.
            </p>
            <button
              type="button"
              onClick={() => setShowWhModal(true)}
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-violet-600 text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Add Webhook
            </button>
          </div>

          <div className="space-y-3">
            {endpoints.map((ep) => (
              <div
                key={ep.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-[var(--text-main)]">{ep.name}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          ep.isActive
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30'
                        }`}
                      >
                        {ep.isActive ? 'Active' : 'Paused'}
                      </span>
                      {ep.lastStatusCode !== null && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          Last HTTP {ep.lastStatusCode}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)] mt-0.5 break-all">{ep.targetUrl}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleTestWebhook(ep)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-semibold"
                    >
                      <Send className="w-3 h-3" /> Send Test
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleWebhook(ep)}
                      className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold"
                    >
                      {ep.isActive ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteWebhook(ep)}
                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {ep.events.map((ev) => (
                    <span
                      key={ev}
                      className="px-2 py-0.5 rounded bg-[var(--bg-main)] border border-[var(--border-subtle)] font-mono text-[10px] text-[var(--text-main)]"
                    >
                      {ev}
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(ep.signingSecret);
                      setBanner({ kind: 'success', text: 'Copied HMAC signing secret to clipboard.' });
                    }}
                    className="ml-auto inline-flex items-center gap-1 text-[11px] text-violet-700 dark:text-violet-300 hover:underline"
                  >
                    <Copy className="w-3 h-3" /> Copy Secret
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Delivery Audit Log */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-xs font-bold text-[var(--text-main)]">
              Recent Webhook Deliveries ({deliveries.length})
            </div>
            {deliveries.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--text-muted)]">No deliveries recorded yet.</div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                {deliveries.map((d) => (
                  <div key={d.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold ${
                          d.httpStatus && d.httpStatus >= 200 && d.httpStatus < 300
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {d.httpStatus ?? 'ERR'}
                      </span>
                      <span className="font-semibold text-[var(--text-main)]">{d.endpointName}</span>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">{d.eventType}</span>
                      {d.durationMs !== null && (
                        <span className="text-[10px] text-[var(--text-faint)]">{d.durationMs}ms</span>
                      )}
                    </div>
                    <span className="text-[11px] text-[var(--text-faint)] tabular-nums">
                      {formatAbuDhabiDateTime(d.deliveredAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Calendar Modal */}
      {showCalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateCalendar}
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex justify-between items-center">
              <h3 className="text-sm font-bold text-[var(--text-main)]">New Operating Calendar</h3>
              <button type="button" onClick={() => setShowCalModal(false)}>
                <X className="w-4 h-4 text-[var(--text-muted)]" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--text-muted)]">Name *</span>
                <input
                  value={calName}
                  onChange={(e) => setCalName(e.target.value)}
                  placeholder="Dubai Mall Extended Hours"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--text-muted)]">IANA Timezone</span>
                <input
                  value={calTz}
                  onChange={(e) => setCalTz(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
                />
              </label>
              <div className="flex gap-4">
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={calIs247} onChange={(e) => setCalIs247(e.target.checked)} /> 24/7
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={calIsDefault} onChange={(e) => setCalIsDefault(e.target.checked)} /> Set as Default
                </label>
              </div>
              {!calIs247 && (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {DAY_LABELS.map((d) => {
                      const on = calDays.includes(d.key);
                      return (
                        <button
                          key={d.key}
                          type="button"
                          onClick={() =>
                            setCalDays((prev) => (on ? prev.filter((x) => x !== d.key) : [...prev, d.key]))
                          }
                          className={`px-2.5 py-1 rounded-lg border font-semibold ${
                            on
                              ? 'bg-violet-600 text-white border-violet-600'
                              : 'bg-[var(--bg-main)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                          }`}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-[var(--text-muted)]">Start</span>
                      <input
                        type="time"
                        value={calStart}
                        onChange={(e) => setCalStart(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[var(--text-muted)]">End</span>
                      <input
                        type="time"
                        value={calEnd}
                        onChange={(e) => setCalEnd(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5 text-[var(--text-main)]"
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
            <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
              <button type="button" onClick={() => setShowCalModal(false)} className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">
                Cancel
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-violet-600 text-white font-semibold">
                Save Calendar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Webhook Modal */}
      {showWhModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateWebhook}
            className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex justify-between items-center">
              <h3 className="text-sm font-bold text-[var(--text-main)]">Add Outbound FSM Webhook</h3>
              <button type="button" onClick={() => setShowWhModal(false)}>
                <X className="w-4 h-4 text-[var(--text-muted)]" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--text-muted)]">Endpoint Name *</span>
                <input
                  value={whName}
                  onChange={(e) => setWhName(e.target.value)}
                  placeholder="ERP / Slack / PagerDuty Listener"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--text-muted)]">HTTPS Target URL *</span>
                <input
                  value={whUrl}
                  onChange={(e) => setWhUrl(e.target.value)}
                  placeholder="https://hooks.example.com/fleet360-fsm"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[var(--text-main)]"
                />
              </label>
              <div className="space-y-1.5">
                <span className="font-semibold text-[var(--text-muted)]">Subscribed Events</span>
                <div className="flex flex-wrap gap-1.5">
                  {FSM_WEBHOOK_EVENTS.filter((e) => e !== 'fsm.webhook.test').map((ev) => {
                    const checked = whEvents.includes(ev);
                    return (
                      <button
                        key={ev}
                        type="button"
                        onClick={() =>
                          setWhEvents((prev) => (checked ? prev.filter((x) => x !== ev) : [...prev, ev]))
                        }
                        className={`px-2 py-1 rounded-md border font-mono text-[10px] ${
                          checked
                            ? 'bg-violet-600 text-white border-violet-600'
                            : 'bg-[var(--bg-main)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                        }`}
                      >
                        {ev}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
              <button type="button" onClick={() => setShowWhModal(false)} className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)]">
                Cancel
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-violet-600 text-white font-semibold">
                Create Webhook
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
