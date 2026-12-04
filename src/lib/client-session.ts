'use client';

const CLIENT_SESSION_KEYS = [
  'xl_mobility_session',
  'xl_mobility_session_snapshot',
  'xl_mobility_session_snapshot_v2',
  'xl_backend_token',
];

interface ClientSessionSnapshot {
  user: {
    id: string;
    username: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    roleCode: string;
    roleName: string;
  };
  tenant: {
    id: string;
    name: string;
    code?: string | null;
    plan?: string | null;
    defaultLanguage?: string | null;
    enabledModules: string[];
  };
  permissions?: string[];
}

export function clearClientSession() {
  for (const key of CLIENT_SESSION_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore storage access failures */
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('fleet360:session-cleared'));
  } catch {
    /* ignore event dispatch failures */
  }
}

export function requestServerLogout(url = '/api/auth/logout') {
  // Best-effort deactivate the current browser/APK push token before destroying the session
  // so a signed-out device never receives push alerts meant for the previous user.
  try {
    const pushToken = localStorage.getItem('fleet360_push_device_token');
    if (pushToken) {
      localStorage.removeItem('fleet360_push_device_token');
      void fetch('/api/push/devices', {
        method: 'DELETE',
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: pushToken }),
      }).catch(() => undefined);
    }
  } catch {
    /* ignore push unregister failures on logout */
  }

  let backendToken: string | null = null;
  try {
    backendToken = localStorage.getItem('xl_backend_token');
  } catch {
    /* ignore storage access failures */
  }

  // When a Go backend JWT is stored in localStorage, prefer keepalive fetch so
  // we can attach `Authorization: Bearer <token>` and revoke any standalone or
  // pre-switch Go token atomically alongside HttpOnly cookies.
  if (backendToken) {
    try {
      void fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        headers: {
          Authorization: `Bearer ${backendToken}`,
        },
      }).catch(() => undefined);
      return;
    } catch {
      /* fall back to sendBeacon */
    }
  }

  try {
    if (navigator.sendBeacon) {
      const sent = navigator.sendBeacon(url, new Blob([], { type: 'application/json' }));
      if (sent) return;
    }
  } catch {
    /* fall back to keepalive fetch */
  }

  try {
    void fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* logout must never block navigation */
  }
}

export function setClientSession(userId: string, tenantId: string, backendToken?: string | null) {
  clearClientSession();
  localStorage.setItem('xl_mobility_session', JSON.stringify({ userId, tenantId }));
  if (backendToken) {
    localStorage.setItem('xl_backend_token', backendToken);
  }
}

export function setClientSessionSnapshot(snapshot: ClientSessionSnapshot) {
  try {
    const serialized = JSON.stringify({
      user: snapshot.user,
      tenant: snapshot.tenant,
      permissions: snapshot.permissions ?? [],
      ts: Date.now(),
    });
    localStorage.setItem('xl_mobility_session_snapshot', serialized);
    localStorage.setItem('xl_mobility_session_snapshot_v2', serialized);
    window.dispatchEvent(new CustomEvent('fleet360:session-updated', { detail: snapshot }));
  } catch {
    /* ignore storage access failures */
  }
}
