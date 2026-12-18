/**
 * src/lib/auth/biometric-client.ts
 *
 * Client-side Biometric Authentication SDK for both:
 *  - Field Technician Mobile App (/login?next=%2Ftechnician-app & /technician-app)
 *  - Driver Mobile App (/driver-app, /driver-app/enroll-biometric, /driver-app/today)
 *
 * Automatically selects the best hardware authenticator on the device:
 *  1. Native Android Keystore ECDSA P-256 + androidx.biometric.BiometricPrompt
 *     via `window.Fleet360Android` when running inside Fleet360-Technician.apk
 *     or Fleet360-Driver.apk.
 *  2. Standard W3C WebAuthn Passkeys (`@simplewebauthn/browser`) when running
 *     in Mobile Safari, Mobile Chrome, or Desktop PWAs.
 */

export type BiometricMode = 'native-android' | 'webauthn' | 'none';
export type BiometricSurface = 'technician' | 'driver';

export interface BiometricCapability {
  available: boolean;
  mode: BiometricMode;
  label: string;
}

export interface LocalBiometricHint {
  email: string;
  mode: 'native-android' | 'webauthn';
  keyId?: string;
  deviceName?: string;
  enrolledAt: string;
}

export interface BiometricStatusResponse {
  hasSession: boolean;
  hasBiometricRegistered: boolean;
  hasWebAuthn?: boolean;
  hasNativeAndroid?: boolean;
  credentialCount?: number;
  usernameHint?: string;
  devices?: Array<{
    id: string;
    deviceName: string;
    mode: 'native-android' | 'webauthn';
    lastUsedAt: string | null;
    createdAt: string;
  }>;
}

export interface BiometricAuthUserPayload {
  ok: true;
  userId: string;
  tenantId: string;
  biometricMethod?: string;
  user?: {
    id: string;
    driverId?: string | null;
    username?: string | null;
    email?: string;
    firstName?: string | null;
    lastName?: string | null;
    roleCode?: string;
    roleName?: string;
    effectiveRoleId?: string | null;
    isTenantOverride?: boolean;
    originalRoleCode?: string;
  };
  tenant?: {
    id: string;
    name: string;
    code?: string | null;
    plan?: string;
    defaultLanguage?: string;
    enabledModules?: string[];
  };
  permissions?: string[];
  backendToken?: string | null;
  sessionToken?: string | null;
  driverSessionToken?: string | null;
}

interface NativeBiometricBridge {
  getAppVariant?: () => string;
  isBiometricAvailable?: () => boolean;
  hasNativeBiometricKey?: (keyId: string) => boolean;
  deleteNativeBiometricKey?: (keyId: string) => void;
  enrollNativeBiometric?: (challenge: string, userLabel: string) => void;
  authenticateNativeBiometric?: (
    keyId: string,
    challenge: string,
    title: string,
    subtitle: string,
  ) => void;
}

interface NativeBiometricEventDetail {
  ok: boolean;
  action?: 'enroll' | 'auth';
  cancelled?: boolean;
  code?: string;
  error?: string;
  keyId?: string;
  publicKeySpkiBase64?: string;
  signatureBase64?: string;
  deviceName?: string;
}

function getNativeBridge(): NativeBiometricBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { Fleet360Android?: NativeBiometricBridge };
  return w.Fleet360Android ?? null;
}

function hintStorageKey(surface: BiometricSurface): string {
  return `fleet360_bio_hint_${surface}`;
}

export function getLocalBiometricHint(surface: BiometricSurface): LocalBiometricHint | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(hintStorageKey(surface));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalBiometricHint>;
    if (!parsed || typeof parsed.email !== 'string' || !parsed.email.trim()) return null;
    if (parsed.mode !== 'native-android' && parsed.mode !== 'webauthn') return null;
    return {
      email: parsed.email.trim(),
      mode: parsed.mode,
      keyId: typeof parsed.keyId === 'string' ? parsed.keyId : undefined,
      deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined,
      enrolledAt: typeof parsed.enrolledAt === 'string' ? parsed.enrolledAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalBiometricHint(surface: BiometricSurface, hint: LocalBiometricHint): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(hintStorageKey(surface), JSON.stringify(hint));
    localStorage.setItem(`fleet360_last_email_${surface}`, hint.email);
  } catch {
    // ignore storage quota errors
  }
}

export function clearLocalBiometricHint(surface: BiometricSurface): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(hintStorageKey(surface));
  } catch {
    // ignore
  }
}

export function getRememberedEmail(surface: BiometricSurface): string {
  if (typeof window === 'undefined') return '';
  try {
    const hint = getLocalBiometricHint(surface);
    if (hint?.email) return hint.email;
    const direct = localStorage.getItem(`fleet360_last_email_${surface}`);
    if (direct) return direct;
    if (surface === 'driver') {
      return localStorage.getItem('fleet360_driver_email') || '';
    }
    return '';
  } catch {
    return '';
  }
}

export function saveRememberedEmail(surface: BiometricSurface, email: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = email.trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(`fleet360_last_email_${surface}`, trimmed);
  } catch {
    // ignore
  }
}

export function buildBiometricUrl(path: string, apiBase?: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (!apiBase) return cleanPath;
  const base = apiBase.replace(/\/+$/, '');
  return `${base}${cleanPath}`;
}

export async function detectBiometricCapability(): Promise<BiometricCapability> {
  if (typeof window === 'undefined') {
    return { available: false, mode: 'none', label: '' };
  }

  const bridge = getNativeBridge();
  try {
    if (bridge && typeof bridge.isBiometricAvailable === 'function') {
      if (bridge.isBiometricAvailable()) {
        return {
          available: true,
          mode: 'native-android',
          label: 'Fingerprint / Face Unlock',
        };
      }
      // Inside Android APK without hardware biometric configured — do NOT fall back
      // to broken WebView WebAuthn.
      return { available: false, mode: 'none', label: '' };
    }
  } catch {
    // Fall through to WebAuthn probe
  }

  try {
    if (
      window.PublicKeyCredential &&
      typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
    ) {
      const ok = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      if (ok) {
        return {
          available: true,
          mode: 'webauthn',
          label: 'Fingerprint / Face ID',
        };
      }
    }
  } catch {
    // WebAuthn unavailable
  }

  return { available: false, mode: 'none', label: '' };
}

function waitForNativeBiometricResult(
  expectedAction: 'enroll' | 'auth',
  invoke: () => void,
  timeoutMs = 90_000,
): Promise<NativeBiometricEventDetail> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('fleet360:biometric-result', onResult as EventListener);
      clearTimeout(timer);
    };
    const onResult = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeBiometricEventDetail>).detail;
      if (!detail || (detail.action && detail.action !== expectedAction)) return;
      if (settled) return;
      settled = true;
      cleanup();
      resolve(detail);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Biometric prompt timed out. Please try again.'));
    }, timeoutMs);

    window.addEventListener('fleet360:biometric-result', onResult as EventListener);
    try {
      invoke();
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('Failed to launch biometric prompt.'));
      }
    }
  });
}

export async function fetchBiometricStatus(options?: {
  apiBase?: string;
  bearerToken?: string | null;
}): Promise<BiometricStatusResponse | null> {
  try {
    const headers: Record<string, string> = {};
    if (options?.bearerToken) {
      headers.Authorization = `Bearer ${options.bearerToken}`;
    }
    const res = await fetch(buildBiometricUrl('/api/driver-app/auth/biometric/status', options?.apiBase), {
      credentials: 'include',
      cache: 'no-store',
      headers,
    });
    if (!res.ok) return null;
    return (await res.json()) as BiometricStatusResponse;
  } catch {
    return null;
  }
}

export async function enrollDeviceBiometric(options: {
  surface: BiometricSurface;
  apiBase?: string;
  bearerToken?: string | null;
  appName?: string;
  deviceName?: string;
  userLabel?: string;
}): Promise<{ ok: true; credentialId: string; deviceName: string; email: string; mode: 'native-android' | 'webauthn' }> {
  const capability = await detectBiometricCapability();
  if (!capability.available || capability.mode === 'none') {
    throw new Error('Biometric authentication is not available on this device.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.bearerToken) {
    headers.Authorization = `Bearer ${options.bearerToken}`;
  }

  const startRes = await fetch(buildBiometricUrl('/api/driver-app/auth/biometric/register', options.apiBase), {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      mode: capability.mode,
      appName: options.appName || (options.surface === 'technician' ? 'Fleet360 Field Technician' : 'Fleet360 Driver'),
    }),
  });
  const startJson = (await startRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!startRes.ok) {
    throw new Error(String(startJson.error || `Biometric setup failed (${startRes.status})`));
  }

  if (capability.mode === 'native-android') {
    const bridge = getNativeBridge();
    if (!bridge?.enrollNativeBiometric) {
      throw new Error('Native biometric bridge is unavailable. Please update the APK.');
    }
    const challenge = String(startJson.challenge || '');
    const userLabel =
      options.userLabel ||
      String(startJson.userName || startJson.userDisplayName || 'Fleet360 Account');

    const nativeRes = await waitForNativeBiometricResult('enroll', () => {
      bridge.enrollNativeBiometric?.(challenge, userLabel);
    });
    if (!nativeRes.ok) {
      if (nativeRes.cancelled) {
        throw new Error('Biometric enrollment cancelled.');
      }
      throw new Error(nativeRes.error || 'Android biometric verification failed.');
    }

    const finishRes = await fetch(
      buildBiometricUrl('/api/driver-app/auth/biometric/register/finish', options.apiBase),
      {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          mode: 'native-android',
          keyId: nativeRes.keyId,
          publicKeySpkiBase64: nativeRes.publicKeySpkiBase64,
          signatureBase64: nativeRes.signatureBase64,
          deviceName: options.deviceName || nativeRes.deviceName || 'Android Device',
        }),
      },
    );
    const finishJson = (await finishRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!finishRes.ok || !finishJson.ok) {
      throw new Error(String(finishJson.error || `Enrollment verification failed (${finishRes.status})`));
    }

    const email = String(finishJson.email || startJson.userName || '');
    const credentialId = String(finishJson.credentialId || nativeRes.keyId || '');
    const deviceName = String(finishJson.deviceName || nativeRes.deviceName || 'Android Device');

    if (email) {
      saveLocalBiometricHint(options.surface, {
        email,
        mode: 'native-android',
        keyId: credentialId,
        deviceName,
        enrolledAt: new Date().toISOString(),
      });
    }
    return { ok: true, credentialId, deviceName, email, mode: 'native-android' };
  }

  const webauthn = await import('@simplewebauthn/browser');
  let attestation;
  try {
    attestation = await webauthn.startRegistration(
      startJson as unknown as Parameters<typeof webauthn.startRegistration>[0],
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/notallowed|cancel|abort/i.test(msg)) {
      throw new Error('Biometric prompt was cancelled. Tap again to retry.');
    }
    throw err instanceof Error ? err : new Error(msg);
  }

  const finishRes = await fetch(
    buildBiometricUrl('/api/driver-app/auth/biometric/register/finish', options.apiBase),
    {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        mode: 'webauthn',
        response: attestation,
        deviceName: options.deviceName || `${options.surface === 'technician' ? 'Technician' : 'Driver'} Mobile`,
      }),
    },
  );
  const finishJson = (await finishRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!finishRes.ok || !finishJson.ok) {
    throw new Error(String(finishJson.error || `Biometric registration failed (${finishRes.status})`));
  }

  const email = String(finishJson.email || '');
  const credentialId = String(finishJson.credentialId || '');
  const deviceName = String(finishJson.deviceName || 'Mobile Passkey');
  if (email) {
    saveLocalBiometricHint(options.surface, {
      email,
      mode: 'webauthn',
      keyId: credentialId,
      deviceName,
      enrolledAt: new Date().toISOString(),
    });
  }

  return { ok: true, credentialId, deviceName, email, mode: 'webauthn' };
}

export async function authenticateWithBiometric(options: {
  surface: BiometricSurface;
  username: string;
  apiBase?: string;
}): Promise<BiometricAuthUserPayload> {
  const ident = options.username.trim();
  if (!ident) {
    throw new Error('Enter your email or employee ID first to use biometric sign-in.');
  }

  const capability = await detectBiometricCapability();
  if (!capability.available || capability.mode === 'none') {
    throw new Error('Biometric sign-in is not available on this device.');
  }

  const startRes = await fetch(
    buildBiometricUrl('/api/driver-app/auth/biometric/login/start', options.apiBase),
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: ident,
        mode: capability.mode,
      }),
    },
  );
  const startJson = (await startRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!startRes.ok) {
    if (startRes.status === 404) {
      throw new Error(
        'Biometric sign-in is not set up for this account on this device yet. Sign in with your password first to enable Fingerprint / Face ID.',
      );
    }
    throw new Error(String(startJson.error || `Biometric sign-in failed (${startRes.status})`));
  }

  const targetUserId = String(startJson.userId || startJson.driverId || '');

  if (capability.mode === 'native-android') {
    const bridge = getNativeBridge();
    if (!bridge?.authenticateNativeBiometric) {
      throw new Error('Native biometric bridge is unavailable.');
    }

    const serverIds = Array.isArray(startJson.nativeCredentialIds)
      ? (startJson.nativeCredentialIds as string[])
      : [];
    const hint = getLocalBiometricHint(options.surface);
    let selectedKeyId = '';
    if (hint?.keyId && serverIds.includes(hint.keyId)) {
      if (!bridge.hasNativeBiometricKey || bridge.hasNativeBiometricKey(hint.keyId)) {
        selectedKeyId = hint.keyId;
      }
    }
    if (!selectedKeyId) {
      for (const candidate of serverIds) {
        if (!bridge.hasNativeBiometricKey || bridge.hasNativeBiometricKey(candidate)) {
          selectedKeyId = candidate;
          break;
        }
      }
    }
    if (!selectedKeyId) {
      throw new Error(
        'No biometric key found on this phone for this account. Please sign in with your password and enable Biometric Login.',
      );
    }

    const title =
      options.surface === 'technician'
        ? 'Fleet360 Field Technician'
        : 'Fleet360 Driver Sign In';
    const subtitle = `Confirm Fingerprint or Face to sign in as ${ident}`;

    const nativeRes = await waitForNativeBiometricResult('auth', () => {
      bridge.authenticateNativeBiometric?.(
        selectedKeyId,
        String(startJson.challenge || ''),
        title,
        subtitle,
      );
    });
    if (!nativeRes.ok) {
      if (nativeRes.cancelled) {
        throw new Error('Biometric sign-in cancelled.');
      }
      throw new Error(nativeRes.error || 'Biometric verification failed.');
    }

    const finishRes = await fetch(
      buildBiometricUrl('/api/driver-app/auth/biometric/login/finish', options.apiBase),
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'native-android',
          userId: targetUserId,
          driverId: targetUserId,
          keyId: nativeRes.keyId || selectedKeyId,
          signatureBase64: nativeRes.signatureBase64,
        }),
      },
    );
    const finishJson = (await finishRes.json().catch(() => ({}))) as Partial<BiometricAuthUserPayload> & {
      error?: string;
      message?: string;
    };
    if (!finishRes.ok || !finishJson.ok) {
      throw new Error(
        finishJson.message || finishJson.error || `Biometric login failed (${finishRes.status})`,
      );
    }

    saveRememberedEmail(options.surface, finishJson.user?.email || ident);
    return finishJson as BiometricAuthUserPayload;
  }

  const webauthn = await import('@simplewebauthn/browser');
  let assertion;
  try {
    assertion = await webauthn.startAuthentication(
      startJson as unknown as Parameters<typeof webauthn.startAuthentication>[0],
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/notallowed|cancel|abort/i.test(msg)) {
      throw new Error('Biometric sign-in was cancelled. Tap again or use your password.');
    }
    throw err instanceof Error ? err : new Error(msg);
  }

  const finishRes = await fetch(
    buildBiometricUrl('/api/driver-app/auth/biometric/login/finish', options.apiBase),
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'webauthn',
        response: assertion,
        userId: targetUserId,
        driverId: targetUserId,
      }),
    },
  );
  const finishJson = (await finishRes.json().catch(() => ({}))) as Partial<BiometricAuthUserPayload> & {
    error?: string;
    message?: string;
  };
  if (!finishRes.ok || !finishJson.ok) {
    throw new Error(
      finishJson.message || finishJson.error || `Biometric sign-in failed (${finishRes.status})`,
    );
  }

  saveRememberedEmail(options.surface, finishJson.user?.email || ident);
  return finishJson as BiometricAuthUserPayload;
}

export async function disableDeviceBiometric(options: {
  surface: BiometricSurface;
  apiBase?: string;
  bearerToken?: string | null;
  credentialId?: string;
  all?: boolean;
}): Promise<void> {
  const hint = getLocalBiometricHint(options.surface);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.bearerToken) {
    headers.Authorization = `Bearer ${options.bearerToken}`;
  }

  const res = await fetch(buildBiometricUrl('/api/driver-app/auth/biometric/register', options.apiBase), {
    method: 'DELETE',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      credentialId: options.credentialId || hint?.keyId,
      all: options.all ?? !options.credentialId,
    }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `Failed to disable biometric sign-in (${res.status})`);
  }

  const bridge = getNativeBridge();
  const keyToRemove = options.credentialId || hint?.keyId;
  if (keyToRemove && bridge?.deleteNativeBiometricKey) {
    try {
      bridge.deleteNativeBiometricKey(keyToRemove);
    } catch {
      // ignore local keystore cleanup errors
    }
  }
  clearLocalBiometricHint(options.surface);
}
