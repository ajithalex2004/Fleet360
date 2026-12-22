/**
 * Module chrome registry: the name, badge icon and accent the shared top bar
 * (PlatformHomeBar, mounted once in AppShell) shows for each module.
 *
 * Keyed by the first URL segment, so /logistics/drayage/assignment resolves
 * to "logistics". Names are plain English; PlatformHomeBar runs them through
 * tLabel() so Arabic comes from arabicLabels in LanguageContext.
 *
 * Add a module here when you add a new top-level folder under src/app/(app)
 * (or a shell that wraps AppShell); unknown segments fall back to a neutral
 * "Fleet360" badge rather than a wrong module name.
 */

export interface ModuleChrome {
  moduleName: string;
  moduleIcon: string;
  accentColor: string;
}

const MODULE_CHROME: Record<string, ModuleChrome> = {
  admin:            { moduleName: 'Admin',                     moduleIcon: 'A',  accentColor: 'from-red-500 to-rose-600' },
  ambulance:        { moduleName: 'Ambulance Management',      moduleIcon: '🚑', accentColor: 'from-rose-600 to-red-700' },
  'ai-platform':    { moduleName: 'AI Platform',               moduleIcon: 'AI', accentColor: 'from-purple-500 to-indigo-600' },
  approvals:        { moduleName: 'Approvals',                 moduleIcon: 'A',  accentColor: 'from-violet-500 to-purple-600' },
  assets:           { moduleName: 'Assets & Inventory',        moduleIcon: '🏗️', accentColor: 'from-yellow-400 to-amber-600' },
  'booking-portal': { moduleName: 'Booking Portal',            moduleIcon: '📲', accentColor: 'from-sky-500 to-blue-600' },
  'bus-ops':        { moduleName: 'Staff Transportation',      moduleIcon: 'B',  accentColor: 'from-purple-500 to-pink-600' },
  compliance:       { moduleName: 'Compliance & Regulatory',   moduleIcon: 'C',  accentColor: 'from-cyan-500 to-blue-600' },
  'customer-mgmt':  { moduleName: 'Customer Management',       moduleIcon: 'C',  accentColor: 'from-cyan-500 to-blue-600' },
  dispatch:         { moduleName: 'Dispatch Control',          moduleIcon: '🚦', accentColor: 'from-blue-500 to-cyan-500' },
  'driver-feedback':{ moduleName: 'Driver Feedback',           moduleIcon: 'DF', accentColor: 'from-blue-500 to-cyan-600' },
  'driver-mgmt':    { moduleName: 'Driver Management',         moduleIcon: 'D',  accentColor: 'from-blue-500 to-indigo-600' },
  finance:          { moduleName: 'Finance & Billing',         moduleIcon: 'FN', accentColor: 'from-green-500 to-emerald-600' },
  fleet:            { moduleName: 'Fleet Management',          moduleIcon: 'F',  accentColor: 'from-orange-500 to-amber-600' },
  incidents:        { moduleName: 'Incident & Emergency Response System', moduleIcon: '🚨', accentColor: 'from-red-500 to-rose-600' },
  leasing:          { moduleName: 'Vehicle Leasing',           moduleIcon: 'VL', accentColor: 'from-violet-500 to-purple-600' },
  locations:        { moduleName: 'Locations',                 moduleIcon: 'L',  accentColor: 'from-blue-500 to-indigo-600' },
  logistics:        { moduleName: 'Logistics',                 moduleIcon: '🚛', accentColor: 'from-amber-500 to-orange-600' },
  maintenance:      { moduleName: 'Vehicle Maintenance',       moduleIcon: 'VM', accentColor: 'from-blue-500 to-indigo-600' },
  outsourcing:      { moduleName: 'Outsourcing Partners',      moduleIcon: 'OP', accentColor: 'from-indigo-500 to-blue-600' },
  rental:           { moduleName: 'Rent-a-Car',                moduleIcon: 'RC', accentColor: 'from-teal-500 to-cyan-600' },
  reports:          { moduleName: 'Reports & Analytics',       moduleIcon: 'RP', accentColor: 'from-slate-500 to-slate-600' },
  'school-bus':     { moduleName: 'School Bus Transportation', moduleIcon: '🏫', accentColor: 'from-yellow-400 to-amber-500' },
  'service-tickets':{ moduleName: 'Field Service Management',  moduleIcon: '🛠️', accentColor: 'from-sky-500 to-indigo-600' },
  sustainability:   { moduleName: 'Sustainability & ESG',      moduleIcon: '🌱', accentColor: 'from-emerald-500 to-green-600' },
  vendors:          { moduleName: 'Vendors',                   moduleIcon: 'V',  accentColor: 'from-emerald-500 to-teal-600' },
};

const FALLBACK: ModuleChrome = {
  moduleName: 'Fleet360',
  moduleIcon: 'F',
  accentColor: 'from-blue-500 to-indigo-600',
};

/** Module chrome for a pathname, by its first segment. */
export function resolveModuleChrome(pathname: string | null | undefined): ModuleChrome {
  const segment = (pathname ?? '').split('/').filter(Boolean)[0] ?? '';
  return MODULE_CHROME[segment] ?? FALLBACK;
}

/** Exposed for tests: every registered first segment. */
export const MODULE_CHROME_SEGMENTS: readonly string[] = Object.keys(MODULE_CHROME);
