'use client';

/**
 * FsmLiveFieldMap — Interactive live map of FSM technicians, service territories,
 * and scheduled visit sites.
 *
 * - Uses Google Maps JavaScript API via `@/lib/google-maps-loader` automatically
 *   when `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` (or `NEXT_PUBLIC_GOOGLE_MAPS_EMBED_API_KEY`)
 *   is configured.
 * - Renders territory radius circles, live technician pins, visit site pins,
 *   unscheduled site markers, and EN_ROUTE / IN_PROGRESS polylines.
 * - Automatically falls back to a crisp interactive SVG geographic coordinate map
 *   whenever no Google Maps key is configured or offline — ensuring zero blank panels.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Navigation, Radio, Users, Clock, Battery, Compass } from 'lucide-react';
import {
  loadGoogleMaps,
  type GMapsCircle,
  type GMapsInfoWindow,
  type GMapsMap,
  type GMapsMarker,
  type GMapsPolygon,
  type GMapsPolyline,
  type GoogleCtors,
} from '@/lib/google-maps-loader';
import type { FsmTechnician, FsmTerritory } from '@/lib/service-tickets/workforce';
import type { FsmWorkVisit, UnscheduledTicketCard } from '@/lib/service-tickets/dispatch';

interface FsmLiveFieldMapProps {
  technicians: FsmTechnician[];
  visits: FsmWorkVisit[];
  territories: FsmTerritory[];
  unscheduledTickets?: UnscheduledTicketCard[];
  selectedVisitId?: string | null;
  onSelectVisit?: (visit: FsmWorkVisit) => void;
  onSelectTech?: (tech: FsmTechnician) => void;
  className?: string;
}

const TECH_COLORS: Record<string, string> = {
  AVAILABLE: '#10b981',
  EN_ROUTE: '#06b6d4',
  ON_JOB: '#3b82f6',
  ON_BREAK: '#f59e0b',
  OFF_SHIFT: '#64748b',
  ON_LEAVE: '#f43f5e',
};

const VISIT_COLORS: Record<string, string> = {
  SCHEDULED: '#8b5cf6',
  DISPATCHED: '#6366f1',
  EN_ROUTE: '#06b6d4',
  ON_SITE: '#0ea5e9',
  IN_PROGRESS: '#f59e0b',
  PAUSED: '#f97316',
  COMPLETED: '#10b981',
  INCOMPLETE: '#f43f5e',
  CANCELLED: '#94a3b8',
};

const UAE_CENTER = { lat: 25.2048, lng: 55.2708 };

const GOOGLE_MAPS_KEY =
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ||
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_EMBED_API_KEY ||
  '';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

export function FsmLiveFieldMap({
  technicians,
  visits,
  territories,
  unscheduledTickets = [],
  selectedVisitId,
  onSelectVisit,
  onSelectTech,
  className = 'h-[460px]',
}: FsmLiveFieldMapProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<GMapsMap | null>(null);
  const ctorsRef = useRef<GoogleCtors | null>(null);
  const infoWindowRef = useRef<GMapsInfoWindow | null>(null);
  const markersRef = useRef<GMapsMarker[]>([]);
  const circlesRef = useRef<Array<GMapsCircle | GMapsPolygon>>([]);
  const polylinesRef = useRef<GMapsPolyline[]>([]);

  const [googleReady, setGoogleReady] = useState(false);
  const [googleFailed, setGoogleFailed] = useState(false);
  const [focused, setFocused] = useState<
    | { kind: 'tech'; tech: FsmTechnician }
    | { kind: 'visit'; visit: FsmWorkVisit }
    | { kind: 'territory'; territory: FsmTerritory }
    | null
  >(null);

  const techPins = useMemo(
    () =>
      technicians
        .map((t) => {
          const lat = t.location?.latitude ?? t.homeBaseLat;
          const lng = t.location?.longitude ?? t.homeBaseLng;
          if (typeof lat !== 'number' || typeof lng !== 'number') return null;
          return { tech: t, lat, lng, isLiveGps: Boolean(t.location) };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [technicians],
  );

  const visitPins = useMemo(
    () =>
      visits
        .map((v) => {
          const lat = v.siteLat ?? v.checkinLat;
          const lng = v.siteLng ?? v.checkinLng;
          if (typeof lat !== 'number' || typeof lng !== 'number') return null;
          return { visit: v, lat, lng };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [visits],
  );

  const territoryPins = useMemo(
    () =>
      territories
        .filter((tr) => typeof tr.centerLat === 'number' && typeof tr.centerLng === 'number')
        .map((tr) => ({ territory: tr, lat: tr.centerLat!, lng: tr.centerLng!, radiusKm: tr.radiusKm ?? 10 })),
    [territories],
  );

  const unscheduledWithCoords = useMemo(
    () =>
      unscheduledTickets.filter(
        (t) => typeof t.siteLat === 'number' && typeof t.siteLng === 'number',
      ),
    [unscheduledTickets],
  );

  // Initialize Google Maps when a key is configured
  useEffect(() => {
    if (!GOOGLE_MAPS_KEY || !mapContainerRef.current) return;
    let disposed = false;

    loadGoogleMaps()
      .then((ctors) => {
        if (disposed || !mapContainerRef.current || mapRef.current) return;
        ctorsRef.current = ctors;
        const map = new ctors.Map(mapContainerRef.current, {
          center: UAE_CENTER,
          zoom: 10,
          mapTypeControl: true,
          streetViewControl: false,
          fullscreenControl: true,
        });
        mapRef.current = map;
        infoWindowRef.current = new ctors.InfoWindow();
        setGoogleReady(true);
      })
      .catch(() => {
        if (!disposed) setGoogleFailed(true);
      });

    return () => {
      disposed = true;
      markersRef.current.forEach((m) => m.setMap(null));
      markersRef.current = [];
      circlesRef.current.forEach((c) => c.setMap(null));
      circlesRef.current = [];
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      infoWindowRef.current?.close();
      infoWindowRef.current = null;
      mapRef.current = null;
      setGoogleReady(false);
    };
  }, []);

  // Sync Google Maps overlays whenever technicians, visits, or territories update
  useEffect(() => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    const infoWindow = infoWindowRef.current;
    if (!googleReady || !ctors || !map) return;

    markersRef.current.forEach((m) => m.setMap(null));
    markersRef.current = [];
    circlesRef.current.forEach((c) => c.setMap(null));
    circlesRef.current = [];
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    const bounds = new ctors.LatLngBounds();
    let pointCount = 0;

    // 1. Service zones (Circle or Polygon)
    for (const tp of territoryPins) {
      if (Array.isArray(tp.territory.polygon) && tp.territory.polygon.length >= 3) {
        const poly = new ctors.Polygon({
          map,
          paths: tp.territory.polygon,
          fillColor: '#8b5cf6',
          fillOpacity: 0.1,
          strokeColor: '#8b5cf6',
          strokeOpacity: 0.55,
          strokeWeight: 1.5,
          clickable: true,
        });
        poly.addListener('click', () => {
          setFocused({ kind: 'territory', territory: tp.territory });
        });
        circlesRef.current.push(poly);
        tp.territory.polygon.forEach((pt) => {
          bounds.extend(pt);
          pointCount++;
        });
      } else {
        const circle = new ctors.Circle({
          map,
          center: { lat: tp.lat, lng: tp.lng },
          radius: tp.radiusKm * 1000,
          fillColor: '#8b5cf6',
          fillOpacity: 0.09,
          strokeColor: '#8b5cf6',
          strokeOpacity: 0.45,
          strokeWeight: 1.5,
          clickable: true,
        });
        circle.addListener('click', () => {
          setFocused({ kind: 'territory', territory: tp.territory });
        });
        circlesRef.current.push(circle);
        bounds.extend({ lat: tp.lat, lng: tp.lng });
        pointCount++;
      }
    }

    // 2. Unscheduled work order sites
    for (const u of unscheduledWithCoords) {
      const marker = new ctors.Marker({
        map,
        position: { lat: u.siteLat!, lng: u.siteLng! },
        title: `Unscheduled: ${u.readableId ?? ''} ${u.title}`,
        icon: {
          path: ctors.SymbolPath.CIRCLE,
          scale: 6,
          fillColor: '#f43f5e',
          fillOpacity: 0.9,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });
      if (infoWindow) {
        marker.addListener('click', () => {
          infoWindow.setContent(
            `<div style="font-size:12px;color:#0f172a;max-width:220px"><strong>${escapeHtml(u.readableId ?? 'Request')}</strong><br/>${escapeHtml(u.title)}<br/><span style="color:#e11d48;font-weight:600">Unscheduled</span></div>`,
          );
          infoWindow.open({ map, anchor: marker });
        });
      }
      markersRef.current.push(marker);
      bounds.extend({ lat: u.siteLat!, lng: u.siteLng! });
      pointCount++;
    }

    // 3. Scheduled visit sites
    for (const vp of visitPins) {
      const color = VISIT_COLORS[vp.visit.status] ?? '#8b5cf6';
      const isSelected = vp.visit.id === selectedVisitId;
      const marker = new ctors.Marker({
        map,
        position: { lat: vp.lat, lng: vp.lng },
        title: `${vp.visit.ticketReadableId ?? 'Visit'} · V${vp.visit.visitNumber}`,
        label: {
          text: `V${vp.visit.visitNumber}`,
          color: '#ffffff',
          fontSize: '10px',
          fontWeight: '700',
        },
        icon: {
          path: ctors.SymbolPath.CIRCLE,
          scale: isSelected ? 14 : 11,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: isSelected ? 3 : 2,
        },
      });
      marker.addListener('click', () => {
        setFocused({ kind: 'visit', visit: vp.visit });
        onSelectVisit?.(vp.visit);
        if (infoWindow) {
          infoWindow.setContent(
            `<div style="font-size:12px;color:#0f172a;max-width:240px"><strong>${escapeHtml(vp.visit.ticketReadableId ?? 'Visit')} · #${vp.visit.visitNumber}</strong><br/>${escapeHtml(vp.visit.ticketTitle)}<br/><em>${escapeHtml(vp.visit.status.replace('_', ' '))}</em></div>`,
          );
          infoWindow.open({ map, anchor: marker });
        }
      });
      markersRef.current.push(marker);
      bounds.extend({ lat: vp.lat, lng: vp.lng });
      pointCount++;
    }

    // 4. Live technician pins
    const techMap = new Map(techPins.map((p) => [p.tech.id, p]));
    for (const tp of techPins) {
      const color = TECH_COLORS[tp.tech.availabilityStatus] ?? '#6366f1';
      const initials = tp.tech.fullName
        .split(' ')
        .map((w) => w[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();
      const marker = new ctors.Marker({
        map,
        position: { lat: tp.lat, lng: tp.lng },
        title: `${tp.tech.fullName} (${tp.tech.availabilityStatus})`,
        label: {
          text: initials,
          color: '#ffffff',
          fontSize: '10px',
          fontWeight: '700',
        },
        icon: {
          path: ctors.SymbolPath.CIRCLE,
          scale: 13,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2.5,
        },
      });
      marker.addListener('click', () => {
        setFocused({ kind: 'tech', tech: tp.tech });
        onSelectTech?.(tp.tech);
        if (infoWindow) {
          infoWindow.setContent(
            `<div style="font-size:12px;color:#0f172a"><strong>${escapeHtml(tp.tech.fullName)}</strong><br/>${escapeHtml(tp.tech.availabilityStatus.replace('_', ' '))} · ${tp.isLiveGps ? 'Live GPS' : 'Home Base'}</div>`,
          );
          infoWindow.open({ map, anchor: marker });
        }
      });
      markersRef.current.push(marker);
      bounds.extend({ lat: tp.lat, lng: tp.lng });
      pointCount++;
    }

    // 5. Active tech-to-visit connectors
    for (const vp of visitPins) {
      if (!['EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'].includes(vp.visit.status)) continue;
      const lead = vp.visit.crew.find((c) => c.role === 'LEAD') ?? vp.visit.crew[0];
      if (!lead) continue;
      const tp = techMap.get(lead.technicianId);
      if (!tp) continue;
      const polyline = new ctors.Polyline({
        map,
        path: [
          { lat: tp.lat, lng: tp.lng },
          { lat: vp.lat, lng: vp.lng },
        ],
        strokeColor: VISIT_COLORS[vp.visit.status] ?? '#06b6d4',
        strokeOpacity: 0.8,
        strokeWeight: 3,
      });
      polylinesRef.current.push(polyline);
    }

    if (pointCount > 1) {
      map.fitBounds(bounds, 55);
    } else if (pointCount === 1) {
      const first = techPins[0] ?? visitPins[0] ?? territoryPins[0];
      if (first) {
        map.panTo({ lat: first.lat, lng: first.lng });
        map.setZoom(13);
      }
    }
  }, [
    googleReady,
    techPins,
    visitPins,
    territoryPins,
    unscheduledWithCoords,
    selectedVisitId,
    onSelectTech,
    onSelectVisit,
  ]);

  // Compute SVG projection bounds for fallback interactive map
  const projection = useMemo(() => {
    const lats: number[] = [];
    const lngs: number[] = [];
    techPins.forEach((p) => {
      lats.push(p.lat);
      lngs.push(p.lng);
    });
    visitPins.forEach((p) => {
      lats.push(p.lat);
      lngs.push(p.lng);
    });
    territoryPins.forEach((p) => {
      lats.push(p.lat);
      lngs.push(p.lng);
    });
    const minLat = lats.length ? Math.min(...lats) - 0.06 : 25.05;
    const maxLat = lats.length ? Math.max(...lats) + 0.06 : 25.32;
    const minLng = lngs.length ? Math.min(...lngs) - 0.08 : 55.1;
    const maxLng = lngs.length ? Math.max(...lngs) + 0.08 : 55.45;
    const latSpan = Math.max(0.08, maxLat - minLat);
    const lngSpan = Math.max(0.1, maxLng - minLng);

    const project = (lat: number, lng: number) => ({
      x: 40 + ((lng - minLng) / lngSpan) * 520,
      y: 340 - ((lat - minLat) / latSpan) * 280,
    });
    const kmToPx = (km: number) => Math.max(18, Math.min(95, (km / (latSpan * 111)) * 280));
    return { project, kmToPx, hasPoints: lats.length > 0 };
  }, [techPins, visitPins, territoryPins]);

  // Active tech-to-visit links for SVG fallback
  const activeLinks = useMemo(() => {
    const techMap = new Map(techPins.map((p) => [p.tech.id, p]));
    const links: Array<{ id: string; from: { x: number; y: number }; to: { x: number; y: number }; color: string }> = [];
    for (const vp of visitPins) {
      if (!['EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'].includes(vp.visit.status)) continue;
      const lead = vp.visit.crew.find((c) => c.role === 'LEAD') ?? vp.visit.crew[0];
      if (!lead) continue;
      const tp = techMap.get(lead.technicianId);
      if (!tp) continue;
      links.push({
        id: `${tp.tech.id}-${vp.visit.id}`,
        from: projection.project(tp.lat, tp.lng),
        to: projection.project(vp.lat, vp.lng),
        color: VISIT_COLORS[vp.visit.status] ?? '#06b6d4',
      });
    }
    return links;
  }, [techPins, visitPins, projection]);

  const useGoogleMaps = Boolean(GOOGLE_MAPS_KEY) && !googleFailed;

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden flex flex-col">
      {/* Header strip */}
      <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-main)]">
          <Compass className="w-4 h-4 text-cyan-500" />
          <span>Live Field Operations Map (Google Maps)</span>
          <span className="text-[11px] font-normal text-[var(--text-muted)]">
            ({techPins.length} techs · {visitPins.length} visit sites · {territoryPins.length} zones)
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Available
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-cyan-500" /> En Route
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500" /> On Job
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-violet-500" /> Visit Site
          </span>
        </div>
      </div>

      {/* Map canvas */}
      <div className={`relative w-full ${className} bg-slate-100 dark:bg-slate-950`}>
        {useGoogleMaps ? (
          <div ref={mapContainerRef} className="w-full h-full" />
        ) : (
          <svg viewBox="0 0 600 380" className="w-full h-full select-none" role="img" aria-label="Live Field Map">
            <defs>
              <pattern id="fsm-map-grid" width="40" height="40" patternUnits="userSpaceOnUse">
                <path d="M 40 0 L 0 0 0 40" fill="none" stroke="currentColor" strokeOpacity="0.08" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="600" height="380" fill="url(#fsm-map-grid)" className="text-slate-600 dark:text-slate-300" />

            {territoryPins.map((tp) => {
              const pt = projection.project(tp.lat, tp.lng);
              const r = projection.kmToPx(tp.radiusKm);
              return (
                <g
                  key={tp.territory.id}
                  className="cursor-pointer"
                  onClick={() => setFocused({ kind: 'territory', territory: tp.territory })}
                >
                  <circle cx={pt.x} cy={pt.y} r={r} fill="#8b5cf6" fillOpacity="0.09" stroke="#8b5cf6" strokeOpacity="0.4" strokeDasharray="4 4" />
                  <text x={pt.x} y={pt.y - r + 14} textAnchor="middle" className="fill-violet-700 dark:fill-violet-300 text-[9px] font-semibold">
                    {tp.territory.name}
                  </text>
                </g>
              );
            })}

            {activeLinks.map((lnk) => (
              <line
                key={lnk.id}
                x1={lnk.from.x}
                y1={lnk.from.y}
                x2={lnk.to.x}
                y2={lnk.to.y}
                stroke={lnk.color}
                strokeWidth="2"
                strokeDasharray="5 4"
                strokeOpacity="0.75"
              />
            ))}

            {unscheduledWithCoords.map((t) => {
              const pt = projection.project(t.siteLat!, t.siteLng!);
              return (
                <g key={`u-${t.id}`}>
                  <circle cx={pt.x} cy={pt.y} r="5" fill="#f43f5e" fillOpacity="0.85" stroke="#ffffff" strokeWidth="1.5" />
                  <title>{`Unscheduled: ${t.readableId ?? ''} ${t.title}`}</title>
                </g>
              );
            })}

            {visitPins.map((vp) => {
              const pt = projection.project(vp.lat, vp.lng);
              const isSelected = vp.visit.id === selectedVisitId;
              const color = VISIT_COLORS[vp.visit.status] ?? '#8b5cf6';
              return (
                <g
                  key={vp.visit.id}
                  className="cursor-pointer"
                  onClick={() => {
                    setFocused({ kind: 'visit', visit: vp.visit });
                    onSelectVisit?.(vp.visit);
                  }}
                >
                  {isSelected && <circle cx={pt.x} cy={pt.y} r="18" fill={color} fillOpacity="0.22" />}
                  <rect x={pt.x - 10} y={pt.y - 10} width="20" height="20" rx="5" fill={color} stroke="#ffffff" strokeWidth="2" />
                  <text x={pt.x} y={pt.y + 3} textAnchor="middle" fill="#ffffff" className="text-[8px] font-bold">
                    V{vp.visit.visitNumber}
                  </text>
                  <text x={pt.x} y={pt.y + 21} textAnchor="middle" className="fill-slate-700 dark:fill-slate-200 text-[8.5px] font-semibold">
                    {vp.visit.ticketReadableId ?? vp.visit.siteName ?? 'Visit'}
                  </text>
                </g>
              );
            })}

            {techPins.map((tp) => {
              const pt = projection.project(tp.lat, tp.lng);
              const color = TECH_COLORS[tp.tech.availabilityStatus] ?? '#6366f1';
              const initials = tp.tech.fullName
                .split(' ')
                .map((w) => w[0])
                .join('')
                .slice(0, 2)
                .toUpperCase();
              return (
                <g
                  key={tp.tech.id}
                  className="cursor-pointer"
                  onClick={() => {
                    setFocused({ kind: 'tech', tech: tp.tech });
                    onSelectTech?.(tp.tech);
                  }}
                >
                  {tp.isLiveGps && <circle cx={pt.x} cy={pt.y} r="17" fill={color} fillOpacity="0.18" />}
                  <circle cx={pt.x} cy={pt.y} r="11" fill={color} stroke="#ffffff" strokeWidth="2" />
                  <text x={pt.x} y={pt.y + 3.5} textAnchor="middle" fill="#ffffff" className="text-[8.5px] font-bold">
                    {initials}
                  </text>
                  <text x={pt.x} y={pt.y - 14} textAnchor="middle" className="fill-slate-800 dark:fill-slate-100 text-[9px] font-semibold">
                    {tp.tech.fullName.split(' ')[0]}
                  </text>
                </g>
              );
            })}

            {!projection.hasPoints && (
              <text x="300" y="190" textAnchor="middle" className="fill-slate-500 dark:fill-slate-400 text-[12px]">
                Add zone boundaries, technician home bases, or send a live GPS ping to plot pins here.
              </text>
            )}
          </svg>
        )}

        {/* Floating inspector card */}
        {focused && (
          <div className="absolute bottom-3 left-3 right-3 sm:right-auto sm:w-80 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur p-3 shadow-xl text-xs space-y-1.5">
            {focused.kind === 'tech' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--text-main)] flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-emerald-500" /> {focused.tech.fullName}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFocused(null)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  >
                    Close
                  </button>
                </div>
                <div className="text-[var(--text-muted)]">
                  {focused.tech.employeeCode} · {focused.tech.availabilityStatus.replace('_', ' ')} ·{' '}
                  {focused.tech.primaryDepartment}
                </div>
                {focused.tech.location ? (
                  <div className="flex items-center gap-3 text-[11px] text-cyan-700 dark:text-cyan-300">
                    <span className="inline-flex items-center gap-1">
                      <Navigation className="w-3 h-3" /> {focused.tech.location.latitude.toFixed(4)},{' '}
                      {focused.tech.location.longitude.toFixed(4)}
                    </span>
                    {focused.tech.location.batteryPct !== null && (
                      <span className="inline-flex items-center gap-0.5">
                        <Battery className="w-3 h-3" /> {focused.tech.location.batteryPct}%
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--text-faint)]">
                    Home base: {focused.tech.homeBaseAddress || 'Configured coordinates'}
                  </div>
                )}
              </>
            )}

            {focused.kind === 'visit' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--text-main)] flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-violet-500" /> {focused.visit.ticketReadableId ?? 'Visit'} · #
                    {focused.visit.visitNumber}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFocused(null)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  >
                    Close
                  </button>
                </div>
                <div className="font-medium text-[var(--text-main)] truncate">{focused.visit.ticketTitle}</div>
                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" /> {focused.visit.scheduledStartAt.slice(11, 16)}–
                    {focused.visit.scheduledEndAt.slice(11, 16)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Users className="w-3 h-3" /> {focused.visit.crew.map((c) => c.fullName).join(', ') || 'Unassigned'}
                  </span>
                </div>
                {focused.visit.siteName && (
                  <div className="text-[11px] text-[var(--text-faint)]">{focused.visit.siteName}</div>
                )}
              </>
            )}

            {focused.kind === 'territory' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--text-main)]">{focused.territory.name}</span>
                  <button
                    type="button"
                    onClick={() => setFocused(null)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  >
                    Close
                  </button>
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {focused.territory.city || 'Zone'} ·{' '}
                  {Array.isArray(focused.territory.polygon) && focused.territory.polygon.length >= 3
                    ? `Polygon (${focused.territory.polygon.length} pts)`
                    : `${focused.territory.radiusKm ?? 10} km radius`}{' '}
                  · {focused.territory.technicianCount} technicians · {focused.territory.teamCount} teams
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
