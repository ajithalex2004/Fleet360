'use client';
/**
 * Google map for Incidents › Map: open incidents, response vehicles and the
 * tenant's zones and geofences. Overlays are rebuilt when the data changes;
 * the map itself (and the operator's pan / zoom) is kept. It fits the
 * bounds once, on the first data that has anything to show.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  loadGoogleMaps, type GoogleCtors, type GMapsCircle, type GMapsInfoWindow, type GMapsMap,
  type GMapsMarker, type GMapsPolygon,
} from '@/lib/google-maps-loader';
import type { MapIncident, MapPlace, MapVehicle } from '@/lib/incidents/map';
import { SEVERITY_COLOR, vehicleColor, type MapLayers } from './map-style';

const DEFAULT_CENTER = { lat: 24.4539, lng: 54.3773 };

const ZONE_COLOR = '#6366F1';
const GEOFENCE_COLOR = '#0EA5E9';

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function svgUrl(svg: string): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function incidentIcon(color: string, selected: boolean) {
  const s = selected ? 38 : 30;
  return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 30 30">
    <path d="M15 2 L28 26 L2 26 Z" fill="${color}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
    <rect x="13.8" y="10" width="2.4" height="8" rx="1" fill="#fff"/><circle cx="15" cy="21.5" r="1.4" fill="#fff"/></svg>`);
}

function vehicleIcon(color: string, selected: boolean, label: string) {
  const w = Math.max(44, 8 + label.length * 7);
  return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="40" viewBox="0 0 ${w} 40">
    <circle cx="${w / 2}" cy="13" r="${selected ? 12 : 10}" fill="${color}" stroke="#fff" stroke-width="2.5"/>
    <path d="M${w / 2 - 5} 15 l1.6-4.6 h6.8 l1.6 4.6 v3 h-10 z" fill="#fff"/>
    <rect x="1" y="27" width="${w - 2}" height="12" rx="6" fill="#0F172A" fill-opacity="0.85"/>
    <text x="${w / 2}" y="36" text-anchor="middle" font-family="Arial" font-size="9" font-weight="700" fill="#fff">${esc(label)}</text></svg>`);
}

export default function IncidentsMap({
  incidents, vehicles, places, layers, selected, onSelect, onTrack, fmt,
}: {
  incidents: MapIncident[];
  vehicles: MapVehicle[];
  places: MapPlace[];
  layers: MapLayers;
  selected: { kind: 'incident' | 'vehicle'; id: string } | null;
  onSelect: (s: { kind: 'incident' | 'vehicle'; id: string } | null) => void;
  onTrack: (vehicleId: string) => void;
  /** Formats times in the user's Incidents time zone. */
  fmt: (iso: string) => string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [g, setG] = useState<GoogleCtors | null>(null);
  const [error, setError] = useState('');
  const map = useRef<GMapsMap | null>(null);
  const info = useRef<GMapsInfoWindow | null>(null);
  const shapes = useRef<Array<GMapsCircle | GMapsPolygon>>([]);
  const markers = useRef(new Map<string, GMapsMarker>());
  const clickers = useRef(new Map<string, (mk: GMapsMarker) => void>());
  const fitted = useRef(false);
  const onTrackRef = useRef(onTrack);
  onTrackRef.current = onTrack;

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps()
      .then((ctors) => {
        if (cancelled || !el.current) return;
        map.current = new ctors.Map(el.current, {
          center: DEFAULT_CENTER, zoom: 11, mapTypeControl: false, streetViewControl: false, fullscreenControl: true,
        });
        info.current = new ctors.InfoWindow();
        map.current.addListener('click', () => { info.current?.close(); onSelect(null); });
        setG(ctors);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Google Maps could not load'));
    return () => { cancelled = true; };
    // onSelect is a state setter wrapper; the map is created once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Track buttons live inside InfoWindow HTML, so listen on the document.
  useEffect(() => {
    const h = (e: MouseEvent) => {
      const t = (e.target as HTMLElement | null)?.closest?.('[data-track-vehicle]');
      if (t) onTrackRef.current(t.getAttribute('data-track-vehicle')!);
    };
    document.addEventListener('click', h);
    return () => document.removeEventListener('click', h);
  }, []);

  // Zones and geofences: redrawn only when they or their layer toggles change.
  useEffect(() => {
    if (!g || !map.current) return;
    const m = map.current;
    shapes.current.forEach((o) => o.setMap(null));
    shapes.current = [];
    for (const p of places) {
      const isZone = p.type === 'OPERATIONAL_ZONE';
      if (isZone ? !layers.zones : !layers.geofences) continue;
      if (p.shape === 'POINT') continue;
      const color = isZone ? ZONE_COLOR : GEOFENCE_COLOR;
      const style = { strokeColor: color, strokeOpacity: 0.8, strokeWeight: 1.5, fillColor: color, fillOpacity: isZone ? 0.08 : 0.12, clickable: false, map: m };
      shapes.current.push(p.shape === 'CIRCLE'
        ? new g.Circle({ ...style, center: p.center, radius: p.radiusM })
        : new g.Polygon({ ...style, paths: p.polygon }));
    }
  }, [g, places, layers.zones, layers.geofences]);

  // Markers are kept per incident / vehicle and moved in place, so the
  // periodic refresh doesn't close the popup the operator has open.
  useEffect(() => {
    if (!g || !map.current) return;
    const m = map.current;
    const bounds = new g.LatLngBounds();
    let any = false;
    const wanted = new Set<string>();

    const place = (key: string, opts: { position: { lat: number; lng: number }; title: string; zIndex: number; icon: string }, onClick: (mk: GMapsMarker) => void) => {
      wanted.add(key);
      let mk = markers.current.get(key);
      if (!mk) {
        mk = new g.Marker({ position: opts.position, map: m, title: opts.title, zIndex: opts.zIndex, icon: { url: opts.icon } });
        const created = mk;
        mk.addListener('click', () => clickers.current.get(key)?.(created));
        markers.current.set(key, mk);
      } else {
        mk.setPosition(opts.position);
        const ext = mk as unknown as { setIcon?: (i: object) => void; setZIndex?: (z: number) => void };
        ext.setIcon?.({ url: opts.icon });
        ext.setZIndex?.(opts.zIndex);
      }
      clickers.current.set(key, onClick);
      bounds.extend(opts.position); any = true;
    };

    const openInfo = (marker: GMapsMarker, html: string) => {
      info.current?.setContent(`<div style="color:#0f172a;font:12px/1.45 Arial;min-width:190px">${html}</div>`);
      info.current?.open({ map: m, anchor: marker });
    };

    if (layers.incidents) {
      for (const i of incidents) {
        const isSel = selected?.kind === 'incident' && selected.id === i.id;
        place(`i:${i.id}`, {
          position: i.position, title: i.incidentNo ?? 'Incident', zIndex: isSel ? 1000 : 500,
          icon: incidentIcon(SEVERITY_COLOR[(i.severity ?? '').toUpperCase()] ?? '#D97706', isSel),
        }, (mk) => {
          onSelect({ kind: 'incident', id: i.id });
          openInfo(mk, `<b>${esc(i.incidentNo ?? 'Incident')}</b> · ${esc(i.severity)}<br>${esc(i.type)}<br>
            <span style="color:#475569">${esc(i.location)}</span><br>Status: ${esc(i.status.replace(/_/g, ' '))}<br>
            <a href="/incidents/active?incident=${encodeURIComponent(i.id)}" style="color:#2563eb">Open incident ›</a>`);
        });
      }
    }

    for (const v of vehicles) {
      if (!v.position) continue;
      if (v.state === 'FREE' ? !layers.freeVehicles : !layers.busyVehicles) continue;
      const isSel = selected?.kind === 'vehicle' && selected.id === v.id;
      const label = v.code || v.plate || 'Vehicle';
      place(`v:${v.id}`, {
        position: v.position, title: label, zIndex: isSel ? 1001 : 600, icon: vehicleIcon(vehicleColor(v), isSel, label),
      }, (mk) => {
        onSelect({ kind: 'vehicle', id: v.id });
        const state = !v.online ? 'Not communicating' : v.state === 'FREE' ? 'Free' : v.state === 'BUSY' ? `On ${esc(v.busyIncidentNo ?? 'an incident')}` : 'Unavailable';
        openInfo(mk, `<b>${esc(label)}</b>${v.vehicleType ? ` · ${esc(v.vehicleType)}` : ''}<br>${state}<br>
          ${v.driverName ? `Driver: ${esc(v.driverName)}<br>` : ''}
          ${v.speedKmh != null ? `Speed: ${Math.round(v.speedKmh)} km/h<br>` : ''}
          ${v.lastSeenAt ? `<span style="color:#475569">Last position ${esc(fmt(v.lastSeenAt))}</span><br>` : ''}
          <button data-track-vehicle="${esc(v.id)}" style="margin-top:4px;color:#2563eb;background:none;border:0;padding:0;cursor:pointer">Track history ›</button>`);
      });
    }

    for (const [key, mk] of markers.current) {
      if (!wanted.has(key)) { mk.setMap(null); markers.current.delete(key); clickers.current.delete(key); }
    }

    if (any && !fitted.current && !bounds.isEmpty()) {
      m.fitBounds(bounds, 60);
      fitted.current = true;
    }
  }, [g, incidents, vehicles, layers.incidents, layers.freeVehicles, layers.busyVehicles, selected, onSelect, fmt]);

  // Pan to a selection made from the side list.
  useEffect(() => {
    if (!map.current || !selected) return;
    const pos = selected.kind === 'incident'
      ? incidents.find((i) => i.id === selected.id)?.position
      : vehicles.find((v) => v.id === selected.id)?.position;
    if (pos) map.current.panTo(pos);
    // Only when the selection changes, not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.kind, selected?.id]);

  return (
    <div className="relative w-full h-full min-h-[420px] rounded-2xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div ref={el} className="absolute inset-0" />
      {error && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-amber-300">
          The map could not load: {error}
        </div>
      )}
    </div>
  );
}
