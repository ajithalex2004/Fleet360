/**
 * src/app/(driver)/driver-app/enroll-biometric/page.tsx
 *
 * Biometric enrollment & management screen for Fleet360 Driver App.
 * Works seamlessly in BOTH:
 *  - Native Android APK (Fleet360-Driver.apk) via Android BiometricPrompt + Keystore
 *  - Mobile / Desktop Browser PWA via W3C WebAuthn Passkeys (Face ID / Touch ID)
 */

'use client';
import { useDriverTr } from '@/lib/i18n/use-driver-tr';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Fingerprint, ShieldCheck } from 'lucide-react';
import { BackButton } from '@/components/driver-app/BackButton';
import { getApiEndpoint } from '@/lib/api-endpoint';
import {
  detectBiometricCapability,
  disableDeviceBiometric,
  enrollDeviceBiometric,
  fetchBiometricStatus,
  type BiometricCapability,
} from '@/lib/auth/biometric-client';

type ProbeState = 'probing' | 'available' | 'unavailable';

export default function EnrollBiometricPage() {
  const tr = useDriverTr();
  const router = useRouter();
  const [probe, setProbe] = useState<ProbeState>('probing');
  const [cap, setCap] = useState<BiometricCapability>({
    available: false,
    mode: 'none',
    label: '',
  });
  const [alreadyEnrolled, setAlreadyEnrolled] = useState(false);
  const [deviceCount, setDeviceCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const probedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('devSkip') === '1') {
      router.replace('/driver-app/today');
    }
  }, [router]);

  useEffect(() => {
    if (probedRef.current) return;
    probedRef.current = true;

    async function probeAuth() {
      try {
        const token =
          typeof window !== 'undefined' ? localStorage.getItem('fleet360_session_token') : null;
        const [capability, status] = await Promise.all([
          detectBiometricCapability(),
          fetchBiometricStatus({ apiBase: getApiEndpoint(''), bearerToken: token }),
        ]);
        setCap(capability);
        if (status) {
          setAlreadyEnrolled(Boolean(status.hasBiometricRegistered));
          setDeviceCount(Number(status.credentialCount ?? 0));
        }
        setProbe(capability.available ? 'available' : 'unavailable');
      } catch {
        setProbe('unavailable');
      }
    }
    void probeAuth();
  }, []);

  const enroll = async () => {
    setBusy(true);
    setErr(null);
    setSuccessMsg(null);
    try {
      const token =
        typeof window !== 'undefined' ? localStorage.getItem('fleet360_session_token') : null;
      const driverLabel =
        typeof window !== 'undefined'
          ? localStorage.getItem('fleet360_driver_email') ||
            localStorage.getItem('fleet360_driver_name') ||
            'Fleet360 Driver'
          : 'Fleet360 Driver';

      const res = await enrollDeviceBiometric({
        surface: 'driver',
        apiBase: getApiEndpoint(''),
        bearerToken: token,
        appName: 'Fleet360 Driver',
        userLabel: driverLabel,
      });
      setAlreadyEnrolled(true);
      setDeviceCount((c) => Math.max(1, c + 1));
      setSuccessMsg(tr(`Biometric enabled on ${res.deviceName}.`));
      setTimeout(() => {
        router.replace('/driver-app/today');
      }, 900);
    } catch (e) {
      setErr(e instanceof Error ? e.message : tr("Biometric enrollment failed."));
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setErr(null);
    setSuccessMsg(null);
    try {
      const token =
        typeof window !== 'undefined' ? localStorage.getItem('fleet360_session_token') : null;
      await disableDeviceBiometric({
        surface: 'driver',
        apiBase: getApiEndpoint(''),
        bearerToken: token,
        all: true,
      });
      setAlreadyEnrolled(false);
      setDeviceCount(0);
      setSuccessMsg(tr("Biometric sign-in disabled for this account."));
    } catch (e) {
      setErr(e instanceof Error ? e.message : tr("Failed to disable biometric sign-in."));
    } finally {
      setBusy(false);
    }
  };

  if (probe === 'probing') {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-stretch justify-center bg-slate-950 px-6 py-10 text-white">
        <div className="mb-2 flex justify-start">
          <BackButton />
        </div>
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-800 text-2xl font-bold text-white">
            ⋯
          </div>
          <h1 className="text-2xl font-bold text-white">{tr("Checking your device…")}</h1>
        </div>
      </main>
    );
  }

  if (probe === 'unavailable') {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-stretch justify-center bg-slate-950 px-6 py-10 text-white">
        <div className="mb-2 flex justify-start">
          <BackButton />
        </div>
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-800 text-2xl font-bold text-white">
            🔒
          </div>
          <h1 className="text-2xl font-bold text-white">{tr("Biometric Not Available")}</h1>
          <p className="mt-2 text-sm text-slate-400">
            {tr("This device does not currently have Fingerprint or Face Unlock enabled. You can continue using your password to sign in.")}
          </p>
        </div>

        <button
          type="button"
          onClick={() => router.replace('/driver-app/today')}
          className="rounded-xl bg-violet-600 px-4 py-4 text-base font-semibold text-white transition hover:bg-violet-500"
        >
          {tr("Continue to My Jobs")}
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-stretch justify-center bg-slate-950 px-6 py-10 text-white">
      <div className="mb-2 flex justify-start">
        <BackButton />
      </div>
      <div className="mb-8 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white shadow-xl shadow-violet-600/30">
          <Fingerprint className="h-8 w-8" />
        </div>
        <h1 className="text-2xl font-black text-white">
          {alreadyEnrolled ? tr("Biometric Sign-In Active") : tr("Enable Biometric Sign-In")}
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          {alreadyEnrolled
            ? tr(`Fingerprint / Face ID is active (${deviceCount} device${deviceCount === 1 ? '' : 's'} registered).`)
            : tr(`Register your ${cap.label || 'Fingerprint / Face ID'} for fast, secure 1-tap driver sign-in.`)}
        </p>
      </div>

      {err && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-300"
        >
          {err}
        </div>
      )}

      {successMsg && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      <button
        type="button"
        onClick={() => void enroll()}
        disabled={busy}
        className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-4 py-4 text-base font-bold text-white shadow-lg shadow-violet-600/30 transition hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50"
      >
        <ShieldCheck className="h-5 w-5" />
        {busy
          ? tr("Waiting for biometric…")
          : alreadyEnrolled
            ? tr("Re-register This Device")
            : tr("Register Fingerprint / Face ID")}
      </button>

      {alreadyEnrolled && (
        <button
          type="button"
          onClick={() => void disable()}
          disabled={busy}
          className="mt-3 w-full rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
        >
          {tr("Disable Biometric Sign-In")}
        </button>
      )}

      <button
        type="button"
        onClick={() => router.replace('/driver-app/today')}
        className="mt-3 w-full rounded-xl border border-white/10 px-4 py-3 text-sm text-slate-300 hover:bg-white/5"
      >
        {alreadyEnrolled ? tr("Back to My Jobs") : tr("Skip for now")}
      </button>
    </main>
  );
}
