'use client';

/**
 * Live Geospatial CAD Map (P1 Parity)
 * -----------------------------------
 * Renders live ambulances, active emergency calls, open fleet incidents,
 * `spatial.places` Hospitals & Ambulance Stations, and traffic-aware road ETA routes.
 *
 * Uses Fleet360's canonical `loadGoogleMaps()` SDK when configured, with an
 * automatic high-contrast Tactical Coordinate Radar SVG fallback when no browser
 * Maps API key is present so dispatchers never see a blank map panel.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  loadGoogleMaps,
  type GMapsMap,
  type GMapsMarker,
  type GMapsPolyline,
  type GMapsInfoWindow,
} from '@/lib/google-maps-loader';

export interface CadMapUnit {
  vehicleId: string;
  plateNumber: string;
  makeModel: string;
  status: string;
  level: string;
  operationalStatus: string;
  paramedicCertified: boolean;
  driverName: string | null;
  zoneId: string | null;
  lat: number | null;
  lng: number | null;
  speedKmh: number;
}

export interface CadMapCall {
  id: string;
  callNo: string;
  status: string;
  priority: string;
  pickupLocation: string;
  destination: string | null;
  lat: number | null;
  lng: number | null;
  requiredLevel: string;
  chiefComplaint: string | null;
  vehiclePlate: string | null;
  etaMinutes: number | null;
  etaProvider: string | null;
  assignedUnitsCount: number;
}

export interface CadMapIncident {
  id: string;
  incidentNo: string;
  incidentType: string;
  severity: string;
  status: string;
  location: string | null;
  lat: number | null;
  lng: number | null;
  injuriesReported: boolean;
}

export interface CadMapPlace {
  id: string;
  name: string;
  code: string | null;
  type: string;
  lat: number | null;
  lng: number | null;
  address: string | null;
}

export interface CadRoutePreview {
  distanceKm: number;
  etaMinutes: number;
  provider: string;
  polyline: Array<{ lat: number; lng: number }>;
}

interface Props {
  units: CadMapUnit[];
  calls: CadMapCall[];
  incidents: CadMapIncident[];
  places: CadMapPlace[];
  routePreview?: CadRoutePreview | null;
  onRequestRoute?: (from: { lat: number; lng: number; label: string }, to: { lat: number; lng: number; label: string }) => void;
}

const UAE_DEFAULT = { lat: 25.2048, lng: 55.2708 };

function buildPinSvg(bg: string, label: string, emoji: string): string {
  const safe = label.replace(/[<>&'"]/g, '').slice(0, 12);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="58" viewBox="0 0 96 58">
    <circle cx="48" cy="20" r="16" fill="${bg}" stroke="#FFFFFF" stroke-width="2.5"/>
    <text x="48" y="25" font-size="14" text-anchor="middle">${emoji}</text>
    <rect x="6" y="38" width="84" height="17" rx="4" fill="#0F172A" stroke="${bg}" stroke-width="1.5"/>
    <text x="48" y="49.5" font-size="9" font-family="monospace" font-weight="700" fill="#F8FAFC" text-anchor="middle">${safe}</text>
  </svg>`;
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
}

export default function LiveCadMap({
  units,
  calls,
  incidents,
  places,
  routePreview,
  onRequestRoute,
}: Props) {
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapObjRef = useRef<GMapsMap | null>(null);
  const markersRef = useRef<GMapsMarker[]>([]);
  const polyRef = useRef<GMapsPolyline | null>(null);
  const infoRef = useRef<GMapsInfoWindow | null>(null);

  const [mapMode, setMapMode] = useState<'google' | 'radar'>('google');
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState<string>('');
  const [selectedCallId, setSelectedCallId] = useState<string>('');
  const [showHospitals, setShowHospitals] = useState(true);
  const [showIncidents, setShowIncidents] = useState(true);

  const geoUnits = useMemo(() => units.filter((u) => u.lat != null && u.lng != null), [units]);
  const geoCalls = useMemo(() => calls.filter((c) => c.lat != null && c.lng != null), [calls]);
  const geoIncidents = useMemo(
    () => (showIncidents ? incidents.filter((i) => i.lat != null && i.lng != null) : []),
    [incidents, showIncidents],
  );
  const geoPlaces = useMemo(
    () => (showHospitals ? places.filter((p) => p.lat != null && p.lng != null) : []),
    [places, showHospitals],
  );

  // Initialize Google Maps SDK; cleanly switch to Tactical Radar if key is unavailable
  useEffect(() => {
    let cancelled = false;
    if (mapMode !== 'google' || !mapElRef.current) return;

    loadGoogleMaps()
      .then((g) => {
        if (cancelled || !mapElRef.current) return;
        if (!mapObjRef.current) {
          mapObjRef.current = new g.Map(mapElRef.current, {
            center: UAE_DEFAULT,
            zoom: 11,
            mapTypeControl: false,
            streetViewControl: false,
            styles: [
              { elementType: 'geometry', stylers: [{ color: '#0f172a' }] },
              { elementType: 'labels.text.fill', stylers: [{ color: '#94a3b8' }] },
              { elementType: 'labels.text.stroke', stylers: [{ color: '#0f172a' }] },
              { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1e293b' }] },
              { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#082f49' }] },
            ],
          });
          infoRef.current = new g.InfoWindow();
        }
        const map = mapObjRef.current;

        // Clear previous markers & route polyline
        markersRef.current.forEach((m) => m.setMap(null));
        markersRef.current = [];
        if (polyRef.current) {
          polyRef.current.setMap(null);
          polyRef.current = null;
        }

        const bounds = new g.LatLngBounds();
        let hasPoints = false;

        const addPin = (pos: { lat: number; lng: number }, iconUrl: string, title: string, html: string) => {
          hasPoints = true;
          bounds.extend(pos);
          const m = new g.Marker({
            position: pos,
            map,
            title,
            icon: { url: iconUrl },
          });
          m.addListener('click', () => {
            setSelectedLabel(title);
            infoRef.current?.setContent(html);
            infoRef.current?.open({ map, anchor: m });
          });
          markersRef.current.push(m);
        };

        for (const u of geoUnits) {
          const color =
            u.status === 'AVAILABLE' ? '#10B981' :
            u.status === 'BUSY' || u.status === 'IN_USE' ? '#06B6D4' : '#F59E0B';
          addPin(
            { lat: u.lat!, lng: u.lng! },
            buildPinSvg(color, `${u.plateNumber}·${u.level}`, '🚑'),
            `${u.plateNumber} (${u.level})`,
            `<div style="color:#0f172a;font-size:12px"><strong>🚑 ${u.plateNumber} (${u.level})</strong><br/>Status: ${u.status}<br/>Crew: ${u.driverName ?? 'Unassigned'}<br/>Speed: ${Math.round(u.speedKmh)} km/h</div>`,
          );
        }

        for (const c of geoCalls) {
          addPin(
            { lat: c.lat!, lng: c.lng! },
            buildPinSvg('#DC2626', c.callNo, '🆘'),
            `${c.callNo} (${c.priority})`,
            `<div style="color:#0f172a;font-size:12px"><strong>🆘 ${c.callNo} · ${c.priority}</strong><br/>${c.pickupLocation}<br/>${c.chiefComplaint ?? ''}<br/>Units: ${c.assignedUnitsCount}${c.etaMinutes ? ` · ETA ${c.etaMinutes}m` : ''}</div>`,
          );
        }

        for (const i of geoIncidents) {
          addPin(
            { lat: i.lat!, lng: i.lng! },
            buildPinSvg('#EA580C', i.incidentNo, '⚠️'),
            `${i.incidentNo} (${i.severity})`,
            `<div style="color:#0f172a;font-size:12px"><strong>⚠️ ${i.incidentNo} · ${i.incidentType}</strong><br/>Severity: ${i.severity}<br/>${i.location ?? ''}</div>`,
          );
        }

        for (const p of geoPlaces) {
          const isHosp = p.type === 'HOSPITAL';
          addPin(
            { lat: p.lat!, lng: p.lng! },
            buildPinSvg(isHosp ? '#2563EB' : '#7C3AED', p.name, isHosp ? '🏥' : '🏛️'),
            `${p.name} (${p.type})`,
            `<div style="color:#0f172a;font-size:12px"><strong>${isHosp ? '🏥' : '🏛️'} ${p.name}</strong><br/>Type: ${p.type}<br/>${p.address ?? ''}</div>`,
          );
        }

        if (routePreview && routePreview.polyline.length >= 2 && g.Polyline) {
          polyRef.current = new g.Polyline({
            path: routePreview.polyline,
            geodesic: true,
            strokeColor: '#F43F5E',
            strokeOpacity: 0.9,
            strokeWeight: 4,
            map,
          });
          routePreview.polyline.forEach((pt) => {
            hasPoints = true;
            bounds.extend(pt);
          });
        }

        if (hasPoints && !bounds.isEmpty()) {
          map.fitBounds(bounds, 56);
        }
      })
      .catch(() => {
        if (!cancelled) setMapMode('radar');
      });

    return () => {
      cancelled = true;
    };
  }, [mapMode, geoUnits, geoCalls, geoIncidents, geoPlaces, routePreview]);

  // Compute projected SVG coordinates for Tactical Radar fallback mode
  const radarNodes = useMemo(() => {
    const all: Array<{
      id: string;
      kind: 'unit' | 'call' | 'incident' | 'place';
      lat: number;
      lng: number;
      label: string;
      sub: string;
      color: string;
      emoji: string;
    }> = [];

    geoUnits.forEach((u) =>
      all.push({
        id: `u-${u.vehicleId}`,
        kind: 'unit',
        lat: u.lat!,
        lng: u.lng!,
        label: `${u.plateNumber} (${u.level})`,
        sub: `${u.status} · ${u.driverName ?? 'No crew'}`,
        color: u.status === 'AVAILABLE' ? '#10B981' : '#06B6D4',
        emoji: '🚑',
      }),
    );
    geoCalls.forEach((c) =>
      all.push({
        id: `c-${c.id}`,
        kind: 'call',
        lat: c.lat!,
        lng: c.lng!,
        label: c.callNo,
        sub: `${c.priority} · ${c.pickupLocation}`,
        color: '#EF4444',
        emoji: '🆘',
      }),
    );
    geoIncidents.forEach((i) =>
      all.push({
        id: `i-${i.id}`,
        kind: 'incident',
        lat: i.lat!,
        lng: i.lng!,
        label: i.incidentNo,
        sub: `${i.severity} · ${i.incidentType}`,
        color: '#F97316',
        emoji: '⚠️',
      }),
    );
    geoPlaces.forEach((p) =>
      all.push({
        id: `p-${p.id}`,
        kind: 'place',
        lat: p.lat!,
        lng: p.lng!,
        label: p.name,
        sub: p.type,
        color: p.type === 'HOSPITAL' ? '#3B82F6' : '#8B5CF6',
        emoji: p.type === 'HOSPITAL' ? '🏥' : '🏛️',
      }),
    );

    if (all.length === 0) return { nodes: [], routePts: '' };

    const lats = all.map((n) => n.lat);
    const lngs = all.map((n) => n.lng);
    const minLat = Math.min(...lats) - 0.03;
    const maxLat = Math.max(...lats) + 0.03;
    const minLng = Math.min(...lngs) - 0.03;
    const maxLng = Math.max(...lngs) + 0.03;

    const project = (lat: number, lng: number) => ({
      x: 40 + ((lng - minLng) / Math.max(0.001, maxLng - minLng)) * 720,
      y: 340 - ((lat - minLat) / Math.max(0.001, maxLat - minLat)) * 300,
    });

    const nodes = all.map((n) => ({ ...n, ...project(n.lat, n.lng) }));
    const routePts = (routePreview?.polyline ?? [])
      .map((pt) => {
        const p = project(pt.lat, pt.lng);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');

    return { nodes, routePts };
  }, [geoUnits, geoCalls, geoIncidents, geoPlaces, routePreview]);

  function triggerRoute() {
    if (!onRequestRoute) return;
    const unit = geoUnits.find((u) => u.vehicleId === selectedUnitId);
    const call = geoCalls.find((c) => c.id === selectedCallId);
    if (!unit || !call) return;
    onRequestRoute(
      { lat: unit.lat!, lng: unit.lng!, label: unit.plateNumber },
      { lat: call.lat!, lng: call.lng!, label: call.callNo },
    );
  }

  return (
    <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
      {/* Control Bar */}
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap text-xs">
          <span className="font-bold text-[var(--text-main)]">🗺️ Live Geospatial CAD Radar</span>
          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">🚑 {geoUnits.length}/{units.length} GPS Units</span>
          <span className="px-2 py-0.5 rounded bg-red-500/15 text-red-300">🆘 {geoCalls.length} Active Calls</span>
          <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300">🏥 {places.filter((p) => p.type === 'HOSPITAL').length} Hospitals</span>
          <label className="flex items-center gap-1.5 text-[var(--text-muted)] cursor-pointer">
            <input type="checkbox" checked={showHospitals} onChange={(e) => setShowHospitals(e.target.checked)} />
            Facilities
          </label>
          <label className="flex items-center gap-1.5 text-[var(--text-muted)] cursor-pointer">
            <input type="checkbox" checked={showIncidents} onChange={(e) => setShowIncidents(e.target.checked)} />
            Incidents
          </label>
        </div>

        <div className="flex items-center gap-2">
          {onRequestRoute && geoUnits.length > 0 && geoCalls.length > 0 && (
            <>
              <select
                value={selectedUnitId}
                onChange={(e) => setSelectedUnitId(e.target.value)}
                className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs text-[var(--text-main)]"
              >
                <option value="">Ambulance…</option>
                {geoUnits.map((u) => <option key={u.vehicleId} value={u.vehicleId}>{u.plateNumber} ({u.level})</option>)}
              </select>
              <select
                value={selectedCallId}
                onChange={(e) => setSelectedCallId(e.target.value)}
                className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs text-[var(--text-main)]"
              >
                <option value="">Scene…</option>
                {geoCalls.map((c) => <option key={c.id} value={c.id}>{c.callNo} ({c.priority})</option>)}
              </select>
              <button
                onClick={triggerRoute}
                disabled={!selectedUnitId || !selectedCallId}
                className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-40"
              >
                Traffic ETA Route
              </button>
            </>
          )}
          <button
            onClick={() => setMapMode((m) => (m === 'google' ? 'radar' : 'google'))}
            className="text-xs px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            {mapMode === 'google' ? 'Tactical Radar' : 'Google Map'}
          </button>
        </div>
      </div>

      {/* Live Traffic ETA Banner */}
      {routePreview && (
        <div className="px-4 py-2 bg-rose-500/10 border-b border-rose-500/25 flex items-center justify-between text-xs text-rose-200">
          <span>
            🚦 Road-Network Route: <strong>{routePreview.distanceKm} km</strong> · Emergency ETA{' '}
            <strong>~{routePreview.etaMinutes} min</strong>
          </span>
          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-black/30 uppercase">
            {routePreview.provider.replace(/_/g, ' ')}
          </span>
        </div>
      )}

      {/* Map Surface */}
      {mapMode === 'google' ? (
        <div ref={mapElRef} className="w-full h-[420px] bg-slate-950" />
      ) : (
        <div className="relative w-full h-[420px] bg-slate-950 overflow-hidden">
          <svg viewBox="0 0 800 380" className="w-full h-full">
            {/* Radar Grid */}
            {[80, 160, 240, 320].map((y) => (
              <line key={y} x1="0" y1={y} x2="800" y2={y} stroke="#1E293B" strokeDasharray="4 4" />
            ))}
            {[160, 320, 480, 640].map((x) => (
              <line key={x} x1={x} y1="0" x2={x} y2="380" stroke="#1E293B" strokeDasharray="4 4" />
            ))}
            <circle cx="400" cy="190" r="140" fill="none" stroke="#1E293B" strokeWidth="1" />
            <circle cx="400" cy="190" r="75" fill="none" stroke="#1E293B" strokeWidth="1" />

            {/* Route Polyline */}
            {radarNodes.routePts && (
              <polyline
                points={radarNodes.routePts}
                fill="none"
                stroke="#F43F5E"
                strokeWidth="3"
                strokeDasharray="6 3"
              />
            )}

            {/* Plotted Geo Nodes */}
            {radarNodes.nodes.map((node) => (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                className="cursor-pointer"
                onClick={() => setSelectedLabel(`${node.emoji} ${node.label} — ${node.sub}`)}
              >
                {node.kind === 'call' && (
                  <circle r="18" fill={node.color} opacity="0.22" />
                )}
                <circle r="11" fill={node.color} stroke="#FFFFFF" strokeWidth="1.5" />
                <text y="4" fontSize="10" textAnchor="middle">{node.emoji}</text>
                <rect x="-42" y="14" width="84" height="14" rx="3" fill="#0F172A" stroke={node.color} strokeWidth="0.9" />
                <text y="24" fontSize="8" fontFamily="monospace" fill="#F8FAFC" textAnchor="middle">
                  {node.label.slice(0, 14)}
                </text>
              </g>
            ))}

            {radarNodes.nodes.length === 0 && (
              <text x="400" y="195" textAnchor="middle" fill="#64748B" fontSize="13">
                No GPS-tagged units, active calls, or spatial.places facilities yet — add Hospitals/Stations or GPS pings to plot live telemetry.
              </text>
            )}
          </svg>
          {selectedLabel && (
            <div className="absolute bottom-3 left-3 px-3 py-1.5 rounded-lg bg-slate-900/90 border border-white/15 text-xs text-slate-200">
              {selectedLabel}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
