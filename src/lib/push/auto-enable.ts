'use client';

/**
 * src/lib/push/auto-enable.ts
 *
 * Automatic, zero-click Push Notification enrollment on first Login / Signup
 * and app launch for Technician App, Driver App, Mobile PWAs, and Web users.
 *
 * - Inside Android APKs (`Fleet360-Technician.apk` / `Fleet360-Driver.apk`):
 *   automatically requests Android 13+ notification permission if needed,
 *   reads `Fleet360Android.getFcmToken()` (with delayed retries on cold boot),
 *   listens for `fleet360:fcm-token` refresh events, and registers to
 *   `/api/push/devices` (plus `/api/service-tickets/technicians/push-token`
 *   for technicians).
 * - In Browsers / Mobile PWAs:
 *   automatically requests `Notification.requestPermission()` once when in
 *   `'default'` state, registers `/push-sw.js`, subscribes via Web Push VAPID
 *   (`/api/push/public-key`), and persists the subscription automatically.
 */

export type AutoPushSurface = 'TECHNICIAN_APK' | 'DRIVER_APK' | 'MOBILE_PWA' | 'WEB';

export interface AutoEnablePushOptions {
  appSurface: AutoPushSurface;
  technicianId?: string;
  bearerToken?: string | null;
  apiBase?: string;
  deviceLabel?: string;
}

interface AndroidBridgeLike {
  getFcmToken?: () => string;
  requestNotificationPermission?: () => void;
}

const PUSH_DEVICE_TOKEN_STORAGE_KEY = 'fleet360_push_device_token';
const registeredKeys = new Set<string>();
let webPermissionPromptedThisSession = false;
let androidPermissionRequestedThisSession = false;

function buildUrl(path: string, apiBase?: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  if (!apiBase) return clean;
  return `${apiBase.replace(/\/+$/, '')}${clean}`;
}

function getAndroidBridge(): AndroidBridgeLike | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { Fleet360Android?: AndroidBridgeLike };
  return w.Fleet360Android ?? null;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function buildHeaders(bearerToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token =
    bearerToken?.trim() ||
    (typeof window !== 'undefined' ? localStorage.getItem('fleet360_session_token')?.trim() : '') ||
    '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function registerFcmTokenToServer(
  fcmToken: string,
  platform: 'ANDROID' | 'IOS',
  opts: AutoEnablePushOptions,
): Promise<boolean> {
  const cleanToken = fcmToken.trim();
  if (cleanToken.length < 16) return false;

  const dedupeKey = `fcm:${opts.appSurface}:${opts.technicianId || ''}:${cleanToken}`;
  if (registeredKeys.has(dedupeKey)) return true;

  const headers = buildHeaders(opts.bearerToken);
  const label =
    opts.deviceLabel ||
    (opts.appSurface === 'TECHNICIAN_APK'
      ? `Technician ${platform} App`
      : opts.appSurface === 'DRIVER_APK'
        ? `Driver ${platform} App`
        : `Fleet360 ${platform} App`);

  const requests: Array<Promise<Response | null>> = [
    fetch(buildUrl('/api/push/devices', opts.apiBase), {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        channel: 'FCM',
        platform,
        appSurface: opts.appSurface,
        token: cleanToken,
        deviceLabel: label,
      }),
    }).catch(() => null),
  ];

  if (opts.appSurface === 'TECHNICIAN_APK' || opts.technicianId) {
    requests.push(
      fetch(buildUrl('/api/service-tickets/technicians/push-token', opts.apiBase), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          technicianId: opts.technicianId || undefined,
          channel: 'FCM',
          platform,
          token: cleanToken,
          deviceLabel: label,
        }),
      }).catch(() => null),
    );
  }

  const results = await Promise.all(requests);
  const anyOk = results.some((r) => Boolean(r?.ok));
  if (anyOk) {
    registeredKeys.add(dedupeKey);
    try {
      localStorage.setItem(PUSH_DEVICE_TOKEN_STORAGE_KEY, cleanToken);
    } catch {
      // ignore storage errors
    }
  }
  return anyOk;
}

async function registerWebPushToServer(opts: AutoEnablePushOptions): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return false;
  }

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'denied') return false;

  if (permission === 'default') {
    if (webPermissionPromptedThisSession) return false;
    webPermissionPromptedThisSession = true;
    try {
      permission = await Notification.requestPermission();
    } catch {
      return false;
    }
  }
  if (permission !== 'granted') return false;

  try {
    const keyRes = await fetch(buildUrl('/api/push/public-key', opts.apiBase), {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!keyRes.ok) return false;
    const keyJson = (await keyRes.json().catch(() => ({}))) as { publicKey?: string };
    const vapidKey = typeof keyJson.publicKey === 'string' ? keyJson.publicKey.trim() : '';
    if (!vapidKey) return false;

    const reg = await navigator.serviceWorker.register('/push-sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const existingSub = await reg.pushManager.getSubscription();
    const sub =
      existingSub ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      }));

    const subJson = sub.toJSON();
    const endpoint = subJson.endpoint?.trim() || '';
    if (!endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) return false;

    const dedupeKey = `webpush:${opts.appSurface}:${opts.technicianId || ''}:${endpoint}`;
    if (registeredKeys.has(dedupeKey)) return true;

    const headers = buildHeaders(opts.bearerToken);
    const label = opts.deviceLabel || navigator.userAgent.slice(0, 120);
    const effectiveSurface: AutoPushSurface =
      opts.appSurface === 'TECHNICIAN_APK' || opts.appSurface === 'DRIVER_APK'
        ? 'MOBILE_PWA'
        : opts.appSurface;

    const requests: Array<Promise<Response | null>> = [
      fetch(buildUrl('/api/push/devices', opts.apiBase), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          channel: 'WEB_PUSH',
          platform: 'WEB',
          appSurface: effectiveSurface,
          subscription: { endpoint, keys: subJson.keys },
          deviceLabel: label,
        }),
      }).catch(() => null),
    ];

    if (opts.appSurface === 'TECHNICIAN_APK' || opts.technicianId) {
      requests.push(
        fetch(buildUrl('/api/service-tickets/technicians/push-token', opts.apiBase), {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            technicianId: opts.technicianId || undefined,
            channel: 'WEB_PUSH',
            subscription: { endpoint, keys: subJson.keys },
            deviceLabel: label,
          }),
        }).catch(() => null),
      );
    }

    const results = await Promise.all(requests);
    const anyOk = results.some((r) => Boolean(r?.ok));
    if (anyOk) {
      registeredKeys.add(dedupeKey);
      try {
        localStorage.setItem(PUSH_DEVICE_TOKEN_STORAGE_KEY, endpoint);
      } catch {
        // ignore
      }
    }
    return anyOk;
  } catch {
    return false;
  }
}

/**
 * Automatically enable and sync push notifications without any manual button.
 * Returns a cleanup callback suitable for React `useEffect`.
 */
export function startAutoEnableMobilePush(opts: AutoEnablePushOptions): () => void {
  if (typeof window === 'undefined') return () => {};

  const timers: number[] = [];
  let disposed = false;
  const bridge = getAndroidBridge();

  if (bridge) {
    if (!androidPermissionRequestedThisSession) {
      androidPermissionRequestedThisSession = true;
      try {
        bridge.requestNotificationPermission?.();
      } catch {
        // ignore
      }
    }

    const trySyncAndroidToken = () => {
      if (disposed) return;
      try {
        const token = bridge.getFcmToken?.()?.trim();
        if (token && token.length >= 16) {
          void registerFcmTokenToServer(token, 'ANDROID', opts);
        }
      } catch {
        // ignore
      }
    };

    trySyncAndroidToken();
    // Cold-start retry in case Firebase Messaging finishes token fetch slightly after WebView boot
    timers.push(window.setTimeout(trySyncAndroidToken, 2_500));
    timers.push(window.setTimeout(trySyncAndroidToken, 8_000));

    const onFcmToken = (ev: Event) => {
      if (disposed) return;
      const detail = (ev as CustomEvent<{ token?: string; platform?: 'ANDROID' | 'IOS' }>).detail;
      if (detail?.token) {
        void registerFcmTokenToServer(detail.token, detail.platform ?? 'ANDROID', opts);
      }
    };
    window.addEventListener('fleet360:fcm-token', onFcmToken);

    return () => {
      disposed = true;
      for (const id of timers) window.clearTimeout(id);
      window.removeEventListener('fleet360:fcm-token', onFcmToken);
    };
  }

  // Browser / Mobile PWA Web Push VAPID auto-enrollment
  void registerWebPushToServer(opts);

  return () => {
    disposed = true;
    for (const id of timers) window.clearTimeout(id);
  };
}

/** One-shot fire-and-forget call right inside login/signup handlers. */
export function triggerAutoEnableMobilePushOnce(opts: AutoEnablePushOptions): void {
  if (typeof window === 'undefined') return;
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      const token = bridge.getFcmToken?.()?.trim();
      if (token && token.length >= 16) {
        void registerFcmTokenToServer(token, 'ANDROID', opts);
      }
    } catch {
      // ignore
    }
    return;
  }
  void registerWebPushToServer(opts);
}

/** Reset dedupe cache (used in tests or on logout). */
export function resetAutoPushSessionCache(): void {
  registeredKeys.clear();
  webPermissionPromptedThisSession = false;
  androidPermissionRequestedThisSession = false;
}
