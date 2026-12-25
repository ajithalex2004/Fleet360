'use client';
/**
 * SOS button on the driver app's Today screens. Tapping it opens a dialog;
 * the driver then picks "Send SOS" or "Medical emergency", so a stray tap
 * never sends one. Data: POST /api/driver-app/emergency-sos.
 * Text is translated in src/lib/i18n/driver-jobs-i18n.ts.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Phone, Siren } from 'lucide-react';
import { getApiEndpoint } from '@/lib/api-endpoint';
import { buildSosBody, locateForSos, parseSosFix, sendSos, type SosEmergencyType, type SosFix } from '@/lib/driver-sos';

/** UAE emergency numbers. */
export const POLICE_NUMBER = '999';
export const AMBULANCE_NUMBER = '998';

/** Taps this soon after the dialog opens are the tail of a double tap on the SOS button. */
const DOUBLE_TAP_GUARD_MS = 500;

export type SosPhase =
  | { step: 'confirm' }
  | { step: 'sending'; type: SosEmergencyType }
  | { step: 'sent'; type: SosEmergencyType; incidentNo: string | null; located: boolean }
  | { step: 'failed'; type: SosEmergencyType; signedOut: boolean };

type Translate = (text: string) => string;

function CallLinks({ tr, medicalFirst, prominent }: { tr: Translate; medicalFirst: boolean; prominent: boolean }) {
  const links = [
    { number: POLICE_NUMBER, label: tr('Call police') },
    { number: AMBULANCE_NUMBER, label: tr('Call ambulance') },
  ];
  if (medicalFirst) links.reverse();
  return (
    <div className="grid grid-cols-2 gap-2">
      {links.map(({ number, label }) => (
        <a
          key={number}
          href={`tel:${number}`}
          className={`flex items-center justify-center gap-1.5 rounded-xl px-2 text-center text-sm font-extrabold ${
            prominent ? 'bg-emerald-700 py-4 text-white shadow' : 'border-2 border-slate-300 bg-white py-3 text-slate-800'
          }`}
        >
          <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{label} <bdi>{number}</bdi></span>
        </a>
      ))}
    </div>
  );
}

/** The dialog's content for each step. */
export function SosPanel({ phase, tr, onSend, onClose }: {
  phase: SosPhase;
  tr: Translate;
  onSend: (type: SosEmergencyType) => void;
  onClose: () => void;
}) {
  const medical = phase.step !== 'confirm' && phase.type === 'MEDICAL_EMERGENCY';
  const closeClass = 'w-full rounded-xl border-2 border-slate-300 py-3 text-sm font-bold text-slate-700';

  return (
    <div className="space-y-4 text-center">
      {phase.step === 'confirm' && (
        <>
          <div>
            <h2 id="driver-sos-title" className="text-xl font-extrabold text-red-700">{tr('Send an emergency SOS?')}</h2>
            <p className="mt-1 text-sm text-slate-600">
              {tr('The control room will be alerted right away with your name, vehicle and location.')}
            </p>
          </div>
          <button type="button" onClick={() => onSend('GENERAL_EMERGENCY')}
            className="w-full rounded-xl bg-red-600 py-5 text-lg font-extrabold text-white shadow active:scale-95">
            🚨 {tr('Send SOS')}
          </button>
          <button type="button" onClick={() => onSend('MEDICAL_EMERGENCY')}
            className="w-full rounded-xl border-2 border-red-600 bg-red-50 py-4 text-red-700 active:scale-95">
            <span className="block text-lg font-extrabold">🚑 {tr('Medical emergency')}</span>
            <span className="block text-xs font-semibold">{tr('Someone is injured or ill')}</span>
          </button>
        </>
      )}

      {phase.step === 'sending' && (
        <div role="status" className="space-y-2 py-4">
          <div className="animate-pulse text-4xl" aria-hidden="true">🚨</div>
          <h2 id="driver-sos-title" className="text-xl font-extrabold text-red-700">{tr('Sending SOS…')}</h2>
          <p className="text-sm text-slate-600">{tr('Keep the app open.')}</p>
        </div>
      )}

      {phase.step === 'sent' && (
        <div role="status" className="space-y-2">
          <div className="text-4xl" aria-hidden="true">✅</div>
          <h2 id="driver-sos-title" className="text-xl font-extrabold text-emerald-700">{tr('SOS sent')}</h2>
          <p className="text-sm text-slate-700">{tr('The control room has been alerted. Stay safe and keep your phone with you.')}</p>
          {phase.incidentNo && (
            <p className="rounded-xl bg-slate-100 px-3 py-2 text-sm font-bold text-slate-900">
              {tr('Incident number:')} <bdi className="font-mono">{phase.incidentNo}</bdi>
            </p>
          )}
          {!phase.located && (
            <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              {tr('Your location could not be included. Tell the control room where you are when they call.')}
            </p>
          )}
        </div>
      )}

      {phase.step === 'failed' && (
        <>
          <div role="alert" className="space-y-1">
            <div className="text-4xl" aria-hidden="true">⚠️</div>
            <h2 id="driver-sos-title" className="text-xl font-extrabold text-red-700">{tr('SOS not confirmed')}</h2>
            <p className="text-sm text-slate-700">
              {phase.signedOut
                ? tr('Your session has ended, so the SOS was not sent. Call for help now, then sign in again.')
                : tr('We could not confirm that your SOS reached the control room. Try again, or call for help now.')}
            </p>
          </div>
          <button type="button" onClick={() => onSend(phase.type)}
            className="w-full rounded-xl bg-red-600 py-4 text-lg font-extrabold text-white shadow active:scale-95">
            {tr('Try SOS again')}
          </button>
        </>
      )}

      <CallLinks tr={tr} medicalFirst={medical} prominent={phase.step === 'failed'} />

      {phase.step === 'confirm' && <button type="button" onClick={onClose} className={closeClass}>{tr('Cancel')}</button>}
      {(phase.step === 'sent' || phase.step === 'failed') && (
        <button type="button" onClick={onClose} className={closeClass}>{tr('Close')}</button>
      )}
    </div>
  );
}

/** Positions the app already has: the page's live GPS, the Android service's, and the saved one. */
function knownFixes(live: SosFix | null): Array<SosFix | null> {
  const read = (get: () => unknown) => {
    try {
      return parseSosFix(get());
    } catch {
      return null;
    }
  };
  const w = window as unknown as { Fleet360Android?: { getLastKnownLocationJson?: () => string } };
  return [
    read(() => live),
    read(() => w.Fleet360Android?.getLastKnownLocationJson?.()),
    read(() => localStorage.getItem('fleet360_last_known_coords')),
  ];
}

export default function DriverSosButton({ tr, getAuthHeaders, liveCoordsRef }: {
  tr: Translate;
  getAuthHeaders: () => Record<string, string>;
  /** The page's live GPS position. */
  liveCoordsRef: React.RefObject<SosFix | null>;
}) {
  const [phase, setPhase] = useState<SosPhase | null>(null);
  const openedAtRef = useRef(0);
  const busyRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const step = phase?.step;

  // Keep keyboard and screen-reader focus on the dialog as its content changes.
  useEffect(() => {
    if (step) dialogRef.current?.focus();
  }, [step]);

  async function send(type: SosEmergencyType) {
    if (busyRef.current || Date.now() - openedAtRef.current < DOUBLE_TAP_GUARD_MS) return;
    busyRef.current = true;
    setPhase({ step: 'sending', type });
    try {
      const fix = await locateForSos(knownFixes(liveCoordsRef.current));
      const result = await sendSos(getApiEndpoint('/api/driver-app/emergency-sos'), getAuthHeaders(), buildSosBody(type, fix));
      setPhase(result.ok
        ? { step: 'sent', type, incidentNo: result.incidentNo, located: fix !== null }
        : { step: 'failed', type, signedOut: result.signedOut });
    } catch {
      setPhase({ step: 'failed', type, signedOut: false });
    } finally {
      busyRef.current = false;
    }
  }

  return (
    <>
      <button
        type="button"
        data-testid="driver-sos-button"
        aria-haspopup="dialog"
        aria-label={tr('Emergency SOS')}
        onClick={() => {
          openedAtRef.current = Date.now();
          setPhase({ step: 'confirm' });
        }}
        style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}
        className="fixed end-4 z-40 flex h-16 w-16 flex-col items-center justify-center rounded-full bg-red-600 text-white shadow-xl ring-4 ring-white transition active:scale-95"
      >
        <Siren className="h-6 w-6" aria-hidden="true" />
        <span className="text-xs font-black tracking-wider">SOS</span>
      </button>

      {phase && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="driver-sos-title"
            tabIndex={-1}
            className="max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl outline-none"
          >
            <SosPanel phase={phase} tr={tr} onSend={(type) => void send(type)} onClose={() => setPhase(null)} />
          </div>
        </div>
      )}
    </>
  );
}
