'use client';

/**
 * Invisible global bridge mounted once in `GlobalDeferredWidgets`.
 *
 * When the app is opened inside `Fleet360-Driver.apk` or `Fleet360-Technician.apk`,
 * automatically reads `window.Fleet360Android.getFcmToken()` and listens for
 * `fleet360:fcm-token` refresh events to register the native device token under
 * `/api/push/devices` as soon as the user is signed in.
 */

import { useEffect, useRef } from 'react';
import { usePermissions } from '@/contexts/PermissionContext';
import { detectAppSurface, registerNativeFcmToken } from '@/lib/push/client';

export default function NativePushBridgeSync() {
  const { isAuthenticated, user } = usePermissions();
  const lastRegisteredRef = useRef<string>('');

  useEffect(() => {
    if (!isAuthenticated || !user?.id || typeof window === 'undefined') return;

    const syncToken = (rawToken: string | undefined, platform: 'ANDROID' | 'IOS' = 'ANDROID') => {
      const token = rawToken?.trim() || '';
      if (!token || token.length < 16) return;
      const cacheKey = `${user.id}:${token}`;
      if (lastRegisteredRef.current === cacheKey) return;
      lastRegisteredRef.current = cacheKey;
      void registerNativeFcmToken(token, {
        platform,
        appSurface: detectAppSurface(),
      });
    };

    const bridge = (window as unknown as { Fleet360Android?: { getFcmToken?: () => string } }).Fleet360Android;
    const initial = bridge?.getFcmToken?.();
    if (initial) syncToken(initial, 'ANDROID');

    const onFcmToken = (ev: Event) => {
      const detail = (ev as CustomEvent<{ token?: string; platform?: 'ANDROID' | 'IOS' }>).detail;
      if (detail?.token) syncToken(detail.token, detail.platform ?? 'ANDROID');
    };
    window.addEventListener('fleet360:fcm-token', onFcmToken);
    return () => window.removeEventListener('fleet360:fcm-token', onFcmToken);
  }, [isAuthenticated, user?.id]);

  return null;
}
