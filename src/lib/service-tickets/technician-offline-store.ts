/**
 * IndexedDB Offline Storage & Idempotent Sync Queue Engine for /technician-app (PR 6).
 *
 * Uses `idb` for unlimited offline caching of visits, checklists, tasks, compressed
 * field photos, and dual e-signature payloads — with a transparent in-memory
 * fallback for SSR, private browsing, and unit tests.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type OfflineMutationStatus = 'PENDING' | 'FAILED';

export interface TechOfflineMutation {
  id: string;
  label: string;
  endpoint: string;
  method: 'POST' | 'PATCH';
  body: Record<string, unknown>;
  idempotencyKey: string;
  queuedAt: string;
  status: OfflineMutationStatus;
  retryCount: number;
  lastError: string | null;
}

export interface TechCachedSnapshot<T = unknown> {
  key: string;
  data: T;
  cachedAt: string;
}

interface TechOfflineSchema extends DBSchema {
  snapshots: {
    key: string;
    value: TechCachedSnapshot;
  };
  mutations: {
    key: string;
    value: TechOfflineMutation;
    indexes: { 'by-queued-at': string };
  };
}

const DB_NAME = 'fleet360-technician-offline-v1';
const DB_VERSION = 1;

// Transparent fallback store used when IndexedDB is unavailable (SSR / unit tests)
const memorySnapshots = new Map<string, TechCachedSnapshot>();
const memoryMutations = new Map<string, TechOfflineMutation>();

let dbPromise: Promise<IDBPDatabase<TechOfflineSchema> | null> | null = null;

function hasIndexedDb(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined';
}

async function getDb(): Promise<IDBPDatabase<TechOfflineSchema> | null> {
  if (!hasIndexedDb()) return null;
  if (!dbPromise) {
    dbPromise = openDB<TechOfflineSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('mutations')) {
          const store = db.createObjectStore('mutations', { keyPath: 'id' });
          store.createIndex('by-queued-at', 'queuedAt');
        }
      },
    }).catch(() => null);
  }
  return dbPromise;
}

export function createTechUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// ── Snapshot Cache ───────────────────────────────────────────────────────────

export async function saveOfflineSnapshot<T>(key: string, data: T): Promise<TechCachedSnapshot<T>> {
  const entry: TechCachedSnapshot<T> = {
    key,
    data,
    cachedAt: new Date().toISOString(),
  };
  const db = await getDb();
  if (db) {
    await db.put('snapshots', entry);
  } else {
    memorySnapshots.set(key, entry);
  }
  return entry;
}

export async function readOfflineSnapshot<T>(key: string): Promise<TechCachedSnapshot<T> | null> {
  const db = await getDb();
  if (db) {
    const row = await db.get('snapshots', key);
    return (row as TechCachedSnapshot<T> | undefined) ?? null;
  }
  return (memorySnapshots.get(key) as TechCachedSnapshot<T> | undefined) ?? null;
}

// ── Offline Mutation Queue ───────────────────────────────────────────────────

export async function listOfflineMutations(): Promise<TechOfflineMutation[]> {
  const db = await getDb();
  if (db) {
    return db.getAllFromIndex('mutations', 'by-queued-at');
  }
  return Array.from(memoryMutations.values()).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

export async function enqueueOfflineMutation(input: {
  label: string;
  endpoint: string;
  method: 'POST' | 'PATCH';
  body: Record<string, unknown>;
  idempotencyKey?: string;
}): Promise<TechOfflineMutation> {
  const mutation: TechOfflineMutation = {
    id: createTechUuid(),
    label: input.label,
    endpoint: input.endpoint,
    method: input.method,
    body: input.body,
    idempotencyKey: input.idempotencyKey ?? createTechUuid(),
    queuedAt: new Date().toISOString(),
    status: 'PENDING',
    retryCount: 0,
    lastError: null,
  };
  const db = await getDb();
  if (db) {
    await db.put('mutations', mutation);
  } else {
    memoryMutations.set(mutation.id, mutation);
  }
  return mutation;
}

export async function updateOfflineMutation(mutation: TechOfflineMutation): Promise<void> {
  const db = await getDb();
  if (db) {
    await db.put('mutations', mutation);
  } else {
    memoryMutations.set(mutation.id, mutation);
  }
}

export async function removeOfflineMutation(id: string): Promise<void> {
  const db = await getDb();
  if (db) {
    await db.delete('mutations', id);
  } else {
    memoryMutations.delete(id);
  }
}

export async function clearFailedOfflineMutations(): Promise<number> {
  const all = await listOfflineMutations();
  let removed = 0;
  for (const m of all) {
    if (m.status === 'FAILED') {
      await removeOfflineMutation(m.id);
      removed++;
    }
  }
  return removed;
}

/** Test-only helper to clear memory fallback stores between unit test cases. */
export function resetMemoryOfflineStore(): void {
  memorySnapshots.clear();
  memoryMutations.clear();
}

export interface FlushQueueResult {
  syncedCount: number;
  failedCount: number;
  deferredCount: number;
  remaining: TechOfflineMutation[];
}

/**
 * Replays pending offline mutations in FIFO order with idempotency keys:
 *  - 2xx or 409 (already processed / idempotent replay) -> removed as synced
 *  - 400 / 403 / 404 / 422 -> marked FAILED with error message (doesn't block queue)
 *  - 5xx or network failure -> stays PENDING with incremented retryCount for next online flush
 */
export async function flushOfflineMutationQueue(opts?: {
  fetchFn?: typeof fetch;
  resolveUrl?: (endpoint: string) => string;
  includeFailed?: boolean;
}): Promise<FlushQueueResult> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const resolveUrl = opts?.resolveUrl ?? ((ep: string) => ep);
  const all = await listOfflineMutations();

  let syncedCount = 0;
  let failedCount = 0;
  let deferredCount = 0;

  for (const item of all) {
    if (item.status === 'FAILED' && !opts?.includeFailed) continue;

    try {
      const res = await fetchFn(resolveUrl(item.endpoint), {
        method: item.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...item.body,
          idempotencyKey: item.idempotencyKey,
        }),
      });

      if (res.ok || res.status === 409) {
        await removeOfflineMutation(item.id);
        syncedCount++;
      } else if (res.status >= 400 && res.status < 500) {
        const json = await res.json().catch(() => ({}));
        const msg =
          typeof (json as { error?: unknown }).error === 'string'
            ? (json as { error: string }).error
            : `Server rejected (${res.status})`;
        await updateOfflineMutation({
          ...item,
          status: 'FAILED',
          retryCount: item.retryCount + 1,
          lastError: msg,
        });
        failedCount++;
      } else {
        await updateOfflineMutation({
          ...item,
          status: 'PENDING',
          retryCount: item.retryCount + 1,
          lastError: `Temporary server error (${res.status})`,
        });
        deferredCount++;
      }
    } catch (err) {
      await updateOfflineMutation({
        ...item,
        status: 'PENDING',
        retryCount: item.retryCount + 1,
        lastError: err instanceof Error ? err.message : 'Network offline',
      });
      deferredCount++;
    }
  }

  const remaining = await listOfflineMutations();
  return { syncedCount, failedCount, deferredCount, remaining };
}

// ── Mobile Camera Photo Compressor (JPEG Data URI) ───────────────────────────

/**
 * Downscales & compresses a mobile camera image file to a lightweight JPEG
 * data URL (<= ~150 KB) safe for IndexedDB storage and @react-pdf/renderer FSR PDFs.
 */
export async function compressImageFileToJpegDataUrl(
  file: File,
  maxEdge = 1024,
  quality = 0.72
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
