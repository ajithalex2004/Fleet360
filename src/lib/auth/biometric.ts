/**
 * src/lib/auth/biometric.ts
 *
 * Shared biometric authentication primitives for both:
 *  1. Standard W3C WebAuthn Passkeys (iOS Safari, Android Chrome, Desktop PWAs)
 *  2. Native Android Keystore ECDSA P-256 + androidx.biometric.BiometricPrompt
 *     (Fleet360-Technician.apk & Fleet360-Driver.apk Capacitor WebView)
 *
 * Both flows store public keys in `webauthn_credentials` and single-use 2-minute
 * challenges in `webauthn_challenges`, verify real asymmetric cryptographic
 * signatures server-side, and mint full Fleet360 sessions (`xl-session`,
 * optional `xl-driver-session`, and Go `backendToken`) with parity to
 * `POST /api/auth/login`.
 */

import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls, type TxClient } from '@/lib/rls';
import { signSession } from '@/lib/tenant-session';
import { signJwtForBackend } from '@/lib/auth/jwt';
import { residencySessionClaim } from '@/lib/data-residency';
import { getEffectiveRole } from '@/lib/permissions/effective-role';
import { effectivePermissions } from '@/lib/authz/session-permissions';
import { tenantModulesFor } from '@/lib/module-policies';
import { matchDriverProfileForUser } from '@/lib/drivers/driver-login-user';
import { recordDrayageDriverLogin } from '@/lib/logistics/drayage-domain';
import { logAudit } from '@/lib/audit';
import {
  getVerifiedRequestSessionDurable,
  verifySessionDurable,
} from '@/lib/auth/durable-session-revocation';

export const NATIVE_ANDROID_TRANSPORT = 'android-keystore';
export const NATIVE_ANDROID_SPKI_PREFIX = 'spki:';
export const BIOMETRIC_NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_ID_RE = /^[a-zA-Z0-9_-]+$/;
const NATIVE_KEY_ID_RE = /^[a-zA-Z0-9._:-]{12,160}$/;

export interface BiometricSessionContext {
  userId: string;
  tenantId: string;
  role: string;
  plan: string;
}

export interface CanonicalBiometricUser {
  id: string;
  email: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  employeeId: string | null;
  userType: string | null;
  isActive: boolean;
}

export interface WebAuthnRpConfig {
  rpID: string;
  rpName: string;
  expectedOrigins: string[];
}

export function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && UUID_RE.test(value.trim()));
}

export function isValidNativeKeyId(value: string | null | undefined): value is string {
  return Boolean(value && NATIVE_KEY_ID_RE.test(value.trim()));
}

export function generateBiometricChallenge(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function stripPort(hostHeader: string): string {
  const first = hostHeader.split(',')[0]?.trim().toLowerCase() ?? '';
  if (!first) return '';
  if (first.startsWith('[')) {
    const end = first.indexOf(']');
    return end > 0 ? first.slice(1, end) : first;
  }
  return first.replace(/:\d+$/, '');
}

function extractSafeHost(req: NextRequest): string {
  const forwardedHost = req.headers.get('x-forwarded-host');
  const hostHeader = req.headers.get('host');
  const candidate = stripPort(forwardedHost || hostHeader || req.nextUrl.hostname || '');
  if (/^[a-z0-9.-]+$/i.test(candidate)) {
    return candidate;
  }
  return req.nextUrl.hostname || 'localhost';
}

function parseOriginHost(originUrl: string | null | undefined): { origin: string; hostname: string } | null {
  if (!originUrl) return null;
  try {
    const parsed = new URL(originUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.protocol === 'http:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return null;
    }
    return { origin: parsed.origin, hostname: parsed.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Resolve WebAuthn Relying Party ID and allowlisted expected origins cleanly
 * for production (Railway / fleet360.ae), staging, and local development
 * without requiring manual NEXT_PUBLIC_DRIVER_RP_ID overrides.
 */
export function resolveWebAuthnRpConfig(
  req: NextRequest,
  appName?: string | null,
): WebAuthnRpConfig {
  const reqHost = extractSafeHost(req);
  const envRpId = (
    process.env.NEXT_PUBLIC_WEBAUTHN_RP_ID ||
    process.env.NEXT_PUBLIC_DRIVER_RP_ID ||
    ''
  )
    .trim()
    .toLowerCase();

  const rpID = envRpId || reqHost || 'localhost';
  const origins = new Set<string>();

  const envOrigins = [
    process.env.NEXT_PUBLIC_WEBAUTHN_ORIGIN,
    process.env.NEXT_PUBLIC_DRIVER_ORIGIN,
    process.env.NEXT_PUBLIC_APP_URL,
  ];
  for (const raw of envOrigins) {
    const parsed = parseOriginHost(raw);
    if (parsed && (parsed.hostname === rpID || parsed.hostname.endsWith(`.${rpID}`))) {
      origins.add(parsed.origin);
    }
  }

  const reqOrigin = parseOriginHost(req.headers.get('origin'));
  if (reqOrigin && (reqOrigin.hostname === rpID || reqOrigin.hostname.endsWith(`.${rpID}`))) {
    origins.add(reqOrigin.origin);
  }

  const forwardedProto = (req.headers.get('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase();
  const hostWithPort = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0]?.trim();
  if (hostWithPort) {
    const proto = forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : reqHost === 'localhost' || reqHost === '127.0.0.1'
        ? 'http'
        : 'https';
    const derived = parseOriginHost(`${proto}://${hostWithPort}`);
    if (derived && (derived.hostname === rpID || derived.hostname.endsWith(`.${rpID}`))) {
      origins.add(derived.origin);
    }
  }

  if (rpID === 'localhost' || rpID === '127.0.0.1') {
    origins.add(`http://${rpID}:3000`);
    origins.add(`https://${rpID}`);
  } else {
    origins.add(`https://${rpID}`);
  }

  const normalizedName = (appName ?? '').trim();
  const rpName = normalizedName && normalizedName.length <= 64 ? normalizedName : 'Fleet360 Mobile';

  return {
    rpID,
    rpName,
    expectedOrigins: [...origins],
  };
}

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

/**
 * Durably verify the caller's session for biometric management routes under
 * `/api/driver-app/auth/biometric/*`.
 *
 * Precedence:
 *  1. `Authorization: Bearer <token>` (Android APK WebView)
 *  2. `xl-session` cookie (web / Technician APK — carries canonical User.id)
 *  3. `xl-driver-session` cookie (Driver App sessions)
 */
export async function resolveBiometricSession(
  req: NextRequest,
): Promise<BiometricSessionContext | null> {
  const authHeader = req.headers.get('authorization') ?? '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      const session = await verifySessionDurable(bearer).catch(() => null);
      if (session?.userId && session?.tenantId && TENANT_ID_RE.test(session.tenantId)) {
        return {
          userId: session.userId,
          tenantId: session.tenantId,
          role: session.role ?? 'USER',
          plan: session.plan ?? 'TRIAL',
        };
      }
    }
  }

  const webSession = await getVerifiedRequestSessionDurable(req).catch(() => null);
  if (webSession?.userId && webSession?.tenantId && TENANT_ID_RE.test(webSession.tenantId)) {
    return {
      userId: webSession.userId,
      tenantId: webSession.tenantId,
      role: webSession.role ?? 'USER',
      plan: webSession.plan ?? 'TRIAL',
    };
  }

  const driverCookie =
    req.cookies?.get?.('xl-driver-session')?.value ||
    extractSingleCookie(req.headers.get('cookie') ?? '', 'xl-driver-session');
  if (driverCookie) {
    const driverSession = await verifySessionDurable(driverCookie).catch(() => null);
    if (driverSession?.userId && driverSession?.tenantId && TENANT_ID_RE.test(driverSession.tenantId)) {
      return {
        userId: driverSession.userId,
        tenantId: driverSession.tenantId,
        role: driverSession.role ?? 'DRIVER',
        plan: driverSession.plan ?? 'DRIVER',
      };
    }
  }

  return null;
}

const USER_SELECT = {
  id: true,
  email: true,
  username: true,
  firstName: true,
  lastName: true,
  employeeId: true,
  userType: true,
  isActive: true,
} as const;

/**
 * Resolve the canonical `"User"` record for a verified biometric session.
 * Handles both direct `User.id` sessions (`xl-session`) and linked `Driver.id`
 * sessions (`xl-driver-session`) where `Driver.id` and `User.id` differ.
 */
export async function resolveCanonicalUserForSession(
  tx: TxClient,
  session: BiometricSessionContext,
): Promise<CanonicalBiometricUser | null> {
  const direct = await tx.user.findUnique({
    where: { id: session.userId },
    select: USER_SELECT,
  });
  if (direct) return direct;

  // drivers.id and drivers.tenant_id are text columns: casting the session ids
  // to uuid made PostgreSQL reject the query (42883), so no driver was ever found.
  const driverRows = await tx.$queryRaw<
    Array<{ user_id: string | null; email: string | null; employee_id: string | null }>
  >`
    SELECT user_id::text AS user_id, email, employee_id
    FROM drivers
    WHERE id::text = ${session.userId}
      AND tenant_id::text = ${session.tenantId}
      AND deleted_at IS NULL
    LIMIT 1
  `.catch(() => []);
  const driver = driverRows[0];
  if (!driver) return null;

  if (driver.user_id) {
    const linked = await tx.user.findUnique({
      where: { id: driver.user_id },
      select: USER_SELECT,
    });
    if (linked) return linked;
  }

  const orClauses: Array<Record<string, unknown>> = [];
  if (driver.email?.trim()) {
    orClauses.push({ email: { equals: driver.email.trim().toLowerCase(), mode: 'insensitive' } });
  }
  if (driver.employee_id?.trim()) {
    orClauses.push({ employeeId: { equals: driver.employee_id.trim(), mode: 'insensitive' } });
  }
  if (orClauses.length === 0) return null;

  return tx.user.findFirst({
    where: {
      OR: orClauses,
      userTenants: { some: { tenantId: session.tenantId, isActive: true } },
    },
    select: USER_SELECT,
  });
}

/**
 * Resolve an active `"User"` by email, username, employeeId, or email prefix
 * (same lookup semantics as `POST /api/auth/login`).
 */
export async function findUserByLoginIdentifier(
  tx: TxClient,
  identifier: string,
): Promise<CanonicalBiometricUser | null> {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized || normalized.length > 255) return null;

  const exact = await tx.user.findUnique({
    where: { email: normalized },
    select: USER_SELECT,
  });
  if (exact) return exact;

  return tx.user.findFirst({
    where: {
      OR: [
        { email: { equals: normalized, mode: 'insensitive' } },
        { username: { equals: normalized, mode: 'insensitive' } },
        { employeeId: { equals: normalized, mode: 'insensitive' } },
        ...(!normalized.includes('@')
          ? [{ email: { startsWith: `${normalized}@`, mode: 'insensitive' as const } }]
          : []),
      ],
    },
    select: USER_SELECT,
  });
}

/**
 * Verify a Native Android Keystore ECDSA P-256 (`SHA256withECDSA`) signature
 * over a single-use server challenge.
 *
 * The public key must be a valid DER SubjectPublicKeyInfo (`spki:<base64>`)
 * using curve `prime256v1` (secp256r1 / P-256).
 */
export function verifyNativeAndroidSignature(
  challenge: string,
  storedPublicKey: string,
  signatureBase64: string,
): boolean {
  try {
    if (!challenge || !storedPublicKey || !signatureBase64) return false;
    const rawSpki = storedPublicKey.startsWith(NATIVE_ANDROID_SPKI_PREFIX)
      ? storedPublicKey.slice(NATIVE_ANDROID_SPKI_PREFIX.length)
      : storedPublicKey;
    const spkiDer = Buffer.from(rawSpki.trim(), 'base64');
    const sigBuf = Buffer.from(signatureBase64.trim(), 'base64');
    if (spkiDer.length < 32 || spkiDer.length > 512 || sigBuf.length < 16 || sigBuf.length > 256) {
      return false;
    }

    const keyObj = crypto.createPublicKey({
      key: spkiDer,
      format: 'der',
      type: 'spki',
    });

    if (keyObj.asymmetricKeyType !== 'ec') return false;
    const namedCurve = keyObj.asymmetricKeyDetails?.namedCurve;
    if (namedCurve !== 'prime256v1' && namedCurve !== 'P-256') return false;

    return crypto.verify(
      'sha256',
      Buffer.from(challenge, 'utf8'),
      keyObj,
      sigBuf,
    );
  } catch {
    return false;
  }
}

export function isNativeAndroidCredential(transports: string[] | null | undefined, publicKey?: string): boolean {
  if (Array.isArray(transports) && transports.includes(NATIVE_ANDROID_TRANSPORT)) {
    return true;
  }
  return Boolean(publicKey && publicKey.startsWith(NATIVE_ANDROID_SPKI_PREFIX));
}

export interface BiometricSessionIssueOptions {
  user: CanonicalBiometricUser;
  preferredTenantId?: string | null;
  ipAddress: string;
  userAgent: string;
  methodLabel: 'WEBAUTHN' | 'ANDROID_KEYSTORE';
}

/**
 * Mint full Fleet360 session credentials (`xl-session`, optional
 * `xl-driver-session`, Go `backendToken`) for a biometrically verified user.
 * Enforces active user + active tenant membership + effective role/permissions.
 */
export async function issueFullBiometricSessionResponse(
  opts: BiometricSessionIssueOptions,
): Promise<NextResponse> {
  const { user, preferredTenantId, ipAddress, userAgent, methodLabel } = opts;

  if (!user.isActive) {
    return NextResponse.json(
      { error: 'Unauthorized', message: 'Account is disabled.' },
      { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const userTenants = await withPlatformAdmin(prisma, (tx) =>
    tx.userTenant.findMany({
      where: { userId: user.id, isActive: true },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            code: true,
            plan: true,
            isActive: true,
            defaultLanguage: true,
            dataResidency: true,
            modules: { where: { isEnabled: true }, select: { module: true } },
          },
        },
        role: {
          select: {
            id: true,
            name: true,
            code: true,
            permissions: { include: { permission: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    }),
  );

  if (userTenants.length === 0) {
    return NextResponse.json(
      { error: 'Forbidden', message: 'No active tenant access found for this account.' },
      { status: 403, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const userTenant = preferredTenantId
    ? (userTenants.find((ut) => ut.tenantId === preferredTenantId) ?? userTenants[0])
    : userTenants[0];

  if (!userTenant.tenant.isActive) {
    return NextResponse.json(
      { error: 'Forbidden', message: 'This tenant account is inactive.' },
      { status: 403, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  let effectiveRole: Awaited<ReturnType<typeof getEffectiveRole>> = null;
  let permissions: string[] = [];
  try {
    ({ effectiveRole, permissions } = await withPlatformAdmin(prisma, async (tx) => {
      const role = await getEffectiveRole(tx as never, user.id, userTenant.tenantId);
      return {
        effectiveRole: role,
        permissions: await effectivePermissions(tx as never, user.id, userTenant.tenantId, role),
      };
    }));
  } catch (e) {
    console.error('[biometric/login] effective-role resolution failed:', e);
  }

  const sessionId = crypto.randomUUID();
  const plan = userTenant.tenant.plan ?? 'TRIAL';
  const residencyClaims = residencySessionClaim(userTenant.tenant.dataResidency);
  const resolvedRoleCode = effectiveRole?.code ?? userTenant.role.code;

  const sessionToken = await signSession({
    userId: user.id,
    tenantId: userTenant.tenantId,
    plan,
    role: userTenant.role.code,
    permissions,
    sid: sessionId,
    ttlMs: 24 * 60 * 60 * 1000,
    ...residencyClaims,
  });

  let driverSessionToken: string | null = null;
  let linkedDriverId: string | null = null;
  try {
    const matchedDriverId = await withPlatformAdmin(prisma, (tx) =>
      matchDriverProfileForUser(tx, userTenant.tenantId, {
        id: user.id,
        email: user.email,
        employeeId: user.employeeId,
        userType: user.userType,
      }),
    );
    if (matchedDriverId) {
      linkedDriverId = matchedDriverId;
      driverSessionToken = await signSession({
        userId: linkedDriverId,
        tenantId: userTenant.tenantId,
        plan: 'DRIVER',
        role: 'DRIVER',
        permissions,
        sid: sessionId,
        ttlMs: 24 * 60 * 60 * 1000,
        ...residencyClaims,
      });

      // Immediately mark Driver as Online from the time of biometric login
      const driverDisplayName =
        [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || user.email;
      await withTenantRls(prisma, userTenant.tenantId, (tx) =>
        recordDrayageDriverLogin(tx, {
          tenantId: userTenant.tenantId,
          driverId: linkedDriverId,
          driverName: driverDisplayName,
        }),
      ).catch(() => {});
    }
  } catch {
    // Non-fatal if driver lookup fails
  }

  let backendToken: string | null = null;
  try {
    backendToken = await signJwtForBackend({
      userId: user.id,
      tenantId: userTenant.tenantId,
      role: userTenant.role.code,
      permissions,
      plan,
      sid: sessionId,
    });
  } catch {
    // Go-backend features optional when JWT_SECRET is absent
  }

  const enabledModules = await tenantModulesFor(
    userTenant.tenant.modules
      .filter((m) => (m as { isEnabled?: boolean | null }).isEnabled !== false)
      .map((m) => m.module),
    plan,
  );

  void logAudit({
    tenantId: userTenant.tenantId,
    tenantName: userTenant.tenant.name,
    entityType: 'User',
    entityId: user.id,
    userName: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || user.email,
    userEmail: user.email,
    userRole: resolvedRoleCode,
    action: 'LOGIN',
    details: `Successful biometric sign-in (${methodLabel})`,
    ipAddress,
    userAgent,
    loginTime: new Date(),
  });
  void prisma.$executeRaw`UPDATE "User" SET last_login_at = NOW() WHERE id = ${user.id}`.catch(() => {});

  const response = NextResponse.json(
    {
      ok: true,
      userId: user.id,
      tenantId: userTenant.tenantId,
      biometricMethod: methodLabel,
      user: {
        id: user.id,
        driverId: linkedDriverId,
        username: user.username,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        roleCode: resolvedRoleCode,
        roleName: effectiveRole?.name ?? userTenant.role.name,
        effectiveRoleId: effectiveRole?.id ?? null,
        isTenantOverride: effectiveRole?.isOverride ?? false,
        originalRoleCode: userTenant.role.code,
      },
      tenant: {
        id: userTenant.tenant.id,
        name: userTenant.tenant.name,
        code: userTenant.tenant.code,
        plan,
        defaultLanguage: userTenant.tenant.defaultLanguage ?? 'en',
        enabledModules,
      },
      permissions: [...new Set(permissions)],
      availableTenants: userTenants.map((ut) => ({
        id: ut.tenant.id,
        name: ut.tenant.name,
        code: ut.tenant.code,
      })),
      backendToken,
      sessionToken,
      driverSessionToken,
    },
    { status: 200, headers: BIOMETRIC_NO_STORE_HEADERS },
  );

  response.cookies.set('xl-session', sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 86_400,
    path: '/',
  });

  if (driverSessionToken) {
    response.cookies.set('xl-driver-session', driverSessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 86_400,
      path: '/',
    });
  } else {
    response.cookies.set('xl-driver-session', '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 0,
      path: '/',
    });
  }

  return response;
}
