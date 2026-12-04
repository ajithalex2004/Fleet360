export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/biometric/login/start/route.ts
 *
 * Pre-login biometric authentication challenge initiation.
 * Works for Drivers, Field Technicians, and Staff users across both:
 *  - Standard W3C WebAuthn Passkeys (browser PWA)
 *  - Native Android Keystore ECDSA P-256 (`mode: 'native-android'`)
 */

import { NextRequest, NextResponse } from 'next/server';
import { withPlatformAdmin } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import { trustedClientIp } from '@/lib/auth/setup-bootstrap';
import { consumeLoginAttempt } from '@/lib/auth/auth-rate-limit';
import {
  BIOMETRIC_NO_STORE_HEADERS,
  findUserByLoginIdentifier,
  generateBiometricChallenge,
  isNativeAndroidCredential,
  resolveWebAuthnRpConfig,
} from '@/lib/auth/biometric';

export async function POST(req: NextRequest) {
  const bodyRaw = (await req.json().catch(() => ({}))) as {
    username?: string;
    email?: string;
    mode?: 'webauthn' | 'native-android' | 'auto';
  };
  const body = stripTenantOwnershipFields(bodyRaw ?? {});
  const identifier = (body?.username || body?.email || '').trim();
  if (!identifier) {
    return NextResponse.json(
      { error: 'username required' },
      { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const ipAddress = trustedClientIp(req);
  const rateCheck = await consumeLoginAttempt(ipAddress, `bio:${identifier.toLowerCase()}`);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: `Too many biometric attempts. Retry after ${rateCheck.retryAfterSec}s.` },
      {
        status: 429,
        headers: { ...BIOMETRIC_NO_STORE_HEADERS, 'Retry-After': String(rateCheck.retryAfterSec) },
      },
    );
  }

  const requestedMode = body?.mode === 'native-android' || body?.mode === 'webauthn' ? body.mode : 'auto';

  return withPlatformAdmin(prisma, async (tx) => {
    const user = await findUserByLoginIdentifier(tx, identifier);
    if (!user || !user.isActive) {
      return NextResponse.json(
        { error: 'account not found or no biometric registered' },
        { status: 404, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const credentials = await tx.$queryRaw<
      Array<{ id: string; transports: string[] | null; public_key: string }>
    >`
      SELECT id, transports, public_key FROM webauthn_credentials
      WHERE user_id = ${user.id}::uuid
      ORDER BY last_used_at DESC NULLS LAST, created_at DESC
    `;

    if (credentials.length === 0) {
      return NextResponse.json(
        { error: 'no biometric registered' },
        { status: 404, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const nativeCreds = credentials.filter((c) => isNativeAndroidCredential(c.transports, c.public_key));
    const webauthnCreds = credentials.filter((c) => !isNativeAndroidCredential(c.transports, c.public_key));

    if (requestedMode === 'native-android' || (requestedMode === 'auto' && webauthnCreds.length === 0 && nativeCreds.length > 0)) {
      if (nativeCreds.length === 0) {
        return NextResponse.json(
          { error: 'no native biometric registered on this device' },
          { status: 404, headers: BIOMETRIC_NO_STORE_HEADERS },
        );
      }

      const challenge = generateBiometricChallenge();
      await tx.$executeRaw`
        INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at)
        VALUES (${challenge}, ${user.id}::uuid, 'login', NOW() + INTERVAL '2 minutes')
      `;

      return NextResponse.json(
        {
          mode: 'native-android',
          challenge,
          userId: user.id,
          driverId: user.id,
          nativeCredentialIds: nativeCreds.map((c) => c.id),
        },
        { headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    if (webauthnCreds.length === 0) {
      return NextResponse.json(
        { error: 'no webauthn biometric registered for this browser' },
        { status: 404, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const { rpID } = resolveWebAuthnRpConfig(req);
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: webauthnCreds.map((c) => ({ id: c.id })),
    });

    await tx.$executeRaw`
      INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at)
      VALUES (${options.challenge}, ${user.id}::uuid, 'login', NOW() + INTERVAL '2 minutes')
    `;

    return NextResponse.json(
      {
        ...options,
        mode: 'webauthn',
        userId: user.id,
        driverId: user.id,
        nativeCredentialIds: nativeCreds.map((c) => c.id),
      },
      { headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  });
}
