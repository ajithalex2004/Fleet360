'use client';

/**
 * Settings menu for the Fleet360 mobile apps (driver, technician): My Profile, Change Password,
 * Logout. Render it only for a signed-in user — it is never shown on a sign-in / home screen.
 *
 * - Profile data comes from GET /api/auth/me (role, company, name, email, employee id) plus any
 *   app-specific rows the caller passes in `extraProfileRows` (e.g. the driver's vehicle).
 * - Change Password posts to POST /api/admin/change-password (the caller's own password; any
 *   signed-in member). A successful change revokes the user's sessions, so we sign out after it.
 * - Works in the browser (session cookie) and in the Android APK (Bearer token from localStorage,
 *   absolute API base from getApiEndpoint).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, LogOut, Settings, User, X } from 'lucide-react';
import { getApiEndpoint } from '@/lib/api-endpoint';
import { translateMobileSettings } from '@/lib/i18n/mobile-settings-i18n';

export interface ProfileRow {
  label: string;
  value: string | null | undefined;
}

interface MobileSettingsMenuProps {
  onLogout: () => void | Promise<void>;
  /** The app's current language ('en' | 'ar' | 'hi' | 'ur'); menu text is translated with it. */
  language?: string;
  /** Rows shown under the account details, e.g. the driver's vehicle. */
  extraProfileRows?: ProfileRow[];
  /** Override "My Profile" (e.g. open an app's own richer profile tab). */
  onOpenProfile?: () => void;
  /** Extra classes for the gear button (to match the host header). */
  buttonClassName?: string;
}

interface MeResponse {
  role?: string;
  tenantName?: string;
  user?: {
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    username?: string | null;
    employeeId?: string | null;
  } | null;
}

function sessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  return (
    window.localStorage.getItem('fleet360_session_token') ||
    window.localStorage.getItem('fleet360_driver_token') ||
    null
  );
}

async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = sessionToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  return fetch(getApiEndpoint(path), { ...init, headers, credentials: 'include', cache: 'no-store' });
}

function prettyRole(role: string | undefined): string {
  if (!role) return '';
  return role
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function MobileSettingsMenu({
  onLogout,
  language,
  extraProfileRows = [],
  onOpenProfile,
  buttonClassName,
}: MobileSettingsMenuProps) {
  const tr = useCallback((s: string) => translateMobileSettings(s, language), [language]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [view, setView] = useState<'none' | 'profile' | 'password'>('none');
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close the dropdown on an outside tap
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [menuOpen]);

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        aria-label={tr('Settings')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={tr('Settings')}
        data-testid="mobile-settings-button"
        onClick={() => setMenuOpen((v) => !v)}
        className={
          buttonClassName ||
          'flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 dark:border-white/10 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 shadow-sm transition hover:bg-slate-100 dark:hover:bg-slate-800'
        }
      >
        <Settings className="h-4 w-4" />
      </button>

      {menuOpen && (
        <div
          role="menu"
          className="absolute end-0 z-50 mt-2 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl dark:border-white/10 dark:bg-slate-900 dark:text-white"
        >
          <MenuItem
            icon={<User className="h-4 w-4" />}
            label={tr('My Profile')}
            onClick={() => {
              setMenuOpen(false);
              if (onOpenProfile) onOpenProfile();
              else setView('profile');
            }}
          />
          <MenuItem
            icon={<KeyRound className="h-4 w-4" />}
            label={tr('Change Password')}
            onClick={() => {
              setMenuOpen(false);
              setView('password');
            }}
          />
          <MenuItem
            icon={<LogOut className="h-4 w-4" />}
            label={tr('Logout')}
            danger
            onClick={() => {
              setMenuOpen(false);
              void onLogout();
            }}
          />
        </div>
      )}

      {view === 'profile' && (
        <ProfileSheet tr={tr} extraRows={extraProfileRows} onClose={() => setView('none')} />
      )}
      {view === 'password' && (
        <ChangePasswordSheet
          tr={tr}
          onClose={() => setView('none')}
          onChanged={() => {
            setView('none');
            void onLogout();
          }}
        />
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 px-3.5 py-3 text-start text-sm font-semibold transition hover:bg-slate-100 dark:hover:bg-slate-800 ${
        danger ? 'text-rose-600 dark:text-rose-400' : ''
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function Sheet({ title, onClose, children, closeLabel }: { title: string; onClose: () => void; children: React.ReactNode; closeLabel: string }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl dark:border-white/10 dark:bg-slate-900 dark:text-white">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-black">{title}</h2>
          <button type="button" onClick={onClose} aria-label={closeLabel} className="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ProfileSheet({ tr, extraRows, onClose }: { tr: (s: string) => string; extraRows: ProfileRow[]; onClose: () => void }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authedFetch('/api/auth/me');
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as MeResponse;
        if (!cancelled) setMe(data);
      } catch {
        if (!cancelled) setError(tr('Could not load your profile. Check your connection and try again.'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tr]);

  const u = me?.user;
  const fullName = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim();
  const rows: ProfileRow[] = me
    ? [
        { label: tr('Name'), value: fullName || u?.username },
        { label: tr('Email'), value: u?.email },
        { label: tr('Employee ID'), value: u?.employeeId },
        { label: tr('Role'), value: prettyRole(me.role) },
        { label: tr('Company'), value: me.tenantName },
        ...extraRows,
      ]
    : extraRows;

  return (
    <Sheet title={tr('My Profile')} onClose={onClose} closeLabel={tr('Close')}>
      {!me && !error && <p className="text-sm text-slate-500">{tr('Loading…')}</p>}
      {error && <p role="alert" className="mb-3 text-sm font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
      <dl className="divide-y divide-slate-200 dark:divide-white/10">
        {rows
          .filter((r) => r.value)
          .map((r) => (
            <div key={r.label} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <dt className="text-slate-500 dark:text-slate-400">{r.label}</dt>
              <dd className="text-end font-bold break-all">{r.value}</dd>
            </div>
          ))}
      </dl>
    </Sheet>
  );
}

function ChangePasswordSheet({ tr, onClose, onChanged }: { tr: (s: string) => string; onClose: () => void; onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!current || !next) {
      setError(tr('Please fill in all fields.'));
      return;
    }
    if (next !== confirm) {
      setError(tr('New passwords do not match.'));
      return;
    }
    if (next === current) {
      setError(tr('The new password must be different from the current one.'));
      return;
    }
    setBusy(true);
    try {
      const res = await authedFetch('/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || tr('Could not change your password. Please try again.'));
        return;
      }
      setDone(true);
      setCurrent('');
      setNext('');
      setConfirm('');
      // The server signs out every session after a password change: sign in again shortly.
      window.setTimeout(onChanged, 2500);
    } catch {
      setError(tr('Could not change your password. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-3.5 py-3 text-sm font-semibold text-slate-900 focus:border-violet-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-white';

  return (
    <Sheet title={tr('Change Password')} onClose={onClose} closeLabel={tr('Close')}>
      {done ? (
        <p role="status" className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
          {tr('Password changed. Please sign in again with your new password.')}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            {tr('Current password')}
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            {tr('New password')}
            <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            {tr('Confirm new password')}
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          {error && <p role="alert" className="text-xs font-bold text-rose-600 dark:text-rose-400">{error}</p>}
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-slate-300 px-3 py-3 text-sm font-bold dark:border-white/15">
              {tr('Cancel')}
            </button>
            <button type="submit" disabled={busy} className="flex-1 rounded-xl bg-violet-600 px-3 py-3 text-sm font-bold text-white disabled:opacity-50">
              {busy ? tr('Saving…') : tr('Change Password')}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
