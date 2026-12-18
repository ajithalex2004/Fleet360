import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resetAutoPushSessionCache,
  startAutoEnableMobilePush,
} from '@/lib/push/auto-enable';

describe('Automatic Push Enrollment on First Login / Signup', () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetAutoPushSessionCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: originalLocalStorage, configurable: true });
    globalThis.fetch = originalFetch;
  });

  it('auto-registers Android FCM token on first login for Technician (both /api/push/devices and /api/service-tickets/technicians/push-token)', async () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const storage = new Map<string, string>([['fleet360_session_token', 'sess-tok-123']]);
    const requestNotificationPermission = vi.fn();

    const mockWindow = {
      Fleet360Android: {
        getFcmToken: () => 'fcm_token_abcdef0123456789_live',
        requestNotificationPermission,
      },
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    };

    Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
      configurable: true,
    });

    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const cleanup = startAutoEnableMobilePush({
      appSurface: 'TECHNICIAN_APK',
      technicianId: 'tech-001',
    });

    await new Promise((r) => setTimeout(r, 10));

    expect(requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(calledUrls).toContain('/api/push/devices');
    expect(calledUrls).toContain('/api/service-tickets/technicians/push-token');
    expect(storage.get('fleet360_push_device_token')).toBe('fcm_token_abcdef0123456789_live');

    cleanup();
  });

  it('auto-registers refreshed Android FCM tokens for Driver APK via fleet360:fcm-token event', async () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const storage = new Map<string, string>();

    const mockWindow = {
      Fleet360Android: {
        getFcmToken: () => '',
        requestNotificationPermission: vi.fn(),
      },
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    };

    Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
      configurable: true,
    });

    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const cleanup = startAutoEnableMobilePush({
      appSurface: 'DRIVER_APK',
      apiBase: 'https://fleet360-app-production.up.railway.app',
      bearerToken: 'drv-tok-1',
    });

    expect(fetchMock).not.toHaveBeenCalled();

    // Emit native FCM token arrival
    for (const fn of listeners.get('fleet360:fcm-token') ?? []) {
      fn({ detail: { token: 'fcm_driver_token_9876543210abcd', platform: 'ANDROID' } });
    }
    await new Promise((r) => setTimeout(r, 10));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calledUrls[0]).toBe(
      'https://fleet360-app-production.up.railway.app/api/push/devices',
    );
    cleanup();
  });
});

describe('Profile UI & Default-On GPS/Push Regression Guards', () => {
  it('removes manual GPS Heartbeat and Enable Instant Push Alerts buttons from Technician Profile while keeping Duty Status, Biometrics, Language, and Sign Out', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/app/technician-app/page.tsx'), 'utf8');
    expect(src).not.toContain('t.sendGpsPing');
    expect(src).not.toContain('Enable Instant Push Alerts');
    expect(src).not.toContain('Instant Dispatch Alerts (WhatsApp & Push)');
    expect(src).toContain('startAutoEnableMobilePush');
    expect(src).toContain('t.availabilityLabel');
    expect(src).toContain('Biometric Sign-In (Fingerprint / Face ID)');
    expect(src).toContain('t.languageLabel');
    expect(src).toContain('Sign Out');
  });

  it('starts Driver live GPS heartbeat by default upon login without requiring vehicle selection first', () => {
    const ctxSrc = fs.readFileSync(path.join(process.cwd(), 'src/contexts/DriverTrackingContext.tsx'), 'utf8');
    expect(ctxSrc).toContain("localStorage.getItem('fleet360_driver_authenticated') === 'true'");
    expect(ctxSrc).not.toContain("localStorage.getItem('fleet360_driver_tracking_active') === 'false'");

    const driverPageSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/(driver)/driver-app/page.tsx'), 'utf8');
    expect(driverPageSrc).toContain("localStorage.setItem('fleet360_driver_tracking_active', 'true')");
    expect(driverPageSrc).toContain('triggerAutoEnableMobilePushOnce');
  });
});
