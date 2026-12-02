import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TECH_APP_I18N,
  buildNavigationDeepLink,
  getTechDir,
  getTechI18n,
  statusLabelFor,
} from '@/lib/service-tickets/technician-app-i18n';
import {
  clearFailedOfflineMutations,
  enqueueOfflineMutation,
  flushOfflineMutationQueue,
  listOfflineMutations,
  readOfflineSnapshot,
  resetMemoryOfflineStore,
  saveOfflineSnapshot,
} from '@/lib/service-tickets/technician-offline-store';

describe('Offline-First Technician Mobile App (/technician-app — PR 6)', () => {
  beforeEach(() => {
    resetMemoryOfflineStore();
  });

  it('provides complete EN, AR (RTL), and UR (RTL) translations for every UI key', () => {
    const enKeys = Object.keys(TECH_APP_I18N.en).sort();
    expect(Object.keys(TECH_APP_I18N.ar).sort()).toEqual(enKeys);
    expect(Object.keys(TECH_APP_I18N.ur).sort()).toEqual(enKeys);

    for (const lang of ['en', 'ar', 'ur'] as const) {
      const dict = getTechI18n(lang);
      for (const k of enKeys) {
        const val = dict[k as keyof typeof dict];
        expect(typeof val).toBe('string');
        expect(val.trim().length).toBeGreaterThan(0);
      }
    }

    expect(getTechDir('en')).toBe('ltr');
    expect(getTechDir('ar')).toBe('rtl');
    expect(getTechDir('ur')).toBe('rtl');
    expect(getTechI18n('en').tabWork).toBe('Job Details');
    expect(getTechI18n('en').openJob).toBe('Job Details');
    expect(getTechI18n('en').scanRfid).toContain('RFID');
    expect(getTechI18n('en').scanQrCamera).toContain('QR');
    expect(statusLabelFor('EN_ROUTE', getTechI18n('ar'))).toBe('في الطريق');
    expect(statusLabelFor('COMPLETED', getTechI18n('ur'))).toBe('مکمل');
  });

  it('builds Google Maps turn-by-turn deep links from coordinates or address fallback', () => {
    expect(buildNavigationDeepLink({ lat: 25.0805, lng: 55.1403 })).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=25.0805,55.1403&travelmode=driving'
    );
    expect(buildNavigationDeepLink({ address: 'Dubai Marina Tower B' })).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=Dubai%20Marina%20Tower%20B&travelmode=driving'
    );
    expect(buildNavigationDeepLink({})).toBeNull();
  });

  it('persists and retrieves offline visit/roster snapshots cleanly', async () => {
    const visits = [{ id: 'v-1', ticketTitle: 'Chiller Maintenance' }];
    const saved = await saveOfflineSnapshot('visits:tech-1', visits);
    expect(saved.cachedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const loaded = await readOfflineSnapshot<typeof visits>('visits:tech-1');
    expect(loaded?.data).toEqual(visits);
  });

  it('replays offline mutations in FIFO order with idempotency, conflict, failure, and network retry semantics', async () => {
    await enqueueOfflineMutation({
      label: 'Start travel',
      endpoint: '/api/service-tickets/visits/1/transition',
      method: 'POST',
      body: { status: 'EN_ROUTE' },
      idempotencyKey: 'key-1',
    });
    await enqueueOfflineMutation({
      label: 'Duplicate check-in (409 idempotent)',
      endpoint: '/api/service-tickets/visits/1/transition',
      method: 'POST',
      body: { status: 'ON_SITE' },
      idempotencyKey: 'key-2',
    });
    await enqueueOfflineMutation({
      label: 'Invalid payload (400)',
      endpoint: '/api/service-tickets/service-reports',
      method: 'POST',
      body: { workPerformed: '' },
      idempotencyKey: 'key-3',
    });
    await enqueueOfflineMutation({
      label: 'Network drop retry',
      endpoint: '/api/service-tickets/technicians/location',
      method: 'POST',
      body: { latitude: 25.2, longitude: 55.27 },
      idempotencyKey: 'key-4',
    });

    const sentKeys: string[] = [];
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { idempotencyKey: string };
      sentKeys.push(parsed.idempotencyKey);
      if (parsed.idempotencyKey === 'key-1') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (parsed.idempotencyKey === 'key-2') {
        return new Response(JSON.stringify({ ok: true, idempotentReplay: true }), { status: 409 });
      }
      if (parsed.idempotencyKey === 'key-3') {
        return new Response(JSON.stringify({ error: 'Work performed summary is required.' }), { status: 400 });
      }
      throw new Error('Failed to fetch');
    }) as unknown as typeof fetch;

    const result = await flushOfflineMutationQueue({ fetchFn: mockFetch });
    expect(sentKeys).toEqual(['key-1', 'key-2', 'key-3', 'key-4']);
    expect(result.syncedCount).toBe(2);
    expect(result.failedCount).toBe(1);
    expect(result.deferredCount).toBe(1);
    expect(result.remaining).toHaveLength(2);

    const failedItem = result.remaining.find((m) => m.idempotencyKey === 'key-3');
    const pendingItem = result.remaining.find((m) => m.idempotencyKey === 'key-4');
    expect(failedItem?.status).toBe('FAILED');
    expect(failedItem?.lastError).toBe('Work performed summary is required.');
    expect(pendingItem?.status).toBe('PENDING');
    expect(pendingItem?.retryCount).toBe(1);

    const cleared = await clearFailedOfflineMutations();
    expect(cleared).toBe(1);
    const afterClear = await listOfflineMutations();
    expect(afterClear).toHaveLength(1);
    expect(afterClear[0].idempotencyKey).toBe('key-4');
  });

  it('ships a valid standalone PWA manifest for /technician-app', () => {
    const manifestPath = path.join(process.cwd(), 'public', 'manifest-technician.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string }>;
    };
    expect(manifest.start_url).toBe('/technician-app');
    expect(manifest.scope).toBe('/technician-app');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
  });

  it('routes Android native technician background GPS to /api/service-tickets/technicians/location without 403 loops', () => {
    const svcSrc = fs.readFileSync(
      path.join(process.cwd(), 'android/app/src/main/java/com/fleet360/driver/Fleet360DispatchService.java'),
      'utf8',
    );
    const actSrc = fs.readFileSync(
      path.join(process.cwd(), 'android/app/src/main/java/com/fleet360/driver/MainActivity.java'),
      'utf8',
    );

    expect(svcSrc).toContain('/api/service-tickets/technicians/location');
    expect(svcSrc).toContain('/api/service-tickets/visits');
    expect(svcSrc).toContain('isTechnicianMode(');
    expect(svcSrc).toContain('pingCode == 403 && "DRIVER_TELEMETRY".equals(jobId)');
    expect(svcSrc).toContain('getDeviceBatteryPct(');
    expect(actSrc).toContain('public void syncTechnicianSession(');
    expect(actSrc).toContain('extractSessionCookie(');
  });
});
