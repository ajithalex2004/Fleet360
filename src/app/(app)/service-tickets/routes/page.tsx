'use client';

/**
 * /service-tickets/routes — Multi-Stop Road-Network Route Optimization &
 * Enterprise Integrations Hub (Phase 2B — PR 8, completing 18/18 Etisalat FSM parity).
 *
 * Four integrated tabs (Light & Dark theme-native):
 *   1. Multi-Stop Route Planner — Skill/Territory/Shift/TW VRPTW solver, interactive route
 *      polyline map, stop-by-stop ETAs, Google Maps multi-stop links, 1-click Commit to Dispatch.
 *   2. Finance AR Auto-Invoicing — Push pending chargeable FSM ticket costs (parts/labour/towing)
 *      into Finance AR (`finance_invoices`) with UAE 5% VAT & Peppol metadata.
 *   3. IoT / BMS & Inbound Email — Per-tenant SHA-256 webhook keys, curl snippets & live simulators.
 *   4. Integration Audit Log     — Real-time feed of CREATED / DEDUPLICATED / THREADED / INVOICED events.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatAbuDhabiDateTime, formatAbuDhabiIsoDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import {
  Route as RouteIcon,
  Sparkles,
  CheckCircle2,
  Trash2,
  Navigation,
  RefreshCw,
  DollarSign,
  Cpu,
  Mail,
  KeyRound,
  Copy,
  Activity,
  AlertTriangle,
  Clock,
  MapPin,
  X,
  Send,
  ExternalLink,
} from 'lucide-react';
import { PageHeader, KpiCard, StatGrid } from '@/components/ui/page-theme';
import {
  ROUTE_OBJECTIVES,
  buildMultiStopGoogleMapsUrl,
  type FsmRoutePlanRecord,
  type FsmRoutePlanStopRecord,
  type RouteObjective,
} from '@/lib/service-tickets/route-optimizer';
import type {
  FsmIngestionEventRecord,
  FsmIngestionKeyRecord,
  InvoiceableFsmTicket,
} from '@/lib/service-tickets/integrations-db';

type TabKey = 'routes' | 'finance' | 'gateways' | 'audit';

interface TerritoryOption {
  id: string;
  name: string;
}

const ROUTE_COLORS = ['#6366f1', '#10b981', '#06b6d4', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444'];

const PLAN_STATUS_BADGE: Record<string, string> = {
  DRAFT: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  COMMITTED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  CANCELLED: 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30',
  SUPERSEDED: 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30',
};

const OUTCOME_BADGE: Record<string, string> = {
  CREATED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  THREADED: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  DEDUPLICATED: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  INVOICED: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  ERROR: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
};

function fmtTime(iso: string): string {
  const formatted = formatAbuDhabiTime(iso);
  return formatted === '—' ? iso : formatted;
}

function fmtMoney(v: number, ccy = 'AED'): string {
  return `${ccy} ${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function FsmRoutesAndIntegrationsPage() {
  const [tab, setTab] = useState<TabKey>('routes');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Route optimization state
  const [planDate, setPlanDate] = useState(() => formatAbuDhabiIsoDate());
  const [objective, setObjective] = useState<RouteObjective>('balanced');
  const [territoryId, setTerritoryId] = useState('');
  const [defaultWorkMins, setDefaultWorkMins] = useState('60');
  const [shiftStartHour, setShiftStartHour] = useState('8');
  const [shiftEndHour, setShiftEndHour] = useState('18');
  const [territories, setTerritories] = useState<TerritoryOption[]>([]);
  const [plans, setPlans] = useState<FsmRoutePlanRecord[]>([]);
  const [activePlan, setActivePlan] = useState<FsmRoutePlanRecord | null>(null);

  // Finance AR state
  const [invoiceable, setInvoiceable] = useState<InvoiceableFsmTicket[]>([]);
  const [arHistory, setArHistory] = useState<FsmIngestionEventRecord[]>([]);
  const [vatRate, setVatRate] = useState('5');

  // Gateways & Audit state
  const [keys, setKeys] = useState<FsmIngestionKeyRecord[]>([]);
  const [events, setEvents] = useState<FsmIngestionEventRecord[]>([]);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; sourceType: string; secret: string } | null>(null);

  // Create key form
  const [keyForm, setKeyForm] = useState({
    sourceType: 'IOT_BMS' as 'IOT_BMS' | 'INBOUND_EMAIL',
    name: '',
    dedupWindowMins: '60',
  });

  // Live simulators
  const [iotSim, setIotSim] = useState({
    deviceId: 'CHILLER-DXB-04',
    alarmCode: 'HIGH_HEAD_PRESSURE',
    severity: 'CRITICAL',
    metric: 'discharge_pressure_psi',
    value: '465',
    unit: 'PSI',
    siteName: 'Downtown Tower 2 Mechanical Room',
  });
  const [emailSim, setEmailSim] = useState({
    from: 'Facility Ops <ops@emaar-facilities.ae>',
    subject: 'Urgent AC cooling outage on Floor 14 server room',
    text: 'Please dispatch an HVAC technician immediately. Ambient temperature exceeded 28C.',
  });

  const flash = useCallback((kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    setTimeout(() => setBanner((cur) => (cur?.text === text ? null : cur)), 7000);
  }, []);

  const loadPlanDetail = useCallback(async (planId: string) => {
    const res = await fetch(`/api/service-tickets/routes/${planId}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok && data.plan) {
      setActivePlan(data.plan);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [plansRes, terrRes, arRes, keysRes] = await Promise.all([
        fetch('/api/service-tickets/routes'),
        fetch('/api/service-tickets/territories'),
        fetch('/api/service-tickets/integrations/finance-ar'),
        fetch('/api/service-tickets/integrations/keys'),
      ]);
      const [plansData, terrData, arData, keysData] = await Promise.all([
        plansRes.json().catch(() => ({})),
        terrRes.json().catch(() => ({})),
        arRes.json().catch(() => ({})),
        keysRes.json().catch(() => ({})),
      ]);

      if (plansData.ok && Array.isArray(plansData.plans)) {
        setPlans(plansData.plans);
        if (plansData.plans.length > 0) {
          void loadPlanDetail(plansData.plans[0].id);
        }
      }
      if (Array.isArray(terrData.territories)) {
        setTerritories(terrData.territories.map((tr: { id: string; name: string }) => ({ id: tr.id, name: tr.name })));
      }
      if (arData.ok) {
        setInvoiceable(arData.invoiceable ?? []);
        setArHistory(arData.pushHistory ?? []);
      }
      if (keysData.ok) {
        setKeys(keysData.keys ?? []);
        setEvents(keysData.events ?? []);
      }
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Failed to load route & integration data.');
    } finally {
      setLoading(false);
    }
  }, [flash, loadPlanDetail]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Group active plan stops by technician
  const techRoutes = useMemo(() => {
    if (!activePlan?.stops?.length) return [];
    const map = new Map<
      string,
      {
        technicianId: string;
        technicianName: string;
        technicianCode: string;
        color: string;
        stops: FsmRoutePlanStopRecord[];
        polyline: Array<[number, number]>;
        totalKm: number;
        totalDriveMins: number;
        totalWorkMins: number;
      }
    >();
    for (const s of activePlan.stops) {
      let entry = map.get(s.technicianId);
      if (!entry) {
        entry = {
          technicianId: s.technicianId,
          technicianName: s.technicianName,
          technicianCode: s.technicianCode,
          color: ROUTE_COLORS[map.size % ROUTE_COLORS.length],
          stops: [],
          polyline: [],
          totalKm: 0,
          totalDriveMins: 0,
          totalWorkMins: 0,
        };
        map.set(s.technicianId, entry);
      }
      entry.stops.push(s);
      entry.totalKm += s.legDistanceKm;
      entry.totalDriveMins += s.legDriveMins;
      entry.totalWorkMins += s.estimatedWorkMins;
      if (s.routePolyline && s.routePolyline.length > 0) {
        entry.polyline = s.routePolyline;
      }
    }
    return Array.from(map.values()).map((r) => ({
      ...r,
      totalKm: Math.round(r.totalKm * 100) / 100,
      polyline:
        r.polyline.length > 0
          ? r.polyline
          : r.stops.map((st) => [st.longitude, st.latitude] as [number, number]),
    }));
  }, [activePlan]);

  // Compute SVG map viewport for active plan polylines
  const svgProjection = useMemo(() => {
    const pts: Array<{ lat: number; lng: number }> = [];
    for (const tr of techRoutes) {
      for (const [lng, lat] of tr.polyline) pts.push({ lat, lng });
      for (const st of tr.stops) pts.push({ lat: st.latitude, lng: st.longitude });
    }
    if (pts.length === 0) return null;
    const minLat = Math.min(...pts.map((p) => p.lat));
    const maxLat = Math.max(...pts.map((p) => p.lat));
    const minLng = Math.min(...pts.map((p) => p.lng));
    const maxLng = Math.max(...pts.map((p) => p.lng));
    const padLat = Math.max(0.015, (maxLat - minLat) * 0.2);
    const padLng = Math.max(0.015, (maxLng - minLng) * 0.2);
    const latRange = Math.max(0.001, maxLat - minLat + padLat * 2);
    const lngRange = Math.max(0.001, maxLng - minLng + padLng * 2);
    const project = (lat: number, lng: number) => ({
      x: 40 + ((lng - (minLng - padLng)) / lngRange) * 720,
      y: 340 - ((lat - (minLat - padLat)) / latRange) * 300,
    });
    return { project };
  }, [techRoutes]);

  // ── Actions ────────────────────────────────────────────────────────────────

  async function runOptimization() {
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planDate,
          objective,
          territoryId: territoryId || null,
          defaultWorkMins: Number(defaultWorkMins) || 60,
          shiftStartHour: Number(shiftStartHour) || 8,
          shiftEndHour: Number(shiftEndHour) || 18,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Optimization failed.');
      setActivePlan(data.plan);
      flash(
        'ok',
        `Optimized ${data.plan.stopsAssigned} stops across ${data.plan.techniciansUsed} technicians (${data.plan.totalDistanceKm} km, saved ${data.plan.distanceSavedPct}% via ${data.plan.matrixProvider}).`,
      );
      const listRes = await fetch('/api/service-tickets/routes');
      const listData = await listRes.json().catch(() => ({}));
      if (listData.ok) setPlans(listData.plans ?? []);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Optimization failed.');
    } finally {
      setBusy(false);
    }
  }

  async function commitActivePlan() {
    if (!activePlan) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/routes/${activePlan.id}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Commit failed.');
      setActivePlan(data.plan);
      flash(
        'ok',
        `Committed route plan to Dispatch Board: ${data.visitsCreated} visits created, ${data.visitsUpdated} rescheduled.`,
      );
      await loadAll();
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Commit failed.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelActivePlan() {
    if (!activePlan || !confirm('Cancel this draft route plan?')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/routes/${activePlan.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Cancel failed.');
      flash('ok', 'Draft route plan cancelled.');
      await loadAll();
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Cancel failed.');
    } finally {
      setBusy(false);
    }
  }

  async function pushToFinanceAr(ticketId: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/integrations/finance-ar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId, vatRate: Number(vatRate) || 5 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'AR push failed.');
      flash('ok', `Created Finance AR Invoice ${data.invoiceNumber} (${fmtMoney(data.totalAmount, data.currency)}).`);
      await loadAll();
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Push failed.');
    } finally {
      setBusy(false);
    }
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/integrations/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: keyForm.sourceType,
          name: keyForm.name,
          dedupWindowMins: Number(keyForm.dedupWindowMins) || 60,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to create key.');
      setRevealedSecret({ name: data.key.name, sourceType: data.key.sourceType, secret: data.rawSecret });
      setKeyForm({ ...keyForm, name: '' });
      flash('ok', `Created ${data.key.sourceType} key "${data.key.name}". Copy the raw secret now — it will not be shown again.`);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create key.');
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(id: string) {
    if (!confirm('Revoke this ingestion key? External callers using it will receive HTTP 401 immediately.')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/integrations/keys?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Revoke failed.');
      flash('ok', 'Ingestion key revoked.');
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Revoke failed.');
    } finally {
      setBusy(false);
    }
  }

  async function runSimulator(mode: 'IOT_BMS' | 'INBOUND_EMAIL') {
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/integrations/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          payload: mode === 'IOT_BMS' ? iotSim : emailSim,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Simulation failed.');
      flash(
        'ok',
        `${mode === 'IOT_BMS' ? 'IoT/BMS' : 'Inbound Email'} simulation → ${data.outcome}${data.ticketReadableId ? ` (${data.ticketReadableId})` : ''}.`,
      );
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Simulation failed.');
    } finally {
      setBusy(false);
    }
  }

  const totalPendingArValue = useMemo(
    () => invoiceable.reduce((s, t) => s + t.totalAmount, 0),
    [invoiceable],
  );

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader
        title="Multi-Stop Route Optimizer & Enterprise Integrations"
        subtitle="Skill & time-window VRPTW route sequencing, Finance AR auto-invoicing, IoT/BMS alert ingestion & Inbound Email-to-Request"
        icon={RouteIcon}
        accent="blue"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/service-tickets/dispatch"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              Dispatch Board
            </Link>
            <Link
              href="/service-tickets/inventory"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              Inventory & Vans
            </Link>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        }
      />

      {banner && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm ${
            banner.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <StatGrid cols={4}>
        <KpiCard
          label="Active Route Plans"
          value={`${plans.length}`}
          sub={
            activePlan
              ? `Latest: ${activePlan.stopsAssigned} stops · ${activePlan.totalDistanceKm} km`
              : 'Run VRPTW optimizer below'
          }
          icon={RouteIcon}
          accent="blue"
        />
        <KpiCard
          label="Distance Saved (Latest)"
          value={activePlan ? `${activePlan.distanceSavedPct}%` : '—'}
          sub={activePlan ? `${activePlan.distanceSavedKm} km saved (${activePlan.matrixProvider})` : '2-opt + relocate polish'}
          icon={Sparkles}
          accent="emerald"
        />
        <KpiCard
          label="Pending AR Invoices"
          value={`${invoiceable.length}`}
          sub={`Ready to push: ${fmtMoney(totalPendingArValue)}`}
          icon={DollarSign}
          accent="violet"
        />
        <KpiCard
          label="Ingestion Gateways"
          value={`${keys.filter((k) => k.isActive).length}`}
          sub={`${events.length} recent IoT / Email / AR events`}
          icon={Cpu}
          accent="amber"
        />
      </StatGrid>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-border pb-2">
        {(
          [
            { key: 'routes', label: `Multi-Stop Route Planner (${plans.length})`, icon: RouteIcon },
            { key: 'finance', label: `Finance AR Auto-Invoicing (${invoiceable.length})`, icon: DollarSign },
            { key: 'gateways', label: `IoT / BMS & Email Gateways (${keys.length})`, icon: Cpu },
            { key: 'audit', label: `Integration Audit Log (${events.length})`, icon: Activity },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: MULTI-STOP ROUTE PLANNER */}
      {tab === 'routes' && (
        <div className="space-y-4">
          {/* Optimizer Controls */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end text-xs">
              <div>
                <label className="mb-1 block font-medium">Dispatch Date</label>
                <input
                  type="date"
                  value={planDate}
                  onChange={(e) => setPlanDate(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Objective</label>
                <select
                  value={objective}
                  onChange={(e) => setObjective(e.target.value as RouteObjective)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  {ROUTE_OBJECTIVES.map((o) => (
                    <option key={o} value={o}>
                      {o === 'balanced' ? 'Balanced (km + mins)' : o === 'distance' ? 'Min Distance (km)' : 'Min Drive Time (mins)'}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Territory Filter</label>
                <select
                  value={territoryId}
                  onChange={(e) => setTerritoryId(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  <option value="">All Territories</option>
                  {territories.map((tr) => (
                    <option key={tr.id} value={tr.id}>{tr.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Shift Window (UTC+4:00)</label>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min="0"
                    max="20"
                    value={shiftStartHour}
                    onChange={(e) => setShiftStartHour(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2 py-1.5"
                  />
                  <span>–</span>
                  <input
                    type="number"
                    min="2"
                    max="23"
                    value={shiftEndHour}
                    onChange={(e) => setShiftEndHour(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2 py-1.5"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium">Est. Visit Mins</label>
                <input
                  type="number"
                  min="15"
                  max="480"
                  value={defaultWorkMins}
                  onChange={(e) => setDefaultWorkMins(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runOptimization()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {busy ? 'Solving VRPTW…' : 'Optimize Multi-Stop Routes'}
              </button>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-12">
            {/* Left: Plan History */}
            <div className="lg:col-span-3 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Saved Route Plans ({plans.length})
              </h3>
              <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
                {plans.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    Click <b>Optimize Multi-Stop Routes</b> to build your first multi-technician route plan.
                  </div>
                ) : (
                  plans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void loadPlanDetail(p.id)}
                      className={`w-full text-left rounded-xl border p-3 transition text-xs space-y-1 ${
                        activePlan?.id === p.id
                          ? 'border-primary bg-primary/5 shadow-sm'
                          : 'border-border bg-card hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate">{p.name}</span>
                        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${PLAN_STATUS_BADGE[p.status]}`}>
                          {p.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {p.stopsAssigned} stops · {p.techniciansUsed} techs · {p.totalDistanceKm} km
                      </div>
                      {p.distanceSavedKm > 0 && (
                        <div className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          Saved {p.distanceSavedKm} km ({p.distanceSavedPct}%)
                        </div>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Right: Interactive Polyline Map + Sequenced Technician Itineraries */}
            <div className="lg:col-span-9 space-y-4">
              {activePlan ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold">{activePlan.name}</h3>
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${PLAN_STATUS_BADGE[activePlan.status]}`}>
                          {activePlan.status}
                        </span>
                        <span className="rounded bg-muted px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
                          Matrix: {activePlan.matrixProvider}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {activePlan.stopsAssigned} stops · {activePlan.totalDistanceKm} km · {activePlan.totalDriveMins} min driving · {activePlan.totalWorkMins} min wrench time
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {activePlan.status === 'DRAFT' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void cancelActivePlan()}
                            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
                          >
                            <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                            Discard Draft
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void commitActivePlan()}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Commit to Dispatch Board
                          </button>
                        </>
                      )}
                      {activePlan.status === 'COMMITTED' && (
                        <Link
                          href="/service-tickets/dispatch"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/25"
                        >
                          View on Dispatch Board <ExternalLink className="h-3.5 w-3.5" />
                        </Link>
                      )}
                    </div>
                  </div>

                  {/* Interactive Multi-Technician Route Polyline Map */}
                  {svgProjection && techRoutes.length > 0 && (
                    <div className="rounded-xl border border-border bg-slate-950 p-3 text-white">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-cyan-400" />
                          Multi-Technician Sequenced Route Polylines
                        </span>
                        <div className="flex flex-wrap gap-3">
                          {techRoutes.map((tr) => (
                            <span key={tr.technicianId} className="inline-flex items-center gap-1.5 text-slate-300">
                              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: tr.color }} />
                              {tr.technicianName} ({tr.stops.length})
                            </span>
                          ))}
                        </div>
                      </div>
                      <svg viewBox="0 0 800 380" className="h-[260px] w-full rounded-lg bg-slate-900/90">
                        <defs>
                          <pattern id="fsmGrid" width="40" height="40" patternUnits="userSpaceOnUse">
                            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(148,163,184,0.1)" strokeWidth="1" />
                          </pattern>
                        </defs>
                        <rect width="800" height="380" fill="url(#fsmGrid)" />
                        {techRoutes.map((tr) => {
                          const pts = tr.polyline
                            .map(([lng, lat]) => {
                              const p = svgProjection.project(lat, lng);
                              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                            })
                            .join(' ');
                          const origin = tr.polyline[0] ? svgProjection.project(tr.polyline[0][1], tr.polyline[0][0]) : null;
                          return (
                            <g key={tr.technicianId}>
                              <polyline
                                points={pts}
                                fill="none"
                                stroke={tr.color}
                                strokeWidth="3"
                                strokeDasharray="6 4"
                                strokeOpacity="0.9"
                              />
                              {origin && (
                                <rect
                                  x={origin.x - 6}
                                  y={origin.y - 6}
                                  width="12"
                                  height="12"
                                  rx="2"
                                  fill={tr.color}
                                  stroke="#ffffff"
                                  strokeWidth="1.5"
                                >
                                  <title>{tr.technicianName} Base / GPS Start</title>
                                </rect>
                              )}
                              {tr.stops.map((st) => {
                                const p = svgProjection.project(st.latitude, st.longitude);
                                return (
                                  <g key={st.id}>
                                    <circle cx={p.x} cy={p.y} r="11" fill={tr.color} stroke="#0f172a" strokeWidth="2" />
                                    <text
                                      x={p.x}
                                      y={p.y + 3.5}
                                      textAnchor="middle"
                                      fontSize="10"
                                      fontWeight="bold"
                                      fill="#ffffff"
                                    >
                                      {st.stopSequence}
                                    </text>
                                    <title>
                                      #{st.stopSequence} {st.ticketReadableId ?? st.ticketTitle} ({fmtTime(st.plannedArrivalAt)}–{fmtTime(st.plannedDepartureAt)})
                                    </title>
                                  </g>
                                );
                              })}
                            </g>
                          );
                        })}
                      </svg>
                    </div>
                  )}

                  {/* Per-Technician Stop-by-Stop Itinerary Cards */}
                  <div className="grid gap-4 md:grid-cols-2">
                    {techRoutes.map((tr) => {
                      const origin = tr.polyline[0] ? { lat: tr.polyline[0][1], lng: tr.polyline[0][0] } : null;
                      const navUrl = buildMultiStopGoogleMapsUrl(origin, tr.stops);
                      return (
                        <div key={tr.technicianId} className="rounded-xl border border-border bg-card p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: tr.color }} />
                              <div>
                                <h4 className="text-xs font-bold">{tr.technicianName}</h4>
                                <p className="text-[11px] text-muted-foreground">
                                  {tr.stops.length} stops · {tr.totalKm} km · {tr.totalDriveMins}m drive · {tr.totalWorkMins}m work
                                </p>
                              </div>
                            </div>
                            {navUrl && (
                              <a
                                href={navUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
                              >
                                <Navigation className="h-3 w-3 text-cyan-500" />
                                Google Maps
                              </a>
                            )}
                          </div>
                          <ol className="space-y-2 text-xs">
                            {tr.stops.map((st) => (
                              <li key={st.id} className="flex items-start gap-2.5 rounded-lg bg-muted/40 p-2.5">
                                <span
                                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                                  style={{ backgroundColor: tr.color }}
                                >
                                  {st.stopSequence}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-semibold truncate">
                                      {st.ticketReadableId ? `${st.ticketReadableId} · ` : ''}
                                      {st.ticketTitle}
                                    </span>
                                    <span className="shrink-0 text-[10px] text-muted-foreground flex items-center gap-1">
                                      <Clock className="h-2.5 w-2.5" />
                                      {fmtTime(st.plannedArrivalAt)}–{fmtTime(st.plannedDepartureAt)}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                                    {st.siteName || st.siteAddress || `${st.latitude.toFixed(4)}, ${st.longitude.toFixed(4)}`}
                                  </div>
                                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                                    Leg: {st.legDistanceKm} km ({st.legDriveMins} min) · Work: {st.estimatedWorkMins} min
                                  </div>
                                </div>
                              </li>
                            ))}
                          </ol>
                        </div>
                      );
                    })}
                  </div>

                  {/* Unassigned Jobs Diagnostics */}
                  {activePlan.unassigned.length > 0 && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs space-y-2">
                      <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="h-4 w-4" />
                        Unassigned Work Orders ({activePlan.unassigned.length})
                      </div>
                      <ul className="space-y-1">
                        {activePlan.unassigned.map((u) => (
                          <li key={u.ticketId} className="flex items-center justify-between gap-2">
                            <span>
                              <b>{u.ticketReadableId ?? u.ticketId.slice(0, 8)}</b> — {u.ticketTitle}
                            </span>
                            <span className="text-muted-foreground">
                              [{u.reason}] {u.detail}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-xl border border-dashed border-border p-12 text-center text-xs text-muted-foreground">
                  Select a saved route plan on the left or run the multi-stop VRPTW optimizer above.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FINANCE AR AUTO-INVOICING */}
      {tab === 'finance' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 text-xs">
            <div>
              <h3 className="text-sm font-semibold">Pending Chargeable FSM Requests → Finance AR</h3>
              <p className="text-muted-foreground">
                Automatically converts pending customer-chargeable <code>service_case_costs</code> (consumed parts, labour, towing) into UAE 5% VAT Peppol-ready <code>finance_invoices</code>.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label className="font-medium">VAT %</label>
              <input
                type="number"
                min="0"
                max="25"
                step="0.5"
                value={vatRate}
                onChange={(e) => setVatRate(e.target.value)}
                className="w-16 rounded-lg border border-border bg-background px-2 py-1 text-xs"
              />
              <Link
                href="/finance/invoices"
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 font-medium hover:bg-muted"
              >
                Finance Invoices <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5">Request</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Pending Cost Lines</th>
                  <th className="px-3 py-2.5 text-right">Subtotal</th>
                  <th className="px-3 py-2.5 text-right">VAT (5%)</th>
                  <th className="px-3 py-2.5 text-right">Total Invoice</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoiceable.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                      No requests currently have pending customer-chargeable cost lines. Consume chargeable parts or log labour on a request to queue it here.
                    </td>
                  </tr>
                ) : (
                  invoiceable.map((t) => (
                    <tr key={t.ticketId} className="hover:bg-muted/30">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{t.ticketReadableId ?? t.ticketId.slice(0, 8)}</div>
                        <div className="max-w-[200px] truncate text-[11px] text-muted-foreground">{t.ticketTitle}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium">{t.customerName}</div>
                        {t.customerEmail && <div className="text-[11px] text-muted-foreground">{t.customerEmail}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">
                        {t.pendingLineCount} line(s): {t.lines.map((l) => l.costType).join(', ')}
                      </td>
                      <td className="px-3 py-2.5 text-right">{fmtMoney(t.subtotal, t.currency)}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">{fmtMoney(t.vatAmount, t.currency)}</td>
                      <td className="px-3 py-2.5 text-right font-bold">{fmtMoney(t.totalAmount, t.currency)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void pushToFinanceAr(t.ticketId)}
                          className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground hover:opacity-90"
                        >
                          <DollarSign className="h-3 w-3" />
                          Push AR Invoice
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {arHistory.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase text-muted-foreground">Recent Pushed AR Invoices</h4>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {arHistory.slice(0, 6).map((h) => (
                  <div key={h.id} className="rounded-lg border border-border bg-card p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold">{h.externalRef}</span>
                      <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300">
                        INVOICED
                      </span>
                    </div>
                    <p className="mt-1 truncate text-muted-foreground">{h.senderOrDevice} · {h.ticketReadableId}</p>
                    <p className="text-[11px] text-muted-foreground">{formatAbuDhabiDateTime(h.createdAt)}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IOT / BMS & INBOUND EMAIL GATEWAYS */}
      {tab === 'gateways' && (
        <div className="space-y-6">
          {/* Revealed Raw Secret Banner */}
          {revealedSecret && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-800 dark:text-emerald-300">
                  New {revealedSecret.sourceType} Ingestion Secret — Copy Now (Shown Once)
                </span>
                <button type="button" onClick={() => setRevealedSecret(null)}>
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center gap-2 rounded-lg bg-background p-2.5 font-mono">
                <span className="flex-1 break-all">{revealedSecret.secret}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(revealedSecret.secret);
                    flash('ok', 'Copied ingestion secret to clipboard.');
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                >
                  <Copy className="h-3 w-3" /> Copy
                </button>
              </div>
              <p className="text-muted-foreground">
                Endpoint:{' '}
                <code>
                  POST {revealedSecret.sourceType === 'IOT_BMS' ? '/api/service-tickets/iot-ingest' : '/api/service-tickets/email-ingest'}
                </code>{' '}
                with header <code>X-FSM-Ingest-Key: {revealedSecret.secret.slice(0, 14)}...</code>
              </p>
            </div>
          )}

          {/* Create & List Ingestion Keys */}
          <div className="grid gap-4 lg:grid-cols-12">
            <form onSubmit={(e) => void createKey(e)} className="lg:col-span-4 rounded-xl border border-border bg-card p-4 space-y-3 text-xs">
              <h3 className="text-sm font-semibold flex items-center gap-1.5">
                <KeyRound className="h-4 w-4 text-primary" />
                Generate Ingestion Key
              </h3>
              <div>
                <label className="mb-1 block font-medium">Gateway Type</label>
                <select
                  value={keyForm.sourceType}
                  onChange={(e) => setKeyForm({ ...keyForm, sourceType: e.target.value as 'IOT_BMS' | 'INBOUND_EMAIL' })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  <option value="IOT_BMS">IoT / BMS / SCADA Alert Webhook</option>
                  <option value="INBOUND_EMAIL">Inbound Email-to-Request (Resend / SendGrid)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Connector Name *</label>
                <input
                  required
                  value={keyForm.name}
                  onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })}
                  placeholder="e.g. Schneider BMS Relay or Support Inbox"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              {keyForm.sourceType === 'IOT_BMS' && (
                <div>
                  <label className="mb-1 block font-medium">Storm Dedup Window (mins)</label>
                  <input
                    type="number"
                    min="0"
                    max="1440"
                    value={keyForm.dedupWindowMins}
                    onChange={(e) => setKeyForm({ ...keyForm, dedupWindowMins: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-primary py-2 font-semibold text-primary-foreground hover:opacity-90"
              >
                Create SHA-256 Webhook Key
              </button>
            </form>

            <div className="lg:col-span-8 rounded-xl border border-border bg-card p-4 space-y-3">
              <h3 className="text-sm font-semibold">Active Ingestion Keys ({keys.length})</h3>
              {keys.length === 0 ? (
                <p className="text-xs text-muted-foreground">No external ingestion keys created yet.</p>
              ) : (
                <div className="divide-y divide-border text-xs">
                  {keys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between py-2.5 gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold">{k.sourceType}</span>
                          <span className="font-semibold">{k.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">{k.keyPrefix}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          Endpoint: <code>{k.sourceType === 'IOT_BMS' ? '/api/service-tickets/iot-ingest' : '/api/service-tickets/email-ingest'}</code> · Dedup: {k.dedupWindowMins}m
                          {k.lastUsedAt ? ` · Last used ${formatAbuDhabiDateTime(k.lastUsedAt)}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void revokeKey(k.id)}
                        className="rounded border border-rose-500/30 px-2.5 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10"
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Live Test Simulators */}
          <div className="grid gap-4 md:grid-cols-2">
            {/* IoT / BMS Simulator */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3 text-xs">
              <h3 className="text-sm font-semibold flex items-center gap-1.5">
                <Cpu className="h-4 w-4 text-amber-500" />
                Live IoT / BMS Alert Simulator
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={iotSim.deviceId}
                  onChange={(e) => setIotSim({ ...iotSim, deviceId: e.target.value })}
                  placeholder="Device / Asset Tag"
                  className="rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
                <input
                  value={iotSim.alarmCode}
                  onChange={(e) => setIotSim({ ...iotSim, alarmCode: e.target.value })}
                  placeholder="Alarm Code"
                  className="rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={iotSim.severity}
                  onChange={(e) => setIotSim({ ...iotSim, severity: e.target.value })}
                  className="rounded-lg border border-border bg-background px-2 py-1.5"
                >
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="LOW">LOW</option>
                </select>
                <input
                  value={iotSim.value}
                  onChange={(e) => setIotSim({ ...iotSim, value: e.target.value })}
                  placeholder="Value"
                  className="rounded-lg border border-border bg-background px-2 py-1.5"
                />
                <input
                  value={iotSim.unit}
                  onChange={(e) => setIotSim({ ...iotSim, unit: e.target.value })}
                  placeholder="Unit"
                  className="rounded-lg border border-border bg-background px-2 py-1.5"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSimulator('IOT_BMS')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
              >
                <Send className="h-3.5 w-3.5" />
                Simulate IoT Alarm (Click Twice to Test Dedup)
              </button>
            </div>

            {/* Inbound Email Simulator */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3 text-xs">
              <h3 className="text-sm font-semibold flex items-center gap-1.5">
                <Mail className="h-4 w-4 text-sky-500" />
                Live Inbound Email-to-Request Simulator
              </h3>
              <input
                value={emailSim.from}
                onChange={(e) => setEmailSim({ ...emailSim, from: e.target.value })}
                placeholder="From email"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
              <input
                value={emailSim.subject}
                onChange={(e) => setEmailSim({ ...emailSim, subject: e.target.value })}
                placeholder="Subject (include TKT-... to test reply threading)"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
              <textarea
                rows={2}
                value={emailSim.text}
                onChange={(e) => setEmailSim({ ...emailSim, text: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSimulator('INBOUND_EMAIL')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-700"
              >
                <Send className="h-3.5 w-3.5" />
                Simulate Inbound Email
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: INTEGRATION AUDIT LOG */}
      {tab === 'audit' && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5">Timestamp</th>
                <th className="px-3 py-2.5">Source</th>
                <th className="px-3 py-2.5">Outcome</th>
                <th className="px-3 py-2.5">Device / Sender</th>
                <th className="px-3 py-2.5">Alarm / Subject</th>
                <th className="px-3 py-2.5">Linked Request / Invoice</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    No integration events recorded yet.
                  </td>
                </tr>
              ) : (
                events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                      {formatAbuDhabiDateTime(ev.createdAt)}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px]">{ev.sourceType}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${OUTCOME_BADGE[ev.outcome] ?? 'bg-muted'}`}>
                        {ev.outcome}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{ev.senderOrDevice || '—'}</td>
                    <td className="px-3 py-2 max-w-[240px] truncate">{ev.subjectOrAlarm || '—'}</td>
                    <td className="px-3 py-2 font-mono text-[11px]">
                      {ev.ticketReadableId || ev.externalRef || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
