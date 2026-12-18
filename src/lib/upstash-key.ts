/**
 * Optional Redis keyspace prefix (`UPSTASH_KEY_PREFIX`, e.g. `staging`).
 *
 * Kept in its own pure helper module (separate from `src/lib/upstash.ts`) so
 * callers stay Edge-safe and tests that mock `@/lib/upstash` (`getRedis`) do
 * not need to re-mock key-formatting helpers.
 */

export function getUpstashKeyPrefix(): string {
  const raw = process.env.UPSTASH_KEY_PREFIX?.trim() ?? '';
  if (!raw) return '';
  const cleaned = raw.replace(/[^A-Za-z0-9:_-]/g, '').replace(/:+$/g, '');
  return cleaned ? `${cleaned}:` : '';
}

/** Applies `UPSTASH_KEY_PREFIX` (idempotently) to any Redis key. */
export function upstashKey(key: string): string {
  const prefix = getUpstashKeyPrefix();
  if (!prefix || key.startsWith(prefix)) return key;
  return `${prefix}${key}`;
}
