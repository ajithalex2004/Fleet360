/**
 * Ambulance Management's view of the dispatch engine.
 *
 * The ER Dispatch Board used /api/dispatch/*, which the authorization policy
 * gates on the Dispatch module, so a tenant with Ambulance Management but not
 * Dispatch would get a broken board. /api/ambulance/dispatch/* (gated on
 * 'ambulance-mgmt') call the same handlers, restricted to AMBULANCE jobs:
 * reads always carry serviceType=AMBULANCE, and dispatch only re-triggers an
 * existing AMBULANCE job of the caller's tenant.
 */
import { NextRequest } from 'next/server';

export const AMBULANCE_SERVICE_TYPE = 'AMBULANCE';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

/**
 * A copy of `req` aimed at `targetPath`, keeping the caller's headers (the
 * tenant and session set by middleware) and query string, with
 * serviceType forced to AMBULANCE.
 */
export function ambulanceReadRequest(req: NextRequest, targetPath: string): NextRequest {
  const url = new URL(req.url);
  url.pathname = targetPath;
  url.searchParams.set('serviceType', AMBULANCE_SERVICE_TYPE);
  return new NextRequest(url, { method: 'GET', headers: req.headers });
}

/** A POST to `targetPath` with `body`, keeping the caller's headers. */
export function forwardedPost(req: NextRequest, targetPath: string, body: unknown): NextRequest {
  const url = new URL(req.url);
  url.pathname = targetPath;
  url.search = '';
  const headers = new Headers(req.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new NextRequest(url, { method: 'POST', headers, body: JSON.stringify(body) });
}
