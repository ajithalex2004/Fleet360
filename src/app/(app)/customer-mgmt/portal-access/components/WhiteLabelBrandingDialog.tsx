'use client';

/**
 * Self-service White-Label Branding & Mobile APK Configuration Studio.
 *
 * Mounted inside Customer Management → Customer Portal Access
 * (`/customer-mgmt/portal-access`) so Tenant Admins & Super Admins can:
 *   1. Upload a brand logo and set Brand Name, Tagline, Primary & Accent colors
 *      (persisted directly on `tenants.brand_*` via `/api/admin/tenants/[id]/branding`).
 *   2. Preview the Customer Portal Login screen & Mobile App shell live.
 *   3. Copy a shareable white-labeled PWA Login URL (`?tenant=<code>`).
 *   4. Generate a 1-click white-labeled Android APK build command (for the
 *      tenant itself OR for any specific customer like Burjeel Holdings).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Palette, Upload, Save, Copy, Check, ExternalLink, Smartphone, Wrench,
  LayoutDashboard, PlusCircle, Activity, History, Boxes, X, Terminal,
} from 'lucide-react';
import {
  FormPanel, FormAlert, FormFooter, PrimaryButton, SecondaryButton,
} from '@/components/ui/form-kit';
import {
  DEFAULT_BRAND_COLOR,
  buildWhiteLabelApkCommand,
  hexToRgba,
  sanitizeHexColor,
} from '@/lib/customer-portal/branding';

interface Props {
  tenantId: string;
  tenantName?: string | null;
  tenantCode?: string | null;
  canEdit: boolean;
  /** Optional customer pre-fill when generating a per-customer white-label APK command. */
  presetCustomerName?: string | null;
  onClose: () => void;
}

const COLOR_PRESETS: Array<{ label: string; hex: string }> = [
  { label: 'Royal Blue', hex: '#2563EB' },
  { label: 'Medical Teal', hex: '#0F766E' },
  { label: 'Emerald', hex: '#059669' },
  { label: 'Indigo', hex: '#4F46E5' },
  { label: 'Obsidian', hex: '#0F172A' },
  { label: 'Crimson', hex: '#B91C1C' },
];

export default function WhiteLabelBrandingDialog({
  tenantId,
  tenantName,
  tenantCode: initialTenantCode,
  canEdit,
  presetCustomerName,
  onClose,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [resolvedTenantName, setResolvedTenantName] = useState(tenantName ?? '');
  const [resolvedTenantCode, setResolvedTenantCode] = useState(initialTenantCode ?? '');

  const [productName, setProductName] = useState('');
  const [tagline, setTagline] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [faviconUrl, setFaviconUrl] = useState('');
  const [primaryColor, setPrimaryColor] = useState(DEFAULT_BRAND_COLOR);
  const [accentColor, setAccentColor] = useState('#7C3AED');

  const [previewMode, setPreviewMode] = useState<'login' | 'mobile'>('mobile');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedApk, setCopiedApk] = useState(false);

  // Per-customer / custom APK override inputs (purely client-side command generator)
  const [apkAppName, setApkAppName] = useState(presetCustomerName ? `${presetCustomerName} Portal` : '');
  const [apkShortName, setApkShortName] = useState('');
  const [apkAppId, setApkAppId] = useState('');

  const load = useCallback(async () => {
    if (!tenantId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const [bRes, tRes] = await Promise.all([
        fetch(`/api/admin/tenants/${tenantId}/branding`, { cache: 'no-store' }),
        fetch(`/api/admin/tenants/${tenantId}`, { cache: 'no-store' }),
      ]);
      if (bRes.ok) {
        const bData = await bRes.json().catch(() => null);
        const b = bData?.branding;
        if (b) {
          setProductName(b.productName ?? '');
          setTagline(b.tagline ?? '');
          setLogoUrl(b.logoUrl ?? '');
          setFaviconUrl(b.faviconUrl ?? '');
          if (b.primaryColor) setPrimaryColor(sanitizeHexColor(b.primaryColor) ?? DEFAULT_BRAND_COLOR);
          if (b.accentColor) setAccentColor(sanitizeHexColor(b.accentColor) ?? '#7C3AED');
        }
      }
      if (tRes.ok) {
        const tData = await tRes.json().catch(() => null);
        const t = tData?.tenant ?? tData;
        if (t?.name) setResolvedTenantName(String(t.name));
        if (t?.code) setResolvedTenantCode(String(t.code));
      }
    } catch {
      setErr('Could not load current white-label branding.');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  const effectiveColor = sanitizeHexColor(primaryColor) ?? DEFAULT_BRAND_COLOR;
  const effectiveBrandName =
    productName.trim() || (resolvedTenantName ? `${resolvedTenantName} Customer Portal` : 'Customer Portal');
  const effectiveTagline = tagline.trim() || 'Sign in to raise and track your service requests';

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://fleet360-app-production.up.railway.app';

  const brandedLoginUrl = useMemo(() => {
    if (resolvedTenantCode) {
      return `${origin}/customer-portal/login?tenant=${encodeURIComponent(resolvedTenantCode)}`;
    }
    const qs = new URLSearchParams();
    if (productName.trim()) qs.set('brandName', productName.trim());
    if (effectiveColor !== DEFAULT_BRAND_COLOR) qs.set('brandColor', effectiveColor);
    if (logoUrl.trim()) qs.set('brandLogo', logoUrl.trim());
    const suffix = qs.toString();
    return `${origin}/customer-portal/login${suffix ? `?${suffix}` : ''}`;
  }, [origin, resolvedTenantCode, productName, effectiveColor, logoUrl]);

  const apkCommand = useMemo(() => {
    const chosenName = apkAppName.trim() || effectiveBrandName;
    const absoluteLogo = logoUrl.trim().startsWith('/')
      ? `${origin}${logoUrl.trim()}`
      : logoUrl.trim() || null;
    const targetUrl = resolvedTenantCode
      ? `${origin}/customer-portal?tenant=${encodeURIComponent(resolvedTenantCode)}`
      : `${origin}/customer-portal`;
    return buildWhiteLabelApkCommand({
      appName: chosenName,
      shortName: apkShortName.trim() || undefined,
      appId: apkAppId.trim() || undefined,
      themeColor: effectiveColor,
      iconBgColor: '#FFFFFF',
      brandLogoUrl: absoluteLogo,
      appUrl: targetUrl,
      includeBundle: true,
    });
  }, [apkAppName, apkShortName, apkAppId, effectiveBrandName, effectiveColor, logoUrl, origin, resolvedTenantCode]);

  const handleUploadLogo = async (file: File) => {
    if (!tenantId || !canEdit) return;
    setUploading(true);
    setErr(null);
    setSavedMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`/api/admin/tenants/${tenantId}/branding/logo`, {
        method: 'POST',
        body: fd,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(data?.error ?? 'Logo upload failed');
        return;
      }
      if (data?.logoUrl) setLogoUrl(String(data.logoUrl));
      setSavedMsg('Logo uploaded and saved to tenant branding.');
    } catch {
      setErr('Network error while uploading logo.');
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !canEdit) return;
    setSaving(true);
    setErr(null);
    setSavedMsg(null);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/branding`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productName: productName.trim() || null,
          tagline: tagline.trim() || null,
          logoUrl: logoUrl.trim() || null,
          faviconUrl: faviconUrl.trim() || null,
          primaryColor: effectiveColor,
          accentColor: sanitizeHexColor(accentColor) ?? '#7C3AED',
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(data?.error ?? 'Could not save branding');
        return;
      }
      setSavedMsg('Saved! Customers signing into /customer-portal (web, PWA & APK) will now see this branding automatically.');
    } catch {
      setErr('Network error while saving branding.');
    } finally {
      setSaving(false);
    }
  };

  const copyText = async (text: string, which: 'link' | 'apk') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'link') {
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 2000);
      } else {
        setCopiedApk(true);
        window.setTimeout(() => setCopiedApk(false), 2000);
      }
    } catch {
      // Clipboard unavailable
    }
  };

  const inp =
    'w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-main)] focus:border-blue-500 focus:outline-none';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="White-Label Portal Branding"
    >
      <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto">
        <FormPanel
          title="White-Label Branding & Mobile App"
          subtitle={
            resolvedTenantName
              ? `Customize logo, brand name, colors, PWA link, and Android APK for ${resolvedTenantName}`
              : 'Customize Customer Portal branding for web, installable PWA, and Android APKs'
          }
          icon={Palette}
          actions={<SecondaryButton icon={X} onClick={onClose}>Close</SecondaryButton>}
        >
          {err && <FormAlert>{err}</FormAlert>}
          {savedMsg && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-600 dark:text-emerald-400"
            >
              <Check className="w-4 h-4 shrink-0 mt-px" />
              <div>{savedMsg}</div>
            </div>
          )}
          {!canEdit && (
            <FormAlert tone="info">
              View-only mode. Sign in as a Tenant Admin or Super Admin to update branding.
            </FormAlert>
          )}

          {loading ? (
            <p className="py-10 text-center text-xs text-[var(--text-muted)] animate-pulse">
              Loading white-label branding…
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-5 items-start">
              {/* Left: Configuration Form */}
              <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Portal Brand Name
                    </span>
                    <input
                      className={inp}
                      value={productName}
                      disabled={!canEdit}
                      maxLength={60}
                      onChange={(e) => setProductName(e.target.value)}
                      placeholder="e.g. EXL Solutions Customer Portal"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Login Tagline
                    </span>
                    <input
                      className={inp}
                      value={tagline}
                      disabled={!canEdit}
                      maxLength={120}
                      onChange={(e) => setTagline(e.target.value)}
                      placeholder="Sign in to raise & track service requests"
                    />
                  </label>
                </div>

                {/* Logo Upload & URL */}
                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    Brand Logo (PNG, JPEG, WebP up to 1 MB)
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      className={`${inp} font-mono flex-1`}
                      value={logoUrl}
                      disabled={!canEdit}
                      onChange={(e) => setLogoUrl(e.target.value)}
                      placeholder="Upload a logo or paste an https:// URL"
                    />
                    {canEdit && (
                      <label
                        className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs font-semibold text-blue-600 dark:text-blue-300 hover:bg-blue-500/20 cursor-pointer ${
                          uploading ? 'opacity-50 pointer-events-none' : ''
                        }`}
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {uploading ? 'Uploading…' : 'Upload'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          disabled={uploading}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadLogo(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                    {canEdit && logoUrl && (
                      <button
                        type="button"
                        onClick={() => setLogoUrl('')}
                        className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--text-main)]"
                        title="Remove logo"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Color Pickers + Enterprise Presets */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Primary Brand Color
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={effectiveColor}
                        disabled={!canEdit}
                        onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                        className="h-9 w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] cursor-pointer"
                      />
                      <input
                        className={`${inp} font-mono uppercase`}
                        value={primaryColor}
                        disabled={!canEdit}
                        maxLength={7}
                        onChange={(e) => setPrimaryColor(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Accent Color
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={sanitizeHexColor(accentColor) ?? '#7C3AED'}
                        disabled={!canEdit}
                        onChange={(e) => setAccentColor(e.target.value.toUpperCase())}
                        className="h-9 w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] cursor-pointer"
                      />
                      <input
                        className={`${inp} font-mono uppercase`}
                        value={accentColor}
                        disabled={!canEdit}
                        maxLength={7}
                        onChange={(e) => setAccentColor(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mr-1">
                      Presets:
                    </span>
                    {COLOR_PRESETS.map((p) => (
                      <button
                        key={p.hex}
                        type="button"
                        onClick={() => setPrimaryColor(p.hex)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                      >
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: p.hex }} />
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Branded PWA Login Link */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]/60 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[var(--text-main)] inline-flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5" style={{ color: effectiveColor }} />
                      Branded Customer Login &amp; Installable PWA URL
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void copyText(brandedLoginUrl, 'link')}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--text-main)] hover:bg-[var(--bg-main)] cursor-pointer"
                      >
                        {copiedLink ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        {copiedLink ? 'Copied' : 'Copy link'}
                      </button>
                      <a
                        href={brandedLoginUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-[var(--bg-main)]"
                      >
                        Open <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                  <p className="font-mono text-[11px] text-[var(--text-muted)] break-all select-all">
                    {brandedLoginUrl}
                  </p>
                </div>

                {/* White-Label Android APK Command Builder */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]/60 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[var(--text-main)] inline-flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5 text-emerald-500" />
                      White-Label Android APK Build Command
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(apkCommand, 'apk')}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--text-main)] hover:bg-[var(--bg-main)] cursor-pointer"
                    >
                      {copiedApk ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copiedApk ? 'Copied' : 'Copy command'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      className={inp}
                      value={apkAppName}
                      onChange={(e) => setApkAppName(e.target.value)}
                      placeholder={`App name (${effectiveBrandName.slice(0, 20)})`}
                      title="Optional per-customer override (e.g. Burjeel Service Portal)"
                    />
                    <input
                      className={inp}
                      value={apkShortName}
                      onChange={(e) => setApkShortName(e.target.value)}
                      placeholder="Launcher label (e.g. EXL Portal)"
                    />
                    <input
                      className={`${inp} font-mono`}
                      value={apkAppId}
                      onChange={(e) => setApkAppId(e.target.value)}
                      placeholder="com.brand.customerportal"
                    />
                  </div>
                  <pre className="rounded-lg bg-slate-950 text-emerald-300 p-2.5 text-[10px] font-mono overflow-x-auto leading-relaxed">
                    {apkCommand}
                  </pre>
                </div>

                {canEdit && (
                  <FormFooter secondary={<SecondaryButton onClick={onClose}>Cancel</SecondaryButton>}>
                    <PrimaryButton
                      type="submit"
                      icon={Save}
                      busy={saving}
                      style={{ backgroundColor: effectiveColor }}
                    >
                      {saving ? 'Saving…' : 'Save Branding'}
                    </PrimaryButton>
                  </FormFooter>
                )}
              </form>

              {/* Right: Live Mobile Customer Portal Preview */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Live Mobile Preview
                  </span>
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPreviewMode('mobile')}
                      className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                        previewMode === 'mobile' ? 'bg-[var(--bg-surface)] text-[var(--text-main)] shadow-sm' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      App Shell
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode('login')}
                      className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                        previewMode === 'login' ? 'bg-[var(--bg-surface)] text-[var(--text-main)] shadow-sm' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      Login Screen
                    </button>
                  </div>
                </div>

                {/* Phone Frame */}
                <div className="mx-auto w-full max-w-[300px] rounded-[28px] border-4 border-slate-800 bg-[var(--bg-main)] shadow-xl overflow-hidden">
                  {/* Status Bar */}
                  <div
                    className="h-6 px-4 flex items-center justify-between text-[10px] font-semibold text-white"
                    style={{ backgroundColor: effectiveColor }}
                  >
                    <span>9:41</span>
                    <span>5G · 100%</span>
                  </div>

                  {previewMode === 'login' ? (
                    <div className="p-5 space-y-4 min-h-[380px] flex flex-col justify-center">
                      {logoUrl && (
                        <div className="flex justify-center">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={logoUrl} alt="" className="h-11 max-w-[180px] object-contain" />
                        </div>
                      )}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                        <div className="flex items-center gap-2.5">
                          <div
                            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: hexToRgba(effectiveColor, 0.15),
                              color: effectiveColor,
                            }}
                          >
                            <Wrench className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold truncate">{effectiveBrandName}</p>
                            <p className="text-[10px] text-[var(--text-muted)] line-clamp-1">{effectiveTagline}</p>
                          </div>
                        </div>
                        <div className="space-y-2">
                          <div className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 flex items-center text-[10px] text-[var(--text-faint)]">
                            facilities@burjeel.ae
                          </div>
                          <div className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 flex items-center text-[10px] text-[var(--text-faint)]">
                            ••••••••••••
                          </div>
                        </div>
                        <div
                          className="w-full py-2 rounded-lg text-center text-[11px] font-bold text-white"
                          style={{ backgroundColor: effectiveColor }}
                        >
                          Sign in
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col min-h-[380px]">
                      {/* Mobile Header */}
                      <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            className="w-8 h-8 rounded-lg border flex items-center justify-center overflow-hidden shrink-0"
                            style={{
                              backgroundColor: hexToRgba(effectiveColor, 0.14),
                              borderColor: hexToRgba(effectiveColor, 0.35),
                              color: effectiveColor,
                            }}
                          >
                            {logoUrl ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img src={logoUrl} alt="" className="w-full h-full object-contain p-0.5" />
                            ) : (
                              <Wrench className="w-3.5 h-3.5" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[11px] font-bold truncate">{presetCustomerName || 'Burjeel Holdings'}</p>
                            <p className="text-[9px] text-[var(--text-muted)] truncate">{effectiveBrandName}</p>
                          </div>
                        </div>
                        <span
                          className="shrink-0 px-2 py-1 rounded-md text-[9px] font-bold text-white"
                          style={{ backgroundColor: effectiveColor }}
                        >
                          Install
                        </span>
                      </div>

                      {/* Mock Body */}
                      <div className="p-3.5 space-y-2.5 flex-1">
                        <div className="grid grid-cols-2 gap-2">
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                            <p className="text-[9px] uppercase text-[var(--text-muted)]">Open</p>
                            <p className="text-base font-bold">3</p>
                          </div>
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                            <p className="text-[9px] uppercase text-[var(--text-muted)]">On site</p>
                            <p className="text-base font-bold" style={{ color: effectiveColor }}>1</p>
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-1">
                          <p className="font-mono text-[9px] text-[var(--text-muted)]">FSM-SRQ-2612-004</p>
                          <p className="text-[11px] font-semibold">HVAC Cooling Fault — Ward B</p>
                          <p className="text-[9px] font-semibold text-emerald-600">Technician en route · ETA 14 min</p>
                        </div>
                      </div>

                      {/* Mobile Bottom Nav */}
                      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] grid grid-cols-5 py-1.5">
                        {[
                          { label: 'Home', Icon: LayoutDashboard, active: true },
                          { label: 'New', Icon: PlusCircle, active: false },
                          { label: 'Active', Icon: Activity, active: false },
                          { label: 'History', Icon: History, active: false },
                          { label: 'Assets', Icon: Boxes, active: false },
                        ].map(({ label, Icon, active }) => (
                          <div
                            key={label}
                            className="relative flex flex-col items-center gap-0.5 text-[9px] font-semibold"
                            style={{ color: active ? effectiveColor : 'var(--text-muted)' }}
                          >
                            {active && (
                              <span
                                className="absolute -top-1.5 inset-x-2 h-0.5 rounded-full"
                                style={{ backgroundColor: effectiveColor }}
                              />
                            )}
                            <Icon className="w-3.5 h-3.5" />
                            <span>{label}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </FormPanel>
      </div>
    </div>
  );
}
