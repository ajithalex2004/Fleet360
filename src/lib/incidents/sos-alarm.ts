/** Rules for the office SOS warning (src/components/SosAlarm.tsx), kept apart so they can be tested. */
import type { SosWarning } from '@/lib/incidents/sos-feed';

export const SOS_POLL_MS = 15_000;
/** Failed checks in a row before the screen says SOS warnings are not working. */
export const SOS_FAILURES_BEFORE_NOTICE = 3;

/** Screens for drivers, passengers, parents, customers and partners, and pages before sign-in. */
const NOT_OFFICE = [
  '/driver-app', '/technician-app', '/school-bus/driver', '/school-bus/parent', '/bus-ops/driver', '/bus-ops/passenger',
  '/leasing/field', '/customer', '/customer-portal', '/shipper-portal', '/carrier-portal', '/leasing-portal', '/rac-portal',
  '/portal', '/sign', '/track', '/approval-link', '/login', '/forgot-password', '/reset-password', '/invitation', '/onboarding',
];

export function isOfficeScreen(pathname: string): boolean {
  return pathname !== '/' && !NOT_OFFICE.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** One press: pressing again gives a new key, so what was silenced sounds again. */
export const pressKey = (w: Pick<SosWarning, 'id' | 'pressedAt'>) => `${w.id}:${w.pressedAt}`;

/** "just now", "5 min ago", "2 h 10 min ago". */
export function pressedAgo(pressedAt: number, now: number): string {
  const min = Math.floor((now - pressedAt) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ${min % 60} min ago`;
}

/** Tells an open Active Incidents page to show this incident without reloading. */
export const OPEN_INCIDENT_EVENT = 'incidents:open';
