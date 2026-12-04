'use client';

/**
 * Global Push Notifications Control for Fleet360.
 *
 * Mounted in `PlatformHomeBar` so every authenticated user across all modules
 * can enable live Web Push alerts on their browser/device in one click, send a
 * verification test push, and fine-tune per-module alert preferences.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, BellRing, Check, Loader2, Send, Smartphone } from 'lucide-react';
import { usePermissions } from '@/contexts/PermissionContext';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  fetchPushDeviceStatus,
  getBrowserNotificationPermission,
  isWebPushSupported,
  savePushModulePreferences,
  sendSelfTestPush,
  subscribeCurrentBrowserPush,
  unsubscribeCurrentPushDevice,
  type ClientPushDevicesResponse,
} from '@/lib/push/client';
import type { PushModuleKey } from '@/lib/push/unified-dispatcher';

const MODULE_ITEMS: Array<{ key: PushModuleKey; label: string }> = [
  { key: 'fleet', label: 'Fleet & Compliance' },
  { key: 'maintenance', label: 'Maintenance & QC' },
  { key: 'dispatch', label: 'Dispatch & Jobs' },
  { key: 'logistics', label: 'Logistics & Drayage' },
  { key: 'fsm', label: 'Field Service (FSM)' },
  { key: 'approvals', label: 'Approvals & Workflows' },
  { key: 'finance', label: 'Finance & Dunning' },
  { key: 'leasing', label: 'Leasing' },
  { key: 'rental', label: 'Rental (RAC)' },
  { key: 'busOps', label: 'Staff Transport' },
  { key: 'schoolBus', label: 'School Bus' },
];

export default function PushNotificationToggle() {
  const { isAuthenticated } = usePermissions();
  const { tLabel } = useLanguage();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<ClientPushDevicesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const menuRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setPermission(getBrowserNotificationPermission());
      const data = await fetchPushDeviceStatus();
      if (data) setStatus(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    setPermission(getBrowserNotificationPermission());
    void refresh();
  }, [isAuthenticated, refresh]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  if (!isAuthenticated) return null;

  const isActive = (status?.registeredCount ?? 0) > 0;
  const webPushReady = Boolean(status?.channels?.webPushConfigured);
  const supported = isWebPushSupported();

  const handleEnable = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await subscribeCurrentBrowserPush({
        vapidPublicKey: status?.channels?.vapidPublicKey,
      });
      if (res.ok) {
        setFeedback({ kind: 'ok', text: 'Push alerts enabled on this device.' });
        await refresh();
      } else {
        setFeedback({ kind: 'err', text: res.error || 'Could not enable push alerts.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await unsubscribeCurrentPushDevice();
      setFeedback({ kind: 'ok', text: 'Push alerts disabled on this device.' });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await sendSelfTestPush(window.location.pathname || '/platform');
      if (res.ok && res.sent > 0) {
        setFeedback({ kind: 'ok', text: `Test alert sent to ${res.sent} device(s).` });
      } else if (res.reason === 'quarantined_in_staging') {
        setFeedback({ kind: 'err', text: 'Outbound alerts are quarantined in Staging.' });
      } else {
        setFeedback({ kind: 'err', text: res.reason ? `Not delivered (${res.reason}).` : 'No active devices to test.' });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleToggleModule = async (key: PushModuleKey) => {
    const current = status?.preferences?.[key] !== false;
    const nextPrefs = { ...(status?.preferences ?? {}), [key]: !current };
    setStatus((prev) => (prev ? { ...prev, preferences: nextPrefs } : prev));
    await savePushModulePreferences({ [key]: !current });
  };

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void refresh();
        }}
        title={isActive ? tLabel('Push Alerts Active') : tLabel('Enable Push Alerts')}
        className={`relative inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-all cursor-pointer ${
          isActive
            ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
            : 'bg-[var(--bg-surface-hover)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:border-[var(--border-strong)]'
        }`}
      >
        {isActive ? <BellRing className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
        {isActive && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-[var(--bg-surface)]" />
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl z-[100] p-3 text-xs">
          <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-emerald-500" />
              <span className="font-bold text-[var(--text-main)]">{tLabel('Live Push Alerts')}</span>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                isActive
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              }`}
            >
              {isActive ? `${status?.registeredCount} active` : 'Off'}
            </span>
          </div>

          {/* Channel readiness pills */}
          {status?.channels && (
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                  status.channels.webPushConfigured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                }`}
              >
                Web Push {status.channels.webPushConfigured ? 'Live' : 'Pending VAPID'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                  status.channels.whatsappConfigured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'border-slate-500/30 bg-slate-500/10 text-[var(--text-muted)]'
                }`}
              >
                WhatsApp {status.channels.whatsappConfigured ? 'Live' : 'Off'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                  status.channels.fcmConfigured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'border-slate-500/30 bg-slate-500/10 text-[var(--text-muted)]'
                }`}
              >
                <Smartphone className="inline w-2.5 h-2.5 mr-0.5" />
                FCM {status.channels.fcmConfigured ? 'Live' : 'Ready'}
              </span>
            </div>
          )}

          {/* Action buttons */}
          <div className="mt-3 flex items-center gap-2">
            {!isActive ? (
              <button
                type="button"
                disabled={busy || loading || (!supported && !webPushReady)}
                onClick={handleEnable}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5" />}
                <span>Enable on This Device</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={testing || busy}
                  onClick={handleTest}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
                >
                  {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>Send Test</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisable}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)] hover:bg-rose-500/10 hover:text-rose-500 text-[var(--text-muted)] font-medium transition-colors cursor-pointer"
                  title="Disable push on this device"
                >
                  <BellOff className="w-3.5 h-3.5" />
                  <span>Mute</span>
                </button>
              </>
            )}
          </div>

          {permission === 'denied' && (
            <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
              Notifications are blocked in browser site settings. Allow notifications for this site and retry.
            </p>
          )}

          {feedback && (
            <p
              className={`mt-2 px-2 py-1 rounded-md text-[11px] font-medium ${
                feedback.kind === 'ok'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
              }`}
            >
              {feedback.text}
            </p>
          )}

          {/* Per-module alert preferences */}
          {isActive && (
            <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)]">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                Module Alerts
              </div>
              <div className="grid grid-cols-2 gap-1 max-h-44 overflow-y-auto pr-0.5">
                {MODULE_ITEMS.map((item) => {
                  const enabled = status?.preferences?.[item.key] !== false;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => void handleToggleModule(item.key)}
                      className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-left text-[11px] border transition-colors cursor-pointer ${
                        enabled
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-[var(--text-main)]'
                          : 'border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)] opacity-60'
                      }`}
                    >
                      <span
                        className={`w-3.5 h-3.5 rounded flex items-center justify-center flex-shrink-0 ${
                          enabled ? 'bg-emerald-500 text-white' : 'border border-[var(--border-strong)]'
                        }`}
                      >
                        {enabled && <Check className="w-2.5 h-2.5" />}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
