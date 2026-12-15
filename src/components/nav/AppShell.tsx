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
import PlatformHomeBar from '@/components/PlatformHomeBar';
import { resolveModuleChrome } from '@/lib/nav/module-chrome';
import Sidebar from './Sidebar';
import WorkspaceTabs from './WorkspaceTabs';

export default function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const chrome = resolveModuleChrome(pathname);
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => setToast(msg), []);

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
      <Sidebar onTabsFull={showToast} />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <PlatformHomeBar {...chrome} />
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
