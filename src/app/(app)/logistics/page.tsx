'use client';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { formatAbuDhabiDate, formatAbuDhabiTime } from '@/lib/time/abu-dhabi';
import {
  Truck, MapPin, Inbox, Package,
  Plus, Map, Gavel, Building2, WalletCards,
  CheckCircle2, Navigation, Clock, Wrench, Users, Gauge,
} from 'lucide-react';
import { KpiCard, PageHeader, Panel, StatGrid, StatusPill } from '@/components/ui/page-theme';
import ChauffeurDriverIcon from '@/components/icons/ChauffeurDriverIcon';
import { fetchCached } from '@/lib/fetch-cache';
import RateCoveragePanel from '@/components/logistics/RateCoveragePanel';
import LaneProfitabilityPanel from '@/components/logistics/LaneProfitabilityPanel';

interface LogisticsStats {
  totalVehicles: number;
  availableVehicles: number;
  inMaintenance: number;
  activeTrips: number;
  completedToday: number;
  pendingBookings: number;
  drivers: number;
  recentTrips: Array<{
    id: string;
    booking_ref: string;
    status: string;
    start_date: string | null;
    end_date: string | null;
    origin_location: string | null;
    destination: string | null;
    customer_name: string | null;
    created_at: string | null;
  }>;
}

export default function LogisticsDashboard() {
  const [stats, setStats] = useState<LogisticsStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());

  const load = useCallback(async () => {
    try {
      // fetchCached dedupes: panel remounts within the 30s TTL return the
      // cached payload instantly; concurrent mounts share one network call.
      // See src/lib/fetch-cache.ts for the deduplication strategy.
      const data = await fetchCached<LogisticsStats>('/api/logistics/stats');
      setStats(data);
      setLastUpdated(new Date());
    } catch { /* silent — page stays usable with stale data */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const utilPct = stats && stats.totalVehicles > 0
    ? Math.round(((stats.totalVehicles - stats.availableVehicles) / stats.totalVehicles) * 100)
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Logistics Management"
        subtitle="Real-time fleet dispatch & delivery tracking"
        icon={Truck}
        accent="amber"
        actions={
          <>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-full">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Live · {formatAbuDhabiTime(lastUpdated, { includeSeconds: true })}
            </span>
            <Link href="/logistics/trips"
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition-all shadow-lg shadow-amber-500/30">
              <Plus className="w-4 h-4" /> New shipment
            </Link>
          </>
        }
      />

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[...Array(8)].map((_, i) => <div key={i} className="h-28 bg-[var(--bg-surface)]/60 rounded-2xl animate-pulse" />)}
        </div>
      ) : (
        <>
          <StatGrid cols={4}>
            <KpiCard label="Fleet vehicles"   value={stats?.totalVehicles ?? 0}     sub="Logistics fleet"    icon={Truck}        accent="amber" />
            <KpiCard label="Available now"    value={stats?.availableVehicles ?? 0} sub="Ready to dispatch"  icon={CheckCircle2} accent="emerald" />
            <KpiCard label="Active shipments" value={stats?.activeTrips ?? 0}       sub="In transit"         icon={Navigation}   accent="cyan" />
            <KpiCard label="Pending"          value={stats?.pendingBookings ?? 0}   sub="Awaiting dispatch"  icon={Clock}        accent="amber" />
            <KpiCard label="Completed today"  value={stats?.completedToday ?? 0}    sub="Shipments finished" icon={CheckCircle2} accent="emerald" />
            <KpiCard label="In maintenance"   value={stats?.inMaintenance ?? 0}     sub="Out of service"     icon={Wrench}       accent="rose" />
            <KpiCard label="Drivers"          value={stats?.drivers ?? 0}           sub="Logistics-assigned" icon={Users}        accent="violet" />
            <KpiCard
              label="Utilisation"
              value={`${utilPct}%`}
              sub="Active vs available"
              icon={Gauge}
              accent={utilPct >= 70 ? 'emerald' : utilPct >= 40 ? 'amber' : 'rose'}
            />
          </StatGrid>

          <RateCoveragePanel />

          <LaneProfitabilityPanel />

          <Panel title="Recent shipments" icon={MapPin} accent="amber"
            actions={<Link href="/logistics/trips" className="text-sm text-amber-300 hover:text-amber-200">View all →</Link>}>
            {stats?.recentTrips && stats.recentTrips.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-faint)] text-[11px] uppercase tracking-wider">
                      <th className="text-left py-2 font-medium">Booking</th>
                      <th className="text-left py-2 font-medium">Status</th>
                      <th className="text-left py-2 font-medium">Route</th>
                      <th className="text-left py-2 font-medium">Customer</th>
                      <th className="text-left py-2 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {stats.recentTrips.map(trip => (
                      <tr key={trip.id} className="hover:bg-[var(--bg-surface-hover)] transition-colors">
                        <td className="py-3 font-mono text-xs text-[var(--text-main)]">{trip.booking_ref}</td>
                        <td className="py-3"><StatusPill status={trip.status} /></td>
                        <td className="py-3 text-[var(--text-muted)]">
                          {trip.origin_location && trip.destination
                            ? `${trip.origin_location} → ${trip.destination}`
                            : trip.origin_location ?? trip.destination ?? '—'}
                        </td>
                        <td className="py-3 text-[var(--text-muted)]">{trip.customer_name ?? '—'}</td>
                        <td className="py-3 text-[var(--text-muted)] text-xs">
                          {trip.start_date ? formatAbuDhabiDate(trip.start_date) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-center py-8">
                <Truck className="w-10 h-10 text-[var(--text-faint)] mx-auto mb-2" />
                <p className="text-[var(--text-muted)] text-sm">No logistics shipments found</p>
                <p className="text-[var(--text-faint)] text-xs mt-1">Shipment orders will appear here</p>
              </div>
            )}
          </Panel>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { href: '/logistics/drayage',  icon: Package, label: 'Port & container drayage', desc: 'L1/L2 container haulage, port gate tokens, trailer detach & demurrage clock', accent: 'cyan' as const },
              { href: '/logistics/trips',    icon: Map,   label: 'Shipment orders', desc: 'Manage active and pending shipments',        accent: 'amber'   as const },
              { href: '/logistics/marketplace', icon: Gavel, label: 'Freight marketplace', desc: 'Open RFQs, compare carrier bids, and award loads', accent: 'emerald' as const },
              { href: '/logistics/carriers', icon: Truck, label: 'Carrier network', desc: 'Onboard carriers, compliance, scorecards, and app tokens', accent: 'emerald' as const },
              { href: '/logistics/shippers', icon: Building2, label: 'Shippers', desc: 'Onboard cargo owners and grant tracking-portal access', accent: 'emerald' as const },
              { href: '/logistics/shipping-requests', icon: Inbox, label: 'Shipping requests', desc: 'Review shipper demand and convert it into job orders', accent: 'emerald' as const },
              { href: '/logistics/settlements', icon: WalletCards, label: 'Settlements', desc: 'Post customer invoices, carrier payables, and payout entries', accent: 'amber' as const },
              { href: '/logistics/vehicles', icon: Truck, label: 'Fleet vehicles',   desc: 'Logistics-assigned vehicle inventory',     accent: 'amber'   as const },
              { href: '/logistics/drivers',  icon: ChauffeurDriverIcon, label: 'Driver assignment',desc: 'Assign and track logistics drivers',       accent: 'cyan'    as const },
            ].map(link => {
              const Icon = link.icon;
              return (
                <Link key={link.href} href={link.href}
                  className="rounded-2xl bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] hover:border-amber-500/30 hover:bg-amber-500/5 transition-all p-5 group block">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center mb-3">
                    <Icon className="w-5 h-5 text-amber-300" />
                  </div>
                  <h3 className="text-sm font-semibold text-[var(--text-main)] group-hover:text-amber-300 transition-colors">{link.label}</h3>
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
