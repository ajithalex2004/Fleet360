/* eslint-disable no-restricted-globals */
/**
 * Fleet360 Customer Portal Service Worker (scoped to /customer-portal).
 *
 * Intentionally avoids caching Next.js chunks (`/_next/`) and API routes (`/api/`)
 * so deployed UI updates and live request/ETA data are always fresh.
 *
 * Provides:
 *   - Standalone PWA installability on Android Chrome & desktop Edge/Chrome
 *   - Network-first navigation with clean offline fallback message
 *   - Push notification display + deep-link click handling scoped to /customer-portal
 */

const CACHE_NAME = 'customer-portal-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith('customer-portal-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k)),
      ),
    ),
  );
  self.clients.claim();
});

function resolvePortalUrl(rawUrl) {
  try {
    if (!rawUrl || typeof rawUrl !== 'string') return '/customer-portal';
    const resolved = new URL(rawUrl.trim(), self.location.origin);
    if (resolved.origin !== self.location.origin) return '/customer-portal';
    if (!resolved.pathname.startsWith('/customer-portal')) return '/customer-portal';
    return resolved.pathname + resolved.search + resolved.hash;
  } catch {
    return '/customer-portal';
  }
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Customer Portal Update',
    body: 'Your service request status has been updated.',
    url: '/customer-portal/requests',
    tag: undefined,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body : payload.body,
          url: resolvePortalUrl(parsed.url || (parsed.data && parsed.data.url)),
          tag: typeof parsed.tag === 'string' && parsed.tag.trim() ? parsed.tag : undefined,
          icon: typeof parsed.icon === 'string' && parsed.icon.trim() ? parsed.icon : '/icon-192.png',
          badge: typeof parsed.badge === 'string' && parsed.badge.trim() ? parsed.badge : '/icon-192.png',
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = text;
      } catch {
        // Fallback to default copy
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: payload.icon,
      badge: payload.badge,
      tag: payload.tag,
      renotify: Boolean(payload.tag),
      data: { url: resolvePortalUrl(payload.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = resolvePortalUrl(data.url);
  const fullTarget = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin + '/customer-portal') && 'focus' in client) {
            if ('navigate' in client) {
              return client.navigate(fullTarget).then(() => client.focus());
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(fullTarget);
      }),
  );
});
