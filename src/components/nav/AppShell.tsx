'use client';
/**
 * AppShell — the global chrome around every module page.
 *
 * Layout:
 *   ┌─────────────────────────────────────────┐
 *   │ Sidebar │  Workspace tabs strip         │
 *   │         ├───────────────────────────────┤
 *   │         │  Page content (children)      │
 *   └─────────────────────────────────────────┘
 *
 * AppShell also owns the top bar (PlatformHomeBar: Back, FLEET360, module
 * breadcrumb, notifications, theme, language, tenant switcher). It is
 * mounted here ONCE so every module page gets it; the module name/icon come
 * from the URL via resolveModuleChrome(). Module layouts must NOT render
 * their own PlatformHomeBar, or the page shows two bars.
 *
 * Scrolling: the shell is pinned to the viewport height (h-dvh) and the
 * page area below the bar is the scroll container. <body> is a plain block,
 * so without a fixed height here every `h-full` below collapsed to content
 * height, the whole document scrolled, and the top bar and sidebar scrolled
 * out of view on any long page.
 *
 * Phones/narrow screens (below Tailwind `md`, 768px): the sidebar is not in
 * the layout flow. It slides in as a drawer over the page from the menu
 * button beside the top bar, with a backdrop; tapping the backdrop, pressing
 * Escape or navigating closes it. From `md` up it is the usual docked
 * sidebar. One Sidebar instance serves both; CSS decides which, so there is
 * no flash of the docked sidebar on phones before hydration.
 *
 * Performance:
 *  - Listens for `fleet360:prefetch` custom events dispatched by the
 *    Sidebar's per-row mouseenter handlers, and forwards them to
 *    router.prefetch. The Sidebar can't use useRouter() in its
 *    NavRow/SubRow helpers because they're not React components in the
 *    classic sense (no shared instance), so the event-bus pattern keeps
 *    the prefetch wiring in one place without prop-drilling the router
 *    through every row.
 */

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Menu } from 'lucide-react';
import PlatformHomeBar from '@/components/PlatformHomeBar';
import { useLanguage } from '@/contexts/LanguageContext';
import { resolveModuleChrome } from '@/lib/nav/module-chrome';
import Sidebar from './Sidebar';
import WorkspaceTabs from './WorkspaceTabs';

export default function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const chrome = resolveModuleChrome(pathname);
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => setToast(msg), []);
  const { tLabel } = useLanguage();

  // Mobile drawer state. `isMobile` only changes how the Sidebar draws
  // itself (always expanded, close button); placement is pure CSS.
  const [isMobile, setIsMobile] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = useCallback(() => setNavOpen(false), []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => {
      setIsMobile(mq.matches);
      if (!mq.matches) setNavOpen(false);
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Close the drawer whenever the route changes (a menu item was tapped).
  useEffect(() => { setNavOpen(false); }, [pathname]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Prefetch bridge: Sidebar rows fire `fleet360:prefetch` on hover,
  // AppShell owns the router instance and forwards it.
  useEffect(() => {
    const onPrefetch = (event: Event) => {
      const detail = (event as CustomEvent<{ href: string }>).detail;
      if (!detail?.href) return;
      try { router.prefetch(detail.href); } catch { /* non-fatal */ }
    };
    window.addEventListener('fleet360:prefetch', onPrefetch);
    return () => window.removeEventListener('fleet360:prefetch', onPrefetch);
  }, [router]);

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      {navOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 md:hidden"
          onClick={closeNav}
          aria-hidden="true"
        />
      )}
      <div
        id="app-sidebar"
        // Close the drawer as soon as a menu link is tapped; waiting for the
        // route change leaves it covering the page while the route loads.
        onClickCapture={(e) => {
          if (navOpen && (e.target as HTMLElement).closest('a[href]')) setNavOpen(false);
        }}
        // Drawer classes are all `max-md:` so none of them can leak into the
        // docked desktop sidebar (an unscoped `rtl:translate-x-full` would
        // out-rank `md:translate-x-0` and push it off-screen in Arabic).
        // Visibility only transitions on close (so the drawer stays visible
        // while it slides out); on open it turns visible at once.
        className={`max-md:fixed max-md:inset-y-0 max-md:start-0 max-md:z-[70] max-md:duration-200 ${
          navOpen
            ? 'max-md:visible max-md:transition-transform'
            : 'max-md:invisible max-md:-translate-x-full max-md:rtl:translate-x-full max-md:transition-[transform,visibility]'
        }`}
      >
        <Sidebar onTabsFull={showToast} mobile={isMobile} onClose={closeNav} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-w-0 flex-shrink-0 items-stretch">
          <button
            type="button"
            onClick={() => setNavOpen(true)}
            aria-label={tLabel('Open menu')}
            title={tLabel('Open menu')}
            aria-controls="app-sidebar"
            aria-expanded={navOpen}
            className="flex flex-shrink-0 items-center border-b border-e border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[var(--text-muted)] hover:text-[var(--text-main)] md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <PlatformHomeBar {...chrome} />
          </div>
        </div>
        <WorkspaceTabs onTabsFull={showToast} />
        <div className="relative flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
          {children}
          {toast && (
            <div className="pointer-events-none absolute left-1/2 bottom-6 z-50 -translate-x-1/2">
              <div className="pointer-events-auto rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm text-amber-200 shadow-xl">
                {toast}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
