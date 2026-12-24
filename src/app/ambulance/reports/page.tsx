'use client';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity, CheckCircle2, Clock, Phone, Printer, Download, AlertTriangle, Siren,
} from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';

interface EmsAnalytics {
  generatedAt: string;
  totalCalls: number;
  activeCalls: number;
  clearedCalls: number;
  cancelledCalls: number;
  avgResponseMin: number;
  p90ResponseMin: number;
  avgSceneMin: number;
  avgTransportMin: number;
  slaCompliancePct: number;
  slaMeasuredCalls: number;
  slaBreachedCalls: number;
  byDisposition: Array<{ key: string; count: number }>;
  byPriority: Array<{ key: string; count: number }>;
  byLevel: Array<{ key: string; count: number }>;
  monthlyTrend: Array<{ month: string; total: number; p1Emergency: number }>;
  topUnits: Array<{ vehicleId: string; plate: string; calls: number; avgResponseMin: number }>;
}

function HorizontalBars({ items, colorClass }: { items: Array<{ key: string; count: number }>; colorClass: string }) {
  const maxVal = Math.max(1, ...items.map((i) => i.count));
  if (items.length === 0) return <p className="text-xs text-[var(--text-faint)] py-4 text-center">No data in range</p>;
  return (
    <div className="space-y-2.5">
      {items.map((item) => (
        <div key={item.key} className="space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-[var(--text-muted)]">{item.key.replace(/_/g, ' ')}</span>
            <span className="font-mono font-bold text-[var(--text-main)]">{item.count}</span>
          </div>
          <div className="h-2 rounded-full bg-white/5 overflow-hidden">
            <div className={`h-2 rounded-full ${colorClass}`} style={{ width: `${Math.max(4, Math.round((item.count / maxVal) * 100))}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function AmbulanceReportsPage() {
  const [data, setData] = useState<EmsAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      const res = await fetch(`/api/ambulance/analytics?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) setData(await res.json());
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => { void load(); }, [load]);

  function exportCsv() {
    if (!data) return;
    const rows = [
      ['Metric', 'Value'],
      ['Total Calls', data.totalCalls],
      ['Active Calls', data.activeCalls],
      ['Cleared Calls', data.clearedCalls],
      ['Cancelled Calls', data.cancelledCalls],
      ['Avg Response (min)', data.avgResponseMin],
      ['p90 Response (min)', data.p90ResponseMin],
      ['Avg Scene (min)', data.avgSceneMin],
      ['Avg Transport (min)', data.avgTransportMin],
      ['SLA Compliance (%)', data.slaCompliancePct],
      ['SLA Breached Calls', data.slaBreachedCalls],
      ...data.byDisposition.map((d) => [`Disposition: ${d.key}`, d.count]),
      ...data.byPriority.map((p) => [`Priority: ${p.key}`, p.count]),
      ...data.byLevel.map((l) => [`Clinical Tier: ${l.key}`, l.count]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fleet360-ems-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">EMS &amp; Ambulance Analytics</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            Response time fractiles (p90), SLA compliance, clinical dispositions &amp; unit utilization
          </p>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="Date from"
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-main)]" />
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="Date to"
            className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-main)]" />
          <button onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)] px-3.5 py-2 rounded-lg">
            <Printer className="w-3.5 h-3.5" /> Export PDF
          </button>
          <button onClick={exportCsv} disabled={!data}
            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white px-3.5 py-2 rounded-lg">
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
        </div>
      </div>

      {loading || !data ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[...Array(4)].map((_, i) => <div key={i} className="h-24 rounded-2xl bg-[var(--bg-surface)]/60 animate-pulse" />)}
        </div>
      ) : (
        <>
          <StatGrid cols={4}>
            <KpiCard label="Total EMS Calls" value={data.totalCalls} sub={`${data.activeCalls} active`} icon={Phone} accent="blue" />
            <KpiCard label="p90 Response" value={`${data.p90ResponseMin}m`} sub={`Avg ${data.avgResponseMin}m`} icon={Activity} accent={data.p90ResponseMin <= 12 ? 'emerald' : 'amber'} />
            <KpiCard label="SLA Compliance" value={`${data.slaCompliancePct}%`} sub={`${data.slaMeasuredCalls} measured`} icon={CheckCircle2} accent={data.slaCompliancePct >= 90 ? 'emerald' : 'rose'} />
            <KpiCard label="SLA Breaches" value={data.slaBreachedCalls} icon={AlertTriangle} accent={data.slaBreachedCalls > 0 ? 'rose' : 'emerald'} />
          </StatGrid>

          <StatGrid cols={4}>
            <KpiCard label="Avg Scene Time" value={`${data.avgSceneMin}m`} icon={Clock} accent="cyan" />
            <KpiCard label="Avg Transport Time" value={`${data.avgTransportMin}m`} icon={Siren} accent="violet" />
            <KpiCard label="Cleared Calls" value={data.clearedCalls} icon={CheckCircle2} accent="emerald" />
            <KpiCard label="Cancelled / Stood Down" value={data.cancelledCalls} icon={AlertTriangle} accent="slate" />
          </StatGrid>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">Dispositions</h2>
              <HorizontalBars items={data.byDisposition} colorClass="bg-emerald-500" />
            </div>
            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">Calls by Priority</h2>
              <HorizontalBars items={data.byPriority} colorClass="bg-rose-500" />
            </div>
            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">Clinical Tier Demand</h2>
              <HorizontalBars items={data.byLevel} colorClass="bg-cyan-500" />
            </div>
          </div>

          {data.topUnits.length > 0 && (
            <div className="rounded-2xl bg-[var(--bg-surface)]/70 border border-[var(--border-subtle)] p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] mb-3">Unit Utilization &amp; Response Time</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {data.topUnits.map((u) => (
                  <div key={u.vehicleId} className="rounded-xl bg-white/5 border border-white/10 px-4 py-3 flex items-center justify-between text-xs">
                    <span className="font-mono font-bold text-[var(--text-main)]">{u.plate}</span>
                    <span className="text-[var(--text-muted)]">{u.calls} calls · Avg <strong className="text-emerald-300">{u.avgResponseMin}m</strong></span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
