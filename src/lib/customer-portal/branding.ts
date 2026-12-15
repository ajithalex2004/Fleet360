/**
 * White-label branding utilities for the Customer Portal (web, PWA, and Capacitor APK).
 *
 * Resolution priority (highest wins):
 *   1. Explicit URL / APK query overrides (`?brandName=...&brandColor=%230F766E&brandLogo=...`),
 *      persisted in `localStorage` so per-customer white-labeled APKs stay branded across routes.
 *   2. Tenant DB branding (`tenants.brand_*`), loaded automatically from:
 *      - `GET /api/customer-portal/me` once signed in, or
 *      - `GET /api/branding?tenant=<code>` / `?domain=<domain>` on `/customer-portal/login`.
 *   3. Default Fleet360 Customer Portal styling (`#2563EB`).
 *
 * Clear cached client overrides via `?brandReset=1`.
 * All values are strictly sanitized to prevent CSS or URL injection.
 */

export interface PortalBrandConfig {
  /** Display title (e.g. "EXL Solutions Customer Portal"). Null = default "Customer Portal". */
  brandName: string | null;
  /** Optional subtitle/tagline shown on the login screen. */
  tagline: string | null;
  /** Primary 6-digit hex color (e.g. "#0F766E"). Defaults to "#2563EB". */
  brandColor: string;
  /** Optional secondary accent 6-digit hex color. */
  accentColor: string | null;
  /** Safe HTTPS or root-relative logo image URL. Null = default icon. */
  brandLogo: string | null;
  /** True when any custom white-label override is active. */
  isCustom: boolean;
}

export const DEFAULT_BRAND_COLOR = '#2563EB';
export const PORTAL_BRAND_STORAGE_KEY = 'fleet360-cp-brand-v1';
export const PORTAL_TENANT_CODE_STORAGE_KEY = 'fleet360-cp-tenant-code-v1';

const HEX_COLOR_RE = /^#?[0-9a-fA-F]{6}$/;
const SHORT_HEX_RE = /^#?[0-9a-fA-F]{3}$/;

/** Normalize a 3- or 6-digit hex color to `#RRGGBB` uppercase, or return null if invalid. */
export function sanitizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (HEX_COLOR_RE.test(trimmed)) {
    const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
    return `#${hex.toUpperCase()}`;
  }
  if (SHORT_HEX_RE.test(trimmed)) {
    const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
    const expanded = hex.split('').map((c) => c + c).join('');
    return `#${expanded.toUpperCase()}`;
  }
  return null;
}

/** Sanitize a plain-text brand name (trimmed, max 60 chars, control chars stripped). */
export function sanitizeBrandName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
}

/** Sanitize a plain-text tagline (trimmed, max 120 chars, control chars stripped). */
export function sanitizeTagline(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 120);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Only permit root-relative paths (`/foo.png`, excluding protocol-relative `//`)
 * or `https://` URLs. Rejects `javascript:`, `data:`, `http:`, etc.
 */
export function sanitizeBrandLogoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/** Build a sanitized `PortalBrandConfig` from raw input fields. */
export function sanitizePortalBrand(input?: {
  brandName?: unknown;
  tagline?: unknown;
  brandColor?: unknown;
  accentColor?: unknown;
  brandLogo?: unknown;
} | null): PortalBrandConfig {
  const brandName = sanitizeBrandName(input?.brandName);
  const tagline = sanitizeTagline(input?.tagline);
  const parsedColor = sanitizeHexColor(input?.brandColor);
  const accentColor = sanitizeHexColor(input?.accentColor);
  const brandLogo = sanitizeBrandLogoUrl(input?.brandLogo);
  const brandColor = parsedColor ?? DEFAULT_BRAND_COLOR;
  const isCustom = Boolean(brandName || tagline || parsedColor || accentColor || brandLogo);
  return { brandName, tagline, brandColor, accentColor, brandLogo, isCustom };
}

/** Merge tenant DB branding (`base`) with explicit query/APK overrides (`override`). */
export function mergePortalBrands(base: PortalBrandConfig, override: PortalBrandConfig): PortalBrandConfig {
  if (!override.isCustom) return base;
  if (!base.isCustom) return override;
  const brandName = override.brandName ?? base.brandName;
  const tagline = override.tagline ?? base.tagline;
  const brandColor = override.brandColor !== DEFAULT_BRAND_COLOR ? override.brandColor : base.brandColor;
  const accentColor = override.accentColor ?? base.accentColor;
  const brandLogo = override.brandLogo ?? base.brandLogo;
  return {
    brandName,
    tagline,
    brandColor,
    accentColor,
    brandLogo,
    isCustom: Boolean(brandName || tagline || brandColor !== DEFAULT_BRAND_COLOR || accentColor || brandLogo),
  };
}

/** Convert `#RRGGBB` to an `rgba(r, g, b, alpha)` string for soft tinted surfaces. */
export function hexToRgba(hex: string, alpha: number): string {
  const safe = sanitizeHexColor(hex) ?? DEFAULT_BRAND_COLOR;
  const r = parseInt(safe.slice(1, 3), 16);
  const g = parseInt(safe.slice(3, 5), 16);
  const b = parseInt(safe.slice(5, 7), 16);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Read active client-side white-label overrides from URL query params (highest
 * priority, persisted to localStorage) or fall back to cached localStorage config.
 */
export function resolveClientPortalBrand(search: string, storage?: Storage | null): PortalBrandConfig {
  const params = new URLSearchParams(search || '');
  if (params.get('brandReset') === '1') {
    try {
      storage?.removeItem(PORTAL_BRAND_STORAGE_KEY);
      storage?.removeItem(PORTAL_TENANT_CODE_STORAGE_KEY);
    } catch { /* ignore */ }
    return sanitizePortalBrand(null);
  }

  const hasQueryOverride =
    params.has('brandName') ||
    params.has('brandColor') ||
    params.has('brandLogo') ||
    params.has('brandTagline');

  let cached: Partial<PortalBrandConfig> | null = null;
  try {
    const raw = storage?.getItem(PORTAL_BRAND_STORAGE_KEY);
    if (raw) cached = JSON.parse(raw) as Partial<PortalBrandConfig>;
  } catch {
    cached = null;
  }

  if (hasQueryOverride) {
    const merged = sanitizePortalBrand({
      brandName: params.has('brandName') ? params.get('brandName') : cached?.brandName,
      tagline: params.has('brandTagline') ? params.get('brandTagline') : cached?.tagline,
      brandColor: params.has('brandColor') ? params.get('brandColor') : cached?.brandColor,
      accentColor: cached?.accentColor,
      brandLogo: params.has('brandLogo') ? params.get('brandLogo') : cached?.brandLogo,
    });
    try {
      storage?.setItem(PORTAL_BRAND_STORAGE_KEY, JSON.stringify(merged));
    } catch { /* ignore quota / private mode */ }
    return merged;
  }

  return sanitizePortalBrand(cached);
}

/** Build a ready-to-run PowerShell command for `scripts/build-customer-portal-apk.ps1`. */
export function buildWhiteLabelApkCommand(opts: {
  appName: string;
  shortName?: string;
  appId?: string;
  outputSlug?: string;
  themeColor?: string;
  iconBgColor?: string;
  brandLogoUrl?: string | null;
  appUrl?: string;
  includeBundle?: boolean;
}): string {
  const safeName = (opts.appName || 'Customer Portal').replace(/["`$]/g, '').trim() || 'Customer Portal';
  const slugBase = safeName.replace(/[^a-zA-Z0-9]+/g, '').slice(0, 28) || 'CustomerPortal';
  const pkgSlug = safeName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'tenant';
  const appId = (opts.appId?.trim() || `com.${pkgSlug}.customerportal`).replace(/[^a-zA-Z0-9._]/g, '');
  const shortName = (opts.shortName?.trim() || safeName.slice(0, 14)).replace(/["`$]/g, '');
  const outputSlug = (opts.outputSlug?.trim() || `${slugBase}-Portal`).replace(/[^a-zA-Z0-9_-]/g, '');
  const themeColor = sanitizeHexColor(opts.themeColor) ?? DEFAULT_BRAND_COLOR;
  const iconBg = sanitizeHexColor(opts.iconBgColor) ?? '#FFFFFF';

  const parts = [
    'powershell -ExecutionPolicy Bypass -File scripts/build-customer-portal-apk.ps1',
    '-BuildType release',
    '-VersionName "1.0.0"',
    '-VersionCode 1',
    `-AppId "${appId}"`,
    `-AppName "${safeName}"`,
    `-ShortName "${shortName}"`,
    `-OutputSlug "${outputSlug}"`,
    `-ThemeColor "${themeColor}"`,
    `-IconBgColor "${iconBg}"`,
    '-IconPath "C:\\path\\to\\your-logo.png"',
  ];

  const safeLogo = sanitizeBrandLogoUrl(opts.brandLogoUrl);
  if (safeLogo) {
    parts.push(`-BrandLogoUrl "${safeLogo.replace(/["`$]/g, '')}"`);
  }
  if (opts.appUrl?.trim()) {
    parts.push(`-AppUrl "${opts.appUrl.trim().replace(/["`$]/g, '')}"`);
  }
  if (opts.includeBundle !== false) {
    parts.push('-Bundle');
  }

  return parts.join(' `\n  ');
}
