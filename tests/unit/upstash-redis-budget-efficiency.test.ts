/**
 * Regression suite: Upstash Redis request-budget efficiency & outage resilience.
 *
 * Root cause prevented:
 *  - `startRevocationSyncLoop()` previously polled every 15 s and unconditionally
 *    re-wrote `revocation:hydrated:v1` (25 h TTL) plus all recent scope revocations
 *    on every tick (~691k+ idle Upstash commands/month across prod + staging),
 *    exhausting the 500k free-tier cap and causing fail-closed session lockouts.
 *  - `/api/readyz` triggered unthrottled Redis checks on every health probe.
 *  - `RateLimiter` hammered failing/quota-exhausted Upstash on every request.
 *  - `publishRealtime` published into Upstash REST even when no subscriber
 *    transport (`REDIS_URL` / `REALTIME_REDIS_URL`) existed.
 *  - `auth-rate-limit` issued a redundant `TTL` immediately after `EXPIRE` on count=1.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const kv = new Map<string, string | number>();
  const scopeRows: Array<{ user_id: string | null; tenant_id: string | null; not_before: Date }> = [];
  const tokenRows: Array<{ token_key: string; expires_at: Date; redis_synced_at: Date | null }> = [];
  const state = {
    ratelimitThrows: false,
    ratelimitCalls: 0,
    incrCount: 0,
  };

  const redis = {
    get: vi.fn(async (key: string) => {
      const v = kv.get(key);
      return v === undefined ? null : String(v);
    }),
    set: vi.fn(async (key: string, val: string | number) => {
      kv.set(key, val);
      return 'OK';
    }),
    mget: vi.fn(async (...keys: string[]) => keys.map((k) => kv.get(k) ?? null)),
    publish: vi.fn(async () => 1),
    incr: vi.fn(async () => {
      state.incrCount += 1;
      return state.incrCount;
    }),
    expire: vi.fn(async () => 1),
    ttl: vi.fn(async () => 850),
    decr: vi.fn(async () => 0),
    del: vi.fn(async () => 1),
  };

  const tx = {
    $queryRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
      if (sql.includes('FROM public.revoked_session_tokens')) {
        const onlyUnsynced = sql.includes('AND redis_synced_at IS NULL');
        const cursor = String(args[0] ?? '');
        const now = Date.now();
        return tokenRows
          .filter(
            (r) =>
              r.expires_at.getTime() > now &&
              r.token_key > cursor &&
              (!onlyUnsynced || r.redis_synced_at === null),
          )
          .sort((a, b) => a.token_key.localeCompare(b.token_key));
      }
      if (sql.includes('FROM public.session_revocations')) {
        return scopeRows.slice();
      }
      return [];
    }),
    $executeRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
      if (sql.includes('SET redis_synced_at = now()')) {
        const keys = (args[0] as string[]) ?? [];
        for (const r of tokenRows) {
          if (keys.includes(r.token_key)) r.redis_synced_at = new Date();
        }
        return keys.length;
      }
      return 0;
    }),
  };

  return { kv, scopeRows, tokenRows, state, redis, tx };
});

vi.mock('@/lib/upstash', () => ({
  getRedis: () => mocks.redis,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: mocks.tx,
}));

vi.mock('@/lib/rls', () => ({
  SessionRevokedError: class SessionRevokedError extends Error {},
  withPlatformAdmin: vi.fn(async (_p: unknown, fn: (tx: typeof mocks.tx) => Promise<unknown>) => fn(mocks.tx)),
  withTenantRls: vi.fn(async (_p: unknown, _t: string, fn: (tx: typeof mocks.tx) => Promise<unknown>) => fn(mocks.tx)),
}));

vi.mock('@upstash/ratelimit', () => {
  class MockRatelimit {
    static slidingWindow() {
      return {};
    }
    async limit() {
      mocks.state.ratelimitCalls += 1;
      if (mocks.state.ratelimitThrows) {
        throw new Error('ERR max requests limit exceeded. Limit: 500000, Usage: 500000.');
      }
      return { success: true, remaining: 99, reset: Date.now() + 60_000 };
    }
  }
  return { Ratelimit: MockRatelimit };
});

// tests/setup.ts pre-loads session-blocklist/upstash before this file's mocks
// are evaluated; import fresh module instances after vi.resetModules().
let SYNC_LOOP_INTERVAL_MS: number;
let SENTINEL_REFRESH_INTERVAL_MS: number;
let rehydrateRevocationsToRedis: typeof import('@/lib/auth/durable-session-revocation').rehydrateRevocationsToRedis;
let resetRehydrationTrackingForTests: typeof import('@/lib/auth/durable-session-revocation').resetRehydrationTrackingForTests;
let REVOCATION_HYDRATED_KEY: string;
let RateLimiter: typeof import('@/lib/rate-limiter').RateLimiter;
let REDIS_RATE_LIMIT_BACKOFF_MS: number;
let publishRealtime: typeof import('@/lib/realtime/hub').publishRealtime;
let subscribeRealtime: typeof import('@/lib/realtime/hub').subscribeRealtime;
let consumeLoginAttempt: typeof import('@/lib/auth/auth-rate-limit').consumeLoginAttempt;

beforeAll(async () => {
  vi.resetModules();
  ({
    SYNC_LOOP_INTERVAL_MS,
    SENTINEL_REFRESH_INTERVAL_MS,
    rehydrateRevocationsToRedis,
    resetRehydrationTrackingForTests,
  } = await import('@/lib/auth/durable-session-revocation'));
  ({ REVOCATION_HYDRATED_KEY } = await import('@/lib/session-blocklist'));
  ({ RateLimiter, REDIS_RATE_LIMIT_BACKOFF_MS } = await import('@/lib/rate-limiter'));
  ({ publishRealtime, subscribeRealtime } = await import('@/lib/realtime/hub'));
  ({ consumeLoginAttempt } = await import('@/lib/auth/auth-rate-limit'));
});

describe('Upstash Redis request-budget efficiency', () => {
  beforeEach(() => {
    mocks.kv.clear();
    mocks.scopeRows.length = 0;
    mocks.tokenRows.length = 0;
    mocks.state.ratelimitThrows = false;
    mocks.state.ratelimitCalls = 0;
    mocks.state.incrCount = 0;
    resetRehydrationTrackingForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('durable-session-revocation sync loop & outbox watermarks', () => {
    it('enforces >= 5 min sync cadence and >= 30 min sentinel refresh interval', () => {
      expect(SYNC_LOOP_INTERVAL_MS).toBeGreaterThanOrEqual(5 * 60 * 1000);
      expect(SENTINEL_REFRESH_INTERVAL_MS).toBeGreaterThanOrEqual(30 * 60 * 1000);
    });

    it('issues zero Redis SET writes during steady-state outbox sweeps when hydrated and unchanged', async () => {
      const nbf = new Date(Date.now() - 60_000);
      mocks.scopeRows.push({ user_id: 'user-1', tenant_id: null, not_before: nbf });

      // Initial startup hydration mirrors scope + stamps sentinel
      const first = await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: false });
      expect(first).toEqual({ tokensMirrored: 0, scopesMirrored: 1, hydratedSentinelSet: true });
      expect(mocks.kv.get(REVOCATION_HYDRATED_KEY)).toBe('1');
      expect(mocks.redis.set).toHaveBeenCalledTimes(2); // 1 scope + 1 sentinel

      vi.clearAllMocks();

      // Steady-state outbox sweep: Redis is hydrated, no unsynced tokens, unchanged scope -> 0 SET writes!
      const steady = await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: true });
      expect(steady).toEqual({ tokensMirrored: 0, scopesMirrored: 0, hydratedSentinelSet: true });
      expect(mocks.redis.get).toHaveBeenCalledTimes(1);
      expect(mocks.redis.set).toHaveBeenCalledTimes(0);
    });

    it('immediately mirrors a newly updated scope revocation timestamp on the next outbox sweep', async () => {
      const t1 = new Date(Date.now() - 60_000);
      mocks.scopeRows.push({ user_id: 'user-1', tenant_id: null, not_before: t1 });
      await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: false });
      vi.clearAllMocks();

      // Simulate a new revokeSessions() with strictly newer not_before
      const t2 = new Date(Date.now());
      mocks.scopeRows[0] = { user_id: 'user-1', tenant_id: null, not_before: t2 };
      const res = await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: true });
      expect(res.scopesMirrored).toBe(1);
      expect(mocks.kv.get('sess:nbf:u:user-1')).toBe(t2.getTime());
    });

    it('clears local watermarks and performs a full re-mirror if Redis is flushed (sentinel absent)', async () => {
      const t1 = new Date(Date.now() - 60_000);
      mocks.scopeRows.push({ user_id: 'user-1', tenant_id: null, not_before: t1 });
      mocks.tokenRows.push({
        token_key: 'sid:abc-123',
        expires_at: new Date(Date.now() + 3_600_000),
        redis_synced_at: new Date(), // already marked synced from earlier run
      });

      await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: false });
      vi.clearAllMocks();

      // Simulate Redis flush / restart
      mocks.kv.clear();
      const recovered = await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: true });
      expect(recovered).toEqual({ tokensMirrored: 1, scopesMirrored: 1, hydratedSentinelSet: true });
      expect(mocks.kv.get('blocklist:sid:abc-123')).toBe('1');
      expect(mocks.kv.get('sess:nbf:u:user-1')).toBe(t1.getTime());
      expect(mocks.kv.get(REVOCATION_HYDRATED_KEY)).toBe('1');
    });

    it('refreshes the 25h hydration sentinel once SENTINEL_REFRESH_INTERVAL_MS elapses', async () => {
      let now = 1_750_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);

      await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: false });
      vi.clearAllMocks();

      // 10 min later -> no sentinel rewrite
      now += 10 * 60 * 1000;
      await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: true });
      expect(mocks.redis.set).toHaveBeenCalledTimes(0);

      // After SENTINEL_REFRESH_INTERVAL_MS -> single sentinel refresh
      now += SENTINEL_REFRESH_INTERVAL_MS;
      await rehydrateRevocationsToRedis({ onlyUnsyncedIfHydrated: true });
      expect(mocks.redis.set).toHaveBeenCalledTimes(1);
      expect(mocks.redis.set).toHaveBeenCalledWith(REVOCATION_HYDRATED_KEY, '1', expect.any(Object));
    });

    it('throttles rapid /api/readyz probes via minIntervalMs once hydrated while never throttling cold boot', async () => {
      let now = 1_750_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);

      // Cold boot always hits Redis even when minIntervalMs is provided
      const cold = await rehydrateRevocationsToRedis({
        onlyUnsyncedIfHydrated: true,
        minIntervalMs: 60_000,
      });
      expect(cold.hydratedSentinelSet).toBe(true);
      expect(mocks.redis.get).toHaveBeenCalledTimes(1);
      vi.clearAllMocks();

      // Repeat readiness probes within 60 s hit 0 Redis commands
      now += 15_000;
      const probe1 = await rehydrateRevocationsToRedis({
        onlyUnsyncedIfHydrated: true,
        minIntervalMs: 60_000,
      });
      expect(probe1.hydratedSentinelSet).toBe(true);
      expect(mocks.redis.get).toHaveBeenCalledTimes(0);
      expect(mocks.redis.set).toHaveBeenCalledTimes(0);

      // After 60 s, checks sentinel again (1 GET, 0 SET)
      now += 50_000;
      await rehydrateRevocationsToRedis({
        onlyUnsyncedIfHydrated: true,
        minIntervalMs: 60_000,
      });
      expect(mocks.redis.get).toHaveBeenCalledTimes(1);
      expect(mocks.redis.set).toHaveBeenCalledTimes(0);
    });
  });

  describe('RateLimiter Redis error circuit-breaker', () => {
    it('backs off to in-memory for 60s after an Upstash quota error and probes again after cooldown', async () => {
      let now = 1_750_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 100 });
      mocks.state.ratelimitThrows = true;

      // 1st call hits Redis, fails, trips circuit-breaker, falls back to in-memory
      const r1 = await limiter.check('tenant-1:/api/fleet');
      expect(r1.allowed).toBe(true);
      expect(mocks.state.ratelimitCalls).toBe(1);

      // Subsequent calls within REDIS_RATE_LIMIT_BACKOFF_MS do NOT hammer Redis
      now += 10_000;
      const r2 = await limiter.check('tenant-1:/api/fleet');
      const r3 = await limiter.check('tenant-1:/api/fleet');
      expect(r2.allowed).toBe(true);
      expect(r3.allowed).toBe(true);
      expect(mocks.state.ratelimitCalls).toBe(1);

      // After cooldown expires and Redis recovers, resumes Redis checks
      mocks.state.ratelimitThrows = false;
      now += REDIS_RATE_LIMIT_BACKOFF_MS;
      const r4 = await limiter.check('tenant-1:/api/fleet');
      expect(r4.allowed).toBe(true);
      expect(mocks.state.ratelimitCalls).toBe(2);

      warnSpy.mockRestore();
    });
  });

  describe('publishRealtime Upstash subscriber guard', () => {
    it('delivers locally and skips Upstash PUBLISH when no subscriber transport is configured', async () => {
      vi.stubEnv('REALTIME_REDIS_URL', '');
      vi.stubEnv('REDIS_URL', '');
      vi.stubEnv('REALTIME_REDIS', '');

      const received: unknown[] = [];
      const unsub = subscribeRealtime('tenant-1', 'bus-ops:schedules', (m) => received.push(m));
      try {
        publishRealtime({ tenantId: 'tenant-1', channel: 'bus-ops:schedules', type: 'updated' });
        await new Promise((r) => setTimeout(r, 10));
        expect(received).toHaveLength(1);
        expect(mocks.redis.publish).not.toHaveBeenCalled();
      } finally {
        unsub();
      }
    });

    it('publishes via shared Upstash client when REALTIME_REDIS=1 is opted in', async () => {
      vi.stubEnv('REALTIME_REDIS', '1');
      publishRealtime({ tenantId: 'tenant-1', channel: 'bus-ops:schedules', type: 'updated' });
      await new Promise((r) => setTimeout(r, 10));
      expect(mocks.redis.publish).toHaveBeenCalledTimes(1);
    });
  });

  describe('auth-rate-limit first-attempt TTL skip', () => {
    it('skips redundant Redis TTL round-trip on count=1 right after setting EXPIRE', async () => {
      // Simulate fresh keys returning count=1 on each of the 3 parallel login keys
      mocks.redis.incr.mockResolvedValue(1);
      const decision = await consumeLoginAttempt('203.0.113.10', 'ops@fleet360.ae');
      expect(decision.allowed).toBe(true);
      expect(mocks.redis.incr).toHaveBeenCalledTimes(3);
      expect(mocks.redis.expire).toHaveBeenCalledTimes(3);
      expect(mocks.redis.ttl).toHaveBeenCalledTimes(0);

      vi.clearAllMocks();
      mocks.redis.incr.mockResolvedValue(2);
      const decision2 = await consumeLoginAttempt('203.0.113.10', 'ops@fleet360.ae');
      expect(decision2.allowed).toBe(true);
      expect(mocks.redis.ttl).toHaveBeenCalledTimes(3);
    });
  });
});
