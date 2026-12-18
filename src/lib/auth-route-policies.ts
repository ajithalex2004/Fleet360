/**
 * Auth route policy — the canonical public/protected route lists.
 *
 * Extracted from src/middleware.ts so that:
 *  - the middleware can import them without dragging in heavy modules,
 *  - the architectural test (tests/unit/auth-route-policies.test.ts)
 *    can import them and verify every src/app/<X>/page.tsx is covered.
 *
 * Adding a new top-level route under src/app/? Either:
 *  - add the prefix to PROTECTED_UI_PREFIXES (tenant-scoped UI), or
 *  - add the prefix to PUBLIC_EXACT / PUBLIC_PREFIXES (truly public).
 *
 * If neither list contains the prefix, the architectural test fails in CI.
 * See docs/AUDIT_PROTECTED_UI_PREFIXES.md for the historical context.
 */

// ── Public routes ────────────────────────────────────────────────────────────
// Exact-match public paths. Bypass auth entirely.
export const PUBLIC_EXACT: readonly string[] = [
  '/',
  '/login',
  '/platform',
  // Public legal & Google Play Console compliance pages (must return HTTP 200 unauthenticated)
  '/privacy',
  '/account-deletion',
  // Public marketing conversion flow. The API validates, rate-limits, and
  // sends the request to the configured operations inbox; it has no session.
  '/operations-review',
  '/api/public/operations-review',
  // First-party, rate-limited marketing funnel events. Payloads are limited
  // to non-sensitive event dimensions and are emitted to deployment logs.
  '/api/public/analytics',
  // Crawler and social-share metadata for the public marketing site.
  '/robots.txt',
  '/sitemap.xml',
  '/opengraph-image',
  '/onboarding',
  '/api/auth/session',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/invitation/accept',
  '/api/auth/sso/initiate',
  '/api/auth/sso/callback',
  '/api/branding',
  '/api/stripe/webhook',
  '/forgot-password',
  '/reset-password',
  '/api/tenants/provision',
  '/api/tenants/verify-domain',
  '/api/tenants/pre-verify-domain',
  '/api/platform/plans',
  '/api/admin/session',
  '/api/health',
  '/health',
  '/api/readyz',
  // Own secret-header auth (x-deployment-health-secret), not session-based -
  // must bypass the session check here or that auth can never be reached.
  '/api/health/db-role',
  '/api/version',
  // Assets BLE gateway ingest — hardware posts detections with its own API
  // key (X-Gateway-Key) and has no operator session. The handler is the auth
  // boundary: it finds the gateway by the key's SHA-256, 401s any mismatch,
  // and takes tenantId from the gateway row. Exact match only: the rest of
  // /api/assets/ble/ stays session-protected.
  '/api/assets/ble/ingest',
  // FSM IoT/BMS alert & Inbound Email-to-Ticket webhooks — external hardware/mail
  // providers authenticate via per-tenant SHA-256 hashed X-FSM-Ingest-Key inside
  // withWebhookTenant; exact path match only.
  '/api/service-tickets/iot-ingest',
  '/api/service-tickets/email-ingest',
  '/api/esign/verify',
  // /api/auth/me is NOT public — it must receive the injected headers
];

// Prefix-match public paths. `/login` covers `/login`, `/login/foo`, etc.
export const PUBLIC_PREFIXES: readonly string[] = [
  '/login',
  '/platform/',
  '/onboarding/',
  '/track/',
  '/track-ticket/',
  '/track-ticket',
  // Public capability-token ticket tracking API (validated by 24-64 hex trackingToken + 30-day TTL).
  '/api/service-tickets/track/',
  // Document signing is a public, capability-token flow. The token is
  // validated by the signing API; recipients do not need operator sessions.
  '/sign/',
  // Email approval decision links — a signed capability token per approver
  // and level (src/lib/workflow/decision-link.ts), checked by the API on
  // every request; opening the page changes nothing (the decision is a POST).
  '/approval-link/',
  '/api/approval-link/',
  '/api/admin/session',
  '/api/setup/',            // one-time setup endpoints — SETUP_SECRET, not session
  '/api/auth/invitation/',  // public lookup by token
  '/invitation/',           // accept-invitation page
  // Shipper portal — separate auth domain (shipper-portal-session cookie).
  // The portal's own requireShipperPortal() guards every protected endpoint;
  // the middleware just lets traffic through so it can reach them.
  '/shipper-portal',
  '/api/shipper-portal/',
  // Leasing portal — same pattern, separate auth domain
  // (leasing-portal-session cookie). The portal's own
  // requireLeasingPortal() guards every protected endpoint; the
  // middleware just lets traffic through so it can reach them. Without
  // this a lessee with no staff session would be redirected to /login
  // before ever seeing the portal's own login page.
  '/leasing-portal',
  '/api/leasing-portal/',
  '/rac-portal',
  '/api/rac-portal/',
  // Customer Portal — separate auth domain (customer-portal-session cookie);
  // requireCustomerPortal() guards every protected endpoint.
  '/customer-portal',
  '/api/customer-portal/',
  // Carrier portal — token-authed (invite link), no operator session.
  '/carrier-portal/',
  '/api/carrier-portal/',
  // External partner driver trip link (/track/partner-trip/[token]) —
  // capability-token authed via SHA-256 hash lookup + withPartnerTokenTenant().
  '/api/public/partner-driver/',
  // Driver mobile app — device-token authed.
  '/api/mobile/',
  '/api/driver-app/',
  // BLE gateway ingest — hardware devices sign the raw body with a
  // per-gateway HMAC-SHA256 (x-gateway-signature) and have no operator
  // session to present. The handler is the auth boundary: it resolves the
  // gateway row, 404s unregistered/inactive gateways, verifies the
  // signature with timingSafeEqual and 401s on mismatch, then derives
  // tenantId from the gateway record rather than trusting any client
  // header. Same shape as /api/driver-app/ above.
  //
  // Without this the endpoint is unreachable by the only clients it
  // exists for — every gateway POST was 401'd by the middleware before
  // reaching the signature check.
  '/api/bus-ops/gateway/',
  // Certified Turnkey Telematics provider ingestion webhooks (Teltonika, Ruptela,
  // Wialon, Geotab, Samsara) — external telematics gateways authenticate via a
  // per-tenant SHA-256 hashed X-Telematics-Key inside withWebhookTenant; prefix
  // covers only /api/telematics/ingest/<provider>, leaving /api/telematics/connectors*
  // and /api/telematics/webhook strictly session-protected.
  '/api/telematics/ingest/',
  // UAE MoF Peppol PINT-AE Accredited Service Provider (ASP) status callbacks
  // (Pagero, Avalara, ClearTax, Sovos, Custom AS4) — external ASPs have no
  // operator session and authenticate via per-tenant SHA-256 hashed
  // X-Peppol-Webhook-Key inside withWebhookTenant; prefix covers only
  // /api/finance/peppol/webhook/<provider>, leaving connector & transmission
  // APIs strictly session-protected.
  '/api/finance/peppol/webhook/',
  // Inbound ERP webhooks (Enterprise Bridge). The ERP has no Fleet360
  // session; the handler is the auth boundary: it requires the connection's
  // own webhook secret (x-webhook-secret or Bearer, constant-time compare),
  // answers 401 alike for an unknown connection and a wrong secret, derives
  // the tenant from the connection row, and dispatches only agents that
  // subscribe to enterprise.external_event. Without this entry the endpoint
  // was unreachable by the ERPs it exists for.
  '/api/integrations/enterprise/webhook/',
  // Push handlers authenticate themselves: signed operator session linked
  // to staff for subscriptions/tests, scheduler secret or admin session for
  // scheduling. Only the VAPID public key is anonymous.
  '/api/push/',
  // System cron jobs (auto-close stale trips, etc.) — protected by
  // CRON_SECRET inside the handler (a scheduler sends it as a
  // Bearer token). Listed as public so the middleware doesn't
  // require an operator session.
  '/api/cron/',
  '/api/jobs/',
  // Inbound webhooks from external providers (Twilio, Meta WhatsApp
  // Business, Stripe-adjacent status callbacks). These are POSTed by the
  // provider's own servers, which can never present an xl-session cookie.
  // Same shape as /api/bus-ops/gateway/ above — the handler itself is the
  // auth boundary (Twilio/Meta signature or payload-shape validation).
  // Without this every webhook POST was 401'd here before ever reaching
  // the route, so provider callbacks and inbound messages were silently
  // unreachable in every environment.
  '/api/webhooks/',
];

// ── Protected UI routes ──────────────────────────────────────────────────────
// Tenant-protected UI paths. Unauthenticated requests get redirected to
// /login. If a new module directory appears under src/app/ that isn't
// in either this list or PUBLIC_PREFIXES, the architectural test fails.
export const PROTECTED_UI_PREFIXES: readonly string[] = [
  '/fleet',
  '/rac',
  '/rental',
  '/leasing',
  '/logistics',
  '/staff-transport',
  '/bus-ops',           // canonical UI path for staff transport
  '/school-bus',
  '/ambulance',
  '/finance',
  '/dispatch',
  '/incidents',
  '/compliance',
  '/agents',
  '/admin',
  // ── Layer 2.5 hardening (2026-06-26) ─────────────────────────────────
  '/maintenance',
  '/assets',
  '/customer-mgmt',
  '/reports',
  '/service-tickets',
  '/driver-mgmt',
  '/sustainability',
  '/operations',
  // Formerly ambiguous operator UI surfaces. Each uses the xl-session and/or
  // tenant-scoped APIs, so it must never render anonymously.
  '/booking-portal',
  '/customer',
  '/mobile-apps',
  '/portal',
  '/driver',
  '/driver-app',
  '/driver-feedback',
  '/approvals',
  '/ai-platform',
  '/vendors',
  '/exchange',
  '/locations',
  '/outsourcing',
  '/chat',
  '/m',
  '/technician-app',
];

/**
 * Returns true if the given pathname should bypass auth entirely.
 * Mirrors the logic in src/middleware.ts.
 */
export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.includes(pathname)) return true;
  if (/^\/api\/rental\/channels\/[^/]+\/webhook$/.test(pathname)) return true;
  return PUBLIC_PREFIXES.some(prefix => pathname.startsWith(prefix));
}

/**
 * Returns true if the given pathname is a tenant-protected UI route
 * that should redirect to /login on unauthenticated access.
 *
 * Uses strict path-segment boundary matching (`pathname === prefix` or
 * `pathname.startsWith(prefix + '/')`) so short prefixes like `'/m'` do not
 * accidentally capture unrelated root files such as `/manifest.json` or
 * `/manifest-technician.json`.
 */
export function isProtectedUiPath(pathname: string): boolean {
  return PROTECTED_UI_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Returns true if the pathname is either public or protected — i.e. the
 * middleware knows what to do with it. Used by the architectural test to
 * detect "orphan" routes that would silently render unauthenticated.
 */
export function isRouted(pathname: string): boolean {
  return isPublicPath(pathname) || isProtectedUiPath(pathname);
}

/**
 * Find the top-level segment of a pathname under src/app/.
 * e.g. '/customer/my-bookings/x' → '/customer'
 *      '/'                          → '/'
 *
 * Used by the architectural test to map page.tsx paths to the prefix they
 * need to match against.
 */
export function topLevelSegment(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, '');
  if (!trimmed) return '/';
  const slash = trimmed.indexOf('/');
  return slash === -1 ? `/${trimmed}` : `/${trimmed.slice(0, slash)}`;
}

/** Exact POST-only scheduler targets. A cron credential is not an API session. */
export const CRON_SESSION_BYPASS_PATHS: readonly string[] = [
  '/api/leasing/fuel/sweep-bill',
  '/api/leasing/traffic-fines/sweep-bill',
  '/api/leasing/documents/sweep-expiry',
  '/api/leasing/insurance/sweep-expiry',
  '/api/leasing/mileage-readings/sweep-stale',
  '/api/leasing/inquiries/sweep-followups',
  '/api/leasing/returns/sweep-orphaned-handovers',
  '/api/rental/bookings/sweep-penalties',
  '/api/school-bus/attendance/sweep-no-show',
  '/api/bus-ops/driver-performance/recompute',
  '/api/bus-ops/schedules/sweep-waitlist',
  '/api/bus-ops/schedules/sweep-sla',
  '/api/documents/intelligence/cron/lifecycle-sweep',
  '/api/service-tickets/sla/sweep',
];
