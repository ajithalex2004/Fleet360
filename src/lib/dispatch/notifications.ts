/**
 * TRIPEXL Dispatch Notification Engine
 * Sends driver accept/reject links via WhatsApp + live Mobile/Web Push notification.
 * Uses direct in-process canonical senders (`@/lib/whatsapp` + `@/lib/push/unified-dispatcher`)
 * instead of unauthenticated internal HTTP self-calls.
 * Fire-and-forget — never crashes the dispatch orchestrator.
 */

import { sendWhatsApp as sendTwilioWhatsApp } from '@/lib/whatsapp';
import { sendPushToDriver } from '@/lib/push/unified-dispatcher';
import type { Candidate, DispatchJob, ServiceType } from './types';

const SERVICE_ICONS: Record<ServiceType, string> = {
  PASSENGER:   '🚗',
  FREIGHT:     '🚛',
  DELIVERY:    '📦',
  AMBULANCE:   '🚑',
  TECHNICIAN:  '🔧',
  SCHOOL_BUS:  '🚌',
};

const SERVICE_LABELS: Record<ServiceType, string> = {
  PASSENGER:   'Passenger Transport',
  FREIGHT:     'Freight Transport',
  DELIVERY:    'Delivery',
  AMBULANCE:   'Ambulance',
  TECHNICIAN:  'Technician Dispatch',
  SCHOOL_BUS:  'School Bus Route',
};

function buildAcceptUrl(baseUrl: string, token: string, action: 'accept' | 'reject'): string {
  return `${baseUrl}/api/dispatch/respond?token=${token}&action=${action}`;
}

/** Build WhatsApp message text for driver */
export function buildDriverMessage(
  job: DispatchJob,
  candidate: Candidate,
  acceptUrl: string,
  rejectUrl: string,
): string {
  const icon    = SERVICE_ICONS[job.serviceType] ?? '🚗';
  const label   = SERVICE_LABELS[job.serviceType] ?? job.serviceType;
  const urgency = ['P1', 'EMERGENCY'].includes(job.priority) ? '🚨 *EMERGENCY* — ' : '';

  return (
    `${icon} *${urgency}New Job Assignment*\n` +
    `─────────────────────\n` +
    `📋 Service: ${label}\n` +
    `⚡ Priority: ${job.priority}\n` +
    (job.pickupLat ? `📍 Pickup: ${job.pickupLat.toFixed(5)}, ${job.pickupLng?.toFixed(5)}\n` : '') +
    `🕐 ETA to pickup: ~${candidate.etaMinutes} min\n` +
    `📏 Distance: ${candidate.distanceKm.toFixed(1)} km\n` +
    `─────────────────────\n` +
    `✅ *Accept:* ${acceptUrl}\n` +
    `❌ *Reject:* ${rejectUrl}\n` +
    `─────────────────────\n` +
    `⏳ Response required within 6 minutes`
  );
}

/** Send WhatsApp notification directly via canonical Twilio WhatsApp helper */
async function sendWhatsApp(driverPhone: string, message: string): Promise<void> {
  const res = await sendTwilioWhatsApp({ to: driverPhone, body: message });
  if (!res.sent && res.reason !== 'not_configured' && res.reason !== 'quarantined_in_staging') {
    console.warn(`[dispatch/notify] WhatsApp not sent (${res.reason ?? 'unknown'}):`, res.error ?? '');
  }
}

/** Send push notification directly via unified FCM + Web Push dispatcher */
async function sendPushNotification(
  driverId: string,
  job: DispatchJob,
  candidate: Candidate,
  acceptToken: string,
): Promise<void> {
  const isEmergency = ['P1', 'EMERGENCY'].includes(job.priority);
  const targetUrl = job.serviceType === 'TECHNICIAN' ? '/technician-app' : '/driver-app';
  const res = await sendPushToDriver(
    driverId,
    {
      title: `${isEmergency ? 'EMERGENCY: ' : ''}New ${SERVICE_LABELS[job.serviceType]} Assignment`,
      body: `ETA ~${candidate.etaMinutes} min (${candidate.distanceKm.toFixed(1)} km) — tap to accept`,
      url: targetUrl,
      tag: `dispatch-offer-${job.id}`,
      sound: 'default',
      data: {
        type: 'DISPATCH_OFFER',
        jobId: job.id,
        serviceType: job.serviceType,
        priority: job.priority,
        acceptToken,
        urgent: isEmergency,
      },
    },
    {
      tenantId: job.tenantId,
      module: job.serviceType === 'TECHNICIAN' ? 'fsm' : job.serviceType === 'SCHOOL_BUS' ? 'schoolBus' : 'dispatch',
    },
  );
  if (res.sent === 0 && res.failed > 0) {
    console.warn(`[dispatch/notify] Push failed for driver ${driverId}: ${res.reason ?? 'unknown'}`);
  }
}

/**
 * Notify driver via both WhatsApp and push notification.
 * Fully fire-and-forget — errors are caught and logged but never re-thrown.
 */
export async function notifyDriver(
  candidate:   Candidate,
  job:         DispatchJob,
  acceptToken: string,
  baseUrl:     string,
  driverPhone?: string,
): Promise<void> {
  const acceptUrl = buildAcceptUrl(baseUrl, acceptToken, 'accept');
  const rejectUrl = buildAcceptUrl(baseUrl, acceptToken, 'reject');
  const message   = buildDriverMessage(job, candidate, acceptUrl, rejectUrl);

  const tasks: Promise<void>[] = [
    sendPushNotification(candidate.driverId, job, candidate, acceptToken).catch((e) =>
      console.error('[dispatch/notify] Push failed:', e),
    ),
  ];

  // WhatsApp — only if phone number is available
  if (driverPhone) {
    tasks.push(
      sendWhatsApp(driverPhone, message).catch((e) =>
        console.error('[dispatch/notify] WhatsApp failed:', e),
      ),
    );
  }

  await Promise.allSettled(tasks);
}

/**
 * Notify displaced driver when preempted by a P1/P2 emergency.
 */
export async function notifyPreemption(
  driverId:    string,
  driverPhone: string | undefined,
  newJob:      DispatchJob,
  acceptToken: string,
  baseUrl:     string,
): Promise<void> {
  const acceptUrl = buildAcceptUrl(baseUrl, acceptToken, 'accept');
  const message =
    `🚨 *PRIORITY OVERRIDE — ${newJob.priority} EMERGENCY*\n` +
    `Your current lower-priority job has been reassigned to another vehicle.\n` +
    `Please proceed immediately to the emergency assignment:\n` +
    `✅ *Accept:* ${acceptUrl}`;

  const tasks: Promise<void>[] = [
    sendPushToDriver(
      driverId,
      {
        title: `PRIORITY OVERRIDE — ${newJob.priority} EMERGENCY`,
        body: 'Your previous job was reassigned. Tap immediately to accept emergency dispatch.',
        url: newJob.serviceType === 'TECHNICIAN' ? '/technician-app' : '/driver-app',
        tag: `dispatch-preempt-${newJob.id}`,
        sound: 'default',
        data: {
          type: 'DISPATCH_PREEMPTION',
          jobId: newJob.id,
          priority: newJob.priority,
          acceptToken,
          urgent: true,
        },
      },
      { tenantId: newJob.tenantId, module: 'dispatch' },
    ).then(() => undefined).catch((e) => console.error('[dispatch/notify] Preemption push failed:', e)),
  ];

  if (driverPhone) {
    tasks.push(
      sendWhatsApp(driverPhone, message).catch((e) =>
        console.error('[dispatch/notify] Preemption WhatsApp failed:', e),
      ),
    );
  }

  await Promise.allSettled(tasks);
}
