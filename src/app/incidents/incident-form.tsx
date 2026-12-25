'use client';
/**
 * The incident's fields (IMS guide 1.1 Create Incident, 1.2.1 Modify
 * Incident), shared by the Report Incident window and the Modify form, so
 * both always offer the same ones.
 */
import React, { useEffect, useMemo, useState } from 'react';
import IncidentLocationField, { type IncidentPoint } from '@/components/incidents/IncidentLocationField';
import { INCIDENT_SOURCES } from '@/lib/incidents/source';
import { fromZonedInput, toZonedInput } from '@/lib/incidents/incident-date';
import { pathTouchesZone } from '@/lib/planning/zone';
import { useIncidentTypes } from './use-incident-types';
import { useIncidentPrefs } from './prefs';

export const TYPE_ICON: Record<string, string> = {
  ACCIDENT: '💥', BREAKDOWN: '🔧', DELAY: '⏱️', MEDICAL: '🚑', PASSENGER_COMPLAINT: '📢', OTHER: '⚠️',
};
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export const SEVERITY_ICON: Record<string, string> = { CRITICAL: '🔴', HIGH: '🟠', MEDIUM: '🟡', LOW: '🟢' };

export interface IncidentFormValues {
  incidentType: string; severity: string; description: string; location: string;
  /** ISO time; `dateInput` is what the user typed instead, in their time zone. */
  incidentDate: string; dateInput: string | null;
  incidentSource: string; callerMobile: string; contactName: string; contactNumber: string; remarks: string;
  vehicleTypeId: string;
  /** AUTO, OUTSIDE or an Operational Zone's id (src/lib/incidents/zone.ts). */
  zone: string;
  point: IncidentPoint | null;
}

export function newIncidentValues(): IncidentFormValues {
  return {
    incidentType: 'ACCIDENT', severity: 'MEDIUM', description: '', location: '',
    incidentDate: new Date().toISOString(), dateInput: null,
    incidentSource: 'CONTROL_ROOM', callerMobile: '', contactName: '', contactNumber: '', remarks: '',
    vehicleTypeId: '', zone: 'AUTO', point: null,
  };
}

/** The incident as GET /api/incidents/:id returns it. */
export interface StoredIncident {
  incident_type: string; severity: string; description: string | null; location: string | null; incident_date: string;
  incident_source?: string | null; caller_mobile?: string | null;
  contact_name?: string | null; contact_number?: string | null; remarks?: string | null; requested_vehicle_type_id?: string | null;
  latitude?: number | null; longitude?: number | null; location_accuracy_m?: number | null; location_source?: IncidentPoint['source'] | null;
  in_zone?: boolean | null; zone_place_id?: string | null;
}

export function valuesOf(i: StoredIncident): IncidentFormValues {
  const point: IncidentPoint | null = i.latitude != null && i.longitude != null
    ? { latitude: i.latitude, longitude: i.longitude, accuracyM: i.location_accuracy_m ?? null, source: i.location_source ?? 'MAP' } : null;
  return {
    incidentType: i.incident_type, severity: i.severity, description: i.description ?? '', location: i.location ?? '',
    incidentDate: i.incident_date, dateInput: null,
    incidentSource: i.incident_source ?? '', callerMobile: i.caller_mobile ?? '',
    contactName: i.contact_name ?? '', contactNumber: i.contact_number ?? '', remarks: i.remarks ?? '',
    vehicleTypeId: i.requested_vehicle_type_id ?? '',
    zone: i.zone_place_id ?? (i.in_zone === false ? 'OUTSIDE' : 'AUTO'), point,
  };
}

/** The request body, or what is still wrong. */
export function toRequest(v: IncidentFormValues, timeZone: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const when = v.dateInput === null ? new Date(v.incidentDate) : fromZonedInput(v.dateInput, timeZone);
  if (!when || Number.isNaN(when.getTime())) return { ok: false, error: 'Enter the incident date and time' };
  if (!v.location.trim() && !v.point) return { ok: false, error: 'Enter the location, or pick a point' };
  if (v.incidentSource === 'PUBLIC' && !v.callerMobile.trim()) return { ok: false, error: 'Enter the public caller\u2019s mobile number' };
  const { point } = v;
  return {
    ok: true,
    body: {
      incidentType: v.incidentType, severity: v.severity, description: v.description, location: v.location,
      incidentSource: v.incidentSource, callerMobile: v.callerMobile, contactName: v.contactName, contactNumber: v.contactNumber,
      remarks: v.remarks, vehicleTypeId: v.vehicleTypeId, zone: v.zone,
      incidentDate: when.toISOString(),
      latitude: point?.latitude ?? null, longitude: point?.longitude ?? null,
      ...(point ? { locationAccuracyM: point.accuracyM, locationSource: point.source } : {}),
    },
  };
}

interface Zone {
  id: string; name: string; type: string; shape: string;
  center: { lat: number; lng: number }; radiusM: number | null; polygon: Array<{ lat: number; lng: number }> | null;
}

/** The tenant's Operational Zones, null while loading. */
function useZones(): Zone[] | null {
  const [zones, setZones] = useState<Zone[] | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/incidents/map?only=places', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setZones((d?.places ?? []).filter((p: Zone) => p.type === 'OPERATIONAL_ZONE' && p.shape !== 'POINT')); })
      .catch(() => { if (live) setZones([]); });
    return () => { live = false; };
  }, []);
  return zones;
}

function zoneAt(point: IncidentPoint, zones: readonly Zone[]): Zone | undefined {
  const p = [{ lat: point.latitude, lng: point.longitude }];
  return zones.find((z) => (z.polygon
    ? pathTouchesZone(p, { shape: 'POLYGON', polygon: z.polygon })
    : z.radiusM != null && pathTouchesZone(p, { shape: 'CIRCLE', centerLat: z.center.lat, centerLng: z.center.lng, radiusM: z.radiusM })));
}

const input = 'w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] placeholder-[var(--text-faint)] focus:outline-none focus:border-red-500/40';

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs text-[var(--text-muted)]">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-[var(--text-faint)]">{hint}</span>}
    </label>
  );
}

export function IncidentFields({ values: v, onChange, vehicleTypes }: {
  values: IncidentFormValues; onChange: (patch: Partial<IncidentFormValues>) => void;
  vehicleTypes: ReadonlyArray<{ id: string; name: string }>;
}) {
  const { effectiveTimeZone: tz } = useIncidentPrefs();
  const types = useIncidentTypes();
  const zones = useZones();
  // Fixed when the form opens: a bound that moved on every render would restart the picker.
  const [latest] = useState(() => new Date());
  const auto = useMemo(() => {
    if (!v.point) return 'Automatic (no map point)';
    if (!zones) return 'Automatic';
    return `Automatic: ${zoneAt(v.point, zones)?.name ?? 'outside all zones'}`;
  }, [v.point, zones]);
  const set = (k: keyof IncidentFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    onChange({ [k]: e.target.value });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Incident type">
          <select value={v.incidentType} onChange={set('incidentType')} className={input}>
            {!types.some((t) => t.code === v.incidentType) && <option value={v.incidentType}>{v.incidentType.replace(/_/g, ' ')}</option>}
            {types.map((t) => <option key={t.code} value={t.code}>{TYPE_ICON[t.code] ?? '⚠️'} {t.name}</option>)}
          </select>
        </Field>
        <Field label="Severity">
          <select value={v.severity} onChange={set('severity')} className={input}>
            {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_ICON[s]} {s}</option>)}
          </select>
        </Field>
        <Field label="Incident date and time *" hint={`Time zone: ${tz}`}>
          <input type="datetime-local" required value={v.dateInput ?? toZonedInput(v.incidentDate, tz)} max={toZonedInput(latest, tz)}
            onChange={set('dateInput')} className={input} />
        </Field>
        <Field label="Incident source">
          <select value={v.incidentSource} onChange={set('incidentSource')} className={input}>
            {!v.incidentSource && <option value="">Not recorded</option>}
            {INCIDENT_SOURCES.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
          </select>
        </Field>
      </div>

      <div className="space-y-1">
        <span className="block text-xs text-[var(--text-muted)]">Location *</span>
        <IncidentLocationField text={v.location} point={v.point} allowGeofence allowCoordinates
          onTextChange={(location) => onChange({ location })} onPointChange={(point) => onChange({ point })} inputClassName={input} />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Zone" hint="Sets which response time target applies">
          <select value={v.zone} onChange={set('zone')} className={input}>
            <option value="AUTO">{auto}</option>
            <option value="OUTSIDE">Outside all zones</option>
            {/* The stored zone may have been removed since, or not be loaded yet. */}
            {!['AUTO', 'OUTSIDE'].includes(v.zone) && !zones?.some((z) => z.id === v.zone) && <option value={v.zone}>Current zone</option>}
            {zones?.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </Field>
        <Field label="Vehicle type needed">
          <select value={v.vehicleTypeId} onChange={set('vehicleTypeId')} className={input}>
            <option value="">Any</option>
            {v.vehicleTypeId && !vehicleTypes.some((t) => t.id === v.vehicleTypeId) && <option value={v.vehicleTypeId}>Current type</option>}
            {vehicleTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label={v.incidentSource === 'PUBLIC' ? 'Caller mobile *' : 'Caller mobile'}>
          <input type="tel" value={v.callerMobile} onChange={set('callerMobile')} placeholder="+971 50 123 4567" className={input} />
        </Field>
        <Field label="Contact name">
          <input value={v.contactName} onChange={set('contactName')} maxLength={120} placeholder="Person at the scene" className={input} />
        </Field>
        <Field label="Contact number">
          <input type="tel" value={v.contactNumber} onChange={set('contactNumber')} placeholder="If different from the caller" className={input} />
        </Field>
      </div>

      <Field label="Description *">
        <textarea value={v.description} onChange={set('description')} required rows={3} placeholder="Describe the incident in detail…" className={`${input} resize-none`} />
      </Field>
      <Field label="Remarks">
        <textarea value={v.remarks} onChange={set('remarks')} rows={2} maxLength={2000} placeholder="Anything the control room should know" className={`${input} resize-none`} />
      </Field>
    </div>
  );
}
