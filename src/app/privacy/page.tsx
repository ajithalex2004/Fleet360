import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldCheck, MapPin, Camera, Fingerprint, Bell, Lock, Mail, Trash2 } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Privacy Policy — Fleet360, Fleet360 Driver & Fleet360 Field Technician',
  description:
    'Official Privacy Policy for Fleet360 Logistics Solutions L.L.C covering the Fleet360 web platform, Fleet360 Driver (com.fleet360.driver), and Fleet360 Field Technician (com.fleet360.technician) mobile applications.',
};

const LAST_UPDATED = 'December 7, 2026';

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-200">
      <header className="border-b border-white/10 bg-slate-950/90 backdrop-blur-md sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-emerald-500 flex items-center justify-center shadow-lg">
              <ShieldCheck className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-emerald-400 font-semibold">
                Fleet360 Logistics Solutions L.L.C
              </div>
              <h1 className="text-base sm:text-lg font-bold text-white">Privacy Policy</h1>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <Link href="/account-deletion" className="text-emerald-400 hover:text-emerald-300 font-medium">
              Account Deletion
            </Link>
            <Link href="/login" className="text-slate-400 hover:text-white">
              Sign In →
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-10 space-y-8 text-sm leading-relaxed">
        <section className="rounded-2xl border border-white/10 bg-slate-900/60 p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-bold text-white">Scope &amp; Covered Applications</h2>
            <span className="text-xs font-mono text-slate-400">Last updated: {LAST_UPDATED}</span>
          </div>
          <p className="text-slate-300">
            This Privacy Policy describes how <strong>Fleet360 Logistics Solutions L.L.C</strong> (&quot;Fleet360&quot;,
            &quot;we&quot;, &quot;our&quot;) collects, uses, stores, and protects personal data across our enterprise
            fleet, logistics, and field service management platform and official Android / mobile applications:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-slate-300">
            <li>
              <strong>Fleet360 Driver (LogiXL-Connect)</strong> — Android package{' '}
              <code className="text-cyan-300">com.fleet360.driver</code>
            </li>
            <li>
              <strong>Fleet360 Field Technician (Fleet360 Tech)</strong> — Android package{' '}
              <code className="text-emerald-300">com.fleet360.technician</code>
            </li>
            <li>
              <strong>Fleet360 Web &amp; Enterprise Portals</strong> — hosted at{' '}
              <code className="text-slate-300">fleet360.ae</code> and{' '}
              <code className="text-slate-300">fleet360-app-production.up.railway.app</code>
            </li>
          </ul>
          <p className="text-xs text-slate-400">
            Fleet360 is a B2B enterprise platform provisioned by your employing organization (the &quot;Tenant&quot;).
            Your organization controls your employment account, job assignments, and operational records.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white">1. Data We Collect &amp; Device Permissions</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-white/10 bg-slate-900/40 p-4 space-y-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <MapPin className="w-4 h-4 text-blue-400" />
                Precise &amp; Background Location (GPS)
              </div>
              <p className="text-xs text-slate-300">
                <strong>Fleet360 Driver</strong> and <strong>Fleet360 Field Technician</strong> collect precise
                location coordinates (including in the background via an active Android foreground service notification
                while you are signed in and on duty) to provide live dispatch visibility, 250 m geofenced job-site
                check-ins, container corridor tracking, automated customer ETAs, and driver/technician safety
                monitoring. Location streaming stops automatically when you sign out or go off duty.
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-slate-900/40 p-4 space-y-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Camera className="w-4 h-4 text-emerald-400" />
                Camera, Photos, Signatures &amp; NFC/QR Scans
              </div>
              <p className="text-xs text-slate-300">
                Used only when you explicitly capture proof-of-delivery (ePOD) documents, container EIR / gate tokens,
                pre-trip DVIR defect photos, Field Service Report (FSR) before/after photos, customer/technician
                e-signatures, or scan QR / barcode / NFC asset tags. We never access your camera in the background.
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-slate-900/40 p-4 space-y-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Fingerprint className="w-4 h-4 text-violet-400" />
                Biometric Authentication (On-Device Only)
              </div>
              <p className="text-xs text-slate-300">
                Optional Fingerprint / Face Unlock sign-in uses Android&apos;s hardware-backed{' '}
                <code>BiometricPrompt</code> and <code>AndroidKeyStore</code> (ECDSA P-256). Your biometric template
                never leaves your device and is never transmitted to or stored on Fleet360 servers — only a public
                cryptographic key is registered.
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-slate-900/40 p-4 space-y-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Bell className="w-4 h-4 text-amber-400" />
                Account Info &amp; Push Notification Tokens
              </div>
              <p className="text-xs text-slate-300">
                We store your work name, work email/employee ID, phone number (if provided by your employer), assigned
                vehicle/role, and Firebase Cloud Messaging (FCM) device token strictly to deliver real-time dispatch
                assignments, SLA alerts, and trip status notifications.
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-white/10 bg-slate-900/40 p-6 space-y-3">
          <h2 className="text-lg font-bold text-white">2. How We Use &amp; Share Data</h2>
          <ul className="list-disc pl-5 space-y-1.5 text-slate-300 text-xs sm:text-sm">
            <li>Execute fleet dispatch, container drayage milestones, field service visits, and geofenced check-ins.</li>
            <li>Generate customer-facing Field Service Reports (FSR), electronic Proof of Delivery (ePOD), and UAE FTA compliant tax invoices.</li>
            <li>Maintain immutable post-completion governance audit trails for Tenant Administrators.</li>
            <li>
              <strong>Zero Ad Tracking &amp; Zero Data Selling:</strong> We do <strong>not</strong> sell personal data,
              do <strong>not</strong> show third-party advertisements, and do <strong>not</strong> share location or
              personal data with data brokers.
            </li>
            <li>
              <strong>Sub-processors:</strong> Infrastructure hosting (Railway / PostgreSQL), Firebase Cloud Messaging
              (Google LLC) for push delivery, and Google Maps / Mapbox APIs for route navigation and geocoding.
            </li>
          </ul>
        </section>

        <section className="rounded-2xl border border-white/10 bg-slate-900/40 p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Lock className="w-5 h-5 text-emerald-400" />
            <h2 className="text-lg font-bold text-white">3. Security, Tenant Isolation &amp; Retention</h2>
          </div>
          <p className="text-slate-300">
            All network traffic is encrypted in transit using <strong>HTTPS / TLS 1.2+</strong>. All tenant records are
            isolated at the database layer using strict PostgreSQL Row-Level Security (RLS), role-based access control
            (RBAC), and signed HTTP-only sessions. Operational timestamps are standardized to Abu Dhabi time
            (<code>UTC+4:00</code>).
          </p>
          <p className="text-slate-300">
            We retain active account data for the duration of your organization&apos;s subscription. Live GPS telemetry
            breadcrumbs are retained per tenant operational policy, and statutory financial/tax invoice &amp; signed
            service records are retained for up to 5 years as required under UAE Federal Decree-Law No. (8) of 2017.
          </p>
        </section>

        <section className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Trash2 className="w-5 h-5 text-emerald-400" />
            <h2 className="text-lg font-bold text-white">4. Your Rights &amp; Account Deletion</h2>
          </div>
          <p className="text-slate-200">
            In accordance with the UAE Personal Data Protection Law (Federal Decree-Law No. 45 of 2021 — PDPL) and
            Google Play user data policies, you may request access, correction, or deletion of your account and personal
            data at any time.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/account-deletion"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Request Account &amp; Data Deletion
            </Link>
            <a
              href="mailto:privacy@fleet360.ae"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/15 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-semibold transition-colors"
            >
              <Mail className="w-3.5 h-3.5 text-cyan-400" />
              privacy@fleet360.ae
            </a>
          </div>
        </section>

        <footer className="border-t border-white/10 pt-6 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>© {new Date().getFullYear()} Fleet360 Logistics Solutions L.L.C · Dubai &amp; Abu Dhabi, UAE</span>
          <span>Data Protection Officer: privacy@fleet360.ae</span>
        </footer>
      </main>
    </div>
  );
}
