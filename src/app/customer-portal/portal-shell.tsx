'use client';

/**
 * Customer Portal frame: who is signed in, company header, the switch between
 * Field Services and Transport Services (the portals the account can open),
 * and the section's page tabs. Signed-out visitors go to
 * /customer-portal/login (except the login and invite setup pages).
 */

import React, { createContext, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  LayoutDashboard, PlusCircle, Activity, History, Boxes, LogOut, Wrench, Truck, Loader2, PackageOpen, Users, CarFront, Download, Share, X,
} from 'lucide-react';
import { ModuleSubNav, type ModuleTab } from '@/components/ui/module-subnav';
import { canRaiseRequests, ROLE_LABEL, type CustomerPortal, type PortalRole, type TransportCategoryCode } from '@/lib/customer-portal/catalog';
import {
  DEFAULT_BRAND_COLOR,
  PORTAL_TENANT_CODE_STORAGE_KEY,
  hexToRgba,
  mergePortalBrands,
  resolveClientPortalBrand,
  sanitizePortalBrand,
  type PortalBrandConfig,
} from '@/lib/customer-portal/branding';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const MOBILE_SHORT_LABEL: Record<string, string> = {
  Dashboard: 'Home',
  'New request': 'New',
  'Active requests': 'Active',
  'Service history': 'History',
  'Assets and inventory': 'Assets',
  History: 'History',
  Shipments: 'Shipments',
  Rentals: 'Rentals',
};

export interface PortalMe {
  user: {
    id: string; email: string; fullName: string | null; mobile: string | null;
    roles: Partial<Record<CustomerPortal, PortalRole>>;
  };
  customer: { id: string; code: string; name: string };
  branding?: {
    productName: string | null;
    tagline: string | null;
    logoUrl: string | null;
    primaryColor: string | null;
    accentColor: string | null;
  } | null;
  portals: CustomerPortal[];
  transportCategories: Array<{ category: TransportCategoryCode; title: string; description: string; menu: string[]; approvalRequired: boolean }>;
}

const PortalContext = createContext<PortalMe | null>(null);
export const usePortal = () => useContext(PortalContext);

const DEFAULT_BRAND: PortalBrandConfig = {
  brandName: null,
  tagline: null,
  brandColor: DEFAULT_BRAND_COLOR,
  accentColor: null,
  brandLogo: null,
  isCustom: false,
};
const PortalBrandContext = createContext<PortalBrandConfig>(DEFAULT_BRAND);
export const usePortalBrand = () => useContext(PortalBrandContext);

const FSM_TABS: ModuleTab[] = [
  { href: '/customer-portal', label: 'Dashboard', icon: LayoutDashboard, exact: true },
  { href: '/customer-portal/new-request', label: 'New request', icon: PlusCircle },
  { href: '/customer-portal/requests', label: 'Active requests', icon: Activity },
  { href: '/customer-portal/history', label: 'Service history', icon: History },
  { href: '/customer-portal/assets', label: 'Assets and inventory', icon: Boxes },
];
const TRANSPORT_TABS: ModuleTab[] = [
  { href: '/customer-portal/transport', label: 'Dashboard', icon: LayoutDashboard, exact: true },
  { href: '/customer-portal/transport/new', label: 'New request', icon: PlusCircle },
  { href: '/customer-portal/transport/requests', label: 'Active requests', icon: Activity },
  { href: '/customer-portal/transport/history', label: 'History', icon: History },
];
const SECTION = {
  FSM: { label: 'Field Services', home: '/customer-portal', icon: Wrench, tabs: FSM_TABS, newHref: '/customer-portal/new-request' },
  TRANSPORT: { label: 'Transport Services', home: '/customer-portal/transport', icon: Truck, tabs: TRANSPORT_TABS, newHref: '/customer-portal/transport/new' },
} as const;

const PUBLIC_PAGES = ['/customer-portal/login', '/customer-portal/setup'];

export default function PortalShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const isPublic = PUBLIC_PAGES.some((p) => pathname.startsWith(p));
  // The Team page belongs to no portal section.
  const isTeam = pathname.startsWith('/customer-portal/team');
  const [me, setMe] = useState<PortalMe | null>(null);
  const section: CustomerPortal = pathname.startsWith('/customer-portal/transport') ? 'TRANSPORT'
    : isTeam ? (me?.portals[0] ?? 'FSM') : 'FSM';
  const [checked, setChecked] = useState(false);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledApp, setIsInstalledApp] = useState(false);
  const [isIosBrowser, setIsIosBrowser] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [brandOverride, setBrandOverride] = useState<PortalBrandConfig>(DEFAULT_BRAND);
  const [tenantDbBrand, setTenantDbBrand] = useState<PortalBrandConfig>(DEFAULT_BRAND);

  const brand = mergePortalBrands(tenantDbBrand, brandOverride);

  // Resolve client-side URL/APK branding overrides & optional ?tenant=<code> lookup for login page.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const search = window.location.search;
    const resolvedOverride = resolveClientPortalBrand(search, window.localStorage);
    setBrandOverride(resolvedOverride);

    const params = new URLSearchParams(search);
    const tenantParam = params.get('tenant')?.trim() || '';
    const domainParam = params.get('domain')?.trim() || '';
    let tenantCode = tenantParam;
    if (tenantParam) {
      try { window.localStorage.setItem(PORTAL_TENANT_CODE_STORAGE_KEY, tenantParam); } catch { /* ignore */ }
    } else if (params.get('brandReset') !== '1') {
      try { tenantCode = window.localStorage.getItem(PORTAL_TENANT_CODE_STORAGE_KEY) || ''; } catch { /* ignore */ }
    }

    if (isPublic && (tenantCode || domainParam)) {
      const qs = tenantCode
        ? `tenant=${encodeURIComponent(tenantCode)}`
        : `domain=${encodeURIComponent(domainParam)}`;
      void fetch(`/api/branding?${qs}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          const b = data?.branding;
          if (b) {
            setTenantDbBrand(sanitizePortalBrand({
              brandName: b.productName || b.tenantName,
              tagline: b.tagline,
              brandColor: b.primaryColor,
              accentColor: b.accentColor,
              brandLogo: b.logoUrl,
            }));
          }
        })
        .catch(() => { /* fallback cleanly */ });
    }
  }, [pathname, isPublic]);

  // Apply authenticated tenant DB branding automatically when /api/customer-portal/me returns it.
  useEffect(() => {
    if (!me?.branding) return;
    setTenantDbBrand(sanitizePortalBrand({
      brandName: me.branding.productName,
      tagline: me.branding.tagline,
      brandColor: me.branding.primaryColor,
      accentColor: me.branding.accentColor,
      brandLogo: me.branding.logoUrl,
    }));
  }, [me?.branding]);

  // Keep document title & mobile status-bar theme-color synchronized with active brand.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (brand.brandName) {
      document.title = brand.brandName;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', brand.brandColor);
    }
  }, [brand.brandName, brand.brandColor]);

  // Register Customer Portal scoped service worker & capture PWA install prompt.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone) ||
      Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
    setIsInstalledApp(standalone);

    const ua = window.navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(ua) && !('MSStream' in window);
    setIsIosBrowser(ios && !standalone);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/customer-portal-sw.js', { scope: '/customer-portal' })
        .catch(() => { /* non-fatal in unsupported browsers */ });
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalledApp(true);
      setInstallEvent(null);
      setShowIosGuide(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    if (installEvent) {
      await installEvent.prompt();
      const choice = await installEvent.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
      if (choice.outcome === 'accepted') {
        setIsInstalledApp(true);
      }
      setInstallEvent(null);
      return;
    }
    if (isIosBrowser) {
      setShowIosGuide(true);
    }
  };

  useEffect(() => {
    if (isPublic) { setChecked(true); return; }
    void (async () => {
      const res = await fetch('/api/customer-portal/me', { cache: 'no-store' });
      if (res.status === 401) { router.replace(`/customer-portal/login?next=${encodeURIComponent(pathname)}`); return; }
      const data = await res.json().catch(() => null);
      if (data?.ok) setMe(data);
      setChecked(true);
    })();
  }, [isPublic, pathname, router]);

  // A section the account cannot open → the one it can.
  useEffect(() => {
    if (!me || isTeam || me.portals.includes(section) || me.portals.length === 0) return;
    router.replace(SECTION[me.portals[0]].home);
  }, [me, section, router, isTeam]);

  const signOut = async () => {
    await fetch('/api/customer-portal/auth/logout', { method: 'POST' });
    router.replace('/customer-portal/login');
  };

  const brandStyle = {
    ['--cp-brand' as string]: brand.brandColor,
    ['--cp-brand-soft' as string]: hexToRgba(brand.brandColor, 0.14),
    ['--cp-brand-border' as string]: hexToRgba(brand.brandColor, 0.35),
  } as React.CSSProperties;

  if (isPublic) {
    return (
      <PortalBrandContext.Provider value={brand}>
        <div style={brandStyle} className="min-h-screen bg-[var(--bg-main)] text-[var(--text-main)] flex items-center justify-center p-4">
          {children}
        </div>
      </PortalBrandContext.Provider>
    );
  }
  if (!checked || !me || !me.portals.includes(section)) {
    return (
      <PortalBrandContext.Provider value={brand}>
        <div style={brandStyle} className="min-h-screen bg-[var(--bg-main)] flex items-center justify-center text-[var(--text-muted)]">
          {checked && me?.portals.length === 0 ? <p className="text-sm">No portal is available for your account yet.</p> : <Loader2 className="w-6 h-6 animate-spin" />}
        </div>
      </PortalBrandContext.Provider>
    );
  }

  const role = me.user.roles[section];
  const S = SECTION[section];
  const hasCategory = (c: TransportCategoryCode) => section === 'TRANSPORT' && me.transportCategories.some((x) => x.category === c);
  const categoryTabs: ModuleTab[] = [
    ...(hasCategory('LOGISTICS') ? [{ href: '/customer-portal/transport/shipments', label: 'Shipments', icon: PackageOpen }] : []),
    ...(hasCategory('RAC') ? [{ href: '/customer-portal/transport/rentals', label: 'Rentals', icon: CarFront }] : []),
  ];
  const tabs = [...S.tabs, ...categoryTabs].filter((t) => canRaiseRequests(role) || t.href !== S.newHref);
  const isCompanyAdmin = me.portals.some((p) => me.user.roles[p] === 'ADMIN');

  return (
    <PortalBrandContext.Provider value={brand}>
      <PortalContext.Provider value={me}>
        <div style={brandStyle} className="min-h-screen bg-[var(--bg-main)] text-[var(--text-main)]">
          <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="max-w-7xl mx-auto px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className="w-9 h-9 rounded-xl border flex items-center justify-center overflow-hidden"
                  style={{
                    backgroundColor: 'var(--cp-brand-soft)',
                    borderColor: 'var(--cp-brand-border)',
                    color: 'var(--cp-brand)',
                  }}
                >
                  {brand.brandLogo ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={brand.brandLogo} alt={brand.brandName ?? me.customer.name} className="w-full h-full object-contain p-1" />
                  ) : (
                    <S.icon className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-bold">{me.customer.name}</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {brand.brandName ?? 'Customer Portal'} · Customer ID {me.customer.code}
                  </p>
                </div>
              </div>
              {me.portals.length > 1 && (
                <nav aria-label="Portal" className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1">
                  {me.portals.map((p) => {
                    const P = SECTION[p];
                    const on = !isTeam && p === section;
                    return (
                      <Link key={p} href={P.home} aria-current={on ? 'page' : undefined}
                        style={on ? { backgroundColor: brand.brandColor, color: '#ffffff' } : undefined}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                          on ? '' : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'}`}>
                        <P.icon className="w-3.5 h-3.5" /> {P.label}
                      </Link>
                    );
                  })}
                </nav>
              )}
              <div className="flex items-center gap-2 sm:gap-3 text-xs">
                {!isInstalledApp && (installEvent || isIosBrowser) && (
                  <button
                    type="button"
                    onClick={() => void handleInstallApp()}
                    style={{ backgroundColor: brand.brandColor }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-white font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Install App</span>
                  </button>
                )}
                {isCompanyAdmin && (
                  <Link href="/customer-portal/team" aria-current={isTeam ? 'page' : undefined}
                    style={isTeam ? { borderColor: 'var(--cp-brand-border)', backgroundColor: 'var(--cp-brand-soft)', color: brand.brandColor } : undefined}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-semibold ${
                      isTeam ? '' : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]'}`}>
                    <Users className="w-3.5 h-3.5" /> Team
                  </Link>
                )}
                <span className="hidden sm:inline text-[var(--text-muted)]">
                  {me.user.fullName ?? me.user.email}{role && !isTeam ? ` · ${ROLE_LABEL[role]}` : ''}
                </span>
                <button type="button" onClick={() => void signOut()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]">
                  <LogOut className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            </div>
          </header>
          <main className="max-w-7xl mx-auto px-4 md:px-6 pt-5 pb-24 md:pb-6 space-y-5">
            {!isTeam && (
              <div className="hidden md:block">
                <ModuleSubNav parent={{ label: brand.brandName ?? 'Customer Portal' }} title={S.label} tabs={tabs} />
              </div>
            )}
            {children}
          </main>

          {/* Mobile Bottom Navigation Bar (thumb-friendly PWA & Android APK tab bar) */}
          {!isTeam && tabs.length > 0 && (
            <nav
              aria-label="Mobile navigation"
              className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgba(0,0,0,0.08)]"
            >
              <div className="grid" style={{ gridTemplateColumns: `repeat(${Math.min(tabs.length, 5)}, minmax(0, 1fr))` }}>
                {tabs.slice(0, 5).map((t) => {
                  const Icon = t.icon;
                  const active = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(`${t.href}/`);
                  const shortLabel = MOBILE_SHORT_LABEL[t.label] ?? t.label;
                  return (
                    <Link
                      key={t.href}
                      href={t.href}
                      aria-current={active ? 'page' : undefined}
                      style={active ? { color: brand.brandColor } : undefined}
                      className={`relative flex flex-col items-center justify-center gap-0.5 py-2 px-1 text-[10px] font-semibold transition-colors ${
                        active ? '' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {active && (
                        <span
                          className="absolute top-0 inset-x-4 h-0.5 rounded-b-full"
                          style={{ backgroundColor: brand.brandColor }}
                        />
                      )}
                      {Icon && <Icon className="w-5 h-5" />}
                      <span className="truncate max-w-full">{shortLabel}</span>
                    </Link>
                  );
                })}
              </div>
            </nav>
          )}

          {/* iOS Safari Add-to-Home-Screen Helper Modal */}
          {showIosGuide && (
            <div
              className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Install Customer Portal App"
            >
              <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-[var(--text-main)]">
                    Install {brand.brandName ?? 'Customer Portal'} App
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowIosGuide(false)}
                    aria-label="Close"
                    className="p-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <ol className="text-xs text-[var(--text-muted)] space-y-2 list-decimal pl-4">
                  <li>
                    Tap the <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-main)]"><Share className="w-3.5 h-3.5 inline" /> Share</span> button in Safari&apos;s toolbar.
                  </li>
                  <li>
                    Scroll down and tap <strong className="text-[var(--text-main)]">Add to Home Screen</strong>, then tap <strong className="text-[var(--text-main)]">Add</strong>.
                  </li>
                </ol>
                <button
                  type="button"
                  onClick={() => setShowIosGuide(false)}
                  style={{ backgroundColor: brand.brandColor }}
                  className="w-full py-2 rounded-xl text-white text-xs font-semibold hover:opacity-90"
                >
                  Got it
                </button>
              </div>
            </div>
          )}
        </div>
      </PortalContext.Provider>
    </PortalBrandContext.Provider>
  );
}
