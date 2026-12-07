import type { Metadata } from 'next';
import Link from 'next/link';
import { Trash2, ShieldAlert, Mail, CheckCircle2, Clock, FileText } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Account & Data Deletion — Fleet360 Mobile Apps',
  description:
    'Instructions for requesting deletion of your Fleet360 Driver (com.fleet360.driver) or Fleet360 Field Technician (com.fleet360.technician) account and personal data.',
};

export default function AccountDeletionPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-200">
      <header className="border-b border-white/10 bg-slate-950/90 backdrop-blur-md sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-600 to-amber-500 flex items-center justify-center shadow-lg">
              <Trash2 className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-rose-400 font-semibold">
                Fleet360 Logistics Solutions L.L.C
              </div>
              <h1 className="text-base sm:text-lg font-bold text-white">Account &amp; Data Deletion Request</h1>
            </div>
          </div>
          <Link href="/privacy" className="text-xs text-emerald-400 hover:text-emerald-300 font-medium">
            ← Privacy Policy
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-10 space-y-6 text-sm leading-relaxed">
        <section className="rounded-2xl border border-white/10 bg-slate-900/60 p-6 space-y-3">
          <h2 className="text-lg font-bold text-white">Applies To</h2>
          <p className="text-slate-300">
            This page allows users of <strong>Fleet360 Driver</strong> (<code>com.fleet360.driver</code>),{' '}
            <strong>Fleet360 Field Technician</strong> (<code>com.fleet360.technician</code>), and the{' '}
            <strong>Fleet360 Platform</strong> to request permanent deletion of their user account and associated
            personal data.
          </p>
        </section>

        <section className="rounded-2xl border border-white/10 bg-slate-900/40 p-6 space-y-4">
          <h2 className="text-lg font-bold text-white">How to Request Account Deletion</h2>
          <ol className="list-decimal pl-5 space-y-3 text-slate-300">
            <li>
              <strong>Option 1 — Via Your Organization&apos;s Tenant Administrator (Fastest):</strong> Ask your company&apos;s
              Fleet360 Tenant Admin to deactivate and purge your user profile under{' '}
              <strong>Settings → Users &amp; Staff</strong>. Session tokens, biometric public keys, and FCM push tokens
              are revoked immediately.
            </li>
            <li>
              <strong>Option 2 — Direct Request to Fleet360 Data Protection Team:</strong> Send an email to{' '}
              <a href="mailto:privacy@fleet360.ae?subject=Fleet360%20Account%20Deletion%20Request" className="text-emerald-400 underline font-semibold">
                privacy@fleet360.ae
              </a>{' '}
              with the subject line <code>Fleet360 Account Deletion Request</code> including:
              <ul className="list-disc pl-5 mt-1.5 space-y-1 text-xs text-slate-400">
                <li>Your full name and registered work email address or Employee / Driver ID</li>
                <li>Your company / tenant name</li>
                <li>Which app(s) you used (Fleet360 Driver, Fleet360 Field Technician, or Web Portal)</li>
              </ul>
            </li>
          </ol>
          <div className="pt-2">
            <a
              href="mailto:privacy@fleet360.ae?subject=Fleet360%20Account%20Deletion%20Request&body=Full%20Name%3A%0ARegistered%20Email%20or%20Employee%20ID%3A%0ACompany%20%2F%20Tenant%20Name%3A%0AApp%20Used%20(Driver%20%2F%20Technician)%3A%0A"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors"
            >
              <Mail className="w-4 h-4" />
              Email Deletion Request to privacy@fleet360.ae
            </a>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-5 space-y-2">
            <div className="flex items-center gap-2 font-bold text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              Data Deleted (Within 30 Days)
            </div>
            <ul className="list-disc pl-4 space-y-1 text-xs text-slate-300">
              <li>User login credentials, password hashes, and active session tokens</li>
              <li>Registered biometric public keys (device keystore credentials)</li>
              <li>Firebase Cloud Messaging (FCM) device push tokens</li>
              <li>Personal profile fields (name, email, phone number)</li>
              <li>Live GPS presence and active duty/shift status</li>
            </ul>
          </div>

          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-5 space-y-2">
            <div className="flex items-center gap-2 font-bold text-amber-300">
              <FileText className="w-4 h-4" />
              Data Retained for Legal Compliance
            </div>
            <p className="text-xs text-slate-300">
              Certain business records created during employment — such as UAE FTA VAT tax invoices, signed customer
              Field Service Reports (FSRs), container ePOD records, and immutable post-completion admin audit logs —
              are owned by the corporate Tenant and retained in anonymized or archival form for up to{' '}
              <strong>5 years</strong> to comply with UAE Federal Decree-Law No. (8) of 2017 and commercial audit
              obligations.
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-white/10 bg-slate-900/40 p-4 flex items-start gap-3 text-xs text-slate-400">
          <Clock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-slate-200">Processing Timeline:</strong> We verify your identity (and coordinate
            with your corporate Tenant Administrator where applicable) within <strong>5 business days</strong> and
            complete deletion within <strong>30 calendar days</strong>, sending a written confirmation email upon
            completion.
          </div>
        </section>

        <section className="rounded-xl border border-white/10 bg-slate-900/40 p-4 flex items-start gap-3 text-xs text-slate-400">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            You can also immediately stop all mobile telemetry and push delivery before deletion by tapping{' '}
            <strong>Sign Out</strong> inside the Fleet360 Driver or Field Technician app and uninstalling the app from
            your device.
          </div>
        </section>
      </main>
    </div>
  );
}
