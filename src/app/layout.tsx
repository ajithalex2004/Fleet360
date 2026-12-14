import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import AppRuntime from "@/components/AppRuntime";
import PublicPortalRuntime from "@/components/PublicPortalRuntime";

const PUBLIC_MARKETING_PATHS = new Set(["/", "/operations-review"]);
const STANDALONE_PORTAL_PREFIXES = [
  "/rac-portal",
  "/leasing-portal",
  "/carrier-portal",
  "/sign/",
];

export const metadata: Metadata = {
  title: {
    default: "Fleet360 | AI-Orchestrated Fleet Intelligence",
    template: "%s | Fleet360",
  },
  description: "Fleet intelligence for vehicles, people, routes, maintenance, finance, and compliance.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48 64x64", type: "image/x-icon" },
      { url: "/favicon.png", sizes: "64x64", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: ["/favicon.ico"],
    apple: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  },
  openGraph: {
    type: "website",
    siteName: "Fleet360",
    title: "Fleet360 | AI-Orchestrated Fleet Intelligence",
    description: "One intelligent command layer for fleet operations.",
  },
  twitter: {
    card: "summary",
    title: "Fleet360 | AI-Orchestrated Fleet Intelligence",
    description: "One intelligent command layer for fleet operations.",
  },
};

// Applies the saved theme class to <html> before paint, so there is no flash of
// the wrong theme on load. Defaults to light when no theme was saved.
//
// The driver app (/driver-app/*) is permanently dark — drivers in the
// desert need high contrast and the mobile UI was designed dark-only.
// We force dark for those routes regardless of the saved preference.
const THEME_NO_FLASH = `(function(){try{var path=window.location.pathname;var isDriverApp=path.indexOf('/driver-app')===0;var c=localStorage.getItem('fleet360-theme')||'light';var d=isDriverApp||c==='dark'||(c==='auto'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var e=document.documentElement;e.classList.add(d?'dark':'light');e.style.colorScheme=d?'dark':'light';}catch(_){document.documentElement.classList.add('light');}})();`;

// Registers the stale-chunk recovery listener before any webpack chunk —
// including the root layout's own chunk — has a chance to load. The React
// ChunkErrorReloader component (mounted below) can only catch failures that
// happen after React itself has booted; a failure loading app/layout's own
// chunk happens *before* that, so without this plain script running first,
// that specific failure mode falls through with no recovery at all.
const CHUNK_ERROR_RECOVERY = `(function(){var K='fleet360-chunk-reload-at',W=10000;function isChunkErr(v){if(!v)return false;var t=typeof v==='string'?v:(v.message||v.name||String(v));return /ChunkLoadError|Loading chunk [0-9]+ failed|failed to fetch dynamically imported module/i.test(t);}function reloadOnce(){var last=0;try{last=Number(sessionStorage.getItem(K)||0);}catch(_){}var now=Date.now();if(now-last<W)return;try{sessionStorage.setItem(K,String(now));}catch(_){}window.location.reload();}window.addEventListener('error',function(e){if(isChunkErr(e.message)||isChunkErr(e.error))reloadOnce();});window.addEventListener('unhandledrejection',function(e){if(isChunkErr(e.reason))reloadOnce();});})();`;

// One-time cleanup for a real bug, not a deploy artifact: rental/counter's
// service worker used to register with no explicit scope. An unscoped
// register() for a script served from the site root defaults to
// controlling the ENTIRE origin, so any tab that ever visited
// /rental/counter got a worker that cache-first-served every full-page
// navigation app-wide — including routes that have nothing to do with the
// counter screen. That's what was actually behind the "stale chunk /
// ChunkLoadError" reports on unrelated pages: the worker kept returning an
// old cached HTML shell referencing chunk files a newer deploy had already
// deleted, before the request ever reached the network. The registration
// itself is now scoped to /rental/counter, but that fix only governs future
// installs — this unregisters any already-installed worker whose scope
// isn't correctly narrowed, clears its cache, and reloads once so the
// affected tab immediately starts hitting the network again.
// NOTE: /push-sw.js is intentionally push-only (zero fetch handler / zero cache)
// and is preserved on scope `/` so Web Push notifications work across all modules.
const SW_SCOPE_CLEANUP = `(function(){if(!('serviceWorker' in navigator))return;var K='fleet360-sw-cleanup-done';try{if(sessionStorage.getItem(K))return;}catch(_){}navigator.serviceWorker.getRegistrations().then(function(regs){var bad=regs.filter(function(r){var s=(r.active&&r.active.scriptURL)||(r.waiting&&r.waiting.scriptURL)||(r.installing&&r.installing.scriptURL)||'';if(s.indexOf('/push-sw.js')!==-1||s.indexOf('/customer-portal-sw.js')!==-1)return false;return (r.scope||'').indexOf('/rental/counter')===-1;});if(bad.length===0)return;Promise.all(bad.map(function(r){return r.unregister();})).then(function(){try{sessionStorage.setItem(K,'1');}catch(_){}var clear=(window.caches&&caches.keys)?caches.keys().then(function(names){return Promise.all(names.map(function(n){return caches.delete(n);}));}):Promise.resolve();clear.catch(function(){}).then(function(){window.location.reload();});});}).catch(function(){});})();`;

const LANG_NO_FLASH = `(function(){try{var l=localStorage.getItem('xlai_language')||'en';document.documentElement.lang=l;document.documentElement.dir=l==='ar'?'rtl':'ltr';}catch(_){document.documentElement.lang='en';document.documentElement.dir='ltr';}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-fleet-path") ?? "";
  const isStandalonePortal = STANDALONE_PORTAL_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix),
  );
  const content = PUBLIC_MARKETING_PATHS.has(pathname) ? (
    children
  ) : isStandalonePortal ? (
    <PublicPortalRuntime>{children}</PublicPortalRuntime>
  ) : (
    <AppRuntime>{children}</AppRuntime>
  );

  return (
    <html lang="en" dir="ltr" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LANG_NO_FLASH }} />
        <script dangerouslySetInnerHTML={{ __html: CHUNK_ERROR_RECOVERY }} />
        <script dangerouslySetInnerHTML={{ __html: SW_SCOPE_CLEANUP }} />
        <script dangerouslySetInnerHTML={{ __html: THEME_NO_FLASH }} />
      </head>
      <body className="antialiased min-h-screen bg-[var(--bg-canvas)] text-[var(--text-main)] transition-colors duration-150">
        {content}
      </body>
    </html>
  );
}
