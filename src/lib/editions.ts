/**
 * src/lib/editions.ts
 *
 * Canonical Commercial Editions & Self-Contained Expansion Module Registry.
 *
 * Packages Fleet360's 24 platform modules into focused commercial editions
 * without duplicating module definitions: every key references `@/lib/modules`
 * (`ModuleKey`) and respects tenant-level policies and RBAC.
 *
 * Edition C (Mobility & Fleet Expansion — GA) packages 6 self-contained
 * expansion modules that can be enabled individually or as a unified suite:
 *   1. Vehicle Master & Telematics (`fleet`, `driver-mgmt`)
 *   2. Workshop & Preventive Maintenance (`maintenance`, `vendors`)
 *   3. RAC Counter & Short-Term Rental (`rental`)
 *   4. Corporate Vehicle Leasing (`leasing`)
 *   5. Salik, RTA & Regulatory Compliance (`compliance`)
 *   6. Staff & School Bus Operations (`bus-ops`, `school-bus`)
 */

import { MODULE_BY_KEY, type AccountPrefixGroup, type ModuleKey } from '@/lib/modules';

export type EditionId = 'edition-a-drayage' | 'edition-b-fsm' | 'edition-c-mobility';

export type EditionCExpansionPackId =
  | 'edition-c-fleet'
  | 'edition-c-workshop'
  | 'edition-c-rac'
  | 'edition-c-leasing'
  | 'edition-c-compliance'
  | 'edition-c-transit';

export interface ExpansionPackDef {
  id: EditionCExpansionPackId;
  editionId: 'edition-c-mobility';
  code: string;
  name: string;
  shortName: string;
  tagline: string;
  /** Canonical module keys bundled in this self-contained expansion pack. */
  modules: readonly ModuleKey[];
  /** Optional supporting modules recommended alongside this pack. */
  recommendedWith?: readonly ModuleKey[];
  /** Chart-of-Accounts prefix groups posted by this pack. */
  accountPrefixes: readonly AccountPrefixGroup[];
  /** Primary landing route when the pack is opened. */
  primaryHref: string;
  /** External self-service portals included in this pack (if any). */
  portals: readonly string[];
  /** Key capabilities highlighted in admin & onboarding UIs. */
  highlights: readonly string[];
  status: 'ga';
}

export interface ProductEditionDef {
  id: EditionId;
  code: 'EDITION_A' | 'EDITION_B' | 'EDITION_C';
  name: string;
  shortName: string;
  tagline: string;
  modules: readonly ModuleKey[];
  expansionPackIds?: readonly EditionCExpansionPackId[];
  status: 'ga';
}

/**
 * Edition C self-contained expansion modules (GA).
 * Every pack owns distinct API routes (`apiPathPrefixes`), UI surfaces,
 * feature flags (`@/lib/module-features`), and CoA ledger prefixes.
 */
export const EDITION_C_EXPANSION_PACKS: readonly ExpansionPackDef[] = [
  {
    id: 'edition-c-fleet',
    editionId: 'edition-c-mobility',
    code: 'ED_C_FLEET',
    name: 'Vehicle Master & Turnkey Telematics',
    shortName: 'Vehicle Master',
    tagline: 'Asset registry, fuel logs, TCO analytics, driver roster & 5 turnkey GPS connectors',
    modules: ['fleet', 'driver-mgmt'],
    accountPrefixes: [],
    primaryHref: '/fleet',
    portals: ['/driver-app'],
    highlights: ['Vehicle Master & TCO', 'Fuel & Odometer Sync', 'Teltonika / Ruptela / Wialon / Geotab / Samsara'],
    status: 'ga',
  },
  {
    id: 'edition-c-workshop',
    editionId: 'edition-c-mobility',
    code: 'ED_C_WORKSHOP',
    name: 'Workshop & Preventive Maintenance',
    shortName: 'Workshop',
    tagline: 'Service requests, garage quotations, estimate approvals, work orders & PM schedules',
    modules: ['maintenance', 'vendors'],
    recommendedWith: ['fleet'],
    accountPrefixes: [],
    primaryHref: '/maintenance',
    portals: [],
    highlights: ['Work Orders & Job Cards', 'Garage Quotations & Approvals', 'Odometer PM Schedules'],
    status: 'ga',
  },
  {
    id: 'edition-c-rac',
    editionId: 'edition-c-mobility',
    code: 'ED_C_RAC',
    name: 'RAC Counter & Short-Term Rental',
    shortName: 'RAC Counter',
    tagline: 'Counter dispatch, dynamic pricing, customer KYC, deposits, damage claims & RAC portal',
    modules: ['rental'],
    recommendedWith: ['fleet', 'finance'],
    accountPrefixes: ['RAC'],
    primaryHref: '/rental',
    portals: ['/rac-portal'],
    highlights: ['RAC Counter & Agreements', 'Dynamic Yield Pricing', 'Deposit Refunds & Damage Claims'],
    status: 'ga',
  },
  {
    id: 'edition-c-leasing',
    editionId: 'edition-c-mobility',
    code: 'ED_C_LEASING',
    name: 'Corporate Vehicle Leasing',
    shortName: 'Corporate Leasing',
    tagline: 'Long-term lease contracts, payment schedules, e-signing, returns & lessee portal',
    modules: ['leasing'],
    recommendedWith: ['fleet', 'finance'],
    accountPrefixes: ['LEASING'],
    primaryHref: '/leasing',
    portals: ['/leasing-portal'],
    highlights: ['Lease Contracts & Schedules', 'Vehicle Return Settlement', 'Salik & Fine Re-Billing'],
    status: 'ga',
  },
  {
    id: 'edition-c-compliance',
    editionId: 'edition-c-mobility',
    code: 'ED_C_COMPLIANCE',
    name: 'Salik, RTA & Regulatory Compliance',
    shortName: 'Salik & RTA',
    tagline: 'UAE RTA permits, Mulkiya & insurance expiry alerts, Salik accounts & fine matching',
    modules: ['compliance'],
    recommendedWith: ['fleet'],
    accountPrefixes: [],
    primaryHref: '/compliance',
    portals: [],
    highlights: ['Salik Toll Reconciliation', 'RTA Permits & Mulkiya Vault', 'Automated Expiry Alerts'],
    status: 'ga',
  },
  {
    id: 'edition-c-transit',
    editionId: 'edition-c-mobility',
    code: 'ED_C_TRANSIT',
    name: 'Staff & School Bus Operations',
    shortName: 'Staff & School Bus',
    tagline: 'Corporate shuttle routes, school bus RFID/BLE attendance, guardian alerts & route optimizer',
    modules: ['bus-ops', 'school-bus'],
    recommendedWith: ['fleet', 'driver-mgmt'],
    accountPrefixes: ['STAFF_TRANSPORT', 'SCHOOL_BUS'],
    primaryHref: '/bus-ops',
    portals: ['/driver-app'],
    highlights: ['Staff Shuttle Dispatch & SLA', 'School Bus RFID & Guardian Alerts', 'Disruption Recovery & Optimizer'],
    status: 'ga',
  },
];

export const EDITION_C_MODULE_KEYS: readonly ModuleKey[] = Array.from(
  new Set(EDITION_C_EXPANSION_PACKS.flatMap((p) => p.modules)),
);

export const PRODUCT_EDITIONS: readonly ProductEditionDef[] = [
  {
    id: 'edition-a-drayage',
    code: 'EDITION_A',
    name: 'Edition A — Port & Container Drayage OS',
    shortName: 'Edition A · Drayage',
    tagline: 'Jebel Ali / Khalifa Port e-Tokens, 2x20FT bogie dispatch, demurrage radar & UAE VAT billing',
    modules: ['drayage', 'logistics', 'fleet', 'driver-mgmt', 'finance'],
    status: 'ga',
  },
  {
    id: 'edition-b-fsm',
    code: 'EDITION_B',
    name: 'Edition B — Field Service & Facilities OS',
    shortName: 'Edition B · FSM',
    tagline: 'Service requests, SLA control tower, technician mobile PWA, AMC & branded customer portal',
    modules: ['service-tickets', 'assets', 'fleet', 'finance'],
    status: 'ga',
  },
  {
    id: 'edition-c-mobility',
    code: 'EDITION_C',
    name: 'Edition C — Fleet, RAC, Leasing & Bus Ops',
    shortName: 'Edition C · Mobility',
    tagline: 'Self-contained expansion suite: Vehicle Master, Workshop, RAC, Corporate Leasing, Salik/RTA & Transit',
    modules: [...EDITION_C_MODULE_KEYS, 'finance'],
    expansionPackIds: EDITION_C_EXPANSION_PACKS.map((p) => p.id),
    status: 'ga',
  },
];

export const EDITION_BY_ID: Readonly<Record<EditionId, ProductEditionDef>> = PRODUCT_EDITIONS.reduce(
  (acc, ed) => {
    acc[ed.id] = ed;
    return acc;
  },
  {} as Record<EditionId, ProductEditionDef>,
);

export const EXPANSION_PACK_BY_ID: Readonly<Record<EditionCExpansionPackId, ExpansionPackDef>> =
  EDITION_C_EXPANSION_PACKS.reduce(
    (acc, pack) => {
      acc[pack.id] = pack;
      return acc;
    },
    {} as Record<EditionCExpansionPackId, ExpansionPackDef>,
  );

export function getEditionModules(editionId: EditionId): readonly ModuleKey[] {
  return EDITION_BY_ID[editionId]?.modules ?? [];
}

export function isExpansionPackEnabled(
  packId: EditionCExpansionPackId,
  enabledModules: ReadonlySet<string>,
): boolean {
  const pack = EXPANSION_PACK_BY_ID[packId];
  if (!pack) return false;
  return pack.modules.every((k) => enabledModules.has(k));
}

export function isEditionEnabled(
  editionId: EditionId,
  enabledModules: ReadonlySet<string>,
): boolean {
  const ed = EDITION_BY_ID[editionId];
  if (!ed) return false;
  return ed.modules.every((k) => enabledModules.has(k));
}

/**
 * Computes the next enabled module array after toggling one Edition C expansion
 * pack on or off without disturbing unrelated modules.
 */
export function toggleExpansionPackModules(
  currentModules: readonly string[],
  packId: EditionCExpansionPackId,
  enable: boolean,
  allowedToToggle?: (key: ModuleKey) => boolean,
): string[] {
  const pack = EXPANSION_PACK_BY_ID[packId];
  if (!pack) return [...currentModules];
  const next = new Set(currentModules);
  for (const key of pack.modules) {
    if (allowedToToggle && !allowedToToggle(key)) continue;
    if (enable) next.add(key);
    else next.delete(key);
  }
  return [...next];
}

/**
 * Returns every API prefix owned by a given Edition C expansion pack, derived
 * directly from `@/lib/modules` (`MODULE_BY_KEY`).
 */
export function getExpansionPackApiPrefixes(packId: EditionCExpansionPackId): string[] {
  const pack = EXPANSION_PACK_BY_ID[packId];
  if (!pack) return [];
  return Array.from(
    new Set(pack.modules.flatMap((k) => MODULE_BY_KEY[k]?.apiPathPrefixes ?? [])),
  );
}

/** Summarizes which commercial editions & Edition C packs are active for a tenant. */
export function getTenantEditionSummary(enabledModules: readonly string[]): {
  activeEditions: EditionId[];
  activeEditionCPacks: EditionCExpansionPackId[];
} {
  const set = new Set(enabledModules);
  return {
    activeEditions: PRODUCT_EDITIONS.filter((e) => isEditionEnabled(e.id, set)).map((e) => e.id),
    activeEditionCPacks: EDITION_C_EXPANSION_PACKS.filter((p) => isExpansionPackEnabled(p.id, set)).map(
      (p) => p.id,
    ),
  };
}
