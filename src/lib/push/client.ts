'use client';

/**
 * Client-side Push Notification helpers for Fleet360 (Web Push VAPID + Native Android FCM).
 *
 * Works across all authenticated web modules, mobile PWAs, and Android APKs
 * (`Fleet360-Driver.apk` & `Fleet360-Technician.apk`) via `/api/push/devices`.
 */

import type { PushAppSurface, PushModuleKey, PushPreferences } from '@/lib/push/unified-dispatcher';

export const PUSH_DEVICE_TOKEN_KEY = 'fleet360_push_device_token';
export const PUSH_SW_URL = '/push-sw.js';

export interface ClientPushChannelStatus {
  webPushConfigured: boolean;
  vapidPublicKey: string | null;
  fcmV1Configured: boolean;
  fcmLegacyConfigured: boolean;
  fcmConfigured: boolean;
  whatsappConfigured: boolean;
  smsConfigured: boolean;
  quarantined: boolean;
}

export interface ClientPushDeviceSummary {
  id: string;
  channel: 'FCM' | 'WEB_PUSH';
  platform: 'ANDROID' | 'IOS' | 'WEB';
  appSurface: PushAppSurface;
  deviceLabel: string | null;
  lastSeenAt: string;
  lastSentAt: string | null;
}

export interface ClientPushDevicesResponse {
  ok: boolean;
  registeredCount: number;
  preferences: PushPreferences;
  devices: ClientPushDeviceSummary[];
  channels: ClientPushChannelStatus;
}

interface Fleet360AndroidPushBridge {
  getFcmToken?: () => string;
  requestNotificationPermission?: () => void;
}

function getAndroidBridge(): Fleet360AndroidPushBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Fleet360Android?: Fleet360AndroidPushBridge }).Fleet360Android;
}

export function isRunningInAndroidApk(): boolean {
  return Boolean(getAndroidBridge());
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export function detectAppSurface(): PushAppSurface {
  if (typeof window === 'undefined') return 'WEB';
  const path = window.location.pathname || '';
  if (isRunningInAndroidApk()) {
    return path.startsWith('/technician-app') ? 'TECHNICIAN_APK' : 'DRIVER_APK';
  }
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  if (standalone || path.startsWith('/m') || path.startsWith('/driver-app') || path.startsWith('/technician-app')) {
    return 'MOBILE_PWA';
  }
  return 'WEB';
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getStoredPushDeviceToken(): string | null {
  try {
    return localStorage.getItem(PUSH_DEVICE_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredPushDeviceToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(PUSH_DEVICE_TOKEN_KEY, token);
    else localStorage.removeItem(PUSH_DEVICE_TOKEN_KEY);
  } catch {
    // ignore storage failures
  }
}

export async function fetchPushDeviceStatus(apiBase = ''): Promise<ClientPushDevicesResponse | null> {
  try {
    const res = await fetch(`${apiBase}/api/push/devices`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const json = (await res.json()) as ClientPushDevicesResponse;
    return json?.ok ? json : null;
  } catch {
    return null;
  }
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!isWebPushSupported()) return null;
  const reg = await navigator.serviceWorker.register(PUSH_SW_URL, { scope: '/' });
  await navigator.serviceWorker.ready;
  return reg;
}

export async function subscribeCurrentBrowserPush(opts: {
  vapidPublicKey?: string | null;
  appSurface?: PushAppSurface;
  deviceLabel?: string;
  apiBase?: string;
} = {}): Promise<{ ok: boolean; error?: string; token?: string }> {
  const apiBase = opts.apiBase ?? '';

  // Native Android APK path: prefer FCM token when available
  const bridge = getAndroidBridge();
  if (bridge) {
    bridge.requestNotificationPermission?.();
    const fcmToken = bridge.getFcmToken?.()?.trim();
    if (fcmToken && fcmToken.length >= 16) {
      const saved = await registerNativeFcmToken(fcmToken, {
        platform: 'ANDROID',
        appSurface: opts.appSurface ?? detectAppSurface(),
        deviceLabel: opts.deviceLabel ?? 'Fleet360 Android APK',
        apiBase,
      });
      if (saved) return { ok: true, token: fcmToken };
    }
  }

  if (!isWebPushSupported()) {
    return { ok: false, error: 'Push notifications are not supported in this browser.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Browser notification permission was denied.' };
  }

  let publicKey = opts.vapidPublicKey?.trim() || '';
  if (!publicKey) {
    const status = await fetchPushDeviceStatus(apiBase);
    publicKey = status?.channels?.vapidPublicKey?.trim() || '';
  }
  if (!publicKey) {
    try {
      const pkRes = await fetch(`${apiBase}/api/push/public-key`, { cache: 'no-store' });
      if (pkRes.ok) {
        const pkJson = (await pkRes.json()) as { publicKey?: string };
        publicKey = pkJson.publicKey?.trim() || '';
      }
    } catch {
      // ignore
    }
  }
  if (!publicKey) {
    return { ok: false, error: 'Web Push VAPID keys are not configured on the server yet.' };
  }

  const reg = await registerPushServiceWorker();
  if (!reg) {
    return { ok: false, error: 'Failed to register push service worker.' };
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = sub.toJSON();
  const endpoint = sub.endpoint;
  const p256dh = json.keys?.p256dh || arrayBufferToBase64Url(sub.getKey('p256dh'));
  const authSecret = json.keys?.auth || arrayBufferToBase64Url(sub.getKey('auth'));
  if (!endpoint || !p256dh || !authSecret) {
    return { ok: false, error: 'Browser push subscription keys were incomplete.' };
  }

  const res = await fetch(`${apiBase}/api/push/devices`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      channel: 'WEB_PUSH',
      platform: 'WEB',
      appSurface: opts.appSurface ?? detectAppSurface(),
      token: endpoint,
      p256dh,
      authSecret,
      deviceLabel: opts.deviceLabel ?? (navigator.userAgent.slice(0, 100) || 'Web Browser'),
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return { ok: false, error: (err as { error?: string }).error || 'Failed to save push subscription.' };
  }

  setStoredPushDeviceToken(endpoint);
  return { ok: true, token: endpoint };
}

export async function registerNativeFcmToken(
  token: string,
  opts: {
    platform?: 'ANDROID' | 'IOS';
    appSurface?: PushAppSurface;
    deviceLabel?: string;
    apiBase?: string;
  } = {},
): Promise<boolean> {
  const clean = token.trim();
  if (!clean || clean.length < 16) return false;
  try {
    const res = await fetch(`${opts.apiBase ?? ''}/api/push/devices`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'FCM',
        platform: opts.platform ?? 'ANDROID',
        appSurface: opts.appSurface ?? detectAppSurface(),
        token: clean,
        deviceLabel: opts.deviceLabel ?? `Fleet360 ${opts.platform ?? 'ANDROID'} App`,
      }),
    });
    if (res.ok) {
      setStoredPushDeviceToken(clean);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function unsubscribeCurrentPushDevice(apiBase = ''): Promise<boolean> {
  let token = getStoredPushDeviceToken();
  try {
    if (isWebPushSupported()) {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        if (!token) token = sub.endpoint;
        await sub.unsubscribe().catch(() => false);
      }
    }
  } catch {
    // ignore SW lookup failure
  }

  if (!token) return true;
  setStoredPushDeviceToken(null);
  try {
    const res = await fetch(`${apiBase}/api/push/devices`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function savePushModulePreferences(
  preferences: Partial<Record<PushModuleKey, boolean>>,
  apiBase = '',
): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase}/api/push/devices`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function sendSelfTestPush(url = '/platform', apiBase = ''): Promise<{
  ok: boolean;
  sent: number;
  failed: number;
  reason?: string;
}> {
  try {
    const res = await fetch(`${apiBase}/api/push/devices/test`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      sent?: number;
      failed?: number;
      reason?: string;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      sent: Number(json.sent ?? 0),
      failed: Number(json.failed ?? 0),
      reason: json.reason,
    };
  } catch {
    return { ok: false, sent: 0, failed: 1, reason: 'network_error' };
  }
}
