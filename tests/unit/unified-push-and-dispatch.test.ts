/**
 * Tests for the Unified Platform Push Dispatcher & Multi-Vertical Dispatch Notifications:
 *   - Web Push VAPID + FCM HTTP v1 RS256 OAuth2 + Legacy FCM delivery
 *   - Dead-token auto-pruning & duplicate token deduplication
 *   - Per-module preference opt-out filtering
 *   - Staging outbound quarantine (`DISABLE_OUTBOUND_NOTIFICATIONS=true`)
 *   - Dispatch engine `notifyDriver` / `notifyPreemption` calling in-process WhatsApp + Push
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  _resetFcmTokenCacheForTests,
  dispatchPushToDevices,
  getNotificationChannelStatus,
  sanitizePushPreferences,
  type GenericPushTarget,
} from '@/lib/push/unified-dispatcher';

const dispatchMocks = vi.hoisted(() => ({
  whatsappCalls: [] as Array<{ to: string; body: string }>,
  driverPushCalls: [] as Array<{ driverId: string; title: string; tenantId?: string; module?: string }>,
}));

vi.mock('@/lib/whatsapp', () => ({
  sendWhatsApp: async (opts: { to: string; body: string }) => {
    dispatchMocks.whatsappCalls.push(opts);
    return { sent: true, sid: 'SM_DISPATCH_1' };
  },
}));

vi.mock('@/lib/push/unified-dispatcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/push/unified-dispatcher')>();
  return {
    ...actual,
    sendPushToDriver: async (
      driverId: string,
      payload: { title: string },
      opts?: { tenantId?: string; module?: string },
    ) => {
      dispatchMocks.driverPushCalls.push({
        driverId,
        title: payload.title,
        tenantId: opts?.tenantId,
        module: opts?.module,
      });
      return { attempted: 1, sent: 1, failed: 0, prunedIds: [], deviceIds: ['dev-1'] };
    },
  };
});

import { notifyDriver, notifyPreemption } from '@/lib/dispatch/notifications';
import type { Candidate, DispatchJob } from '@/lib/dispatch/types';

const savedEnv = { ...process.env };

beforeEach(() => {
  _resetFcmTokenCacheForTests();
  dispatchMocks.whatsappCalls.length = 0;
  dispatchMocks.driverPushCalls.length = 0;
  delete process.env.DISABLE_OUTBOUND_NOTIFICATIONS;
  delete process.env.MOCK_NOTIFICATIONS;
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;
  delete process.env.FCM_SERVER_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
});

afterEach(() => {
  process.env = { ...savedEnv };
  _resetFcmTokenCacheForTests();
});

describe('sanitizePushPreferences', () => {
  it('keeps only known boolean module keys', () => {
    expect(
      sanitizePushPreferences({
        fleet: true,
        fsm: false,
        approvals: true,
        unknownModule: true,
        finance: 'yes',
      }),
    ).toEqual({ fleet: true, fsm: false, approvals: true });
  });
});

describe('dispatchPushToDevices', () => {
  it('delivers WEB_PUSH and prunes 410 Gone endpoints while deduplicating identical tokens', async () => {
    const pruned: Array<{ tenantId: string; ids: string[] }> = [];
    const marked: string[][] = [];
    const devices: GenericPushTarget[] = [
      { id: 'd1', channel: 'WEB_PUSH', platform: 'WEB', token: 'https://push.example/ok', p256dh: 'k1', authSecret: 'a1' },
      { id: 'd1-dup', channel: 'WEB_PUSH', platform: 'WEB', token: 'https://push.example/ok', p256dh: 'k1', authSecret: 'a1' },
      { id: 'd2', channel: 'WEB_PUSH', platform: 'WEB', token: 'https://push.example/gone', p256dh: 'k2', authSecret: 'a2' },
    ];

    const summary = await dispatchPushToDevices(
      'tenant-1',
      devices,
      { title: 'Vehicle Grounded', body: 'DXB-1001 expired', url: '/fleet' },
      {
        deps: {
          sendWebPushFn: async (sub) =>
            sub.endpoint.endsWith('/ok')
              ? { ok: true, statusCode: 201 }
              : { ok: false, statusCode: 410, reason: 'gone' },
          markSentFn: async (_t, ids) => { marked.push(ids); },
          pruneFn: async (t, ids) => { pruned.push({ tenantId: t, ids }); },
        },
      },
    );

    expect(summary.attempted).toBe(2);
    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.prunedIds).toEqual(['d2']);
    expect(marked).toEqual([['d1']]);
    expect(pruned).toEqual([{ tenantId: 'tenant-1', ids: ['d2'] }]);
  });

  it('honors per-module opt-out preferences', async () => {
    const sendWebPushFn = vi.fn(async () => ({ ok: true as const, statusCode: 201 }));
    const devices: GenericPushTarget[] = [
      {
        id: 'd-muted',
        channel: 'WEB_PUSH',
        platform: 'WEB',
        token: 'https://push.example/muted',
        p256dh: 'k1',
        authSecret: 'a1',
        preferences: { fleet: false, fsm: true },
      },
    ];

    const mutedRes = await dispatchPushToDevices(
      'tenant-1',
      devices,
      { title: 'Fleet Alert', body: 'Muted' },
      { module: 'fleet', deps: { sendWebPushFn, markSentFn: async () => undefined } },
    );
    expect(mutedRes.reason).toBe('muted_by_preference');
    expect(sendWebPushFn).not.toHaveBeenCalled();

    const allowedRes = await dispatchPushToDevices(
      'tenant-1',
      devices,
      { title: 'FSM Alert', body: 'Allowed' },
      { module: 'fsm', deps: { sendWebPushFn, markSentFn: async () => undefined } },
    );
    expect(allowedRes.sent).toBe(1);
    expect(sendWebPushFn).toHaveBeenCalledTimes(1);
  });

  it('delivers FCM HTTP v1 using RS256 OAuth2 token exchange and prunes UNREGISTERED tokens', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
      project_id: 'fleet360-prod',
      client_email: 'fcm@fleet360-prod.iam.gserviceaccount.com',
      private_key: privateKey,
    });

    const fetchCalls: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'ya29.test-token', expires_in: 3600 }), { status: 200 });
      }
      const bodyStr = String(init?.body ?? '');
      if (bodyStr.includes('dead-fcm-token')) {
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 });
      }
      return new Response(JSON.stringify({ name: 'projects/fleet360-prod/messages/123' }), { status: 200 });
    };

    const pruned: string[][] = [];
    const devices: GenericPushTarget[] = [
      { id: 'f1', channel: 'FCM', platform: 'ANDROID', token: 'valid-fcm-token-1234567890', p256dh: null, authSecret: null },
      { id: 'f2', channel: 'FCM', platform: 'ANDROID', token: 'dead-fcm-token-1234567890', p256dh: null, authSecret: null },
    ];

    const summary = await dispatchPushToDevices(
      'tenant-1',
      devices,
      { title: 'New Dispatch Job', body: 'Pickup in 5 min', url: '/driver-app' },
      {
        deps: {
          fetchFn: fakeFetch,
          markSentFn: async () => undefined,
          pruneFn: async (_t, ids) => { pruned.push(ids); },
        },
      },
    );

    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.prunedIds).toEqual(['f2']);
    expect(pruned).toEqual([['f2']]);
    expect(fetchCalls.some((u) => u.includes('fcm.googleapis.com/v1/projects/fleet360-prod/messages:send'))).toBe(true);
  });

  it('quarantines all push notifications when DISABLE_OUTBOUND_NOTIFICATIONS=true', async () => {
    process.env.DISABLE_OUTBOUND_NOTIFICATIONS = 'true';
    const sendWebPushFn = vi.fn(async () => ({ ok: true as const, statusCode: 201 }));
    const res = await dispatchPushToDevices(
      'tenant-1',
      [{ id: 'd1', channel: 'WEB_PUSH', platform: 'WEB', token: 'https://push.example/ok', p256dh: 'k', authSecret: 'a' }],
      { title: 'Staging Test', body: 'Should not fire' },
      { deps: { sendWebPushFn } },
    );
    expect(res.reason).toBe('quarantined_in_staging');
    expect(res.sent).toBe(0);
    expect(sendWebPushFn).not.toHaveBeenCalled();
    expect(getNotificationChannelStatus().quarantined).toBe(true);
  });
});

describe('dispatch/notifications (direct in-process WhatsApp + Push)', () => {
  const sampleJob: DispatchJob = {
    id: 'job-001',
    tenantId: 'tenant-xl',
    serviceType: 'FREIGHT',
    priority: 'URGENT',
    status: 'OFFERED',
    currentAttempt: 1,
    maxAttempts: 3,
    pickupLat: 25.2048,
    pickupLng: 55.2708,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const sampleCandidate: Candidate = {
    driverId: 'drv-42',
    vehicleId: 'veh-1',
    driverPhone: '+971501234567',
    distanceKm: 4.2,
    etaMinutes: 9,
    driverRating: 4.9,
    vehicleCapacity: 5000,
    utilizationScore: 0.3,
    costPerKm: 2.5,
    score: 92,
    scoreBreakdown: {
      proximity: 30,
      eta: 25,
      rating: 15,
    },
  };

  it('dispatches in-process WhatsApp and Push without broken internal HTTP self-calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await notifyDriver(sampleCandidate, sampleJob, 'tok-abc', 'https://fleet360.ae', '+971501234567');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(dispatchMocks.whatsappCalls).toHaveLength(1);
    expect(dispatchMocks.whatsappCalls[0].to).toBe('+971501234567');
    expect(dispatchMocks.whatsappCalls[0].body).toContain('Freight Transport');
    expect(dispatchMocks.driverPushCalls).toEqual([
      { driverId: 'drv-42', title: 'New Freight Transport Assignment', tenantId: 'tenant-xl', module: 'dispatch' },
    ]);
    fetchSpy.mockRestore();
  });

  it('sends high-priority preemption WhatsApp and Push directly', async () => {
    const emergencyJob: DispatchJob = { ...sampleJob, id: 'job-emg', serviceType: 'AMBULANCE', priority: 'P1' };
    await notifyPreemption('drv-42', '+971501234567', emergencyJob, 'tok-emg', 'https://fleet360.ae');
    expect(dispatchMocks.whatsappCalls).toHaveLength(1);
    expect(dispatchMocks.whatsappCalls[0].body).toContain('PRIORITY OVERRIDE');
    expect(dispatchMocks.driverPushCalls[0].title).toContain('PRIORITY OVERRIDE');
  });
});
