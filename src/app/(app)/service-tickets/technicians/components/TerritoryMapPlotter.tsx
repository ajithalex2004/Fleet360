'use client';

/**
 * Interactive Google Maps Zone Plotting components for Field Service Management:
 *
 *   1. `TerritoryPlotterMap` — Embedded inside the Plot / Edit Service Zone modal.
 *      - Supports BOTH `CIRCLE` (center pin + draggable/editable Google Maps Circle)
 *        AND `POLYGON` (click-to-plot multi-point boundary + editable/draggable
 *        Google Maps Polygon with live vertex sync, Undo, and Clear).
 *      - Google Places Autocomplete search + Enter/Locate geocoder fallback +
 *        current-location shortcut.
 *      - Renders existing tenant zones (both Circle and Polygon) in faint gray
 *        for gap-free zone planning.
 *
 *   2. `TerritoriesOverviewMap` — Live Google Maps coverage overview at the top
 *      of the Zones tab displaying every active Circle & Polygon zone, clickable
 *      to inspect/edit or click open space to plot a new zone on Google Maps.
 *
 * Dynamically import with `{ ssr: false }` because `loadGoogleMaps()` touches `window`.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, Search, LocateFixed, Plus, AlertTriangle, Undo2, Trash2 } from 'lucide-react';
import {
  loadGoogleMaps,
  type GMapsAutocomplete,
  type GMapsCircle,
  type GMapsGeocoder,
  type GMapsInfoWindow,
  type GMapsMap,
  type GMapsMarker,
  type GMapsPolygon,
  type GMapsPolyline,
  type GoogleCtors,
} from '@/lib/google-maps-loader';
import type { FsmTerritory, ZoneLatLng, ZoneShape } from '@/lib/service-tickets/workforce';
import {
  DEFAULT_TERRITORY_RADIUS_KM,
  DEFAULT_UAE_CENTER,
  clampTerritoryRadiusKm,
  computePolygonAreaKm2,
  computePolygonCentroid,
  extractAreaNameFromGeocode,
  extractCityFromGeocode,
  metersToTerritoryKm,
  roundCoord,
  territoryColorAt,
  territoryKmToMeters,
  zoomForRadiusKm,
} from '@/lib/service-tickets/territory-map';

// ── 1. Interactive Zone Plotter (Circle & Polygon inside Add / Edit Zone Modal)

export interface ZoneCircleUpdate {
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  city?: string | null;
  suggestedName?: string | null;
}

export interface ZoneLocationMeta {
  city?: string | null;
  suggestedName?: string | null;
}

interface TerritoryPlotterMapProps {
  shape: ZoneShape;
  centerLat: number | null;
  centerLng: number | null;
  radiusKm: number;
  polygon: ZoneLatLng[];
  /** Other zones shown as faint reference overlays for gap-free planning. */
  existingTerritories: FsmTerritory[];
  /** Exclude the zone currently being edited from the reference layer. */
  editingTerritoryId?: string | null;
  onCircleChange: (update: ZoneCircleUpdate) => void;
  onPolygonChange: (points: ZoneLatLng[], meta?: ZoneLocationMeta) => void;
}

function serializePoints(pts: readonly ZoneLatLng[]): string {
  return pts.map((p) => `${roundCoord(p.lat)},${roundCoord(p.lng)}`).join('|');
}

export function TerritoryPlotterMap({
  shape,
  centerLat,
  centerLng,
  radiusKm,
  polygon,
  existingTerritories,
  editingTerritoryId,
  onCircleChange,
  onPolygonChange,
}: TerritoryPlotterMapProps) {
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const ctorsRef = useRef<GoogleCtors | null>(null);
  const mapRef = useRef<GMapsMap | null>(null);
  const geocoderRef = useRef<GMapsGeocoder | null>(null);
  const autocompleteRef = useRef<GMapsAutocomplete | null>(null);
  const refOverlaysRef = useRef<Array<GMapsCircle | GMapsPolygon>>([]);

  // Circle-mode overlays
  const markerRef = useRef<GMapsMarker | null>(null);
  const circleRef = useRef<GMapsCircle | null>(null);

  // Polygon-mode overlays
  const polygonRef = useRef<GMapsPolygon | null>(null);
  const polylineRef = useRef<GMapsPolyline | null>(null);
  const vertexMarkersRef = useRef<GMapsMarker[]>([]);

  // Refs to avoid stale closures inside Google Maps listeners & prevent feedback loops
  const shapeRef = useRef<ZoneShape>(shape);
  shapeRef.current = shape;
  const radiusKmRef = useRef(clampTerritoryRadiusKm(radiusKm));
  radiusKmRef.current = clampTerritoryRadiusKm(radiusKm);
  const polygonPointsRef = useRef<ZoneLatLng[]>(polygon);
  polygonPointsRef.current = polygon;
  const lastPolygonSigRef = useRef<string>('');
  const syncingCircleRef = useRef(false);
  const syncingPolygonRef = useRef(false);

  const onCircleChangeRef = useRef(onCircleChange);
  onCircleChangeRef.current = onCircleChange;
  const onPolygonChangeRef = useRef(onPolygonChange);
  onPolygonChangeRef.current = onPolygonChange;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searching, setSearching] = useState(false);
  const [geocodedLabel, setGeocodedLabel] = useState<string | null>(null);

  const hasCircleCoords =
    centerLat !== null && centerLng !== null && Number.isFinite(centerLat) && Number.isFinite(centerLng);

  const clearCircleOverlays = useCallback(() => {
    markerRef.current?.setMap(null);
    markerRef.current = null;
    circleRef.current?.setMap(null);
    circleRef.current = null;
  }, []);

  const clearPolygonOverlays = useCallback(() => {
    polygonRef.current?.setMap(null);
    polygonRef.current = null;
    polylineRef.current?.setMap(null);
    polylineRef.current = null;
    vertexMarkersRef.current.forEach((m) => m.setMap(null));
    vertexMarkersRef.current = [];
    lastPolygonSigRef.current = '';
  }, []);

  const reverseGeocodeCircle = useCallback(
    (lat: number, lng: number, nextRadiusKm: number, overrideName?: string | null) => {
      const rLat = roundCoord(lat);
      const rLng = roundCoord(lng);
      const rKm = clampTerritoryRadiusKm(nextRadiusKm);

      onCircleChangeRef.current({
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
        onCircleChangeRef.current({
          centerLat: rLat,
          centerLng: rLng,
          radiusKm: rKm,
          city,
          suggestedName: area,
        });
      });
    },
    [],
  );

  const reverseGeocodePolygonMeta = useCallback((lat: number, lng: number, nextPoints: ZoneLatLng[], overrideName?: string | null) => {
    const geocoder = geocoderRef.current;
    if (!geocoder) return;
    geocoder.geocode({ location: { lat, lng } }, (results, status) => {
      if (status !== 'OK' || !results || results.length === 0) return;
      const city = extractCityFromGeocode(results);
      const area = overrideName || extractAreaNameFromGeocode(results);
      setGeocodedLabel(results[0]?.formatted_address ?? null);
      onPolygonChangeRef.current(nextPoints, { city, suggestedName: area });
    });
  }, []);

  const ensureCircleOverlay = useCallback(
    (lat: number, lng: number, km: number) => {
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
          title: 'Drag to move zone center',
        });
        marker.addListener('dragend', () => {
          const p = marker.getPosition();
          if (!p) return;
          const nextLat = roundCoord(p.lat());
          const nextLng = roundCoord(p.lng());
          if (circleRef.current) {
            syncingCircleRef.current = true;
            circleRef.current.setCenter({ lat: nextLat, lng: nextLng });
            syncingCircleRef.current = false;
          }
          reverseGeocodeCircle(nextLat, nextLng, radiusKmRef.current);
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
          if (syncingCircleRef.current) return;
          const c = circle.getCenter();
          const r = circle.getRadius();
          if (!c || !Number.isFinite(r)) return;
          const nextKm = metersToTerritoryKm(r);
          radiusKmRef.current = nextKm;
          onCircleChangeRef.current({
            centerLat: roundCoord(c.lat()),
            centerLng: roundCoord(c.lng()),
            radiusKm: nextKm,
          });
        });

        circle.addListener('center_changed', () => {
          if (syncingCircleRef.current) return;
          const c = circle.getCenter();
          if (!c) return;
          const nextLat = roundCoord(c.lat());
          const nextLng = roundCoord(c.lng());
          if (markerRef.current) {
            markerRef.current.setPosition({ lat: nextLat, lng: nextLng });
          }
          onCircleChangeRef.current({
            centerLat: nextLat,
            centerLng: nextLng,
            radiusKm: radiusKmRef.current,
          });
        });

        circle.addListener('dragend', () => {
          const c = circle.getCenter();
          if (!c) return;
          reverseGeocodeCircle(c.lat(), c.lng(), radiusKmRef.current);
        });

        circleRef.current = circle;
      } else {
        syncingCircleRef.current = true;
        circleRef.current.setCenter(pos);
        circleRef.current.setRadius(radiusMeters);
        syncingCircleRef.current = false;
      }
    },
    [reverseGeocodeCircle],
  );

  const renderPolygonOverlays = useCallback(
    (pts: ZoneLatLng[]) => {
      const ctors = ctorsRef.current;
      const map = mapRef.current;
      if (!ctors || !map) return;

      const sig = serializePoints(pts);
      if (sig === lastPolygonSigRef.current && (pts.length < 3 || polygonRef.current)) {
        return;
      }
      lastPolygonSigRef.current = sig;

      // Clear temporary vertex markers & preview polyline
      vertexMarkersRef.current.forEach((m) => m.setMap(null));
      vertexMarkersRef.current = [];
      polylineRef.current?.setMap(null);
      polylineRef.current = null;

      if (pts.length < 3) {
        polygonRef.current?.setMap(null);
        polygonRef.current = null;

        // Show numbered pins for the first 1–2 clicks
        pts.forEach((pt, idx) => {
          const m = new ctors.Marker({
            map,
            position: pt,
            title: `Point ${idx + 1}`,
            icon: {
              path: ctors.SymbolPath.CIRCLE,
              scale: 7,
              fillColor: '#7c3aed',
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 2,
            },
          });
          vertexMarkersRef.current.push(m);
        });

        if (pts.length === 2) {
          polylineRef.current = new ctors.Polyline({
            map,
            path: pts,
            strokeColor: '#7c3aed',
            strokeOpacity: 0.9,
            strokeWeight: 2.5,
          });
        }
        return;
      }

      // 3+ points: render live editable & draggable Google Maps Polygon
      if (!polygonRef.current) {
        const poly = new ctors.Polygon({
          map,
          paths: pts,
          strokeColor: '#7c3aed',
          strokeOpacity: 0.95,
          strokeWeight: 2.5,
          fillColor: '#7c3aed',
          fillOpacity: 0.22,
          editable: true,
          draggable: true,
          zIndex: 10,
        });

        const readAndEmitPath = () => {
          if (syncingPolygonRef.current) return;
          const arr = poly.getPath().getArray();
          const updated: ZoneLatLng[] = arr.map((ll) => ({
            lat: roundCoord(ll.lat()),
            lng: roundCoord(ll.lng()),
          }));
          lastPolygonSigRef.current = serializePoints(updated);
          polygonPointsRef.current = updated;
          onPolygonChangeRef.current(updated);
        };

        const attachPathListeners = () => {
          const path = poly.getPath();
          path.addListener('set_at', readAndEmitPath);
          path.addListener('insert_at', readAndEmitPath);
          path.addListener('remove_at', readAndEmitPath);
        };
        attachPathListeners();

        poly.addListener('dragend', () => {
          readAndEmitPath();
          const c = computePolygonCentroid(polygonPointsRef.current);
          if (c) reverseGeocodePolygonMeta(c.lat, c.lng, polygonPointsRef.current);
        });

        polygonRef.current = poly;
      } else {
        syncingPolygonRef.current = true;
        polygonRef.current.setPath(pts);
        const path = polygonRef.current.getPath();
        const readAndEmitPath = () => {
          if (syncingPolygonRef.current) return;
          const arr = polygonRef.current?.getPath().getArray() ?? [];
          const updated: ZoneLatLng[] = arr.map((ll) => ({
            lat: roundCoord(ll.lat()),
            lng: roundCoord(ll.lng()),
          }));
          lastPolygonSigRef.current = serializePoints(updated);
          polygonPointsRef.current = updated;
          onPolygonChangeRef.current(updated);
        };
        path.addListener('set_at', readAndEmitPath);
        path.addListener('insert_at', readAndEmitPath);
        path.addListener('remove_at', readAndEmitPath);
        syncingPolygonRef.current = false;
      }
    },
    [reverseGeocodePolygonMeta],
  );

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

        const polyCentroid = polygonPointsRef.current.length > 0
          ? computePolygonCentroid(polygonPointsRef.current)
          : null;
        const initialCenter =
          shapeRef.current === 'POLYGON' && polyCentroid
            ? polyCentroid
            : hasCircleCoords
              ? { lat: centerLat as number, lng: centerLng as number }
              : DEFAULT_UAE_CENTER;
        const initialZoom =
          shapeRef.current === 'POLYGON' && polygonPointsRef.current.length >= 3
            ? 12
            : hasCircleCoords
              ? zoomForRadiusKm(radiusKmRef.current)
              : 10;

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

        // Draw subtle gray reference overlays for existing tenant zones (Circle + Polygon)
        refOverlaysRef.current.forEach((o) => o.setMap(null));
        refOverlaysRef.current = [];
        for (const tr of existingTerritories) {
          if (editingTerritoryId && tr.id === editingTerritoryId) continue;
          if (Array.isArray(tr.polygon) && tr.polygon.length >= 3) {
            const refPoly = new ctors.Polygon({
              map,
              paths: tr.polygon,
              strokeColor: '#64748b',
              strokeOpacity: 0.55,
              strokeWeight: 1.5,
              fillColor: '#64748b',
              fillOpacity: 0.08,
              clickable: false,
              zIndex: 1,
            });
            refOverlaysRef.current.push(refPoly);
          } else if (tr.centerLat !== null && tr.centerLng !== null) {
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
        }

        // Initial shape overlay
        if (shapeRef.current === 'POLYGON') {
          if (polygonPointsRef.current.length > 0) {
            renderPolygonOverlays(polygonPointsRef.current);
            if (polygonPointsRef.current.length >= 3) {
              const b = new ctors.LatLngBounds();
              polygonPointsRef.current.forEach((p) => b.extend(p));
              map.fitBounds(b, 50);
            }
          }
        } else if (hasCircleCoords) {
          ensureCircleOverlay(centerLat as number, centerLng as number, radiusKmRef.current);
        }

        // Map click handler — respects active shape mode (`CIRCLE` vs `POLYGON`)
        map.addListener('click', (e) => {
          if (!e.latLng) return;
          const lat = roundCoord(e.latLng.lat());
          const lng = roundCoord(e.latLng.lng());

          if (shapeRef.current === 'POLYGON') {
            const nextPoints = [...polygonPointsRef.current, { lat, lng }];
            polygonPointsRef.current = nextPoints;
            renderPolygonOverlays(nextPoints);
            onPolygonChangeRef.current(nextPoints);
            if (nextPoints.length === 1) {
              reverseGeocodePolygonMeta(lat, lng, nextPoints);
            }
          } else {
            ensureCircleOverlay(lat, lng, radiusKmRef.current);
            map.panTo({ lat, lng });
            reverseGeocodeCircle(lat, lng, radiusKmRef.current);
          }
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
            if (place.formatted_address) setGeocodedLabel(place.formatted_address);
            if (place.name) setSearchText(place.name);

            if (shapeRef.current === 'POLYGON') {
              map.panTo({ lat, lng });
              map.setZoom(13);
              reverseGeocodePolygonMeta(lat, lng, polygonPointsRef.current, place.name ?? null);
            } else {
              const km = radiusKmRef.current;
              ensureCircleOverlay(lat, lng, km);
              map.panTo({ lat, lng });
              map.setZoom(zoomForRadiusKm(km));
              reverseGeocodeCircle(lat, lng, km, place.name ?? null);
            }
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
      clearCircleOverlays();
      clearPolygonOverlays();
    };
    // Bootstrap once per modal open; subsequent prop & shape updates run below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // React to Shape switch (`CIRCLE` <-> `POLYGON`) and prop updates cleanly
  useEffect(() => {
    if (loading || error) return;

    if (shape === 'POLYGON') {
      clearCircleOverlays();
      renderPolygonOverlays(polygon);
      return;
    }

    // Circle mode
    clearPolygonOverlays();
    if (!hasCircleCoords) return;
    const lat = centerLat as number;
    const lng = centerLng as number;
    const km = clampTerritoryRadiusKm(radiusKm);

    if (!circleRef.current) {
      ensureCircleOverlay(lat, lng, km);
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
      syncingCircleRef.current = true;
      if (centerMoved) {
        circleRef.current.setCenter({ lat, lng });
        markerRef.current?.setPosition({ lat, lng });
        mapRef.current?.panTo({ lat, lng });
      }
      if (radiusChanged) {
        circleRef.current.setRadius(targetRadiusM);
      }
      syncingCircleRef.current = false;
    }
  }, [
    shape,
    centerLat,
    centerLng,
    radiusKm,
    polygon,
    hasCircleCoords,
    loading,
    error,
    clearCircleOverlays,
    clearPolygonOverlays,
    ensureCircleOverlay,
    renderPolygonOverlays,
  ]);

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
      const city = extractCityFromGeocode(results);
      const area = extractAreaNameFromGeocode(results) ?? query;
      setGeocodedLabel(results[0]?.formatted_address ?? query);

      if (shapeRef.current === 'POLYGON') {
        map.panTo({ lat, lng });
        map.setZoom(13);
        onPolygonChangeRef.current(polygonPointsRef.current, { city, suggestedName: area });
      } else {
        const km = radiusKmRef.current;
        ensureCircleOverlay(lat, lng, km);
        map.panTo({ lat, lng });
        map.setZoom(zoomForRadiusKm(km));
        onCircleChangeRef.current({
          centerLat: roundCoord(lat),
          centerLng: roundCoord(lng),
          radiusKm: km,
          city,
          suggestedName: area,
        });
      }
    });
  }, [searchText, ensureCircleOverlay]);

  const useCurrentLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (shapeRef.current === 'POLYGON') {
          mapRef.current?.panTo({ lat, lng });
          mapRef.current?.setZoom(13);
        } else {
          const km = radiusKmRef.current;
          ensureCircleOverlay(lat, lng, km);
          mapRef.current?.panTo({ lat, lng });
          mapRef.current?.setZoom(zoomForRadiusKm(km));
          reverseGeocodeCircle(lat, lng, km);
        }
      },
      () => {
        // Ignore denied geolocation
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, [ensureCircleOverlay, reverseGeocodeCircle]);

  const undoPolygonPoint = () => {
    if (polygon.length === 0) return;
    const next = polygon.slice(0, -1);
    onPolygonChange(next);
  };

  const clearPolygon = () => {
    if (polygon.length === 0) return;
    onPolygonChange([]);
  };

  const areaKm2 = shape === 'POLYGON' ? computePolygonAreaKm2(polygon) : 0;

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
            Loading Google Maps Zone Plotter…
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center bg-[var(--bg-surface)]/95 space-y-2">
            <AlertTriangle className="w-6 h-6 text-amber-500" />
            <p className="text-xs font-semibold text-[var(--text-main)]">Google Maps unavailable</p>
            <p className="text-[11px] text-[var(--text-muted)] max-w-md">{error}</p>
            <p className="text-[11px] text-[var(--text-faint)]">
              {shape === 'CIRCLE'
                ? 'You can still save the Circle zone by entering Center Latitude, Longitude, and Radius below.'
                : 'Enable Google Maps API key to plot polygon boundary vertices directly on the map.'}
            </p>
          </div>
        )}

        {/* Polygon quick map controls (Undo / Clear) */}
        {!loading && !error && shape === 'POLYGON' && polygon.length > 0 && (
          <div className="absolute top-3 right-3 flex items-center gap-1.5">
            <button
              type="button"
              onClick={undoPolygonPoint}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900/85 hover:bg-slate-900 text-white text-[11px] font-semibold shadow-md"
            >
              <Undo2 className="w-3 h-3" /> Undo Point
            </button>
            <button
              type="button"
              onClick={clearPolygon}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-600 text-white text-[11px] font-semibold shadow-md"
            >
              <Trash2 className="w-3 h-3" /> Clear
            </button>
          </div>
        )}

        {/* Guided pill when user hasn't finished plotting */}
        {!loading && !error && shape === 'CIRCLE' && !hasCircleCoords && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/85 text-white px-3.5 py-1.5 text-[11px] font-medium shadow-lg flex items-center gap-1.5 whitespace-nowrap">
            <MapPin className="w-3.5 h-3.5 text-violet-300" />
            Click anywhere on the map or search above to pin Circle zone
          </div>
        )}
        {!loading && !error && shape === 'POLYGON' && polygon.length < 3 && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/85 text-white px-3.5 py-1.5 text-[11px] font-medium shadow-lg flex items-center gap-1.5 whitespace-nowrap">
            <MapPin className="w-3.5 h-3.5 text-violet-300" />
            {polygon.length === 0
              ? 'Click on Google Maps to plot polygon corners (minimum 3 points)'
              : `${polygon.length}/3 points plotted — click ${3 - polygon.length} more point${3 - polygon.length === 1 ? '' : 's'} to form polygon`}
          </div>
        )}
      </div>

      {/* Live status bar */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] flex-wrap">
        <span className="truncate">
          {shape === 'POLYGON'
            ? polygon.length >= 3
              ? 'Drag any white corner handle to reshape · drag mid-edge handles to add corners · click outside to append'
              : geocodedLabel
                ? `Area: ${geocodedLabel} · click corners on the map to trace the zone boundary`
                : 'Existing zones are shown in gray · click corners on the map to draw a custom Polygon zone'
            : geocodedLabel
              ? `Pinned: ${geocodedLabel}`
              : hasCircleCoords
                ? 'Drag the pin or circle to move · drag the 4 white circle handles to resize radius'
                : 'Existing zones are shown in gray for reference'}
        </span>

        {shape === 'CIRCLE' && hasCircleCoords && (
          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-500/20 shrink-0">
            Circle · {(centerLat as number).toFixed(4)}, {(centerLng as number).toFixed(4)} · {clampTerritoryRadiusKm(radiusKm)} km
          </span>
        )}
        {shape === 'POLYGON' && (
          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-500/20 shrink-0">
            Polygon · {polygon.length} {polygon.length === 1 ? 'point' : 'points'}
            {polygon.length >= 3 ? ` · ~${areaKm2} km²` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

// ── 2. Zones Coverage Overview Map (on Zones Tab) ───────────────────────────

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
  const overlaysRef = useRef<Array<GMapsCircle | GMapsPolygon | GMapsMarker>>([]);
  const pendingMarkerRef = useRef<GMapsMarker | null>(null);

  const onEditRef = useRef(onEditTerritory);
  onEditRef.current = onEditTerritory;
  const onPlotNewRef = useRef(onPlotNewAt);
  onPlotNewRef.current = onPlotNewAt;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingPoint, setPendingPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [selectedZone, setSelectedZone] = useState<FsmTerritory | null>(null);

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
          setSelectedZone(null);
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

  // Show temporary pin at pending click location
  useEffect(() => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    pendingMarkerRef.current?.setMap(null);
    pendingMarkerRef.current = null;
    if (!ctors || !map || !pendingPoint) return;

    pendingMarkerRef.current = new ctors.Marker({
      map,
      position: pendingPoint,
      title: 'Click "Plot New Zone Here" to create a zone centered at this pin',
    });
  }, [pendingPoint, loading]);

  // Re-render all Circle & Polygon zones whenever `territories` changes
  useEffect(() => {
    const ctors = ctorsRef.current;
    const map = mapRef.current;
    if (!ctors || !map) return;

    overlaysRef.current.forEach((o) => o.setMap(null));
    overlaysRef.current = [];

    const bounds = new ctors.LatLngBounds();
    let plotted = 0;

    territories.forEach((tr, idx) => {
      const color = territoryColorAt(idx);
      const isPoly = Array.isArray(tr.polygon) && tr.polygon.length >= 3;
      const centroid = isPoly ? computePolygonCentroid(tr.polygon) : null;
      const anchor =
        tr.centerLat !== null && tr.centerLng !== null
          ? { lat: tr.centerLat, lng: tr.centerLng }
          : centroid;

      if (!isPoly && !anchor) return;

      const shapeDesc = isPoly
        ? `Polygon · ${tr.polygon!.length} pts · ~${computePolygonAreaKm2(tr.polygon)} km²`
        : `Circle · ${tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM} km radius`;

      const selectThis = () => {
        setPendingPoint(null);
        setSelectedZone(tr);
        if (infoWindowRef.current && anchor) {
          const esc = (s: string) =>
            s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          infoWindowRef.current.setContent(
            `<div style="font-family:system-ui,sans-serif;font-size:12px;color:#0f172a;padding:2px 4px;min-width:175px">` +
              `<div style="font-weight:700;margin-bottom:2px">${esc(tr.name)}</div>` +
              `<div style="color:#475569;font-size:11px">${esc(tr.city || 'City not set')} · ${esc(shapeDesc)}</div>` +
              `<div style="color:#64748b;font-size:11px;margin-top:3px">${tr.technicianCount} technician(s) · ${tr.teamCount} team(s)</div>` +
              `</div>`,
          );
          infoWindowRef.current.setPosition(anchor);
          infoWindowRef.current.open({ map });
        }
      };

      if (isPoly) {
        const poly = new ctors.Polygon({
          map,
          paths: tr.polygon!,
          strokeColor: color,
          strokeOpacity: 0.9,
          strokeWeight: 2,
          fillColor: color,
          fillOpacity: 0.18,
          clickable: true,
        });
        poly.addListener('click', selectThis);
        overlaysRef.current.push(poly);
        tr.polygon!.forEach((pt) => bounds.extend(pt));
      } else if (anchor) {
        const circle = new ctors.Circle({
          map,
          center: anchor,
          radius: territoryKmToMeters(tr.radiusKm ?? DEFAULT_TERRITORY_RADIUS_KM),
          strokeColor: color,
          strokeOpacity: 0.9,
          strokeWeight: 2,
          fillColor: color,
          fillOpacity: 0.16,
          clickable: true,
        });
        circle.addListener('click', selectThis);
        overlaysRef.current.push(circle);
        bounds.extend(anchor);
      }

      if (anchor) {
        const marker = new ctors.Marker({
          map,
          position: anchor,
          title: `${tr.name} (${shapeDesc})`,
          icon: {
            path: ctors.SymbolPath.CIRCLE,
            scale: 6,
            fillColor: color,
            fillOpacity: 1,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
        });
        marker.addListener('click', selectThis);
        overlaysRef.current.push(marker);
      }
      plotted++;
    });

    if (plotted > 1) {
      map.fitBounds(bounds, 70);
    } else if (plotted === 1 && !bounds.isEmpty()) {
      const only = territories.find(
        (t) => (t.polygon && t.polygon.length >= 3) || (t.centerLat !== null && t.centerLng !== null),
      );
      if (only?.polygon && only.polygon.length >= 3) {
        map.fitBounds(bounds, 70);
      } else if (only && only.centerLat !== null && only.centerLng !== null) {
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
          <span className="font-bold text-[var(--text-main)]">Service Zones Coverage Map (Google Maps)</span>
          <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
            · Click a zone to inspect/edit, or click any point on the map to plot a new zone
          </span>
        </div>
        <div className="flex items-center gap-2">
          {selectedZone && (
            <button
              type="button"
              onClick={() => onEditRef.current(selectedZone)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-semibold"
            >
              Edit &ldquo;{selectedZone.name}&rdquo;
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
              Plot New Zone Here ({pendingPoint.lat.toFixed(3)}, {pendingPoint.lng.toFixed(3)})
            </button>
          )}
        </div>
      </div>

      <div className="relative h-[320px] w-full bg-[var(--bg-main)]">
        <div ref={mapDivRef} className="w-full h-full" />
        {loading && !error && (
          <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-surface)]/80 text-xs text-[var(--text-muted)]">
            Loading Service Zones Coverage Map…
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
