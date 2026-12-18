/**
 * Unit tests for Instant Technician Dispatch Alerts:
 *   - WhatsApp dispatch messages (crew + customer live ETA link + phone dedup/UAE normalization)
 *   - FCM HTTP v1 API (RS256 JWT signing + OAuth2 token caching)
 *   - FCM Legacy Server Key fallback
 *   - Web Push VAPID delivery
 *   - Automatic dead-token pruning (UNREGISTERED / NotRegistered / gone)
 *   - Staging quarantine & graceful not_configured behavior
 */

import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FsmWorkVisit } from '@/lib/service-tickets/dispatch';
import {
  _resetFcmTokenCacheForTests,
  buildCustomerVisitWhatsAppBody,
  buildTechnicianVisitWhatsAppBody,
  collectValidPhones,
  dispatchPushToTokens,
  sendTicketAssignmentInstantAlerts,
  sendVisitInstantAlerts,
  type TechnicianPushToken,
} from '@/lib/service-tickets/dispatch-notifications';

const TENANT_ID = '35ad69c6-0451-4210-8ec3-01472c902e15';

const SAMPLE_VISIT: FsmWorkVisit = {
  id: 'b5d56fa3-cd7b-4834-852f-3ed2539773ce',
  tenantId: TENANT_ID,
  ticketId: '43b89e77-9ed8-45d3-9d25-3ed1f48c1664',
  ticketReadableId: 'FSM-SR-CORP0001-260001',
  ticketTitle: 'Chiller #1 Condenser Fault',
  ticketType: 'FSM_REACT_DIAGNOSTIC',
  ticketPriority: 'Critical',
  ticketStatus: 'Assigned',
  ticketDepartment: 'WORKSHOP_MAINTENANCE',
  siteId: 'site-1',
  siteName: 'EIN360 Al Quoz HQ',
  siteAddress: 'Al Quoz Industrial Area 3, Dubai',
  siteLat: 25.1462,
  siteLng: 55.2286,
  visitNumber: 1,
  teamId: 'team-1',
  teamName: 'TEAM-HVAC-EL',
  status: 'DISPATCHED',
  scheduledStartAt: '2026-12-03T06:00:00.000Z',
  scheduledEndAt: '2026-12-03T08:00:00.000Z',
  arrivalWindowStart: null,
  arrivalWindowEnd: null,
  estimatedDurationMins: 120,
  actualTravelMins: 0,
  actualWorkMins: 0,
  enRouteAt: null,
  arrivedAt: null,
  startedAt: null,
  completedAt: null,
  checkinLat: null,
  checkinLng: null,
  checkinDistanceM: null,
  geofenceOverrideReason: null,
  scannedAssetTag: null,
  resolutionSummary: null,
  incompleteReason: null,
  dispatchNotes: 'Bring 32A MCB & thermal camera',
  crew: [
    {
      id: 'crew-1',
      visitId: 'b5d56fa3-cd7b-4834-852f-3ed2539773ce',
      technicianId: '65716900-d695-4893-9323-343aa4f82fcd',
      userId: 'user-alex',
      fullName: 'Alex',
      email: 'alex@exlsolutions.ae',
      mobile: '+971501112233',
      employeeCode: 'TECH-001',
      availabilityStatus: 'AVAILABLE',
      role: 'LEAD',
      acknowledgedAt: null,
    },
    {
      id: 'crew-2',
      visitId: 'b5d56fa3-cd7b-4834-852f-3ed2539773ce',
      technicianId: 'cb08695c-8401-4bec-a1f7-37c93eebd260',
      userId: 'user-tariq',
      fullName: 'Tariq Al Mansoori',
      email: 'tariq.tech@exlsolutions.ae',
      mobile: '0504421002',
      employeeCode: 'TECH-002',
      availabilityStatus: 'AVAILABLE',
      role: 'HELPER',
      acknowledgedAt: null,
    },
  ],
  createdAt: '2026-12-03T05:00:00.000Z',
  updatedAt: '2026-12-03T05:00:00.000Z',
};

const { privateKey: TEST_RSA_PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const savedEnv = { ...process.env };

beforeEach(() => {
  _resetFcmTokenCacheForTests();
  delete process.env.DISABLE_OUTBOUND_NOTIFICATIONS;
  delete process.env.MOCK_NOTIFICATIONS;
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FCM_PROJECT_ID;
  delete process.env.FCM_SERVER_KEY;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
});

afterEach(() => {
  process.env = { ...savedEnv };
  _resetFcmTokenCacheForTests();
});

describe('Phone normalization & WhatsApp message formatting', () => {
  it('normalizes UAE numbers, deduplicates, and excludes specified phones', () => {
    const phones = collectValidPhones(
      ['050 442 1002', '+971504421002', '971551323452', '', '123', null],
      ['+971504421002'],
    );
    expect(phones).toEqual(['+971551323452']);
  });

  it('builds technician dispatch & customer ETA WhatsApp messages with UAE window & links', () => {
    const techMsg = buildTechnicianVisitWhatsAppBody({
      visit: SAMPLE_VISIT,
      isReschedule: false,
      appUrl: 'https://fleet360.example.com',
    });
    expect(techMsg).toContain('FSM-SR-CORP0001-260001');
    expect(techMsg).toContain('EIN360 Al Quoz HQ');
    expect(techMsg).toContain('10:00 – 12:00 (UAE)');
    expect(techMsg).toContain('https://fleet360.example.com/technician-app');

    const custMsg = buildCustomerVisitWhatsAppBody({
      visit: SAMPLE_VISIT,
      trackingToken: '55555a1cf35244cc8d56a8ef6f47d21c',
      appUrl: 'https://fleet360.example.com',
    });
    expect(custMsg).toContain('https://fleet360.example.com/track-ticket/55555a1cf35244cc8d56a8ef6f47d21c');
    expect(custMsg).toContain('Alex');
  });
});

describe('Multi-channel FCM v1, FCM Legacy, Web Push & WhatsApp dispatch', () => {
  const fcmToken: TechnicianPushToken = {
    id: 'tok-fcm-1',
    tenantId: TENANT_ID,
    technicianId: SAMPLE_VISIT.crew[0].technicianId,
    userId: 'user-alex',
    channel: 'FCM',
    platform: 'ANDROID',
    token: 'fcm-device-token-abc1234567890',
    p256dh: null,
    authSecret: null,
    deviceLabel: 'Samsung Galaxy XCover',
    isActive: true,
    lastSeenAt: '2026-12-03T05:00:00Z',
    lastSentAt: null,
  };

  const webPushToken: TechnicianPushToken = {
    id: 'tok-wp-1',
    tenantId: TENANT_ID,
    technicianId: SAMPLE_VISIT.crew[1].technicianId,
    userId: 'user-tariq',
    channel: 'WEB_PUSH',
    platform: 'WEB',
    token: 'https://fcm.googleapis.com/fcm/send/sub-endpoint-123',
    p256dh: 'p256dh-key',
    authSecret: 'auth-secret',
    deviceLabel: 'Chrome Android PWA',
    isActive: true,
    lastSeenAt: '2026-12-03T05:00:00Z',
    lastSentAt: null,
  };

  it('sends WhatsApp to all crew + customer ETA AND delivers FCM HTTP v1 + Web Push in parallel', async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
      project_id: 'fleet360-prod',
      client_email: 'firebase-adminsdk@fleet360-prod.iam.gserviceaccount.com',
      private_key: TEST_RSA_PRIVATE_KEY,
    });
    process.env.VAPID_PUBLIC_KEY = 'vapid-pub';
    process.env.VAPID_PRIVATE_KEY = 'vapid-priv';

    const waCalls: Array<{ to: string; body: string }> = [];
    const sendWhatsAppFn = vi.fn(async (opts: { to: string; body: string }) => {
      waCalls.push(opts);
      return { sent: true, sid: `SM-${waCalls.length}` };
    });
    const sendPushFn = vi.fn(async () => ({ ok: true as const, statusCode: 201 }));
    const fetchFn = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'ya29.mock-access', expires_in: 3600 }), { status: 200 });
      }
      if (s.includes('fcm.googleapis.com/v1/projects/fleet360-prod/messages:send')) {
        return new Response(JSON.stringify({ name: 'projects/fleet360-prod/messages/123' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    const markSentFn = vi.fn(async () => {});
    const pruneTokensFn = vi.fn(async () => {});

    const outcome = await sendVisitInstantAlerts(
      {
        tenantId: TENANT_ID,
        visit: SAMPLE_VISIT,
        crewPushTokens: [fcmToken, webPushToken],
        customerPhones: ['+971551323452', '+971501112233'], // crew phone deduped out of customer list
        trackingToken: '55555a1cf35244cc8d56a8ef6f47d21c',
      },
      { sendWhatsAppFn, sendPushFn, fetchFn, markSentFn, pruneTokensFn, appUrl: 'https://fleet360.ae' },
    );

    expect(outcome.whatsappCrew).toMatchObject({ attempted: 2, sent: 2, failed: 0 });
    expect(outcome.whatsappCustomer).toMatchObject({ attempted: 1, sent: 1, failed: 0, recipients: ['+971551323452'] });
    expect(outcome.pushCrew).toMatchObject({ attempted: 2, sent: 2, failed: 0, prunedTokenIds: [] });
    expect(markSentFn).toHaveBeenCalledWith(TENANT_ID, expect.arrayContaining(['tok-fcm-1', 'tok-wp-1']));
    expect(pruneTokensFn).not.toHaveBeenCalled();
  });

  it('prunes UNREGISTERED FCM legacy tokens and gone Web Push subscriptions automatically', async () => {
    process.env.FCM_SERVER_KEY = 'legacy-key-123';
    process.env.VAPID_PUBLIC_KEY = 'vapid-pub';
    process.env.VAPID_PRIVATE_KEY = 'vapid-priv';

    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ failure: 1, results: [{ error: 'NotRegistered' }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const sendPushFn = vi.fn(async () => ({ ok: false as const, statusCode: 410, reason: 'gone' as const }));
    const pruneTokensFn = vi.fn(async () => {});
    const markSentFn = vi.fn(async () => {});

    const res = await dispatchPushToTokens(
      TENANT_ID,
      [fcmToken, webPushToken],
      { title: 'Test', body: 'Dispatch' },
      { fetchFn, sendPushFn, pruneTokensFn, markSentFn },
    );

    expect(res.sent).toBe(0);
    expect(res.failed).toBe(2);
    expect(res.prunedTokenIds).toEqual(expect.arrayContaining(['tok-fcm-1', 'tok-wp-1']));
    expect(pruneTokensFn).toHaveBeenCalledTimes(1);
    expect(markSentFn).not.toHaveBeenCalled();
  });

  it('fails gracefully with fcm_not_configured / quarantined_in_staging without throwing', async () => {
    const resUnconf = await dispatchPushToTokens(
      TENANT_ID,
      [fcmToken],
      { title: 'Test', body: 'No creds' },
      { markSentFn: vi.fn(), pruneTokensFn: vi.fn() },
    );
    expect(resUnconf).toMatchObject({ attempted: 1, sent: 0, failed: 1, reason: 'fcm_not_configured' });

    process.env.DISABLE_OUTBOUND_NOTIFICATIONS = 'true';
    const resQuar = await dispatchPushToTokens(TENANT_ID, [fcmToken], { title: 'Test', body: 'Staging' });
    expect(resQuar).toMatchObject({ attempted: 0, sent: 0, reason: 'quarantined_in_staging' });
  });

  it('sends WhatsApp + Push alerts on direct ticket assignment', async () => {
    process.env.FCM_SERVER_KEY = 'legacy-key-123';
    const sendWhatsAppFn = vi.fn(async () => ({ sent: true, sid: 'SM-assign-1' }));
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ success: 1, results: [{ message_id: 'm1' }] }), { status: 200 }),
    ) as unknown as typeof fetch;

    const res = await sendTicketAssignmentInstantAlerts(
      {
        tenantId: TENANT_ID,
        ticketId: SAMPLE_VISIT.ticketId,
        readableId: 'FSM-SR-CORP0001-260001',
        title: 'Chiller Fault',
        serviceTypeName: 'Reactive Maintenance',
        priority: 'Critical',
        status: 'Assigned',
        assigneeName: 'Alex',
        assigneeMobile: '+971501112233',
        pushTokens: [fcmToken],
      },
      { sendWhatsAppFn, fetchFn, markSentFn: vi.fn(), pruneTokensFn: vi.fn() },
    );
    expect(res.whatsapp).toMatchObject({ attempted: 1, sent: 1 });
    expect(res.push).toMatchObject({ attempted: 1, sent: 1 });
  });
});
