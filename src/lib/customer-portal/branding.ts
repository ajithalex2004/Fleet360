/**
 * White-label branding utilities for the Customer Portal (web, PWA, and Capacitor APK).
 *
 * Allows any tenant or enterprise customer build to customize brand name,
 * primary hex color, and logo URL via:
 *   1. URL query parameters (`?brandName=...&brandColor=%230F766E&brandLogo=https://...`),
 *      automatically persisted in `localStorage` so branding stays intact across
 *      login and in-app navigation (including Capacitor APKs whose `server.url`
 *      carries the brand query).
 *   2. Clear via `?brandReset=1`.
 *
 * All values are strictly sanitized to prevent CSS or URL injection.
 */

export interface PortalBrandConfig {
  /** Display title (e.g. "EXL Solutions Customer Portal"). Null = default "Customer Portal". */
  brandName: string | null;
  /** Primary 6-digit hex color (e.g. "#0F766E"). Defaults to "#2563EB". */
  brandColor: string;
  /** Safe HTTPS or root-relative logo image URL. Null = default icon. */
  brandLogo: string | null;
  /** True when any custom white-label override is active. */
  isCustom: boolean;
}

export const DEFAULT_BRAND_COLOR = '#2563EB';
export const PORTAL_BRAND_STORAGE_KEY = 'fleet360-cp-brand-v1';

const HEX_COLOR_RE = /^#?[0-9a-fA-F]{6}$/;

/** Normalize a 6-digit hex color to `#RRGGBB` uppercase, or return null if invalid. */
export function sanitizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return null;
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  return `#${hex.toUpperCase()}`;
}

/** Sanitize a plain-text brand name (trimmed, max 60 chars, control chars stripped). */
export function sanitizeBrandName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 60);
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
  brandColor?: unknown;
  brandLogo?: unknown;
} | null): PortalBrandConfig {
  const brandName = sanitizeBrandName(input?.brandName);
  const parsedColor = sanitizeHexColor(input?.brandColor);
  const brandLogo = sanitizeBrandLogoUrl(input?.brandLogo);
  const brandColor = parsedColor ?? DEFAULT_BRAND_COLOR;
  const isCustom = Boolean(brandName || parsedColor || brandLogo);
  return { brandName, brandColor, brandLogo, isCustom };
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
 * Read active white-label branding from URL query params (highest priority,
 * persisted to localStorage) or fall back to cached localStorage config.
 */
export function resolveClientPortalBrand(search: string, storage?: Storage | null): PortalBrandConfig {
  const params = new URLSearchParams(search || '');
  if (params.get('brandReset') === '1') {
    try { storage?.removeItem(PORTAL_BRAND_STORAGE_KEY); } catch { /* ignore */ }
    return sanitizePortalBrand(null);
  }

  const hasQueryOverride =
    params.has('brandName') || params.has('brandColor') || params.has('brandLogo');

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
      brandColor: params.has('brandColor') ? params.get('brandColor') : cached?.brandColor,
      brandLogo: params.has('brandLogo') ? params.get('brandLogo') : cached?.brandLogo,
    });
    try {
      storage?.setItem(PORTAL_BRAND_STORAGE_KEY, JSON.stringify(merged));
    } catch { /* ignore quota / private mode */ }
    return merged;
  }

  return sanitizePortalBrand(cached);
}
