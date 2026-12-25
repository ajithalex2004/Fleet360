/**
 * Messages the Incident and Ambulance modules send:
 *  - "Incident Reported", "Incident Closed" and the ambulance steps (dispatched,
 *    en route, patient picked up, arrived at hospital) to the tenant's operations staff, on the channels switched on in Admin →
 *    Settings → Notifications
 *  - a push alert to the driver whose vehicle is dispatched
 *
 * Call these only after the change has been committed (see ./follow-up):
 * they read the record back on their own connection and take as long as the
 * mail and SMS providers do. None of them throws.
 */
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { deliverNotification } from '@/lib/notification-delivery';
import { getRoleHoldersWithContacts } from '@/lib/workflow-db';
import { sendPushToDriver } from '@/lib/push/unified-dispatcher';
import { addIncidentNote, getDispatch, vehicleLabel } from '@/lib/incidents/dispatch-db';
import { channelsFor, type EventChannels, type IncidentNotificationEvent } from '@/lib/incidents/notification-events';

/** Who hears about incidents: control-room and operations roles, plus the tenant's admins. */
export const INCIDENT_STAFF_ROLES = [
  'DISPATCHER', 'OPERATIONS_MANAGER', 'OPS_MANAGER', 'OPERATIONS_DIRECTOR', 'TENANT_ADMIN',
] as const;

const CHANNEL_CODE: Record<keyof EventChannels, string> = { push: 'PUSH', sms: 'SMS', whatsapp: 'WHATSAPP', email: 'EMAIL' };

const words = (code: string | null | undefined) =>
  (code ?? '').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function eventChannels(event: IncidentNotificationEvent): Promise<EventChannels> {
  try {
    const rows = await withPlatformAdmin(prisma, (tx) => tx.$queryRawUnsafe<Array<{ value: string | null }>>(
      `SELECT value FROM platform_settings WHERE key = 'platform_notification_prefs' LIMIT 1`,
    ));
    return channelsFor(event, rows[0]?.value);
  } catch (err) {
    console.error('[incident-notify] could not read notification settings, using defaults:', err);
    return channelsFor(event, null);
  }
}

async function notifyStaff(tenantId: string, channels: EventChannels, msg: {
  subject: string; lines: string[]; reason: string; url: string;
}): Promise<void> {
  const on = (Object.keys(CHANNEL_CODE) as Array<keyof EventChannels>).filter((c) => channels[c]);
  if (on.length === 0) return;

  // One message per person, however many of the roles they hold.
  const userIds = new Set<string>();
  for (const role of INCIDENT_STAFF_ROLES) {
    for (const c of await getRoleHoldersWithContacts(tenantId, role)) userIds.add(c.userId);
  }
  const html = msg.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('');
  const text = msg.lines.join('\n');

  // Channels side by side, people one at a time within a channel, so a
  // message to many staff does not take every database connection.
  await Promise.allSettled(on.map(async (ch) => {
    for (const userId of userIds) {
      await deliverNotification({
        tenantId, channel: CHANNEL_CODE[ch], recipient: userId, subject: msg.subject,
        body: ch === 'email' ? html : text, triggerReason: msg.reason, url: msg.url,
      }).catch((err) => console.error(`[incident-notify] ${ch} failed:`, err));
    }
  }));
}

interface IncidentSummary {
  incident_no: string | null; incident_type: string | null; severity: string | null; status: string | null;
  location: string | null; description: string | null; vehicle: string | null; trip?: string | null;
}

/** "Incident Reported" / "Incident Closed" to operations staff. */
export async function notifyIncident(
  tenantId: string, incidentId: string, event: 'incident.reported' | 'incident.closed',
): Promise<void> {
  try {
    const channels = await eventChannels(event);
    const [i] = await withTenantRls(prisma, tenantId, (tx) => tx.$queryRawUnsafe<IncidentSummary[]>(
      `SELECT i.incident_no, i.incident_type, i.severity, i.status, i.location, i.description,
              COALESCE(v.vehicle_code, v.plate_number) AS vehicle, t.trip_number AS trip
         FROM operations.incidents i
         LEFT JOIN vehicles v ON v.id::text = i.vehicle_id::text
         LEFT JOIN trip_schedules t ON t.id::text = i.schedule_id::text AND t.tenant_id::text = i.tenant_id::text
        WHERE i.id::text = $1 AND i.tenant_id::text = $2 LIMIT 1`,
      incidentId, tenantId,
    ));
    if (!i) return;
    const no = i.incident_no ?? 'Incident';
    const cancelled = i.status === 'CANCELLED';
    const lines = [
      `${words(i.incident_type)} · severity ${words(i.severity) || 'not set'}`,
      i.location ? `Location: ${i.location}` : 'Location: not given',
      ...(i.vehicle ? [`Vehicle: ${i.vehicle}`] : []),
      ...(i.trip ? [`Trip: ${i.trip}`] : []),
      ...(i.description ? [i.description.slice(0, 300)] : []),
    ];
    await notifyStaff(tenantId, channels, {
      subject: event === 'incident.reported' ? `Incident reported: ${no}` : `Incident ${cancelled ? 'cancelled' : 'closed'}: ${no}`,
      lines, reason: `${event}:${incidentId}`, url: `/incidents/active?incident=${encodeURIComponent(incidentId)}`,
    });
  } catch (err) {
    console.error(`[incident-notify] ${event} failed:`, err);
  }
}

/**
 * Alerts the driver of a newly dispatched response vehicle: its assigned
 * driver and whoever has it on an active shift, the same people whose app
 * lists the job. When no phone could be reached the incident's timeline says
 * so, so the operator knows to call.
 */
export async function notifyDispatchedDriver(tenantId: string, dispatchId: string): Promise<void> {
  try {
    const job = await withTenantRls(prisma, tenantId, async (tx) => {
      const d = await getDispatch(tx, tenantId, dispatchId);
      if (!d) return null;
      const [inc] = await tx.$queryRawUnsafe<IncidentSummary[]>(
        `SELECT incident_no, incident_type, severity, status, location, description, NULL::text AS vehicle
           FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        d.incident_id, tenantId,
      );
      const shift = await tx.$queryRawUnsafe<Array<{ driver_id: string | null }>>(
        `SELECT driver_id::text AS driver_id FROM shifts
          WHERE tenant_id::text = $1 AND vehicle_id::text = $2 AND status = 'ACTIVE'`,
        tenantId, d.vehicle_id,
      );
      return { d, inc, drivers: new Set([d.driver_id, ...shift.map((s) => s.driver_id)].filter((x): x is string => !!x)) };
    });
    if (!job) return;

    const results = await Promise.all([...job.drivers].map((driverId) => sendPushToDriver(driverId, {
      title: `New incident job: ${job.inc?.incident_no ?? 'Incident'}`,
      body: [
        `${words(job.inc?.incident_type) || 'Incident'} (${words(job.inc?.severity) || 'severity not set'})`,
        job.inc?.location, 'Tap to accept.',
      ].filter(Boolean).join(' · '),
      url: '/driver-app/today',
      tag: `incident-dispatch-${dispatchId}`,
      sound: 'default',
      data: { type: 'INCIDENT_DISPATCH', dispatchId, incidentId: job.d.incident_id, urgent: true },
    }, { tenantId, module: 'dispatch' })));

    if (results.some((r) => r.sent > 0 || r.reason === 'quarantined_in_staging')) return;
    await withTenantRls(prisma, tenantId, (tx) => addIncidentNote(tx, {
      tenantId, incidentId: job.d.incident_id, author: 'System',
      content: job.drivers.size === 0
        ? `No driver to alert for ${vehicleLabel(job.d)}: nobody is assigned to it or on shift with it.`
        : `The job alert for ${vehicleLabel(job.d)} did not reach the driver's phone${job.d.driver_name ? ` (${job.d.driver_name})` : ''}. Please call them.`,
    }));
  } catch (err) {
    console.error('[incident-notify] driver alert failed:', err);
  }
}

const AMBULANCE_SUBJECT: Partial<Record<IncidentNotificationEvent, string>> = {
  'incident.dispatched': 'Ambulance dispatched',
  'incident.enroute': 'Ambulance en route',
  'incident.patient_pickup': 'Patient picked up',
  'incident.hospital': 'Ambulance arrived at hospital',
};

/** An ambulance step to operations staff; on dispatch also to the ambulance's driver by push. */
export async function notifyAmbulanceStep(tenantId: string, callId: string, event: IncidentNotificationEvent): Promise<void> {
  try {
    const channels = await eventChannels(event);
    const [c] = await withTenantRls(prisma, tenantId, (tx) => tx.$queryRawUnsafe<Array<{
      call_no: string; priority: string | null; pickup_location: string | null; destination: string | null;
      chief_complaint: string | null; driver_id: string | null; vehicle: string | null;
    }>>(
      `SELECT c.call_no, c.priority, c.pickup_location, c.destination, c.chief_complaint,
              COALESCE(c.driver_id::text, v.assigned_driver_id::text) AS driver_id,
              COALESCE(v.vehicle_code, v.plate_number) AS vehicle
         FROM ambulance_calls c
         LEFT JOIN vehicles v ON v.id::text = c.vehicle_id::text
        WHERE c.id::text = $1 AND c.tenant_id::text = $2 LIMIT 1`,
      callId, tenantId,
    ));
    if (!c) return;
    // Patient names stay out of the message: SMS and lock screens are not private.
    const lines = [
      `${c.vehicle ? `Ambulance ${c.vehicle}` : 'An ambulance'} · priority ${words(c.priority)}`,
      `Pickup: ${c.pickup_location ?? 'not given'}`,
      ...(c.destination ? [`Destination: ${c.destination}`] : []),
    ];
    await Promise.allSettled([
      event === 'incident.dispatched' && channels.push && c.driver_id
        ? sendPushToDriver(c.driver_id, {
          title: `Ambulance call ${c.call_no}`, body: lines.slice(1).join(' · '), url: '/driver-app/today',
          tag: `ambulance-call-${callId}`, sound: 'default', data: { type: 'AMBULANCE_DISPATCH', callId, urgent: true },
        }, { tenantId, module: 'dispatch' })
        : null,
      notifyStaff(tenantId, channels, {
        subject: `${AMBULANCE_SUBJECT[event] ?? 'Ambulance update'}: ${c.call_no}`, lines, reason: `${event}:${callId}`, url: '/ambulance',
      }),
    ]);
  } catch (err) {
    console.error(`[incident-notify] ${event} failed:`, err);
  }
}
