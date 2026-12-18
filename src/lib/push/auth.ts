import type { TxClient } from '@/lib/rls';
import {
  getVerifiedRequestSessionDurable,
  verifySessionDurable,
} from '@/lib/auth/durable-session-revocation';

export interface PushDeviceSession {
  tenantId: string;
  userId: string;
  email: string;
}

const TENANT_ID_RE = /^[a-zA-Z0-9_-]+$/;

function extractSingleCookie(cookieHeader: string, cookieName: string): string | null {
  const prefix = `${cookieName}=`;
  const matches = cookieHeader
    .split(';')
    .map((v) => v.trim())
    .filter((v) => v.startsWith(prefix));
  if (matches.length !== 1) return null;
  const val = matches[0].slice(prefix.length).trim();
  return val || null;
}

function isValidSessionShape(
  s: { userId?: unknown; tenantId?: unknown } | null | undefined,
): s is { userId: string; tenantId: string; email?: string } {
  return Boolean(
    s &&
      typeof s.userId === 'string' &&
      s.userId.length > 0 &&
      typeof s.tenantId === 'string' &&
      TENANT_ID_RE.test(s.tenantId),
  );
}

/**
 * Resolve verified session identity for `/api/push/devices*` routes.
 *
 * Because `/api/push/` is in `PUBLIC_PREFIXES` (so `/api/push/public-key` and
 * `/api/push/run-scheduler` bypass Edge middleware), middleware does not inject
 * `x-tenant-id`/`x-user-id` headers on `/api/push/*`. Handlers therefore verify
 * durable session credentials directly:
 *   1. `Authorization: Bearer <token>` (Android Driver/Technician APK native sync)
 *   2. `xl-session` cookie (Desktop & mobile web operators/admins/technicians)
 *   3. `xl-driver-session` cookie (Driver App WebView sessions)
 */
export async function resolvePushDeviceSession(request: {
  headers: Headers;
}): Promise<PushDeviceSession | null> {
  // 1. Bearer token (Driver / Technician APK native sync)
  const authHeader = request.headers.get('authorization') ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      const session = await verifySessionDurable(bearer).catch(() => null);
      if (isValidSessionShape(session)) {
        return {
          tenantId: session.tenantId,
          userId: session.userId,
          email: (session.email ?? '').trim().toLowerCase(),
        };
      }
    }
  }

  // 2. Primary `xl-session` cookie (all web & mobile portal users)
  const webSession = await getVerifiedRequestSessionDurable(request).catch(() => null);
  if (isValidSessionShape(webSession)) {
    return {
      tenantId: webSession.tenantId,
      userId: webSession.userId,
      email: (webSession.email ?? '').trim().toLowerCase(),
    };
  }

  // 3. Dedicated `xl-driver-session` cookie (Driver App sessions)
  const driverCookie = extractSingleCookie(request.headers.get('cookie') ?? '', 'xl-driver-session');
  if (driverCookie) {
    const driverSession = await verifySessionDurable(driverCookie).catch(() => null);
    if (isValidSessionShape(driverSession)) {
      return {
        tenantId: driverSession.tenantId,
        userId: driverSession.userId,
        email: (driverSession.email ?? '').trim().toLowerCase(),
      };
    }
  }

  return null;
}

/** Resolve staff from the verified account and active membership, not a body ID.
 * User.employeeId is the existing account-to-workforce identifier. No email
 * guessing or administrator override is allowed for personal subscriptions.
 */
export async function resolvePushStaff(tx: TxClient, session: { userId: string; tenantId: string }) {
  const membership = await tx.userTenant.findFirst({
    where: {
      userId: session.userId, tenantId: session.tenantId, isActive: true,
      user: { isActive: true }, tenant: { isActive: true },
    },
    select: { user: { select: { employeeId: true } } },
  });
  if (!membership?.user.employeeId) return null;
  return tx.staffMember.findFirst({
    where: {
      tenantId: session.tenantId, employeeId: membership.user.employeeId,
      deletedAt: null, isActive: true,
    },
    select: { id: true, tenantId: true, employeeId: true },
  });
}
