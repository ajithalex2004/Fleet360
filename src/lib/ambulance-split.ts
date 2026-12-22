/**
 * Transition for the Ambulance Management split.
 *
 * 'ambulance-mgmt' was carved out of 'incidents' (December 2026). So that
 * no tenant or user loses ambulance access on deploy:
 *
 *  1. Tenants. Migration 20261222100000_ambulance_mgmt_module gives every
 *     tenant with 'incidents' an 'ambulance-mgmt' tenant_modules row and then
 *     writes AMBULANCE_SPLIT_MARKER to platform_settings. Until the marker
 *     exists, tenantModulesFor() (src/lib/module-policies.ts) treats
 *     'incidents' as also granting 'ambulance-mgmt'. After it exists, the
 *     stored rows decide, so a tenant admin can switch either module off.
 *
 *  2. Users. The same migration copies every role's 'incidents' permissions
 *     to 'ambulance-mgmt'. Permission checks run on login tokens, in Next.js
 *     and in the Go backend, so PERMISSION_FALLBACK_MODULES also honours
 *     'incidents' permissions for 'ambulance-mgmt' (hasPermission() and the
 *     Go policy's moduleAliases). Remove that entry once the migration has
 *     run in every environment and old tokens have expired; that is when a
 *     role can hold incidents access without ambulance access.
 */

export const AMBULANCE_MGMT = 'ambulance-mgmt' as const;

/** platform_settings key the migration writes when entitlements have been copied. */
export const AMBULANCE_SPLIT_MARKER = 'module_split.ambulance_mgmt';

/**
 * Module whose permissions also satisfy checks on another module, for
 * modules split out of an existing one. Honoured by hasPermission() and
 * exported to the Go backend with the module aliases.
 */
export const PERMISSION_FALLBACK_MODULES: Readonly<Record<string, readonly string[]>> = {
  [AMBULANCE_MGMT]: ['incidents'],
};

/**
 * Stored tenant module keys with the grandfather rule applied: before the
 * split migration has run, 'incidents' also grants 'ambulance-mgmt'.
 */
export function withAmbulanceGrandfather(stored: readonly string[], migrated: boolean): string[] {
  if (migrated) return [...stored];
  const hasIncidents = stored.includes('incidents');
  return hasIncidents && !stored.includes(AMBULANCE_MGMT) ? [...stored, AMBULANCE_MGMT] : [...stored];
}
