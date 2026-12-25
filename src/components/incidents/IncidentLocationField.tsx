'use client';
/**
 * Location input for incident and emergency forms: free text, plus a point
 * from the reporter's device GPS ("Use current location") or a pin on Google
 * Maps ("Pick on map") or, where the form allows it, one of the tenant's saved
 * geofences ("Pick geofence") or typed coordinates. The point is optional; typing a place is still enough.
 * Used by the Report Incident form, the bus-ops driver incident form and the
 * Emergency Calls new-call form.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, Hexagon, Keyboard, MapPin, X } from 'lucide-react';
import GoogleMapPickerModal, { type PickedLocation } from '@/components/logistics/GoogleMapPickerModal';
import { loadGoogleMaps } from '@/lib/google-maps-loader';

export interface IncidentPoint {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: 'GPS' | 'MAP' | 'GEOFENCE' | 'TYPED';
  /** Name of the picked geofence, when source is GEOFENCE. */
  placeName?: string;
}

/** A saved geofence or zone, as GET /api/incidents/map?only=places returns it. */
export interface GeofenceOption {
  id: string; name: string; type: string; address: string | null;
  center: { lat: number; lng: number }; radiusM: number | null;
}

export function pointSourceLabel(p: { source?: string | null; accuracyM?: number | null; placeName?: string }): string {
  if (p.source === 'GPS') return `GPS${p.accuracyM != null ? ` ±${Math.round(p.accuracyM)} m` : ''}`;
  if (p.source === 'GEOFENCE') return p.placeName ? `Geofence: ${p.placeName}` : 'Geofence';
  if (p.source === 'TYPED') return 'Typed coordinates';
  return 'Map pin';
}

const PLACE_TYPE_LABEL: Record<string, string> = {
  OPERATIONAL_ZONE: 'Operational zones', GEOFENCE: 'Geofences', DEPOT: 'Depots', GARAGE: 'Garages',
  WAREHOUSE: 'Warehouses', STOP: 'Stops',
};
const placeTypeLabel = (t: string) => PLACE_TYPE_LABEL[t] ?? t.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());

export function formatPoint(p: { latitude: number; longitude: number }): string {
  return `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`;
}

export function mapsUrl(p: { latitude: number; longitude: number }): string {
  return `https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`;
}

/** "25.2048, 55.2708", or the two numbers from separate boxes; null when it is not a real point. */
export function parseTypedPoint(lat: string, lng: string): { latitude: number; longitude: number } | null {
  const parts = (lng.trim() ? [lat, lng] : lat.split(/[\s,;]+/)).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const [a, b] = parts.map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { latitude: a, longitude: b };
}

function geolocationError(err: GeolocationPositionError | null): string {
  if (!err) return 'This browser cannot share its location.';
  if (err.code === err.PERMISSION_DENIED) return 'Location permission was denied. Allow location for this site, or pick the point on the map.';
  if (err.code === err.TIMEOUT) return 'Getting your location took too long. Try again, or pick the point on the map.';
  return 'Your location is not available right now. Try again, or pick the point on the map.';
}

/** Best-effort address for a GPS fix; null when Google Maps is not configured or finds nothing. */
async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const g = await loadGoogleMaps();
    const geocoder = new g.Geocoder();
    return await new Promise<string | null>(resolve => {
      geocoder.geocode({ location: { lat, lng } }, (results, status) => {
        resolve(status === 'OK' && results?.[0]?.formatted_address ? results[0].formatted_address : null);
      });
    });
  } catch {
    return null;
  }
}

export default function IncidentLocationField({
  text, point, onTextChange, onPointChange, inputClassName,
  placeholder = 'Where did it occur?', pickerTitle = 'Pick the incident location', required = false,
  allowGeofence = false, allowCoordinates = false,
}: {
  text: string;
  point: IncidentPoint | null;
  onTextChange: (text: string) => void;
  onPointChange: (point: IncidentPoint | null) => void;
  inputClassName: string;
  placeholder?: string;
  pickerTitle?: string;
  required?: boolean;
  /** Offer "Pick geofence" (reads /api/incidents/map, so only on Incidents forms). */
  allowGeofence?: boolean;
  /** Offer "Type coordinates". */
  allowCoordinates?: boolean;
}) {
  const [typing, setTyping] = useState(false);
  const [typedLat, setTypedLat] = useState('');
  const [typedLng, setTypedLng] = useState('');
  const [geofences, setGeofences] = useState<GeofenceOption[] | null>(null);
  const [choosingFence, setChoosingFence] = useState(false);
  const [locating, setLocating] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  // Text we filled in from the point (not typed), so a new point may replace it.
  const [autoText, setAutoText] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const fillText = (value: string | null) => {
    if (!value) return;
    if (!text.trim() || text === autoText) {
      onTextChange(value);
      setAutoText(value);
    }
  };

  function useCurrentLocation() {
    setError('');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(geolocationError(null));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async pos => {
        const p: IncidentPoint = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyM: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
          source: 'GPS',
        };
        onPointChange(p);
        fillText((await reverseGeocode(p.latitude, p.longitude)) ?? formatPoint(p));
        setLocating(false);
      },
      err => { setError(geolocationError(err)); setLocating(false); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }

  function onPick(loc: PickedLocation) {
    setPicking(false);
    setError('');
    const p: IncidentPoint = { latitude: loc.lat, longitude: loc.lng, accuracyM: null, source: 'MAP' };
    onPointChange(p);
    fillText(loc.address || loc.name || formatPoint(p));
  }

  function applyTyped() {
    const t = parseTypedPoint(typedLat, typedLng);
    if (!t) { setError('Enter a latitude from -90 to 90 and a longitude from -180 to 180, for example 25.2048 and 55.2708.'); return; }
    setError('');
    const p: IncidentPoint = { ...t, accuracyM: null, source: 'TYPED' };
    onPointChange(p);
    fillText(formatPoint(p));
    setTyping(false); setTypedLat(''); setTypedLng('');
  }
  // Enter in these boxes sets the point; it must not submit the form around them.
  const onTypedKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); applyTyped(); } };

  async function openGeofences() {
    setError('');
    setChoosingFence(true);
    if (geofences) return;
    try {
      const res = await fetch('/api/incidents/map?only=places', { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error ?? 'Could not load the geofences.'); setChoosingFence(false); return; }
      setGeofences(d.places ?? []);
    } catch {
      setError('Could not load the geofences.');
      setChoosingFence(false);
    }
  }

  function onPickGeofence(id: string) {
    const g = geofences?.find(x => x.id === id);
    if (!g) return;
    setChoosingFence(false);
    onPointChange({ latitude: g.center.lat, longitude: g.center.lng, accuracyM: g.radiusM != null ? Math.round(g.radiusM) : null, source: 'GEOFENCE', placeName: g.name });
    // A picked geofence names the place better than a geocoded address, so it replaces our own filled-in text.
    const label = g.address ? `${g.name}, ${g.address}` : g.name;
    if (!text.trim() || text === autoText) { onTextChange(label); setAutoText(label); }
  }

  const fenceGroups = (geofences ?? []).reduce<Record<string, GeofenceOption[]>>((acc, g) => {
    (acc[g.type] ??= []).push(g);
    return acc;
  }, {});

  function clearPoint() {
    onPointChange(null);
    if (autoText && text === autoText) onTextChange('');
    setAutoText(null);
  }

  const btn = 'inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:border-[var(--border-strong)] disabled:opacity-50 transition-colors';

  return (
    <div className="space-y-2">
      <input value={text} onChange={e => { onTextChange(e.target.value); setAutoText(null); }}
        placeholder={placeholder} required={required} className={inputClassName} />

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={useCurrentLocation} disabled={locating}>
          <Crosshair className="w-3.5 h-3.5" /> {locating ? 'Getting location…' : 'Use current location'}
        </button>
        <button type="button" className={btn} onClick={() => setPicking(true)}>
          <MapPin className="w-3.5 h-3.5" /> Pick on map
        </button>
        {allowGeofence && (
          <button type="button" className={btn} onClick={() => void openGeofences()}>
            <Hexagon className="w-3.5 h-3.5" /> Pick geofence
          </button>
        )}
        {allowCoordinates && (
          <button type="button" className={btn} onClick={() => setTyping(t => !t)} aria-expanded={typing}>
            <Keyboard className="w-3.5 h-3.5" /> Type coordinates
          </button>
        )}
      </div>

      {typing && (
        <div className="flex items-center gap-2">
          <input value={typedLat} onChange={e => setTypedLat(e.target.value)} onKeyDown={onTypedKey} aria-label="Latitude"
            placeholder="Latitude" className={inputClassName} />
          <input value={typedLng} onChange={e => setTypedLng(e.target.value)} onKeyDown={onTypedKey} aria-label="Longitude"
            placeholder="Longitude" className={inputClassName} />
          <button type="button" className={btn} onClick={applyTyped}>Set</button>
        </div>
      )}

      {choosingFence && (
        <div className="flex items-center gap-2">
          {geofences === null ? (
            <span className="text-xs text-[var(--text-muted)]">Loading geofences…</span>
          ) : geofences.length === 0 ? (
            <span className="text-xs text-[var(--text-muted)]">No geofences or zones are set up yet.</span>
          ) : (
            <select autoFocus defaultValue="" onChange={e => onPickGeofence(e.target.value)} className={inputClassName}>
              <option value="" disabled>Choose a geofence or zone…</option>
              {Object.entries(fenceGroups).sort(([a], [b]) => placeTypeLabel(a).localeCompare(placeTypeLabel(b))).map(([type, list]) => (
                <optgroup key={type} label={placeTypeLabel(type)}>
                  {list.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                </optgroup>
              ))}
            </select>
          )}
          <button type="button" onClick={() => setChoosingFence(false)} className="text-[var(--text-muted)] hover:text-[var(--text-main)]" aria-label="Close geofence list">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {point && (
        <div className="flex items-center gap-2 text-xs rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-emerald-200">
          <MapPin className="w-3.5 h-3.5 shrink-0" />
          <a href={mapsUrl(point)} target="_blank" rel="noreferrer" className="font-mono hover:underline">{formatPoint(point)}</a>
          <span className="text-emerald-300/80">
            · {pointSourceLabel(point)}
          </span>
          <button type="button" onClick={clearPoint} className="ml-auto text-emerald-300 hover:text-white" aria-label="Remove point">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && <p className="text-amber-300 text-xs">{error}</p>}

      {/* Portalled to <body>: inside the report <form>, the picker's own
          buttons and its search box (Enter) would submit the report. */}
      {mounted && createPortal(<GoogleMapPickerModal
        open={picking}
        title={pickerTitle}
        initial={point ? { lat: point.latitude, lng: point.longitude, label: text || undefined } : null}
        initialSearchQuery={!point && text.trim() ? text.trim() : undefined}
        onClose={() => setPicking(false)}
        onPick={onPick}
      />, document.body)}
    </div>
  );
}
