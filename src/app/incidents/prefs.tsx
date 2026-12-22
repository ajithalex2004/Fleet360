'use client';
/**
 * The signed-in user's Incidents settings on the client (default page and
 * time zone, from /api/incidents/preferences), and time formatting in that
 * zone. Mounted once in the Incidents shell, so it survives navigation
 * between Incidents pages.
 *
 * Default page: the first time the user enters Incidents in a browser
 * session at /incidents itself, they are sent to their chosen page. Later
 * visits to /incidents (e.g. clicking Dashboard) stay on the dashboard.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { pageHref, type DefaultPage } from '@/lib/incidents/user-settings';

const ENTERED_KEY = 'incidents.enteredThisSession';

interface Prefs {
  loaded: boolean;
  editable: boolean;
  defaultPage: DefaultPage;
  /** The user's chosen zone, or null for the browser's. */
  timeZone: string | null;
  /** The zone times are shown in: the chosen one, else the browser's. */
  effectiveTimeZone: string;
  reload: () => Promise<void>;
  /** Formats an ISO string or Date in the user's zone; '—' for nothing. */
  fmt: (value: string | Date | null | undefined, opts?: Intl.DateTimeFormatOptions, locale?: string) => string;
}

const browserZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};

function makeFmt(timeZone: string | null) {
  return (value: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }, locale = 'en-GB') => {
    if (value == null || value === '') return '—';
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat(locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
    } catch {
      return new Intl.DateTimeFormat(locale, opts).format(d);
    }
  };
}

const PrefsContext = createContext<Prefs>({
  loaded: false, editable: false, defaultPage: 'dashboard', timeZone: null, effectiveTimeZone: 'UTC',
  reload: async () => {}, fmt: makeFmt(null),
});

export function IncidentPrefsProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<{ loaded: boolean; editable: boolean; defaultPage: DefaultPage; timeZone: string | null }>({
    loaded: false, editable: false, defaultPage: 'dashboard', timeZone: null,
  });
  const pathname = usePathname() ?? '';
  const router = useRouter();
  // Decided on the very first render: is this the session's entry into Incidents, at /incidents?
  const entry = useRef<boolean | null>(null);

  useEffect(() => {
    if (entry.current !== null) return;
    let first = false;
    try {
      first = !window.sessionStorage.getItem(ENTERED_KEY);
      window.sessionStorage.setItem(ENTERED_KEY, '1');
    } catch { /* storage blocked: never redirect */ }
    entry.current = first && pathname === '/incidents';
  }, [pathname]);

  const reload = useCallback(async () => {
    try {
      const res = await fetch('/api/incidents/preferences', { cache: 'no-store' });
      if (!res.ok) { setState((s) => ({ ...s, loaded: true })); return; }
      const d = await res.json();
      setState({ loaded: true, editable: !!d.editable, defaultPage: d.defaultPage ?? 'dashboard', timeZone: d.timeZone ?? null });
    } catch {
      setState((s) => ({ ...s, loaded: true }));
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!state.loaded || !entry.current) return;
    entry.current = false; // once
    if (state.defaultPage !== 'dashboard' && pathname === '/incidents') router.replace(pageHref(state.defaultPage));
  }, [state.loaded, state.defaultPage, pathname, router]);

  const value = useMemo<Prefs>(() => ({
    ...state,
    effectiveTimeZone: state.timeZone ?? browserZone(),
    reload,
    fmt: makeFmt(state.timeZone),
  }), [state, reload]);

  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function useIncidentPrefs(): Prefs {
  return useContext(PrefsContext);
}
