/* eslint-disable no-restricted-globals */
/**
 * Fleet360 Global Web Push Service Worker (push-only — zero fetch/cache interception).
 *
 * Intentionally has NO `fetch` event handler so Next.js HTML shells, chunks, and API
 * responses always bypass the service worker and never suffer stale-chunk cache bugs.
 *
 * Handles:
 *   - `push`: displays an OS notification banner with icon, badge, tag, and deep-link metadata
 *   - `notificationclick`: focuses an existing same-origin Fleet360 window or opens the deep-link URL
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function resolveSafeUrl(rawUrl) {
  try {
    if (!rawUrl || typeof rawUrl !== 'string') return '/platform';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '/platform';
    const resolved = new URL(trimmed, self.location.origin);
    if (resolved.origin !== self.location.origin) {
      return '/platform';
    }
    return resolved.pathname + resolved.search + resolved.hash;
  } catch {
    return '/platform';
  }
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Fleet360 Alert',
    body: 'You have a new notification.',
    url: '/platform',
    tag: undefined,
    sound: 'default',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: {},
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body : payload.body,
          url: typeof parsed.url === 'string' ? parsed.url : payload.url,
          tag: typeof parsed.tag === 'string' && parsed.tag.trim() ? parsed.tag : undefined,
          sound: parsed.sound === 'silent' ? 'silent' : 'default',
          icon: typeof parsed.icon === 'string' && parsed.icon.trim() ? parsed.icon : '/icon-192.png',
          badge: typeof parsed.badge === 'string' && parsed.badge.trim() ? parsed.badge : '/icon-192.png',
          data: parsed.data && typeof parsed.data === 'object' ? parsed.data : {},
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = text;
      } catch {
        // Use fallback payload
      }
    }
  }

  const targetUrl = resolveSafeUrl(payload.url || (payload.data && payload.data.url));
  const notificationOptions = {
    body: payload.body,
    icon: payload.icon,
    badge: payload.badge,
    tag: payload.tag,
    silent: payload.sound === 'silent',
    renotify: Boolean(payload.tag),
    requireInteraction: Boolean(payload.data && payload.data.urgent),
    data: {
      ...(payload.data || {}),
      url: targetUrl,
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, notificationOptions));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = resolveSafeUrl(data.url);
  const fullTarget = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (let i = 0; i < windowClients.length; i += 1) {
          const client = windowClients[i];
          if (client.url && client.url.startsWith(self.location.origin)) {
            if ('navigate' in client && typeof client.navigate === 'function') {
              return client.navigate(fullTarget).then(() => client.focus()).catch(() => client.focus());
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(fullTarget);
        }
        return undefined;
      }),
  );
});
