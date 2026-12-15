'use client';

/**
 * Interactive Google Maps plotting components for FSM Service Territories:
 *
 *   1. `TerritoryPlotterMap` — Embedded inside the Add / Edit Territory modal.
 *      - Google Places Autocomplete search + Enter geocode fallback
 *      - Click anywhere on the map or drag the pin to position the center
 *      - Editable/draggable Google Maps Circle (`editable: true`) so dragging
 *        the edge resizes `radiusKm` live, and typing `radiusKm` updates the circle
 *      - Renders existing tenant territories as subtle reference overlays so
 *        dispatchers can align zones without coverage gaps
 *
 *   2. `TerritoriesOverviewMap` — Live coverage map at the top of the
 *      Territories tab displaying every active territory circle, clickable
 *      to edit or click empty space to plot a brand-new territory on the map.
 *
 * Dynamically import with `{ ssr: false }` because `loadGoogleMaps()` touches `window`.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, Search, LocateFixed, Plus, AlertTriangle } from 'lucide-react';
import {
  loadGoogleMaps,
  type GMapsAutocomplete,
  type GMapsCircle,
  type GMapsGeocoder,
  type GMapsInfoWindow,
  type GMapsMap,
  type GMapsMarker,
  type GoogleCtors,
} from '@/lib/google-maps-loader';
import type { FsmTerritory } from '@/lib/service-tickets/workforce';
import {
  DEFAULT_TERRITORY_RADIUS_KM,
  DEFAULT_UAE_CENTER,
  clampTerritoryRadiusKm,
  extractAreaNameFromGeocode,
  extractCityFromGeocode,
  metersToTerritoryKm,
  roundCoord,
  territoryColorAt,
  territoryKmToMeters,
  zoomForRadiusKm,
} from '@/lib/service-tickets/territory-map';

// ── 1. Interactive Territory Plotter (inside Add / Edit Territory Modal) ────

export interface TerritoryPlotUpdate {
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  city?: string | null;
  suggestedName?: string | null;
}

interface TerritoryPlotterMapProps {
  centerLat: number | null;
  centerLng: number | null;
  radiusKm: number;
  /** Other territories shown as faint reference circles for gap-free planning. */
  existingTerritories: FsmTerritory[];
  /** Exclude the territory currently being edited from the reference layer. */
  editingTerritoryId?: string | null;
  onChange: (update: TerritoryPlotUpdate) => void;
}

export function TerritoryPlotterMap({
  centerLat,
  centerLng,
  radiusKm,
  existingTerritories,
  editingTerritoryId,
  onChange,
}: TerritoryPlotterMapProps) {
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const ctorsRef = useRef<GoogleCtors | null>(null);
  const mapRef = useRef<GMapsMap | null>(null);
  const markerRef = useRef<GMapsMarker | null>(null);
  const circleRef = useRef<GMapsCircle | null>(null);
  const geocoderRef = useRef<GMapsGeocoder | null>(null);
  const autocompleteRef = useRef<GMapsAutocomplete | null>(null);
  const refOverlaysRef = useRef<GMapsCircle[]>([]);

  // Avoid feedback loops when syncing React props → Google Maps Circle
  const syncingFromPropsRef = useRef(false);
  const radiusKmRef = useRef(clampTerritoryRadiusKm(radiusKm));
  radiusKmRef.current = clampTerritoryRadiusKm(radiusKm);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searching, setSearching] = useState(false);
  const [geocodedLabel, setGeocodedLabel] = useState<string | null>(null);

  const hasCoords = centerLat !== null && centerLng !== null && Number.isFinite(centerLat) && Number.isFinite(centerLng);

  const reverseGeocodeAndEmit = useCallback((lat: number, lng: number, nextRadiusKm: number, overrideName?: string | null) => {
    const rLat = roundCoord(lat);
    const rLng = roundCoord(lng);
    const rKm = clampTerritoryRadiusKm(nextRadiusKm);

    // Emit coordinates immediately so form fields feel instant
    onChangeRef.current({
      centerLat: rLat,
      centerLng: rLng,
      radiusKm: rKm,
      suggestedName: overrideName ?? undefined,
    });

    const geocoder = geocoderRef.current;
    if (!geocoder) return;
    geocoder.geocode({ location: { lat: rLat, lng: rLng } }, (results, status) => {
      if (status !== 'OK' || !results || results.length === 0) return;
      const city = extractCityFromGeocode(results);
      const area = overrideName || extractAreaNameFromGeocode(results);
      setGeocodedLabel(results[0]?.formatted_address ?? null);
      onChangeRef.current({
        centerLat: rLat,
        centerLng: rLng,
        radiusKm: rKm,
        city,
        suggestedName: area,
      });
    });
  }, []);

  const ensureActiveOverlay = useCallback((lat: number, lng: number, km: number) => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    if (!ctors || !map) return;

    const pos = { lat, lng };
    const radiusMeters = territoryKmToMeters(km);

    if (!markerRef.current) {
      const marker = new ctors.Marker({
        map,
        position: pos,
        draggable: true,
        title: 'Drag to move territory center',
      });
      marker.addListener('dragend', () => {
        const p = marker.getPosition();
        if (!p) return;
        const nextLat = roundCoord(p.lat());
        const nextLng = roundCoord(p.lng());
        if (circleRef.current) {
          syncingFromPropsRef.current = true;
          circleRef.current.setCenter({ lat: nextLat, lng: nextLng });
          syncingFromPropsRef.current = false;
        }
        reverseGeocodeAndEmit(nextLat, nextLng, radiusKmRef.current);
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setPosition(pos);
    }

    if (!circleRef.current) {
      const circle = new ctors.Circle({
        map,
        center: pos,
        radius: radiusMeters,
        strokeColor: '#7c3aed',
        strokeOpacity: 0.95,
        strokeWeight: 2.5,
        fillColor: '#7c3aed',
        fillOpacity: 0.2,
        editable: true,
        draggable: true,
        zIndex: 10,
      });

      circle.addListener('radius_changed', () => {
        if (syncingFromPropsRef.current) return;
        const c = circle.getCenter();
        const r = circle.getRadius();
        if (!c || !Number.isFinite(r)) return;
        const nextKm = metersToTerritoryKm(r);
        radiusKmRef.current = nextKm;
        onChangeRef.current({
          centerLat: roundCoord(c.lat()),
          centerLng: roundCoord(c.lng()),
          radiusKm: nextKm,
        });
      });

      circle.addListener('center_changed', () => {
        if (syncingFromPropsRef.current) return;
        const c = circle.getCenter();
        if (!c) return;
        const nextLat = roundCoord(c.lat());
        const nextLng = roundCoord(c.lng());
        if (markerRef.current) {
          markerRef.current.setPosition({ lat: nextLat, lng: nextLng });
        }
        onChangeRef.current({
          centerLat: nextLat,
          centerLng: nextLng,
          radiusKm: radiusKmRef.current,
        });
      });

      circle.addListener('dragend', () => {
        const c = circle.getCenter();
        if (!c) return;
        reverseGeocodeAndEmit(c.lat(), c.lng(), radiusKmRef.current);
      });

      circleRef.current = circle;
    } else {
      syncingFromPropsRef.current = true;
      circleRef.current.setCenter(pos);
      circleRef.current.setRadius(radiusMeters);
      syncingFromPropsRef.current = false;
    }
  }, [reverseGeocodeAndEmit]);

  // One-time Google Maps bootstrap
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    loadGoogleMaps()
      .then((ctors) => {
        if (cancelled) return;
        const container = mapDivRef.current;
        if (!container) return;

        ctorsRef.current = ctors;
        const initialCenter = hasCoords
          ? { lat: centerLat as number, lng: centerLng as number }
          : DEFAULT_UAE_CENTER;
        const initialZoom = hasCoords ? zoomForRadiusKm(radiusKmRef.current) : 10;

        const map = new ctors.Map(container, {
          center: initialCenter,
          zoom: initialZoom,
          zoomControl: true,
          gestureHandling: 'greedy',
          mapTypeControl: true,
          streetViewControl: false,
          fullscreenControl: false,
        });
        mapRef.current = map;
        geocoderRef.current = new ctors.Geocoder();

        // Draw subtle reference circles for existing territories
        refOverlaysRef.current.forEach((o) => o.setMap(null));
        refOverlaysRef.current = [];
        for (const tr of existingTerritories) {
          if (editingTerritoryId && tr.id === editingTerritoryId) continue;
          if (tr.centerLat === null || tr.centerLng === null) continue;
          const refCircle = new ctors.Circle({
            map,
            center: { lat: tr.centerLat, lng: tr.centerLng },
            radius: territoryKmToMeters(tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM),
            strokeColor: '#64748b',
            strokeOpacity: 0.55,
            strokeWeight: 1.5,
            fillColor: '#64748b',
            fillOpacity: 0.08,
            clickable: false,
            zIndex: 1,
          });
          refOverlaysRef.current.push(refCircle);
        }

        // If editing an existing territory (or pre-seeded from overview click), render pin + circle now
        if (hasCoords) {
          ensureActiveOverlay(centerLat as number, centerLng as number, radiusKmRef.current);
        }

        // Click anywhere on the map to drop/move the territory center + coverage circle
        map.addListener('click', (e) => {
          if (!e.latLng) return;
          const lat = e.latLng.lat();
          const lng = e.latLng.lng();
          ensureActiveOverlay(lat, lng, radiusKmRef.current);
          map.panTo({ lat, lng });
          reverseGeocodeAndEmit(lat, lng, radiusKmRef.current);
        });

        // Google Places Autocomplete search bar
        if (searchInputRef.current) {
          const ac = new ctors.Autocomplete(searchInputRef.current, {
            fields: ['geometry', 'name', 'formatted_address'],
          });
          autocompleteRef.current = ac;
          ac.addListener('place_changed', () => {
            const place = ac.getPlace();
            const loc = place.geometry?.location;
            if (!loc) return;
            const lat = loc.lat();
            const lng = loc.lng();
            const km = radiusKmRef.current;
            ensureActiveOverlay(lat, lng, km);
            map.panTo({ lat, lng });
            map.setZoom(zoomForRadiusKm(km));
            if (place.formatted_address) setGeocodedLabel(place.formatted_address);
            if (place.name) setSearchText(place.name);
            reverseGeocodeAndEmit(lat, lng, km, place.name ?? null);
          });
        }

        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load Google Maps.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      refOverlaysRef.current.forEach((o) => o.setMap(null));
      refOverlaysRef.current = [];
      markerRef.current?.setMap(null);
      markerRef.current = null;
      circleRef.current?.setMap(null);
      circleRef.current = null;
    };
    // Intentionally bootstrap once per modal open; prop sync runs in the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Two-way sync: manual edits to Lat/Lng or Radius inputs update the map circle & pin
  useEffect(() => {
    if (loading || error) return;
    if (!hasCoords) return;
    const lat = centerLat as number;
    const lng = centerLng as number;
    const km = clampTerritoryRadiusKm(radiusKm);

    if (!circleRef.current) {
      ensureActiveOverlay(lat, lng, km);
      mapRef.current?.panTo({ lat, lng });
      return;
    }

    const currentCenter = circleRef.current.getCenter();
    const currentRadiusM = circleRef.current.getRadius();
    const targetRadiusM = territoryKmToMeters(km);
    const centerMoved =
      !currentCenter ||
      Math.abs(currentCenter.lat() - lat) > 0.00002 ||
      Math.abs(currentCenter.lng() - lng) > 0.00002;
    const radiusChanged = Math.abs(currentRadiusM - targetRadiusM) > 10;

    if (centerMoved || radiusChanged) {
      syncingFromPropsRef.current = true;
      if (centerMoved) {
        circleRef.current.setCenter({ lat, lng });
        markerRef.current?.setPosition({ lat, lng });
        mapRef.current?.panTo({ lat, lng });
      }
      if (radiusChanged) {
        circleRef.current.setRadius(targetRadiusM);
      }
      syncingFromPropsRef.current = false;
    }
  }, [centerLat, centerLng, radiusKm, hasCoords, loading, error, ensureActiveOverlay]);

  // Manual search button / Enter key fallback using Geocoder
  const runTextSearch = useCallback(() => {
    const query = searchText.trim();
    const geocoder = geocoderRef.current;
    const map = mapRef.current;
    if (!query || !geocoder || !map) return;

    setSearching(true);
    geocoder.geocode({ address: query }, (results, status) => {
      setSearching(false);
      if (status !== 'OK' || !results || results.length === 0) return;
      const loc = results[0]?.geometry?.location;
      if (!loc) return;
      const lat = loc.lat();
      const lng = loc.lng();
      const km = radiusKmRef.current;
      ensureActiveOverlay(lat, lng, km);
      map.panTo({ lat, lng });
      map.setZoom(zoomForRadiusKm(km));
      const city = extractCityFromGeocode(results);
      const area = extractAreaNameFromGeocode(results) ?? query;
      setGeocodedLabel(results[0]?.formatted_address ?? query);
      onChangeRef.current({
        centerLat: roundCoord(lat),
        centerLng: roundCoord(lng),
        radiusKm: km,
        city,
        suggestedName: area,
      });
    });
  }, [searchText, ensureActiveOverlay]);

  // Quick "Use my current location" button
  const useCurrentLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const km = radiusKmRef.current;
        ensureActiveOverlay(lat, lng, km);
        mapRef.current?.panTo({ lat, lng });
        mapRef.current?.setZoom(zoomForRadiusKm(km));
        reverseGeocodeAndEmit(lat, lng, km);
      },
      () => {
        // Silently ignore denied geolocation
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, [ensureActiveOverlay, reverseGeocodeAndEmit]);

  return (
    <div className="space-y-2">
      {/* Search bar */}
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)] pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                runTextSearch();
              }
            }}
            placeholder="Search area, district, or city on Google Maps (e.g. Dubai Marina, Mussafah, Sharjah)…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-8 pr-3 py-2 text-xs text-[var(--text-main)] focus:outline-none focus:ring-2 focus:ring-violet-500"
          />
        </div>
        <button
          type="button"
          onClick={runTextSearch}
          disabled={searching || !searchText.trim() || Boolean(error)}
          className="px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-main)] disabled:opacity-50 shrink-0"
        >
          {searching ? 'Finding…' : 'Locate'}
        </button>
        <button
          type="button"
          onClick={useCurrentLocation}
          disabled={Boolean(error)}
          title="Center on my current location"
          className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)] hover:text-[var(--text-main)] disabled:opacity-50 shrink-0"
        >
          <LocateFixed className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Interactive Google Map viewport */}
      <div className="relative h-[300px] sm:h-[340px] w-full rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-main)]">
        <div ref={mapDivRef} className="w-full h-full" />

        {loading && !error && (
          <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-surface)]/80 backdrop-blur-[1px] text-xs text-[var(--text-muted)]">
            Loading Google Maps Territory Plotter…
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-[var(--bg-surface)]/95 space-y-2">
            <AlertTriangle className="w-6 h-6 text-amber-500" />
            <p className="text-xs font-semibold text-[var(--text-main)]">Google Maps unavailable</p>
            <p className="text-[11px] text-[var(--text-muted)] max-w-md">{error}</p>
            <p className="text-[11px] text-[var(--text-faint)]">
              You can still save the territory by entering Center Latitude, Longitude, and Radius below.
            </p>
          </div>
        )}

        {!loading && !error && !hasCoords && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/85 text-white px-3.5 py-1.5 text-[11px] font-medium shadow-lg flex items-center gap-1.5 whitespace-nowrap">
            <MapPin className="w-3.5 h-3.5 text-violet-300" />
            Click anywhere on the map or search above to plot territory
          </div>
        )}
      </div>

      {/* Live status hint */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] flex-wrap">
        <span className="truncate">
          {geocodedLabel
            ? `Pinned: ${geocodedLabel}`
            : hasCoords
              ? 'Drag the pin or circle to move · drag the 4 white circle handles to resize radius'
              : 'Existing tenant territories are shown in gray for reference'}
        </span>
        {hasCoords && (
          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-500/20 shrink-0">
            {(centerLat as number).toFixed(4)}, {(centerLng as number).toFixed(4)} · {clampTerritoryRadiusKm(radiusKm)} km
          </span>
        )}
      </div>
    </div>
  );
}

// ── 2. Territories Coverage Overview Map (on Territories Tab) ───────────────

interface TerritoriesOverviewMapProps {
  territories: FsmTerritory[];
  onEditTerritory: (tr: FsmTerritory) => void;
  onPlotNewAt: (lat: number, lng: number) => void;
}

export function TerritoriesOverviewMap({
  territories,
  onEditTerritory,
  onPlotNewAt,
}: TerritoriesOverviewMapProps) {
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const ctorsRef = useRef<GoogleCtors | null>(null);
  const mapRef = useRef<GMapsMap | null>(null);
  const infoWindowRef = useRef<GMapsInfoWindow | null>(null);
  const overlaysRef = useRef<Array<GMapsCircle | GMapsMarker>>([]);
  const pendingMarkerRef = useRef<GMapsMarker | null>(null);

  const onEditRef = useRef(onEditTerritory);
  onEditRef.current = onEditTerritory;
  const onPlotNewRef = useRef(onPlotNewAt);
  onPlotNewRef.current = onPlotNewAt;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingPoint, setPendingPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [selectedTerritory, setSelectedTerritory] = useState<FsmTerritory | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps()
      .then((ctors) => {
        if (cancelled) return;
        const container = mapDivRef.current;
        if (!container) return;

        ctorsRef.current = ctors;
        const map = new ctors.Map(container, {
          center: DEFAULT_UAE_CENTER,
          zoom: 9,
          zoomControl: true,
          gestureHandling: 'greedy',
          mapTypeControl: true,
          streetViewControl: false,
          fullscreenControl: true,
        });
        mapRef.current = map;
        infoWindowRef.current = new ctors.InfoWindow();

        map.addListener('click', (e) => {
          if (!e.latLng) return;
          setSelectedTerritory(null);
          infoWindowRef.current?.close();
          setPendingPoint({
            lat: roundCoord(e.latLng.lat()),
            lng: roundCoord(e.latLng.lng()),
          });
        });

        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load Google Maps.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      overlaysRef.current.forEach((o) => o.setMap(null));
      overlaysRef.current = [];
      pendingMarkerRef.current?.setMap(null);
      pendingMarkerRef.current = null;
    };
  }, []);

  // Show a temporary pin at the pending click location
  useEffect(() => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    pendingMarkerRef.current?.setMap(null);
    pendingMarkerRef.current = null;
    if (!ctors || !map || !pendingPoint) return;

    pendingMarkerRef.current = new ctors.Marker({
      map,
      position: pendingPoint,
      title: 'Click "Plot New Territory Here" to create a territory centered at this pin',
    });
  }, [pendingPoint, loading]);

  // Re-render all territory circles whenever `territories` changes
  useEffect(() => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    if (!ctors || !map) return;

    overlaysRef.current.forEach((o) => o.setMap(null));
    overlaysRef.current = [];

    const bounds = new ctors.LatLngBounds();
    let plotted = 0;

    territories.forEach((tr, idx) => {
      if (tr.centerLat === null || tr.centerLng === null) return;
      const color = territoryColorAt(idx);
      const pos = { lat: tr.centerLat, lng: tr.centerLng };
      const radiusM = territoryKmToMeters(tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM);

      const circle = new ctors.Circle({
        map,
        center: pos,
        radius: radiusM,
        strokeColor: color,
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: color,
        fillOpacity: 0.16,
        clickable: true,
      });

      const marker = new ctors.Marker({
        map,
        position: pos,
        title: `${tr.name} (${tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM} km)`,
        icon: {
          path: ctors.SymbolPath.CIRCLE,
          scale: 6,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });

      const selectThis = () => {
        setPendingPoint(null);
        setSelectedTerritory(tr);
        if (infoWindowRef.current) {
          const esc = (s: string) =>
            s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          infoWindowRef.current.setContent(
            `<div style="font-family:system-ui,sans-serif;font-size:12px;color:#0f172a;padding:2px 4px;min-width:160px">` +
              `<div style="font-weight:700;margin-bottom:2px">${esc(tr.name)}</div>` +
              `<div style="color:#475569;font-size:11px">${esc(tr.city || 'City not set')} · ${tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM} km</div>` +
              `<div style="color:#64748b;font-size:11px;margin-top:3px">${tr.technicianCount} technician(s) · ${tr.teamCount} team(s)</div>` +
              `</div>`,
          );
          infoWindowRef.current.setPosition(pos);
          infoWindowRef.current.open({ map });
        }
      };

      circle.addListener('click', selectThis);
      marker.addListener('click', selectThis);

      overlaysRef.current.push(circle, marker);
      bounds.extend(pos);
      plotted++;
    });

    if (plotted > 1) {
      map.fitBounds(bounds, 70);
    } else if (plotted === 1) {
      const only = territories.find((t) => t.centerLat !== null && t.centerLng !== null);
      if (only && only.centerLat !== null && only.centerLng !== null) {
        map.panTo({ lat: only.centerLat, lng: only.centerLng });
        map.setZoom(zoomForRadiusKm(only.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM));
      }
    }
  }, [territories, loading]);

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs">
          <MapPin className="w-4 h-4 text-violet-500 shrink-0" />
          <span className="font-bold text-[var(--text-main)]">Territory Coverage Map (Google Maps)</span>
          <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
            · Click a zone to inspect/edit, or click any point on the map to plot a new territory
          </span>
        </div>
        <div className="flex items-center gap-2">
          {selectedTerritory && (
            <button
              type="button"
              onClick={() => onEditRef.current(selectedTerritory)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-semibold"
            >
              Edit &ldquo;{selectedTerritory.name}&rdquo;
            </button>
          )}
          {pendingPoint && (
            <button
              type="button"
              onClick={() => {
                const pt = pendingPoint;
                setPendingPoint(null);
                onPlotNewRef.current(pt.lat, pt.lng);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              Plot New Territory Here ({pendingPoint.lat.toFixed(3)}, {pendingPoint.lng.toFixed(3)})
            </button>
          )}
        </div>
      </div>

      <div className="relative h-[320px] w-full bg-[var(--bg-main)]">
        <div ref={mapDivRef} className="w-full h-full" />
        {loading && !error && (
          <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-surface)]/80 text-xs text-[var(--text-muted)]">
            Loading Territory Coverage Map…
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-[var(--bg-surface)]/95 space-y-1.5">
            <AlertTriangle className="w-5 h-5 text-amber-500" />
            <p className="text-xs font-semibold text-[var(--text-main)]">Google Maps unavailable</p>
            <p className="text-[11px] text-[var(--text-muted)] max-w-md">{error}</p>
          </div>
        )}
      </div>
    </div>
  );
}
