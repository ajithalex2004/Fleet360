'use client';

import React from 'react';
import Link from 'next/link';
import {
  BusFront,
  UserRound,
  ScanLine,
  Wrench,
  GraduationCap,
  Smartphone,
  ArrowRight,
  Apple,
  Download,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';

interface MobileApp {
  id: string;
  name: string;
  audience: string;
  description: string;
  href: string;
  apkHref?: string;
  apkFilename?: string;
  apkVersion?: string;
  icon: LucideIcon;
  gradient: string;
  ring: string;
  tag: string;
  module: string;
  capabilities: string[];
}

const APPS: MobileApp[] = [
  {
    id: 'fleet360-driver',
    name: 'LogiXL-Connect Driver App',
    audience: 'Port & Container Drayage Drivers',
    description:
      'Simplest container drayage driver app — My Jobs (Active Jobs & History), Single Next-Action L1/L2/Reassign progression, 1-Tap Ramp Offload ETC (1/2/3/4 Hrs), and Turn-by-Turn Google Maps navigation.',
    href: '/driver-app/today',
    apkHref: '/api/mobile/download-apk?app=driver',
    apkFilename: 'Fleet360-Driver.apk',
    apkVersion: 'v1.2.13',
    icon: BusFront,
    gradient: 'from-blue-600 via-indigo-600 to-cyan-600',
    ring: 'ring-blue-500/50',
    tag: 'Port & Container Drayage',
    module: 'driver-app',
    capabilities: [
      'My Jobs (Active & History)',
      'Single Next-Action L1/L2',
      '1-Tap Ramp Offload ETC',
      'Google Maps Navigation',
      'Live GPS Telematics',
      'Fingerprint / Face ID Login',
      'Live Native FCM Push',
      'Release-Signed APK v1.2.13',
    ],
  },
  {
    id: 'fleet360-booking-app',
    name: 'Fleet360 Booking App',
    audience: 'Corporate Clients, Freight Shippers & Guests',
    description:
      'Universal mobile booking app for all mobility domains (Freight & Logistics, Chauffeur, School Bus, Staff Transport, Car Rental). Features 1-Touch Biometrics, Dual-Channel OTP, Multi-Stop Routing, GS1 Barcode Scanning, Live IoT Reefer Temp, e-BOL & e-POD with Photo.',
    href: '/m',
    apkHref: '/api/mobile/download-apk',
    apkFilename: 'Fleet360 Booking App.apk',
    icon: Smartphone,
    gradient: 'from-orange-600 via-amber-600 to-yellow-600',
    ring: 'ring-orange-500/50',
    tag: 'Universal Mobility',
    module: 'booking',
    capabilities: [
      'Dual-Channel OTP',
      '1-Touch Biometrics',
      'Multi-Stop TSP',
      'Cold-Chain IoT',
      'e-BOL & e-POD',
      'Native Android APK',
    ],
  },
  {
    id: 'fsm-technician-app',
    name: 'Fleet360 Field Technician App',
    audience: 'HVAC, MEP, Electrical & FM Field Technicians',
    description:
      'Offline-first mobile PWA & standalone Android APK for field service technicians — IndexedDB offline job cache & photo queue, EN/AR/UR RTL support, 250 m GPS geofenced check-in, QR asset scanner, SOP checklists, Van Stock / spare parts consumption, and dual e-Sign FSR PDF.',
    href: '/technician-app',
    apkHref: '/api/mobile/download-apk?app=technician',
    apkFilename: 'Fleet360-Technician.apk',
    apkVersion: 'v1.2.5',
    icon: Wrench,
    gradient: 'from-emerald-600 via-teal-600 to-cyan-600',
    ring: 'ring-emerald-500/50',
    tag: 'Field Service (FSM)',
    module: 'service-tickets',
    capabilities: [
      'IndexedDB Offline Sync',
      'EN / AR / UR (RTL)',
      '250m GPS Geofence',
      'QR & NFC/RFID Asset Scan',
      'Van Stock & Parts',
      'Digital SOP Checklists',
      'e-Sign FSR PDF',
      'Fingerprint / Face ID Login',
      'Live Native FCM Push',
      'Release-Signed APK v1.2.5',
    ],
  },
  {
    id: 'sts-driver',
    name: 'Fleet360 STS Driver',
    audience: 'Staff Transport Drivers',
    description:
      "On-the-road app for staff bus drivers. Today's trips, depart / arrive, passenger boarding manifest, pre-trip safety checklist, incident reporting.",
    href: '/bus-ops/driver',
    icon: BusFront,
    gradient: 'from-violet-600 to-purple-600',
    ring: 'ring-violet-500/40',
    tag: 'Staff Transport',
    module: 'bus-ops',
    capabilities: ["Today's trips", 'Pre-trip check', 'Boarding manifest', 'Incident report'],
  },
  {
    id: 'sts-passenger',
    name: 'Fleet360 STS Passenger',
    audience: 'Staff Riders',
    description:
      "Companion app for staff riders. Today's bus, BLE / NFC / QR boarding, absence registration, waitlist join with auto-promotion notifications.",
    href: '/bus-ops/passenger',
    icon: UserRound,
    gradient: 'from-cyan-600 to-sky-600',
    ring: 'ring-cyan-500/40',
    tag: 'Staff Transport',
    module: 'bus-ops',
    capabilities: ['Multi-method check-in', 'Absence', 'Waitlist', 'ETA & stop'],
  },
  {
    id: 'rac-counter',
    name: 'Fleet360 RAC Counter',
    audience: 'Rental Counter Staff',
    description:
      'Mobile counter for rental handover and return. Walkaround photos, mileage capture, e-signature, damage flagging.',
    href: '/rental/counter',
    icon: ScanLine,
    gradient: 'from-emerald-600 to-teal-600',
    ring: 'ring-emerald-500/40',
    tag: 'Rent-A-Car',
    module: 'rental',
    capabilities: ['Handover', 'Walkaround', 'E-sign', 'Return'],
  },
  {
    id: 'leasing-field',
    name: 'Fleet360 Leasing Field',
    audience: 'Leasing Field Operators',
    description:
      'Mobile capture for leasing operations on the lot — mileage readings, fuel logs, traffic-fine entry. Posts to existing endpoints.',
    href: '/leasing/field',
    icon: Wrench,
    gradient: 'from-amber-600 to-orange-600',
    ring: 'ring-amber-500/40',
    tag: 'Leasing',
    module: 'leasing',
    capabilities: ['Mileage', 'Fuel', 'Traffic fine', 'Bulk capture'],
  },
  {
    id: 'sb-parent',
    name: 'Fleet360 SchoolBus Parent',
    audience: 'Parents & Guardians',
    description:
      "Today's school bus, ETA at home stop, attendance log, push alerts (departure / boarded / dropped off / no-show), absence registration, medical-alert flag.",
    href: '/school-bus/parent',
    icon: GraduationCap,
    gradient: 'from-orange-600 to-red-600',
    ring: 'ring-orange-500/40',
    tag: 'School Bus',
    module: 'school-bus',
    capabilities: ['Live trip', 'Attendance', 'Absence', 'Alerts'],
  },
  {
    id: 'sb-driver',
    name: 'Fleet360 SchoolBus Driver',
    audience: 'School Bus Drivers & Attendants',
    description:
      'On-the-road app for school bus drivers. Pre-trip safety check, RFID/code scan boarding + alighting, manifest with medical-alert flagging, incident reporting that auto-pages parents.',
    href: '/school-bus/driver',
    icon: BusFront,
    gradient: 'from-red-700 to-rose-700',
    ring: 'ring-red-500/40',
    tag: 'School Bus',
    module: 'school-bus',
    capabilities: ['Pre-trip check', 'RFID scan', 'Manifest', 'Incident'],
  },
];

export default function MobileAppsPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950">
      <header className="sticky top-0 z-10 backdrop-blur-md bg-slate-950/80 border-b border-white/5">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-fuchsia-600 to-pink-600 flex items-center justify-center shadow-lg shadow-fuchsia-500/30">
              <Smartphone className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-xs uppercase tracking-wide text-fuchsia-300/70">Mobile Apps Module</div>
              <h1 className="text-xl font-bold text-white">Fleet360 PWA Gallery</h1>
            </div>
          </div>
          <Link href="/platform" className="text-xs text-slate-400 hover:text-white">
            ← Platform
          </Link>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        <section className="space-y-4">
          <p className="text-slate-400 max-w-3xl text-sm leading-relaxed">
            Installable progressive web apps and release-signed native Android builds. Open the link on your phone, then
            tap &quot;Add to Home Screen&quot; — or install the signed Android APK directly for native biometrics,
            background GPS telemetry, and FCM push alerts.
          </p>
          <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 flex items-start gap-3 text-xs text-emerald-200/90 max-w-4xl">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <strong className="text-emerald-300">Release-Signed Play Store Builds (Driver v1.2.13 &amp; Technician v1.2.5 · API 36):</strong>{' '}
              Signed with the official Fleet360 production release certificate (APK Signature Schemes v1/v2/v3). If
              upgrading a device from an earlier debug-signed APK (Driver v1.2.4 or Technician v1.2.2 and older), please
              uninstall the previous APK once before installing this release — all future updates will upgrade seamlessly
              in place.
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {APPS.map((app) => {
            const Icon = app.icon;
            return (
              <div
                key={app.id}
                className={`group relative overflow-hidden rounded-3xl bg-slate-900/60 border border-white/10 hover:ring-2 ${app.ring} transition-all`}
              >
                <div
                  className={`absolute -top-20 -right-20 w-64 h-64 rounded-full bg-gradient-to-br ${app.gradient} opacity-10 group-hover:opacity-20 blur-3xl transition-opacity`}
                />
                <div className="relative p-6 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-4">
                      <div
                        className={`w-14 h-14 rounded-2xl bg-gradient-to-br ${app.gradient} flex items-center justify-center shadow-lg`}
                      >
                        <Icon className="w-7 h-7 text-white" strokeWidth={1.75} />
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">{app.tag}</div>
                        <h2 className="text-lg font-bold text-white">{app.name}</h2>
                        <p className="text-xs text-slate-400 mt-0.5">{app.audience}</p>
                      </div>
                    </div>
                  </div>

                  <p className="text-sm text-slate-300 leading-relaxed">{app.description}</p>

                  <div className="flex flex-wrap gap-1.5">
                    {app.capabilities.map((c) => (
                      <span
                        key={c}
                        className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[10px] text-slate-300"
                      >
                        {c}
                      </span>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/5">
                    <Link
                      href={app.href}
                      className={`flex-1 min-w-[140px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r ${app.gradient} text-white text-xs sm:text-sm font-semibold hover:opacity-90 transition-opacity`}
                    >
                      Open Web App <ArrowRight className="w-4 h-4" />
                    </Link>
                    {app.apkHref && (
                      <a
                        href={app.apkHref}
                        download={app.apkFilename ?? 'Fleet360.apk'}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs sm:text-sm font-semibold border border-emerald-500/30 transition-all shadow-md"
                      >
                        <Download className="w-4 h-4 text-emerald-400" />
                        {app.apkVersion ? `Download APK ${app.apkVersion}` : 'Download APK'}
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </section>

        <section className="rounded-2xl bg-slate-900/40 border border-white/5 p-6 text-sm text-slate-400 space-y-3">
          <div className="flex items-center gap-2 text-white font-semibold">
            <Apple className="w-4 h-4" />
            iOS Add to Home Screen
          </div>
          <ol className="list-decimal pl-5 space-y-1 text-xs">
            <li>
              Open the app URL in <strong>Safari</strong> (Chrome on iOS won&apos;t trigger install).
            </li>
            <li>
              Tap the Share button → <strong>Add to Home Screen</strong>.
            </li>
            <li>The app launches standalone (no Safari chrome) from the home-screen icon.</li>
          </ol>
          <div className="border-t border-white/5 pt-3">
            <div className="text-white font-semibold text-xs mb-1">Android</div>
            <p className="text-xs">
              Chrome shows the install prompt automatically when the manifest is detected. Or use the menu →
              &quot;Install app&quot;.
            </p>
          </div>
          <div className="border-t border-white/5 pt-3 text-xs italic">
            Web Bluetooth + Web NFC are <strong>Android-only</strong> (Chrome). iOS staff can still use QR + manual
            boarding methods.
          </div>
        </section>
      </main>
    </div>
  );
}
