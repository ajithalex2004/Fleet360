'use client';

/**
 * Driver app: after every job status update the next-status button stays locked for a
 * cool-down period, so an accidental double tap can't push the job two stages at once.
 *
 * Locks are kept per job and persisted in localStorage, so they survive a page reload or
 * the app being reopened during the cool-down.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export const DRIVER_STATUS_ACTION_LOCK_MS = 3 * 60 * 1000;
const STORAGE_KEY = 'fleet360_driver_status_locks';

export type StatusLockMap = Record<string, number>;

/** Drops expired or malformed entries. */
export function pruneStatusLocks(locks: unknown, nowMs: number): StatusLockMap {
  if (!locks || typeof locks !== 'object') return {};
  const out: StatusLockMap = {};
  for (const [jobId, until] of Object.entries(locks as Record<string, unknown>)) {
    const n = Number(until);
    if (jobId && Number.isFinite(n) && n > nowMs) out[jobId] = n;
  }
  return out;
}

export function getStatusLockRemainingMs(locks: StatusLockMap, jobId: string, nowMs: number): number {
  const until = locks[jobId];
  return until && until > nowMs ? until - nowMs : 0;
}

/** 154000 -> "2:34" */
export function formatStatusLockRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function readStoredLocks(nowMs: number): StatusLockMap {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
    return raw ? pruneStatusLocks(JSON.parse(raw), nowMs) : {};
  } catch {
    return {};
  }
}

function writeStoredLocks(locks: StatusLockMap): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(locks));
  } catch {}
}

/**
 * `isLocked` / `remainingMs` read a ref, so a second tap in the same frame is already blocked
 * before React re-renders. `nowMs` ticks every second while any lock is active, for countdowns.
 */
export function useDriverStatusActionLock(lockMs: number = DRIVER_STATUS_ACTION_LOCK_MS) {
  const locksRef = useRef<StatusLockMap>({});
  const [locks, setLocks] = useState<StatusLockMap>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const loaded = readStoredLocks(Date.now());
    locksRef.current = loaded;
    setLocks(loaded);
  }, []);

  const commit = useCallback((next: StatusLockMap) => {
    locksRef.current = next;
    setLocks(next);
    writeStoredLocks(next);
  }, []);

  const startLock = useCallback(
    (jobId: string) => {
      const now = Date.now();
      commit({ ...pruneStatusLocks(locksRef.current, now), [jobId]: now + lockMs });
      setNowMs(now);
    },
    [commit, lockMs],
  );

  const clearLock = useCallback(
    (jobId: string) => {
      const next = { ...locksRef.current };
      delete next[jobId];
      commit(next);
    },
    [commit],
  );

  const remainingMs = useCallback(
    (jobId: string) => getStatusLockRemainingMs(locksRef.current, jobId, Date.now()),
    [],
  );

  const hasActiveLock = Object.values(locks).some((until) => until > nowMs);
  useEffect(() => {
    if (!hasActiveLock) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveLock]);

  return {
    /** Render-time remaining ms (uses the ticking clock). */
    remainingForRender: (jobId: string) => getStatusLockRemainingMs(locks, jobId, nowMs),
    /** Event-time remaining ms (reads the ref; safe against double taps). */
    remainingMs,
    startLock,
    clearLock,
  };
}
