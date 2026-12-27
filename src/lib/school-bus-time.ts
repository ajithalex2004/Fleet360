/** The buses run on Dubai time; the server on UTC. */
const ZONE = 'Asia/Dubai';

/** Clock time shown to guardians, e.g. 06:52. */
export function busClock(at: Date): string {
  return at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: ZONE });
}

/** Today's date for the buses, YYYY-MM-DD. */
export function busToday(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: ZONE });
}
