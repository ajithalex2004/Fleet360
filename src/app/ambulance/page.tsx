'use client';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Ambulance, Siren, Phone, ShieldCheck, Activity, Clock,
  BarChart3, Plus, Radio, CheckCircle2,
} from 'lucide-react';
import { PageHeader, Panel, KpiCard, StatGrid } from '@/components/ui/page-theme';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';

interface CallSummary {
  id: string;
  callNo: string;
  status: string;
  priority: string;
  pickupLocation: string;
  destination: string | null;
  vehiclePlate: string | null;
  requiredLevel: string | null;
  etaMinutes: number | null;
  disposition: string | null;
  callReceivedAt: string;
}

interface CallStats {
  callReceived: number;
  dispatched: number;
  onScene: number;
  transporting: number;
  atHospital: number;
  cleared: number;
  cancelled?: number;
  avgResponseMin: number;
}

interface CapSummary {
  total: number;
  configured: number;
  ready: number;
  alsOrIcu: number;
}

const PRIORITY_BADGE: Record<string, string> = {
  CRITICAL: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  HIGH:     'bg-orange-500/20 text-orange-300 border-orange-500/30',
  MEDIUM:   'bg-amber-500/20 text-amber-300 border-amber-500/30',
  LOW:      'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};

export default function AmbulanceDashboard() {
  const [calls, setCalls] = useState<CallSummary[]>([]);
  const [stats, setStats] = useState<CallStats>({
    callReceived: 0, dispatched: 0, onScene: 0, transporting: 0, atHospital: 0, cleared: 0, cancelled: 0, avgResponseMin: 0,
  });
  const [capSummary, setCapSummary] = useState<CapSummary>({ total: 0, configured: 0, ready: 0, alsOrIcu: 0 });
  const [p90RespMin, setP90RespMin] = useState<number>(0);
  const [slaCompliancePct, setSlaCompliancePct] = useState<number>(100);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const [callsRes, capRes, analyticsRes] = await Promise.all([
        fetch('/api/ambulance/calls?limit=10', { cache: 'no-store' }),
        fetch('/api/ambulance/capabilities', { cache: 'no-store' }),
        fetch('/api/ambulance/analytics', { cache: 'no-store' }),
      ]);
      if (callsRes.ok) {
        const d = await callsRes.json();
        setCalls(d.calls ?? []);
        if (d.stats) setStats(d.stats);
      }
      if (capRes.ok) {
        const c = await capRes.json();
        if (c.summary) setCapSummary(c.summary);
      }
      if (analyticsRes.ok) {
        const a = await analyticsRes.json();
        setP90RespMin(a.p90ResponseMin ?? 0);
        setSlaCompliancePct(a.slaCompliancePct ?? 100);
      }
      setLastUpdated(new Date().toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, []);

  // Real-time SSE push stream (60s safety-net fallback only)
  useRealtimeChannel(['ambulance:cad', 'emergency:sla'], () => {
    void load();
  });

  useEffect(() => {
    void load();
    pollRef.current = setInterval(() => { void load(); }, 60_000);
    return () => {
      if (pollRef.current !== null) clearInterval(pollRef.current);
    };
  }, [load]);

  const activeCalls = stats.callReceived + stats.dispatched + stats.onScene + stats.transporting + stats.atHospital;
  const readyPct = capSummary.total > 0 ? Math.round((capSummary.ready / capSummary.total) * 100) : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Ambulance Management"
        subtitle="EMS auto-dispatch CAD, clinical call log, BLS/ALS/ICU readiness & response analytics"
        icon={Ambulance}
        accent="rose"
        actions={
          <>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-3 py-1.5 rounded-full">
              <Radio className="w-3.5 h-3.5 animate-pulse" />
              Live SSE{lastUpdated ? ` · ${lastUpdated}` : ''}
            </span>
            <Link href="/ambulance/dispatch"
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-rose-600 to-pink-600 px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition-all shadow-lg shadow-rose-500/30">
              <Siren className="w-4 h-4" /> Open CAD Board
            </Link>
            <Link href="/ambulance/calls"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-all">
              <Plus className="w-4 h-4" /> New Call
            </Link>
          </>
        }
      />

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {[...Array(6)].map((_, i) => <div key={i} className="h-28 bg-[var(--bg-surface)]/60 rounded-2xl animate-pulse" />)}
        </div>
      ) : (
        <>
          <StatGrid cols={3}>
            <KpiCard label="Active EMS Calls" value={activeCalls} sub={`${stats.callReceived} awaiting dispatch`} icon={Phone} accent={activeCalls > 0 ? 'rose' : 'slate'} />
            <KpiCard label="Certified Ready" value={capSummary.ready} sub={`of ${capSummary.total} ambulance units`} icon={ShieldCheck} accent="emerald" />
            <KpiCard label="ALS / ICU Units" value={capSummary.alsOrIcu} sub="Advanced clinical tiers" icon={Ambulance} accent="cyan" />
            <KpiCard label="Avg Response" value={`${stats.avgResponseMin}m`} sub="30-day rolling average" icon={Clock} accent={stats.avgResponseMin <= 8 ? 'emerald' : stats.avgResponseMin <= 15 ? 'amber' : 'rose'} />
            <KpiCard label="p90 Response" value={`${p90RespMin}m`} sub="90th percentile fractile" icon={Activity} accent={p90RespMin <= 12 ? 'emerald' : 'amber'} />
            <KpiCard label="SLA Compliance" value={`${slaCompliancePct}%`} sub="Within priority target" icon={CheckCircle2} accent={slaCompliancePct >= 90 ? 'emerald' : 'rose'} />
          </StatGrid>

          {capSummary.total > 0 && (
            <Panel
              title="Ambulance fleet readiness"
              icon={Activity}
              accent="rose"
              actions={
                <span className={`text-sm font-bold ${readyPct >= 60 ? 'text-emerald-300' : readyPct >= 30 ? 'text-amber-300' : 'text-rose-300'}`}>
                  {readyPct}% Certified Ready
                </span>
              }
            >
              <div className="h-2.5 bg-[var(--bg-surface)] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    readyPct >= 60 ? 'bg-gradient-to-r from-emerald-500 to-teal-500'
                    : readyPct >= 30 ? 'bg-gradient-to-r from-amber-500 to-orange-500'
                    : 'bg-gradient-to-r from-rose-600 to-pink-500'
                  }`}
                  style={{ width: `${readyPct}%` }}
                />
              </div>
              <p className="text-xs text-[var(--text-faint)] mt-2">
                {capSummary.ready} of {capSummary.total} units configured with active paramedic certification &amp; READY status ({capSummary.alsOrIcu} ALS/ICU)
              </p>
            </Panel>
          )}

          <Panel
            title="Recent ambulance calls"
            icon={Phone}
            accent="rose"
            actions={<Link href="/ambulance/calls" className="text-sm text-rose-300 hover:text-rose-200">Open Clinical Log →</Link>}
          >
            {calls.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-faint)] text-[11px] uppercase tracking-wider">
                      <th className="text-left py-2 font-medium">Call No</th>
                      <th className="text-left py-2 font-medium">Priority / Tier</th>
                      <th className="text-left py-2 font-medium">Status</th>
                      <th className="text-left py-2 font-medium">Pickup</th>
                      <th className="text-left py-2 font-medium">Unit</th>
                      <th className="text-left py-2 font-medium">Road ETA</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {calls.map((c) => (
                      <tr key={c.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors">
                        <td className="py-3 font-mono text-xs text-[var(--text-main)]">{c.callNo}</td>
                        <td className="py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${PRIORITY_BADGE[c.priority] ?? PRIORITY_BADGE.LOW}`}>
                            {c.priority}
                          </span>
                          {c.requiredLevel && (
                            <span className="ml-1.5 text-[10px] font-mono text-[var(--text-faint)]">{c.requiredLevel}</span>
                          )}
                        </td>
                        <td className="py-3 text-xs text-[var(--text-muted)]">
                          {c.status.replace(/_/g, ' ')}
                          {c.disposition ? ` · ${c.disposition.replace(/_/g, ' ')}` : ''}
                        </td>
                        <td className="py-3 text-xs text-[var(--text-muted)] max-w-xs truncate">{c.pickupLocation}</td>
                        <td className="py-3 text-xs text-amber-300">{c.vehiclePlate ?? 'Unassigned'}</td>
                        <td className="py-3 text-xs font-mono text-emerald-300">
                          {c.etaMinutes != null ? `~${c.etaMinutes}m` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-center py-8">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-2" />
                <p className="text-[var(--text-muted)] text-sm">No ambulance calls logged yet</p>
                <p className="text-[var(--text-faint)] text-xs mt-1">New calls from the CAD Board, Clinical Log, or Driver SOS appear live here</p>
              </div>
            )}
          </Panel>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { href: '/ambulance/dispatch',     icon: Siren,       label: 'Auto-dispatch CAD',        desc: 'Live SSE map, P1 alarm, traffic ETA & SLA ladder' },
              { href: '/ambulance/calls',        icon: Phone,       label: 'Clinical call log',        desc: 'Multi-unit dispatch, GOA/AMA dispositions & swap' },
              { href: '/ambulance/capabilities', icon: ShieldCheck, label: 'Capabilities & readiness', desc: 'BLS/ALS/ICU tiers, equipment & paramedic certs' },
              { href: '/ambulance/reports',      icon: BarChart3,   label: 'EMS reports & analytics',  desc: 'p90 response fractiles, SLA compliance & CSV/PDF' },
            ].map((link) => {
              const Icon = link.icon;
              return (
                <Link key={link.href} href={link.href}
                  className="rounded-2xl bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] hover:border-rose-500/30 hover:bg-rose-500/5 transition-all p-5 group block">
                  <div className="w-10 h-10 rounded-xl bg-rose-500/10 flex items-center justify-center mb-3">
                    <Icon className="w-5 h-5 text-rose-300" />
                  </div>
                  <h3 className="text-sm font-semibold text-[var(--text-main)] group-hover:text-rose-300 transition-colors">{link.label}</h3>
                  <p className="text-xs text-[var(--text-faint)] mt-1">{link.desc}</p>
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
