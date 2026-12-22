'use client';
/**
 * Incident jobs on the driver app's Today screen (IMS guide 1, steps 3-9):
 * the response vehicle's driver accepts or rejects the job, then reports
 * Moving, Reached location, External help requested / arrived, and
 * Complete. Data: /api/driver-app/incident-jobs. Polls every 30 seconds.
 * Shows nothing when the driver has no incident jobs (e.g. drayage drivers).
 * Text goes through the driver app's translations (src/lib/i18n/driver-pages-i18n.ts).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { getApiEndpoint } from '@/lib/api-endpoint';
import { DELAY_REASONS, EXTERNAL_RESOURCES, REJECT_REASONS } from '@/lib/incidents/dispatch-lifecycle';
import { DRIVER_ACTIONS, type DriverAction } from '@/lib/incidents/driver-actions';

interface IncidentJob {
  id: string; status: string; vehicle_code: string | null; vehicle_plate: string | null;
  incident_no: string | null; incident_type: string | null; severity: string | null;
  description: string | null; location: string | null; dispatched_at: string | null;
  external_resource: string | null; actions: DriverAction[];
  incident_type_name?: string | null; incident_type_name_ar?: string | null;
  latitude?: number | null; longitude?: number | null;
}

export const SEVERITY_LABEL: Record<string, string> = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };

/** Directions to the incident's GPS point when it has one, else a search for the typed location. */
export function incidentMapUrl(job: Pick<IncidentJob, 'latitude' | 'longitude' | 'location'>): string | null {
  if (job.latitude != null && job.longitude != null && Number.isFinite(job.latitude) && Number.isFinite(job.longitude)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${job.latitude},${job.longitude}`;
  }
  return job.location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.location)}` : null;
}

/** The incident type's name in the driver's language: the tenant's Arabic name, else the English one through the dictionary. */
export function incidentTypeLabel(job: Pick<IncidentJob, 'incident_type' | 'incident_type_name' | 'incident_type_name_ar'>, language: string, tr: (t: string) => string): string {
  if (language === 'ar' && job.incident_type_name_ar) return job.incident_type_name_ar;
  const name = job.incident_type_name ?? (job.incident_type ?? '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  return tr(name);
}

export const STAGE_LABEL: Record<string, string> = {
  DISPATCHED: 'New job', JOB_RECEIVED: 'New job', ACCEPTED: 'Accepted', MOVING: 'On the way',
  REACHED_LOCATION: 'On scene', EXTERNAL_SERVICE_REQUESTED: 'Waiting for external help',
  EXTERNAL_SERVICE_REACHED: 'External help on scene',
};

const SEVERITY_TONE: Record<string, string> = {
  CRITICAL: 'bg-red-600 text-white', HIGH: 'bg-orange-500 text-white', MEDIUM: 'bg-amber-400 text-slate-900', LOW: 'bg-slate-300 text-slate-800',
};

const BUTTON_TONE: Partial<Record<DriverAction, string>> = {
  accept: 'bg-emerald-600 hover:bg-emerald-500 text-white',
  reject: 'bg-white border-2 border-red-300 text-red-700',
  request_external: 'bg-white border-2 border-amber-400 text-amber-800',
  complete: 'bg-emerald-600 hover:bg-emerald-500 text-white',
};

export default function IncidentJobsCard({ tr, getAuthHeaders, language = 'en' }: {
  tr: (text: string) => string;
  getAuthHeaders: () => Record<string, string>;
  /** The app language, for the tenant's Arabic incident type names. */
  language?: string;
}) {
  const [jobs, setJobs] = useState<IncidentJob[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<{ job: IncidentJob; action: 'reject' | 'request_external' | 'complete' } | null>(null);
  const [choice, setChoice] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(getApiEndpoint('/api/driver-app/incident-jobs'), {
        credentials: 'include', headers: getAuthHeaders(), cache: 'no-store',
      });
      if (!res.ok) return;
      const d = await res.json();
      setJobs(Array.isArray(d.jobs) ? d.jobs : []);
    } catch { /* offline: keep what we have */ }
  }, [getAuthHeaders]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  async function act(job: IncidentJob, action: DriverAction, extra: Record<string, string> = {}) {
    setBusyId(job.id); setError('');
    try {
      const res = await fetch(getApiEndpoint(`/api/driver-app/incident-jobs/${job.id}`), {
        method: 'POST', credentials: 'include', headers: getAuthHeaders(),
        body: JSON.stringify({ action, ...extra }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error ?? tr('Could not update the job'));
      setAsk(null);
      await load();
    } catch {
      setError(tr('Network error while updating the job.'));
    } finally {
      setBusyId(null);
    }
  }

  function press(job: IncidentJob, action: DriverAction) {
    if (action === 'reject') { setChoice(REJECT_REASONS[0]); setAsk({ job, action }); return; }
    if (action === 'request_external') { setChoice(EXTERNAL_RESOURCES[0]); setAsk({ job, action }); return; }
    if (action === 'complete') { setChoice(''); setAsk({ job, action }); return; }
    void act(job, action);
  }

  if (jobs.length === 0) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-xs font-extrabold uppercase tracking-wider text-red-700">🚨 {tr('Incident jobs')} ({jobs.length})</h2>
      {error && <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</p>}
      {jobs.map((job) => (
        <div key={job.id} className="bg-white border-2 border-red-200 rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-extrabold text-slate-900">{job.incident_no ?? tr('Incident')}</p>
              <p className="text-xs text-slate-600">{incidentTypeLabel(job, language, tr)} · {job.vehicle_code || job.vehicle_plate || ''}</p>
            </div>
            <div className="text-right space-y-1">
              {job.severity && <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${SEVERITY_TONE[job.severity] ?? SEVERITY_TONE.LOW}`}>{tr(SEVERITY_LABEL[job.severity] ?? job.severity)}</span>}
              <p className="text-[11px] font-bold text-red-700">{tr(STAGE_LABEL[job.status] ?? job.status)}</p>
            </div>
          </div>

          {incidentMapUrl(job) && (
            <a href={incidentMapUrl(job)!} target="_blank" rel="noreferrer"
              className="block text-xs text-blue-700 font-semibold underline underline-offset-2">📍 {job.location || tr('Open in Maps')}</a>
          )}
          {job.description && <p className="text-xs text-slate-700">{job.description}</p>}
          {job.external_resource && <p className="text-xs text-amber-800">🆘 {tr(job.external_resource)}</p>}

          {ask?.job.id === job.id ? (
            <div className="space-y-2 rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-xs font-bold text-slate-800">
                {ask.action === 'reject' ? tr('Why are you rejecting this job?')
                  : ask.action === 'request_external' ? tr('Which external help is needed?')
                  : tr('Was the job delayed?')}
              </p>
              <select value={choice} onChange={(e) => setChoice(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white">
                {ask.action === 'complete' && <option value="">{tr('No delay')}</option>}
                {(ask.action === 'reject' ? REJECT_REASONS : ask.action === 'request_external' ? EXTERNAL_RESOURCES : DELAY_REASONS)
                  .map((r) => <option key={r} value={r}>{tr(r)}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setAsk(null)} className="py-2.5 rounded-xl border-2 border-slate-300 text-sm font-bold text-slate-700">{tr('Back')}</button>
                <button type="button" disabled={busyId === job.id}
                  onClick={() => void act(job, ask.action,
                    ask.action === 'reject' ? { reason: choice }
                      : ask.action === 'request_external' ? { externalResource: choice }
                      : choice ? { delayReason: choice } : {})}
                  className="py-2.5 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">
                  {tr(DRIVER_ACTIONS[ask.action].label)}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {job.actions.map((a) => (
                <button key={a} type="button" disabled={busyId === job.id} onClick={() => press(job, a)}
                  className={`py-3 rounded-xl text-sm font-extrabold disabled:opacity-50 ${BUTTON_TONE[a] ?? 'bg-blue-600 hover:bg-blue-500 text-white'} ${job.actions.length === 1 ? 'col-span-2' : ''}`}>
                  {tr(DRIVER_ACTIONS[a].label)}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
