/**
 * The incident and ambulance rows of Admin → Settings → Notifications, with
 * the channels each uses until an admin saves different ones. Pure data,
 * shared by the settings page and the sender (./notify), so the switches the
 * admin sees are the ones that apply.
 */
export interface EventChannels { email: boolean; sms: boolean; push: boolean; whatsapp: boolean }

export const INCIDENT_EVENT_DEFAULTS = {
  'incident.reported':       { email: true,  sms: true,  push: true,  whatsapp: true  },
  'incident.closed':         { email: true,  sms: false, push: true,  whatsapp: false },
  // Ambulance Management; the keys keep their incident.* names so saved preferences still apply.
  'incident.dispatched':     { email: false, sms: true,  push: true,  whatsapp: true  },
  'incident.enroute':        { email: false, sms: true,  push: true,  whatsapp: false },
  'incident.patient_pickup': { email: false, sms: true,  push: true,  whatsapp: false },
  'incident.hospital':       { email: false, sms: true,  push: true,  whatsapp: false },
} as const satisfies Record<string, EventChannels>;

/** Settings that send something. */
export type IncidentNotificationEvent = 'incident.reported' | 'incident.closed' | 'incident.dispatched';

/** Channels for one event from the saved preferences JSON; anything missing or malformed keeps its default. */
export function channelsFor(event: IncidentNotificationEvent, savedJson: string | null | undefined): EventChannels {
  const out: EventChannels = { ...INCIDENT_EVENT_DEFAULTS[event] };
  if (!savedJson) return out;
  try {
    const saved = (JSON.parse(savedJson) as Record<string, unknown> | null)?.[event];
    if (saved && typeof saved === 'object') {
      for (const ch of Object.keys(out) as Array<keyof EventChannels>) {
        const v = (saved as Record<string, unknown>)[ch];
        if (typeof v === 'boolean') out[ch] = v;
      }
    }
  } catch { /* unreadable preferences: use the defaults */ }
  return out;
}
