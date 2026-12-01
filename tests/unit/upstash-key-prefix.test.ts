import { afterEach, describe, expect, it, vi } from 'vitest';
import { getUpstashKeyPrefix, upstashKey } from '@/lib/upstash';
import { revocationKeys } from '@/lib/auth/revocation-check';

describe('Upstash Redis keyspace isolation (UPSTASH_KEY_PREFIX)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns empty prefix and leaves keys unchanged when UPSTASH_KEY_PREFIX is unset (production default)', () => {
    vi.stubEnv('UPSTASH_KEY_PREFIX', '');
    expect(getUpstashKeyPrefix()).toBe('');
    expect(upstashKey('revocation:hydrated:v1')).toBe('revocation:hydrated:v1');
    expect(revocationKeys('u1', 't1')).toEqual([
      'sess:nbf:u:u1',
      'sess:nbf:t:t1',
      'sess:nbf:ut:u1:t1',
    ]);
  });

  it('normalizes UPSTASH_KEY_PREFIX and applies it idempotently across revocation keys', () => {
    vi.stubEnv('UPSTASH_KEY_PREFIX', 'staging');
    expect(getUpstashKeyPrefix()).toBe('staging:');
    expect(upstashKey('revocation:hydrated:v1')).toBe('staging:revocation:hydrated:v1');
    expect(upstashKey('staging:revocation:hydrated:v1')).toBe('staging:revocation:hydrated:v1');
    expect(revocationKeys('u1', 't1')).toEqual([
      'staging:sess:nbf:u:u1',
      'staging:sess:nbf:t:t1',
      'staging:sess:nbf:ut:u1:t1',
    ]);
  });

  it('strips unsafe characters and trailing colons from UPSTASH_KEY_PREFIX', () => {
    vi.stubEnv('UPSTASH_KEY_PREFIX', ' staging-eu::: ');
    expect(getUpstashKeyPrefix()).toBe('staging-eu:');
    expect(upstashKey('blocklist:sid:abc')).toBe('staging-eu:blocklist:sid:abc');
  });
});
