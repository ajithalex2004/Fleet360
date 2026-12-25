/**
 * tests/unit/driver-sos.test.ts
 *
 * The driver app's SOS button (src/components/driver/DriverSosButton.tsx, src/lib/driver-sos.ts):
 *  - the SOS goes out with the best location, and without one when it is denied or slow
 *  - success needs the server's own confirmation; every failure offers retry and call
 *  - every string has an Arabic and a Hindi translation
 *  - both Today screens (job list and job detail) show the button
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SOS_LOCATION_WAIT_MS,
  SOS_MAX_FIX_AGE_MS,
  SOS_REQUEST_TIMEOUT_MS,
  buildSosBody,
  locateForSos,
  parseSosFix,
  requestDeviceFix,
  sendSos,
} from '@/lib/driver-sos';
import { SosPanel, type SosPhase } from '@/components/driver/DriverSosButton';
import { translateDriverText } from '@/lib/i18n/driver-app-i18n';

const NOW = 1_800_000_000_000;
const fixAged = (ageMs: number, speedKmh: number | null = 60) => ({ lat: 25.1, lng: 55.2, speedKmh, updatedAt: NOW - ageMs });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SOS location', () => {
  it('uses a fresh known position without asking the device', async () => {
    const ask = vi.fn();
    expect(await locateForSos([null, fixAged(60_000), fixAged(5_000)], ask)).toEqual(fixAged(5_000));
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks the device when the known position is old', async () => {
    expect(await locateForSos([fixAged(60_000)], async () => fixAged(0))).toEqual(fixAged(0));
  });

  it('falls back to the last known position, or none, when location is denied', async () => {
    expect(await locateForSos([fixAged(60_000)], async () => null)).toEqual(fixAged(60_000));
    expect(await locateForSos([], async () => null)).toBeNull();
    expect(await locateForSos([], () => Promise.reject(new Error('denied')))).toBeNull();
    expect(await locateForSos([fixAged(SOS_MAX_FIX_AGE_MS + 1)], async () => null)).toBeNull();
  });

  it('stops waiting when the device never answers', async () => {
    const pending = locateForSos([], () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(SOS_LOCATION_WAIT_MS);
    expect(await pending).toBeNull();
  });

  it('converts the device speed to km/h, and gives null when denied', async () => {
    const getCurrentPosition = vi.fn((ok: (p: unknown) => void) => ok({ coords: { latitude: 25.1, longitude: 55.2, speed: 10 } }));
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    expect(await requestDeviceFix()).toEqual({ lat: 25.1, lng: 55.2, speedKmh: 36, updatedAt: NOW });
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (_: unknown, fail: () => void) => fail() } });
    expect(await requestDeviceFix()).toBeNull();
    vi.stubGlobal('navigator', {});
    expect(await requestDeviceFix()).toBeNull();
  });

  it('rejects unusable stored positions', () => {
    expect(parseSosFix(JSON.stringify(fixAged(0)))).toEqual(fixAged(0));
    for (const bad of [null, undefined, '', 'x', '{}', { lat: 0, lng: 0, updatedAt: NOW }, { lat: 200, lng: 1, updatedAt: NOW }, { lat: 1, lng: 1 }]) {
      expect(parseSosFix(bad)).toBeNull();
    }
  });
});

describe('SOS request body', () => {
  it('carries the position, speed and type', () => {
    expect(buildSosBody('MEDICAL_EMERGENCY', fixAged(1_000), NOW))
      .toEqual({ emergencyType: 'MEDICAL_EMERGENCY', lat: 25.1, lng: 55.2, speedKmh: 60 });
    expect(buildSosBody('GENERAL_EMERGENCY', fixAged(1_000, null), NOW)).not.toHaveProperty('speedKmh');
  });

  it('says how old a stale position is and leaves its speed out', () => {
    const body = buildSosBody('GENERAL_EMERGENCY', fixAged(10 * 60_000), NOW);
    expect(body).toMatchObject({ lat: 25.1, lng: 55.2, notes: expect.stringContaining('10 min old') });
    expect(body).not.toHaveProperty('speedKmh');
  });

  it('leaves the coordinates out, not null, when there is no position', () => {
    const body = buildSosBody('GENERAL_EMERGENCY', null, NOW);
    expect(Object.keys(body).sort()).toEqual(['emergencyType', 'notes']);
  });
});

describe('sending the SOS', () => {
  const body = buildSosBody('MEDICAL_EMERGENCY', null, NOW);
  const send = () => sendSos('/api/driver-app/emergency-sos', { Authorization: 'Bearer t' }, body);
  const reply = (data: unknown, status = 200) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status })));

  it('posts with the driver session and returns the incident number when there is one', async () => {
    reply({ ok: true, incidentNo: 'INC-7' });
    expect(await send()).toEqual({ ok: true, incidentNo: 'INC-7' });
    expect(fetch).toHaveBeenCalledWith('/api/driver-app/emergency-sos', expect.objectContaining({
      method: 'POST', credentials: 'include', headers: { Authorization: 'Bearer t' }, body: JSON.stringify(body),
    }));
    reply({ ok: true });
    expect(await send()).toEqual({ ok: true, incidentNo: null });
  });

  it('is a failure unless the server confirms it', async () => {
    reply('<html>sign in</html>');
    expect(await send()).toEqual({ ok: false, signedOut: false });
    reply({ error: 'x' }, 500);
    expect(await send()).toEqual({ ok: false, signedOut: false });
    reply({ error: 'x' }, 401);
    expect(await send()).toEqual({ ok: false, signedOut: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await send()).toEqual({ ok: false, signedOut: false });
  });

  it('gives up on a request that hangs', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    })));
    const pending = send();
    await vi.advanceTimersByTimeAsync(SOS_REQUEST_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, signedOut: false });
  });
});

describe('SOS dialog', () => {
  const render = (phase: SosPhase) =>
    renderToStaticMarkup(React.createElement(SosPanel, { phase, tr: (t: string) => t, onSend: () => {}, onClose: () => {} }));

  it('asks for confirmation, with a medical choice and a way out', () => {
    const html = render({ step: 'confirm' });
    for (const text of ['Send SOS', 'Medical emergency', 'Cancel']) expect(html).toContain(text);
  });

  it('shows the incident number only when there is one', () => {
    const sent = { step: 'sent', type: 'GENERAL_EMERGENCY', located: true } as const;
    expect(render({ ...sent, incidentNo: 'INC-7' })).toContain('INC-7');
    expect(render({ ...sent, incidentNo: null })).not.toContain('Incident number');
    expect(render({ ...sent, incidentNo: null, located: false })).toContain('Your location could not be included');
  });

  it('offers retry and call on failure, the ambulance first when medical', () => {
    const html = render({ step: 'failed', type: 'MEDICAL_EMERGENCY', signedOut: false });
    expect(html).toContain('Try SOS again');
    expect(html.indexOf('tel:998')).toBeGreaterThan(-1);
    expect(html.indexOf('tel:998')).toBeLessThan(html.indexOf('tel:999'));
  });
});

describe('SOS wiring', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
  const literals = [...read('src/components/driver/DriverSosButton.tsx').matchAll(/\btr\('([^']+)'\)/g)].map((m) => m[1]);

  it.each(['ar', 'hi'] as const)('translates every string into %s', (lang) => {
    expect(literals).toContain('SOS not confirmed');
    expect(literals.filter((t) => translateDriverText(t, lang) === t)).toEqual([]);
  });

  it.each(['src/app/(driver)/driver-app/today/page.tsx', 'mobile-app/src/app/driver-app/today/page.tsx'])(
    'shows the button on the job list and the job detail: %s',
    (file) => {
      // The shared key keeps an SOS in progress when the page switches between the two screens.
      expect(read(file).match(/<DriverSosButton key="driver-sos"/g)).toHaveLength(2);
    },
  );
});
