'use client';
/**
 * Incidents › Map (IMS guide: Free Vehicles map and live / history tracking).
 * Open incidents and response vehicles on one map, refreshed every 30 s,
 * with the tenant's Operational Zones and geofences. The side list has the
 * guide's Free Vehicle(s) / All Vehicles tabs plus the open incidents;
 * any vehicle's GPS track can be replayed from here.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import type { MapIncident, MapPlace, MapVehicle } from '@/lib/incidents/map';
import { StatusBadge } from '../dispatch-ui';
import { useIncidentPrefs } from '../prefs';
import { SEVERITY_COLOR, vehicleColor, type MapLayers } from './map-style';

const IncidentsMap = dynamic(() => import('./incidents-map'), {
  ssr: false,
  loading: () => <div className="w-full h-full min-h-[420px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />,
});
const VehicleTrackingHistoryModal = dynamic(() => import('@/components/telematics/VehicleTrackingHistoryModal'), { ssr: false });

const REFRESH_MS = 30_000;
type Tab = 'free' | 'all' | 'incidents';
type Selection = { kind: 'incident' | 'vehicle'; id: string } | null;

function ago(iso: string | null): string {
  if (!iso) return 'no position yet';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function vehicleStateLabel(v: MapVehicle): string {
  if (v.state === 'BUSY') return `On ${v.busyIncidentNo ?? 'an incident'}`;
  if (v.state === 'UNAVAILABLE') return v.status ? v.status.replace(/_/g, ' ').toLowerCase() : 'Unavailable';
  return 'Free';
}

export default function IncidentsMapPage() {
  const { fmt } = useIncidentPrefs();
  const [incidents, setIncidents] = useState<MapIncident[]>([]);
  const [vehicles, setVehicles] = useState<MapVehicle[]>([]);
  const [places, setPlaces] = useState<MapPlace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('free');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Selection>(null);
  const [tracking, setTracking] = useState<MapVehicle | null>(null);
  const [layers, setLayers] = useState<MapLayers>({ incidents: true, freeVehicles: true, busyVehicles: true, zones: true, geofences: false });

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/incidents/map', { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error ?? `Could not load the map (HTTP ${res.status})`); return; }
      setIncidents(d.incidents ?? []);
      setVehicles(d.vehicles ?? []);
      setPlaces(d.places ?? []);
      setUpdatedAt(d.generatedAt ?? new Date().toISOString());
      setError('');
    } catch {
      setError('Could not reach the server');
    } finally {
      setLoading(false);
    }
  }, []);

  // ?vehicle=<id> (Plot in map from the Vehicle Monitor) selects that vehicle.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('vehicle');
    if (id) { setSelected({ kind: 'vehicle', id }); setTab('all'); }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const onSelect = useCallback((s: Selection) => setSelected(s), []);
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  const onTrack = useCallback((vehicleId: string) => {
    const v = vehiclesRef.current.find((x) => x.id === vehicleId);
    if (v) setTracking(v);
  }, []);

  const q = search.trim().toLowerCase();
  const matches = (...vals: Array<string | null | undefined>) => !q || vals.some((v) => v?.toLowerCase().includes(q));
  const free = vehicles.filter((v) => v.state === 'FREE');
  const listVehicles = (tab === 'free' ? free : vehicles).filter((v) => matches(v.code, v.plate, v.driverName, v.vehicleType));
  const listIncidents = incidents.filter((i) => matches(i.incidentNo, i.type, i.location));
  const counts = useMemo(() => ({
    free: free.length,
    freeOnline: free.filter((v) => v.online).length,
    busy: vehicles.filter((v) => v.state === 'BUSY').length,
    noPosition: vehicles.filter((v) => !v.position).length,
  }), [free, vehicles]);

  const toggle = (k: keyof MapLayers) => setLayers((l) => ({ ...l, [k]: !l[k] }));
  const chip = (on: boolean) => `text-xs px-2.5 py-1 rounded-full border transition-colors ${on
    ? 'border-red-500/40 bg-red-500/10 text-[var(--text-main)]'
    : 'border-[var(--border-subtle)] text-[var(--text-faint)] hover:text-[var(--text-muted)]'}`;
  const tabBtn = (t: Tab) => `flex-1 text-xs py-2 border-b-2 ${tab === t ? 'border-red-500 text-[var(--text-main)]' : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-main)]'}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)]">Incident Map</h1>
          <p className="text-[var(--text-muted)] text-xs mt-0.5">
            {incidents.length} open incident{incidents.length === 1 ? '' : 's'} on the map · {counts.free} free vehicle{counts.free === 1 ? '' : 's'}
            {' '}({counts.freeOnline} reporting) · {counts.busy} on incidents
            {updatedAt && <> · updated {fmt(updatedAt, { timeStyle: 'medium' })}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={chip(layers.incidents)} onClick={() => toggle('incidents')}>⚠️ Incidents</button>
          <button className={chip(layers.freeVehicles)} onClick={() => toggle('freeVehicles')}>🟢 Free vehicles</button>
          <button className={chip(layers.busyVehicles)} onClick={() => toggle('busyVehicles')}>🟠 Busy vehicles</button>
          <button className={chip(layers.zones)} onClick={() => toggle('zones')}>🟪 Zones</button>
          <button className={chip(layers.geofences)} onClick={() => toggle('geofences')}>🔷 Geofences</button>
          <button onClick={() => void load()} className="text-xs px-3 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]">↻ Refresh</button>
        </div>
      </div>

      {error && <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">{error}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4 h-[calc(100vh-220px)] min-h-[520px]">
        <IncidentsMap
          incidents={incidents} vehicles={vehicles} places={places} layers={layers}
          selected={selected} onSelect={onSelect} onTrack={onTrack} fmt={fmt}
        />

        <aside className="flex flex-col min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="flex">
            <button className={tabBtn('free')} onClick={() => setTab('free')}>Free vehicles ({counts.free})</button>
            <button className={tabBtn('all')} onClick={() => setTab('all')}>All vehicles ({vehicles.length})</button>
            <button className={tabBtn('incidents')} onClick={() => setTab('incidents')}>Incidents ({incidents.length})</button>
          </div>
          <div className="p-3 border-b border-[var(--border-subtle)]">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…"
              className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-main)] focus:outline-none focus:border-red-500/40" />
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {loading && <p className="p-4 text-xs text-[var(--text-muted)]">Loading…</p>}

            {!loading && tab !== 'incidents' && listVehicles.length === 0 && (
              <p className="p-4 text-xs text-[var(--text-muted)]">
                {vehicles.length === 0
                  ? 'No response vehicles yet. Set a vehicle’s usage to Response in Fleet › Vehicles to dispatch it to incidents.'
                  : 'No vehicles match.'}
              </p>
            )}
            {!loading && tab !== 'incidents' && listVehicles.map((v) => {
              const isSel = selected?.kind === 'vehicle' && selected.id === v.id;
              return (
                <div key={v.id} onClick={() => v.position && setSelected({ kind: 'vehicle', id: v.id })}
                  className={`px-3 py-2.5 text-xs ${v.position ? 'cursor-pointer hover:bg-[var(--bg-canvas)]' : 'opacity-70'} ${isSel ? 'bg-red-500/5' : ''}`}>
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: vehicleColor(v) }} />
                    <span className="font-semibold text-[var(--text-main)]">{v.code || v.plate || 'Vehicle'}</span>
                    {v.code && v.plate && <span className="text-[var(--text-faint)]">{v.plate}</span>}
                    <button onClick={(e) => { e.stopPropagation(); setTracking(v); }}
                      className="ml-auto text-[11px] text-sky-300 hover:text-sky-200">Track ›</button>
                  </div>
                  <div className="mt-1 pl-[18px] text-[var(--text-muted)] flex flex-wrap gap-x-2">
                    <span>{vehicleStateLabel(v)}</span>
                    {v.vehicleType && <span>· {v.vehicleType}</span>}
                    {v.driverName && <span>· {v.driverName}</span>}
                  </div>
                  <div className="mt-0.5 pl-[18px] text-[var(--text-faint)]">
                    {!v.position ? 'No position yet'
                      : `${v.online ? 'Reporting' : 'Not communicating'} · ${ago(v.lastSeenAt)}${v.speedKmh != null ? ` · ${Math.round(v.speedKmh)} km/h` : ''}`}
                  </div>
                </div>
              );
            })}

            {!loading && tab === 'incidents' && listIncidents.length === 0 && (
              <p className="p-4 text-xs text-[var(--text-muted)]">
                {incidents.length === 0 ? 'No open incidents have a map point. Incidents reported with GPS, a map pin or a geofence show here.' : 'No incidents match.'}
              </p>
            )}
            {!loading && tab === 'incidents' && listIncidents.map((i) => {
              const isSel = selected?.kind === 'incident' && selected.id === i.id;
              return (
                <div key={i.id} onClick={() => setSelected({ kind: 'incident', id: i.id })}
                  className={`px-3 py-2.5 text-xs cursor-pointer hover:bg-[var(--bg-canvas)] ${isSel ? 'bg-red-500/5' : ''}`}>
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rotate-45 shrink-0" style={{ background: SEVERITY_COLOR[(i.severity ?? '').toUpperCase()] ?? '#D97706' }} />
                    <span className="font-semibold text-[var(--text-main)]">{i.incidentNo ?? 'Incident'}</span>
                    <StatusBadge status={i.status} />
                    <Link href={`/incidents/active?incident=${encodeURIComponent(i.id)}`} onClick={(e) => e.stopPropagation()}
                      className="ml-auto text-[11px] text-sky-300 hover:text-sky-200">Open ›</Link>
                  </div>
                  <div className="mt-1 pl-[18px] text-[var(--text-muted)]">{i.type}{i.severity ? ` · ${i.severity}` : ''}</div>
                  {i.location && <div className="mt-0.5 pl-[18px] text-[var(--text-faint)] truncate">{i.location}</div>}
                </div>
              );
            })}
          </div>

          {counts.noPosition > 0 && tab !== 'incidents' && (
            <p className="px-3 py-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-faint)]">
              {counts.noPosition} vehicle{counts.noPosition === 1 ? ' has' : 's have'} not reported a position and {counts.noPosition === 1 ? 'is' : 'are'} not on the map.
            </p>
          )}
        </aside>
      </div>

      {tracking && (
        <VehicleTrackingHistoryModal
          vehicleId={tracking.id}
          vehicleCodeOrPlate={tracking.code || tracking.plate || undefined}
          historyUrl="/api/incidents/map/track"
          allLabel="Last 24 Hours"
          onClose={() => setTracking(null)}
        />
      )}
    </div>
  );
}
