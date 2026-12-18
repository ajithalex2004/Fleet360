/**
 * Shared Abu Dhabi (UAE / Asia/Dubai — fixed UTC+4:00, no DST) time formatting utilities.
 *
 * Ensures Technician & Driver mobile apps, dispatch schedules, and Field Service
 * Reports display strictly UTC+4:00 (Abu Dhabi Time Zone Only) and never bare UTC.
 */

export const ABU_DHABI_TIMEZONE = 'Asia/Dubai';
export const ABU_DHABI_OFFSET_MINUTES = 240;
export const ABU_DHABI_OFFSET_MS = 4 * 60 * 60 * 1000;
export const ABU_DHABI_TZ_LABEL = 'UTC+4:00';

export interface AbuDhabiDateParts {
  year: string;
  month: string;
  day: string;
  hour24: number;
  hour24Str: string;
  minute: string;
  second: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseDateInput(input: string | Date | number | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * Convert any valid timestamp to its Abu Dhabi (UTC+4:00) calendar & wall-clock components.
 * Uses fixed +4h offset math (UAE does not observe DST) so output is deterministic across
 * all JS runtimes, Node servers, and Android WebViews.
 */
export function toAbuDhabiParts(
  input: string | Date | number | null | undefined,
): AbuDhabiDateParts | null {
  const d = parseDateInput(input);
  if (!d) return null;
  const shifted = new Date(d.getTime() + ABU_DHABI_OFFSET_MS);
  const hour24 = shifted.getUTCHours();
  return {
    year: String(shifted.getUTCFullYear()),
    month: pad2(shifted.getUTCMonth() + 1),
    day: pad2(shifted.getUTCDate()),
    hour24,
    hour24Str: pad2(hour24),
    minute: pad2(shifted.getUTCMinutes()),
    second: pad2(shifted.getUTCSeconds()),
  };
}

/**
 * Format wall-clock time strictly in Abu Dhabi (UTC+4:00).
 * Examples:
 *   - 24h default: "14:35 UTC+4:00"
 *   - with seconds: "14:35:08 UTC+4:00"
 *   - 12h: "02:35 PM UTC+4:00"
 */
export function formatAbuDhabiTime(
  input: string | Date | number | null | undefined,
  options?: { includeSeconds?: boolean; hour12?: boolean; includeLabel?: boolean },
): string {
  const p = toAbuDhabiParts(input);
  if (!p) return '—';
  const includeSeconds = options?.includeSeconds ?? false;
  const hour12 = options?.hour12 ?? false;
  const includeLabel = options?.includeLabel ?? true;

  let clock: string;
  if (hour12) {
    const ampm = p.hour24 >= 12 ? 'PM' : 'AM';
    const h12 = p.hour24 % 12 === 0 ? 12 : p.hour24 % 12;
    clock = includeSeconds
      ? `${pad2(h12)}:${p.minute}:${p.second} ${ampm}`
      : `${pad2(h12)}:${p.minute} ${ampm}`;
  } else {
    clock = includeSeconds
      ? `${p.hour24Str}:${p.minute}:${p.second}`
      : `${p.hour24Str}:${p.minute}`;
  }

  return includeLabel ? `${clock} ${ABU_DHABI_TZ_LABEL}` : clock;
}

/**
 * Format date + time strictly in Abu Dhabi (UTC+4:00).
 * Examples:
 *   - default: "2026-12-05 14:35 UTC+4:00"
 *   - with seconds: "2026-12-05 14:35:08 UTC+4:00"
 */
export function formatAbuDhabiDateTime(
  input: string | Date | number | null | undefined,
  options?: { includeSeconds?: boolean; hour12?: boolean; includeLabel?: boolean },
): string {
  const p = toAbuDhabiParts(input);
  if (!p) return '—';
  const timePart = formatAbuDhabiTime(input, options);
  return `${p.year}-${p.month}-${p.day} ${timePart}`;
}

/**
 * Format a start -> end window strictly in Abu Dhabi (UTC+4:00).
 * Same-day example: "2026-12-05 09:00 → 11:30 UTC+4:00"
 */
export function formatAbuDhabiTimeRange(
  startInput: string | Date | number | null | undefined,
  endInput: string | Date | number | null | undefined,
): string {
  const s = toAbuDhabiParts(startInput);
  const e = toAbuDhabiParts(endInput);
  if (!s && !e) return '—';
  if (s && !e) return `${s.year}-${s.month}-${s.day} ${s.hour24Str}:${s.minute} ${ABU_DHABI_TZ_LABEL}`;
  if (!s && e) return `${e.year}-${e.month}-${e.day} ${e.hour24Str}:${e.minute} ${ABU_DHABI_TZ_LABEL}`;
  if (!s || !e) return '—';

  const sameDay = s.year === e.year && s.month === e.month && s.day === e.day;
  if (sameDay) {
    return `${s.year}-${s.month}-${s.day} ${s.hour24Str}:${s.minute} → ${e.hour24Str}:${e.minute} ${ABU_DHABI_TZ_LABEL}`;
  }
  return `${s.year}-${s.month}-${s.day} ${s.hour24Str}:${s.minute} → ${e.year}-${e.month}-${e.day} ${e.hour24Str}:${e.minute} ${ABU_DHABI_TZ_LABEL}`;
}

/**
 * Format a calendar date strictly in Abu Dhabi (Asia/Dubai) time zone.
 */
export function formatAbuDhabiDate(
  input: string | Date | number | null | undefined,
  locale = 'en-GB',
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = parseDateInput(input);
  if (!d) return '—';
  try {
    return d.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      ...options,
      timeZone: ABU_DHABI_TIMEZONE,
    });
  } catch {
    const p = toAbuDhabiParts(d);
    return p ? `${p.year}-${p.month}-${p.day}` : '—';
  }
}

/**
 * Return YYYY-MM-DD calendar date strictly in Abu Dhabi (UTC+4:00).
 * Safe for `<input type="date">` defaults and export filenames even between 00:00-03:59 UAE time.
 */
export function formatAbuDhabiIsoDate(
  input: string | Date | number | null | undefined = new Date(),
): string {
  const p = toAbuDhabiParts(input);
  if (!p) return '';
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Format a timestamp as `YYYY-MM-DDTHH:mm` strictly in Abu Dhabi (UTC+4:00)
 * for `<input type="datetime-local">` fields.
 */
export function formatAbuDhabiDateTimeLocalInput(
  input: string | Date | number | null | undefined = new Date(),
): string {
  const p = toAbuDhabiParts(input);
  if (!p) return '';
  return `${p.year}-${p.month}-${p.day}T${p.hour24Str}:${p.minute}`;
}

/**
 * Parse a `YYYY-MM-DDTHH:mm` value entered as Abu Dhabi (UTC+4:00) wall-clock time
 * into a UTC ISO-8601 timestamp string.
 */
export function parseAbuDhabiDateTimeLocalToIso(localInput: string): string | null {
  const cleaned = localInput.trim();
  if (!cleaned) return null;
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(cleaned)) {
    const direct = new Date(cleaned);
    return Number.isNaN(direct.getTime()) ? null : direct.toISOString();
  }
  const withSec = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(cleaned) ? `${cleaned}:00` : cleaned;
  const parsed = new Date(`${withSec}+04:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/**
 * Parse a local date (YYYY-MM-DD) and wall-clock time (HH:mm) entered in Abu Dhabi (UTC+4:00)
 * into a UTC ISO-8601 timestamp string.
 */
export function parseAbuDhabiDateTimeToIso(dateStr: string, timeStr: string): string | null {
  const cleanDate = dateStr.trim();
  const cleanTime = timeStr.trim();
  if (!cleanDate || !cleanTime) return null;
  const withSec = /^\d{2}:\d{2}$/.test(cleanTime) ? `${cleanTime}:00` : cleanTime;
  const parsed = new Date(`${cleanDate}T${withSec}+04:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}
