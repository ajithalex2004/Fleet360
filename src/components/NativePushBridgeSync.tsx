'use client';

/**
 * Invisible global bridge mounted once in `GlobalDeferredWidgets`.
 *
 * Automatically enables push notifications from the user's very first Login
 * or Signup across Android APKs (FCM via `Fleet360Android`) and Web / Mobile
 * PWAs (Web Push VAPID via `/push-sw.js`) with zero manual setup required.
 */

import { useEffect } from 'react';
import { usePermissions } from '@/contexts/PermissionContext';
import { detectAppSurface } from '@/lib/push/client';
import { startAutoEnableMobilePush } from '@/lib/push/auto-enable';

export default function NativePushBridgeSync() {
  const { isAuthenticated, user } = usePermissions();

  useEffect(() => {
    if (!isAuthenticated || !user?.id || typeof window === 'undefined') return;
    return startAutoEnableMobilePush({
      appSurface: detectAppSurface(),
      technicianId:
        typeof window !== 'undefined' && window.location.pathname.startsWith('/technician-app')
          ? localStorage.getItem('fleet360_tech_id') || undefined
          : undefined,
    });
  }, [isAuthenticated, user?.id]);

  return null;
}
