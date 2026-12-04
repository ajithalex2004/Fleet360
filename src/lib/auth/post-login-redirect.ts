/**
 * Safe post-login redirect resolver.
 *
 * Keeps mobile APK / deep-link logins (e.g. `Fleet360-Technician.apk` hitting
 * `/technician-app` -> `/login?next=%2Ftechnician-app`) inside their intended
 * mobile workspace instead of bouncing field technicians to the desktop `/platform`.
 *
 * Strictly rejects open-redirect payloads (`//evil.com`, `https://…`, `\…`, `/api/…`, `/login`).
 */

export function resolveSafePostLoginPath(
  nextParam: string | null | undefined,
  roleCode?: string | null,
): string {
  const raw = (nextParam ?? '').trim();
  if (
    raw &&
    raw.startsWith('/') &&
    !raw.startsWith('//') &&
    !raw.includes('\\') &&
    !raw.startsWith('/api/') &&
    raw !== '/login' &&
    !raw.startsWith('/login?')
  ) {
    return raw;
  }
  if ((roleCode ?? '').trim().toUpperCase() === 'FIELD_TECHNICIAN') {
    return '/technician-app';
  }
  return '/platform';
}
