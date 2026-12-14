import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { isProtectedUiPath } from '@/lib/auth-route-policies';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Customer Portal Mobile PWA & Android Capacitor config', () => {
  it('ships a valid standalone PWA manifest for /customer-portal', () => {
    const manifest = JSON.parse(read('public/manifest-customer-portal.json')) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string }>;
      shortcuts: Array<{ name: string; url: string }>;
    };

    expect(manifest.start_url).toBe('/customer-portal');
    expect(manifest.scope).toBe('/customer-portal');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    expect(manifest.shortcuts.map((s) => s.url)).toContain('/customer-portal/new-request');
    expect(manifest.shortcuts.map((s) => s.url)).toContain('/customer-portal/requests');
  });

  it('excludes Customer Portal manifest and service worker from auth redirect and middleware', () => {
    expect(isProtectedUiPath('/manifest-customer-portal.json')).toBe(false);
    expect(isProtectedUiPath('/customer-portal-sw.js')).toBe(false);

    const middlewareSrc = read('src/middleware.ts');
    expect(middlewareSrc).toContain(String.raw`manifest-customer-portal\\.json`);
    expect(middlewareSrc).toContain(String.raw`customer-portal-sw\\.js`);

    const rootLayoutSrc = read('src/app/layout.tsx');
    expect(rootLayoutSrc).toContain('/customer-portal-sw.js');
  });

  it('ships a scoped Customer Portal service worker without Next.js chunk or API fetch interception', () => {
    const sw = read('public/customer-portal-sw.js');
    expect(sw).toContain("resolvePortalUrl");
    expect(sw).toContain("/customer-portal");
    expect(sw).not.toMatch(/addEventListener\(['"]fetch['"]/);
  });

  it('configures Capacitor for Customer Portal with HTTPS-only (cleartext: false)', () => {
    const capCfg = read('capacitor.customer-portal.config.ts');
    expect(capCfg).toContain("appId: 'com.fleet360.customerportal'");
    expect(capCfg).toContain("androidScheme: 'https'");
    expect(capCfg).toContain('cleartext: false');
    expect(capCfg).not.toMatch(/cleartext:\s*true/);
    expect(capCfg).toContain('/customer-portal');

    const apkScript = read('scripts/build-customer-portal-apk.ps1');
    expect(apkScript).toContain('"cleartext": false');
    expect(apkScript).not.toMatch(/"cleartext":\s*true/);
    expect(apkScript).toContain('com.fleet360.customerportal');
    expect(apkScript).toContain('finally {');
  });
});
