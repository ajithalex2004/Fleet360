/**
 * An incident's date and time: read from a request, and to and from a
 * <input type="datetime-local"> in the time zone the user works in.
 */

/** Clocks differ a little; anything later than this is a mistake. */
const FUTURE_GRACE_MS = 10 * 60 * 1000;

/** `undefined` when the request has none. */
export function parseIncidentDate(v: unknown, now = Date.now()): { ok: true; value: Date | undefined } | { ok: false; error: string } {
  if (v === undefined || v === null || v === '') return { ok: true, value: undefined };
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return { ok: false, error: 'incidentDate must be a date and time' };
  if (d.getTime() > now + FUTURE_GRACE_MS) return { ok: false, error: 'The incident date and time cannot be in the future' };
  return { ok: true, value: d };
}

/** The wall-clock time in `timeZone` as YYYY-MM-DDTHH:mm. */
export function toZonedInput(value: Date | string, timeZone: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant a YYYY-MM-DDTHH:mm wall-clock time means in `timeZone`, or null. */
export function fromZonedInput(input: string, timeZone: string): Date | null {
  const wall = Date.parse(`${input}Z`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input) || Number.isNaN(wall)) return null;
  const offsetAt = (ms: number) => Date.parse(`${toZonedInput(new Date(ms), timeZone)}Z`) - Math.floor(ms / 60000) * 60000;
  // Twice: the offset at the guess may differ from the one at the answer around a clock change.
  const guess = wall - offsetAt(wall);
  return new Date(wall - offsetAt(guess));
}
