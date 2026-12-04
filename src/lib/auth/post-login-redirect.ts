/**
 * Safe post-login redirect & mobile login surface resolver.
 *
 * Keeps mobile APK / deep-link logins (e.g. `Fleet360-Technician.apk` hitting
 * `/technician-app` -> `/login?next=%2Ftechnician-app`, or `/driver-app`)
 * inside their intended dedicated mobile sign-in UI and mobile workspace
 * instead of showing desktop web chrome or bouncing to `/platform`.
 *
 * Strictly rejects open-redirect payloads (`//evil.com`, `https://…`, `\…`, `/api/…`, `/login`).
 */

export type MobileLoginSurface = 'web' | 'technician' | 'driver';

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

export function resolveMobileLoginSurface(options: {
  nextParam?: string | null;
  appParam?: string | null;
  nativeVariant?: string | null;
  storedAppMode?: string | null;
}): MobileLoginSurface {
  const nextRaw = (options.nextParam ?? '').trim();
  const appRaw = (options.appParam ?? '').trim().toLowerCase();
  const nativeRaw = (options.nativeVariant ?? '').trim().toLowerCase();
  const storedRaw = (options.storedAppMode ?? '').trim().toLowerCase();

  if (
    nextRaw === '/technician-app' ||
    nextRaw.startsWith('/technician-app/') ||
    nextRaw.startsWith('/technician-app?') ||
    appRaw === 'technician' ||
    nativeRaw === 'technician'
  ) {
    return 'technician';
  }

  if (
    nextRaw === '/driver-app' ||
    nextRaw.startsWith('/driver-app/') ||
    nextRaw.startsWith('/driver-app?') ||
    appRaw === 'driver' ||
    nativeRaw === 'driver'
  ) {
    return 'driver';
  }

  if (storedRaw === 'technician' && !nextRaw) {
    return 'technician';
  }
  if (storedRaw === 'driver' && !nextRaw) {
    return 'driver';
  }

  return 'web';
}
