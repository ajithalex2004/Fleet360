'use client';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Siren, AlertTriangle, ClipboardList, CheckCircle2, Ambulance,
  Activity, Plus, FileText, Radio, ShieldAlert,
} from 'lucide-react';
import { PageHeader, Panel, StatusPill, KpiCard, StatGrid } from '@/components/ui/page-theme';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';
import { usePermissions } from '@/contexts/PermissionContext';
import { canOpenModule } from '@/lib/nav/module-visibility';

interface IncidentStats {
  totalIncidents: number;
  openIncidents: number;
  resolvedToday: number;
  ambulanceVehicles: number;
  ambulanceAvailable: number;
  criticalAlerts: number;
  incidents: Array<{
    id: string;
    incident_no: string | null;
    incident_type: string;
    severity: string | null;
    status: string | null;
    description: string | null;
    incident_date: string | null;
    location: string | null;
  }>;
}

const SEVERITY_BADGE: Record<string, string> = {
  CRITICAL: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  HIGH:     'bg-orange-500/20 text-orange-300 border-orange-500/30',
  MEDIUM:   'bg-amber-500/20 text-amber-300 border-amber-500/30',
  LOW:      'bg-slate-500/20 text-[var(--text-muted)] border-slate-500/30',
};

export default function IncidentsDashboard() {
  const { user, tenant, permissions } = usePermissions();
  const hasAmbulance = canOpenModule('ambulance', {
    roleCode: user?.roleCode,
    enabledModules: tenant?.enabledModules,
    permissions,
  });

  const [data, setData] = useState<IncidentStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [slaOpenCount, setSlaOpenCount] = useState<number>(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const [incRes, slaRes] = await Promise.all([
        fetch('/api/incidents', { cache: 'no-store' }),
        fetch('/api/incidents/sla-sweep', { cache: 'no-store' }),
      ]);
      if (incRes.ok) {
        setData(await incRes.json());
      }
      if (slaRes.ok) {
        const s = await slaRes.json();
        setSlaOpenCount(s.summary?.openCount ?? 0);
      }
      setLastUpdated(new Date().toLocaleTimeString('en-AE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, []);

  // Live SSE push stream (replaces 20s polling; 60s safety net fallback)
  useRealtimeChannel(['incidents:live', 'emergency:sla'], () => {
    void load();
  });

  useEffect(() => {
    void load();
    pollRef.current = setInterval(() => { void load(); }, 60_000);
    return () => {
      if (pollRef.current !== null) clearInterval(pollRef.current);
    };
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Incident & Emergency Response"
        subtitle="Real-time incident intake, Driver SOS escalation, Evidence Vault, 5-Whys RCA & SLA ladder"
        icon={Siren}
        accent="rose"
        actions={
          <>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-3 py-1.5 rounded-full">
              <Radio className="w-3.5 h-3.5 animate-pulse" />
              Live SSE{lastUpdated ? ` · ${lastUpdated}` : ''}
            </span>
            <Link href="/incidents/active"
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-rose-600 to-pink-600 px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition-all shadow-lg shadow-rose-500/30">
              <Plus className="w-4 h-4" /> Report incident
            </Link>
          </>
        }
      />

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {[...Array(5)].map((_, i) => <div key={i} className="h-28 bg-[var(--bg-surface)]/60 rounded-2xl animate-pulse" />)}
        </div>
      ) : (
        <>
          <StatGrid cols={5}>
            <KpiCard
              label="Open incidents"
              value={data?.openIncidents ?? 0}
              sub="Requires attention"
              icon={AlertTriangle}
              accent={data && data.openIncidents > 0 ? 'rose' : 'slate'}
            />
            <KpiCard
              label="Total incidents"
              value={data?.totalIncidents ?? 0}
              sub="All time"
              icon={ClipboardList}
              accent="blue"
            />
            <KpiCard
              label="Resolved today"
              value={data?.resolvedToday ?? 0}
              sub="Closed today"
              icon={CheckCircle2}
              accent="emerald"
            />
            <KpiCard
              label="Open SLA escalations"
              value={slaOpenCount}
              sub="Active ladder alerts"
              icon={ShieldAlert}
              accent={slaOpenCount > 0 ? 'amber' : 'emerald'}
            />
            <KpiCard
              label="Critical alerts"
              value={data?.criticalAlerts ?? 0}
              sub="Unresolved critical"
              icon={Siren}
              accent={data && data.criticalAlerts > 0 ? 'rose' : 'slate'}
            />
          </StatGrid>

          <Panel title="Recent incidents" icon={ClipboardList} accent="rose"
            actions={<Link href="/incidents/active" className="text-sm text-rose-300 hover:text-rose-200">View all →</Link>}>
            {data?.incidents && data.incidents.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-faint)] text-[11px] uppercase tracking-wider">
                      <th className="text-left py-2 font-medium">Incident</th>
                      <th className="text-left py-2 font-medium">Type</th>
                      <th className="text-left py-2 font-medium">Severity</th>
                      <th className="text-left py-2 font-medium">Status</th>
                      <th className="text-left py-2 font-medium">Location</th>
                      <th className="text-left py-2 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {data.incidents.map(inc => (
                      <tr key={inc.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors">
                        <td className="py-3 font-mono text-xs text-[var(--text-main)]">{inc.incident_no ?? inc.id.slice(0, 8)}</td>
                        <td className="py-3 text-[var(--text-muted)] text-xs">{inc.incident_type.replace(/_/g, ' ')}</td>
                        <td className="py-3">
                          {inc.severity && (
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${SEVERITY_BADGE[inc.severity] ?? SEVERITY_BADGE.LOW}`}>
                              {inc.severity}
                            </span>
                          )}
                        </td>
                        <td className="py-3">{inc.status && <StatusPill status={inc.status} />}</td>
                        <td className="py-3 text-[var(--text-muted)] text-xs max-w-xs truncate">{inc.location ?? '—'}</td>
                        <td className="py-3 text-[var(--text-muted)] text-xs">
                          {inc.incident_date ? new Date(inc.incident_date).toLocaleDateString('en-AE') : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-center py-8">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-2" />
                <p className="text-[var(--text-muted)] text-sm">No incidents recorded</p>
                <p className="text-[var(--text-faint)] text-xs mt-1">Reported fleet, bus-ops, and Driver SOS incidents appear live here</p>
              </div>
            )}
          </Panel>

          {/* Optional cross-module bridge to standalone Ambulance Management (only when enabled) */}
          {hasAmbulance && (
            <div className="rounded-2xl bg-rose-500/5 border border-rose-500/20 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-rose-500/15 flex items-center justify-center">
                  <Ambulance className="w-5 h-5 text-rose-300" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--text-main)]">Ambulance Management (Connected Module)</p>
                  <p className="text-xs text-[var(--text-faint)] mt-0.5">
                    {data?.ambulanceAvailable ?? 0} of {data?.ambulanceVehicles ?? 0} ambulance units ready · injury incidents &amp; Driver SOS auto-bridge to CAD dispatch
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Link href="/ambulance/dispatch"
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors">
                  Open CAD Board
                </Link>
                <Link href="/ambulance"
                  className="px-4 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] text-xs font-semibold hover:bg-[var(--bg-surface-hover)] transition-colors">
                  Ambulance Hub →
                </Link>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { href: '/incidents/active',  icon: AlertTriangle, label: 'Active incidents',     desc: 'Evidence Vault, 5-Whys RCA, CAPA & auto-grounding' },
              { href: '/incidents/reports', icon: FileText,      label: 'Safety analytics',     desc: 'MTTR, preventable rate, CAPA closure & CSV/PDF export' },
              { href: '/maintenance',       icon: Activity,      label: 'Workshop maintenance', desc: 'Review auto-grounded assets & corrective FWO orders' },
            ].map(link => {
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
