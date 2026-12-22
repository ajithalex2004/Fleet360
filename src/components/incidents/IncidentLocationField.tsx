'use client';
/**
 * Location input for incident and emergency forms: free text, plus a point
 * from the reporter's device GPS ("Use current location") or a pin on Google
 * Maps ("Pick on map"). The point is optional; typing a place is still enough.
 * Used by the Report Incident form, the bus-ops driver incident form and the
 * Emergency Response new-call form.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, MapPin, X } from 'lucide-react';
import GoogleMapPickerModal, { type PickedLocation } from '@/components/logistics/GoogleMapPickerModal';
import { loadGoogleMaps } from '@/lib/google-maps-loader';

export interface IncidentPoint {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: 'GPS' | 'MAP';
}

export function formatPoint(p: { latitude: number; longitude: number }): string {
  return `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`;
}

export function mapsUrl(p: { latitude: number; longitude: number }): string {
  return `https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`;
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
}: {
  text: string;
  point: IncidentPoint | null;
  onTextChange: (text: string) => void;
  onPointChange: (point: IncidentPoint | null) => void;
  inputClassName: string;
  placeholder?: string;
  pickerTitle?: string;
  required?: boolean;
}) {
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
      </div>

      {point && (
        <div className="flex items-center gap-2 text-xs rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-emerald-200">
          <MapPin className="w-3.5 h-3.5 shrink-0" />
          <a href={mapsUrl(point)} target="_blank" rel="noreferrer" className="font-mono hover:underline">{formatPoint(point)}</a>
          <span className="text-emerald-300/80">
            · {point.source === 'GPS' ? `GPS${point.accuracyM != null ? ` ±${point.accuracyM} m` : ''}` : 'Map pin'}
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
