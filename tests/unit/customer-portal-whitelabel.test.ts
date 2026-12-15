import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, it, expect, afterEach } from 'vitest';
import {
  DEFAULT_BRAND_COLOR,
  PORTAL_BRAND_STORAGE_KEY,
  buildWhiteLabelApkCommand,
  hexToRgba,
  mergePortalBrands,
  resolveClientPortalBrand,
  sanitizeBrandLogoUrl,
  sanitizeHexColor,
  sanitizePortalBrand,
} from '@/lib/customer-portal/branding';
import { normalizeUrl } from '@/lib/branding';
import {
  MIPMAP_SPECS,
  SPLASH_SPECS,
  generateAndroidBrandAssets,
  normalizeHexColor,
} from '../../scripts/generate-android-brand-assets.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
}

describe('Customer Portal white-label branding sanitization', () => {
  it('validates and normalizes 3- and 6-digit hex colors while rejecting CSS injection', () => {
    expect(sanitizeHexColor('#0f766e')).toBe('#0F766E');
    expect(sanitizeHexColor('2563eb')).toBe('#2563EB');
    expect(sanitizeHexColor('#FFF')).toBe('#FFFFFF');
    expect(sanitizeHexColor('#0F766E; background:red')).toBeNull();
    expect(sanitizeHexColor('rgb(1,2,3)')).toBeNull();
    expect(sanitizeHexColor('#FF')).toBeNull();
    expect(hexToRgba('#0F766E', 0.2)).toBe('rgba(15, 118, 110, 0.2)');
  });

  it('allows only https:// or root-relative logo URLs and blocks unsafe schemes', () => {
    expect(sanitizeBrandLogoUrl('/logo-exl.png')).toBe('/logo-exl.png');
    expect(sanitizeBrandLogoUrl('https://cdn.exlsolutions.ae/logo.png')).toBe('https://cdn.exlsolutions.ae/logo.png');
    expect(sanitizeBrandLogoUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeBrandLogoUrl('data:image/svg+xml,<svg/>')).toBeNull();
    expect(sanitizeBrandLogoUrl('http://insecure.example.com/logo.png')).toBeNull();
    expect(sanitizeBrandLogoUrl('//protocol-relative.example.com/logo.png')).toBeNull();
  });

  it('persists query branding into localStorage and supports ?brandReset=1', () => {
    const storage = createMemoryStorage();
    const fromQuery = resolveClientPortalBrand(
      '?brandName=EXL+Solutions+Portal&brandColor=%230F766E&brandLogo=%2Flogo-fleet360.png',
      storage,
    );
    expect(fromQuery).toEqual({
      brandName: 'EXL Solutions Portal',
      tagline: null,
      brandColor: '#0F766E',
      accentColor: null,
      brandLogo: '/logo-fleet360.png',
      isCustom: true,
    });
    expect(storage.getItem(PORTAL_BRAND_STORAGE_KEY)).toBeTruthy();

    // Subsequent navigations without query params retain persisted brand.
    const cached = resolveClientPortalBrand('', storage);
    expect(cached).toEqual(fromQuery);

    // Reset flag clears custom brand back to defaults.
    const reset = resolveClientPortalBrand('?brandReset=1', storage);
    expect(reset).toEqual({
      brandName: null,
      tagline: null,
      brandColor: DEFAULT_BRAND_COLOR,
      accentColor: null,
      brandLogo: null,
      isCustom: false,
    });
    expect(storage.getItem(PORTAL_BRAND_STORAGE_KEY)).toBeNull();
  });

  it('clamps brand name and falls back cleanly on invalid inputs', () => {
    const res = sanitizePortalBrand({
      brandName: `<EXL>${'A'.repeat(100)}`,
      brandColor: 'invalid',
      brandLogo: 'javascript:void(0)',
    });
    expect(res.brandName?.length).toBe(60);
    expect(res.brandName?.includes('<')).toBe(false);
    expect(res.brandColor).toBe(DEFAULT_BRAND_COLOR);
    expect(res.brandLogo).toBeNull();
    expect(res.isCustom).toBe(true);
  });

  it('merges tenant DB branding with higher-priority URL/APK overrides', () => {
    const dbBrand = sanitizePortalBrand({
      brandName: 'EXL Solutions Portal',
      tagline: '24/7 Facilities Support',
      brandColor: '#0F766E',
      accentColor: '#7C3AED',
      brandLogo: '/api/files/branding/t1/logo.png',
    });
    const noOverride = sanitizePortalBrand(null);
    expect(mergePortalBrands(dbBrand, noOverride)).toEqual(dbBrand);

    const apkOverride = sanitizePortalBrand({
      brandName: 'Burjeel Facilities Portal',
      brandColor: '#B91C1C',
    });
    const merged = mergePortalBrands(dbBrand, apkOverride);
    expect(merged).toEqual({
      brandName: 'Burjeel Facilities Portal',
      tagline: '24/7 Facilities Support',
      brandColor: '#B91C1C',
      accentColor: '#7C3AED',
      brandLogo: '/api/files/branding/t1/logo.png',
      isCustom: true,
    });
  });

  it('builds a sanitized PowerShell white-label APK command', () => {
    const cmd = buildWhiteLabelApkCommand({
      appName: 'Burjeel Holdings Portal',
      themeColor: '#0f766e',
      brandLogoUrl: 'https://fleet360-app-production.up.railway.app/api/files/branding/exl/logo.png',
      appUrl: 'https://fleet360-app-production.up.railway.app/customer-portal?tenant=EXL',
    });
    expect(cmd).toContain('scripts/build-customer-portal-apk.ps1');
    expect(cmd).toContain('-AppId "com.burjeelholdingsporta.customerportal"');
    expect(cmd).toContain('-AppName "Burjeel Holdings Portal"');
    expect(cmd).toContain('-ThemeColor "#0F766E"');
    expect(cmd).toContain('-BrandLogoUrl "https://fleet360-app-production.up.railway.app/api/files/branding/exl/logo.png"');
    expect(cmd).toContain('-AppUrl "https://fleet360-app-production.up.railway.app/customer-portal?tenant=EXL"');
    expect(cmd).toContain('-Bundle');
  });

  it('allows root-relative uploaded logo URLs in normalizeUrl while blocking unsafe schemes', () => {
    expect(normalizeUrl('/api/files/branding/tenant-1/logo.png')).toBe('/api/files/branding/tenant-1/logo.png');
    expect(normalizeUrl('https://cdn.exlsolutions.ae/logo.png')).toBe('https://cdn.exlsolutions.ae/logo.png');
    expect(normalizeUrl('//evil.example.com/logo.png')).toBeNull();
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('generateAndroidBrandAssets (sharp white-label APK generator)', () => {
  it('generates all Android mipmap densities, splash screens, and ic_launcher_background.xml', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet360-wl-'));
    tempDirs.push(tmp);

    const logoPath = path.join(tmp, 'brand-logo.png');
    await sharp({
      create: { width: 512, height: 512, channels: 4, background: { r: 15, g: 118, b: 110, alpha: 1 } },
    })
      .png()
      .toFile(logoPath);

    const resDir = path.join(tmp, 'res');
    const summary = await generateAndroidBrandAssets({
      resDir,
      iconPath: logoPath,
      themeColor: '#0f766e',
      iconBgColor: '#ffffff',
      bgColor: '#0f172a',
    });

    expect(summary.themeColor).toBe('#0F766E');
    expect(summary.iconBgColor).toBe('#FFFFFF');
    expect(summary.bgColor).toBe('#0F172A');
    expect(summary.filesWritten).toBe(1 + MIPMAP_SPECS.length * 3 + SPLASH_SPECS.length);

    const bgXml = fs.readFileSync(path.join(resDir, 'values', 'ic_launcher_background.xml'), 'utf8');
    expect(bgXml).toContain('<color name="ic_launcher_background">#FFFFFF</color>');

    // Verify exact pixel dimensions on xxxhdpi launcher & adaptive foreground + portrait splash
    const sqMeta = await sharp(path.join(resDir, 'mipmap-xxxhdpi', 'ic_launcher.png')).metadata();
    expect(sqMeta.width).toBe(192);
    expect(sqMeta.height).toBe(192);

    const fgMeta = await sharp(path.join(resDir, 'mipmap-xxxhdpi', 'ic_launcher_foreground.png')).metadata();
    expect(fgMeta.width).toBe(432);
    expect(fgMeta.height).toBe(432);

    const splashMeta = await sharp(path.join(resDir, 'drawable-port-xhdpi', 'splash.png')).metadata();
    expect(splashMeta.width).toBe(720);
    expect(splashMeta.height).toBe(1280);

    expect(() => normalizeHexColor('not-a-color', '#000000')).toThrow(/Invalid hex color/);
  });
});
