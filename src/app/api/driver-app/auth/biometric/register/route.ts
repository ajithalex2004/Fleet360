export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/biometric/register/route.ts
 *
 * POST: Begin registering a biometric credential for the currently signed-in
 *       user (Technician App, Driver App, or Web PWA). Supports both:
 *        - Standard W3C WebAuthn Passkeys (`mode: 'webauthn'`, default)
 *        - Native Android Keystore ECDSA P-256 (`mode: 'native-android'`)
 *
 * DELETE: Revoke one or all biometric credentials belonging to the caller.
 */

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { generateRegistrationOptions } from '@simplewebauthn/server';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  BIOMETRIC_NO_STORE_HEADERS,
  generateBiometricChallenge,
  isNativeAndroidCredential,
  resolveBiometricSession,
  resolveCanonicalUserForSession,
  resolveWebAuthnRpConfig,
} from '@/lib/auth/biometric';

export async function POST(req: NextRequest) {
  const session = await resolveBiometricSession(req);
  if (!session) {
    return NextResponse.json(
      { error: 'session required' },
      { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const bodyRaw = (await req.json().catch(() => ({}))) as {
    mode?: 'webauthn' | 'native-android';
    appName?: string;
  };
  const body = stripTenantOwnershipFields(bodyRaw ?? {});
  const mode = body?.mode === 'native-android' ? 'native-android' : 'webauthn';

  return withTenantRls(prisma, session.tenantId, async (tx) => {
    const user = await resolveCanonicalUserForSession(tx, session);
    if (!user || !user.isActive) {
      return NextResponse.json(
        { error: 'active user session required' },
        { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const displayName =
      [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
      user.username ||
      user.email;

    if (mode === 'native-android') {
      const challenge = generateBiometricChallenge();
      await tx.$executeRaw`
        INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at)
        VALUES (${challenge}, ${user.id}::uuid, 'register', NOW() + INTERVAL '2 minutes')
      `;
      return NextResponse.json(
        {
          mode: 'native-android',
          challenge,
          userId: user.id,
          userName: user.email,
          userDisplayName: displayName,
        },
        { headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const existing = await tx.$queryRaw<
      Array<{ id: string; transports: string[] | null; public_key: string }>
    >`
      SELECT id, transports, public_key FROM webauthn_credentials
      WHERE user_id = ${user.id}::uuid
        AND tenant_id = ${session.tenantId}::uuid
      ORDER BY created_at DESC
    `;

    const excludeCredentials = existing
      .filter((c) => !isNativeAndroidCredential(c.transports, c.public_key))
      .map((c) => ({ id: c.id }));

    const { rpID, rpName } = resolveWebAuthnRpConfig(req, body?.appName);

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userID: new TextEncoder().encode(user.id),
      userName: user.email,
      userDisplayName: displayName,
      timeout: 60_000,
      attestationType: 'none',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      excludeCredentials,
    });

    await tx.$executeRaw`
      INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at)
      VALUES (${options.challenge}, ${user.id}::uuid, 'register', NOW() + INTERVAL '2 minutes')
    `;

    return NextResponse.json(options, { headers: BIOMETRIC_NO_STORE_HEADERS });
  });
}

export async function DELETE(req: NextRequest) {
  const session = await resolveBiometricSession(req);
  if (!session) {
    return NextResponse.json(
      { error: 'session required' },
      { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const bodyRaw = (await req.json().catch(() => ({}))) as {
    credentialId?: string;
    all?: boolean;
  };
  const body = stripTenantOwnershipFields(bodyRaw ?? {});
  const credentialId =
    (typeof body?.credentialId === 'string' && body.credentialId.trim()) ||
    req.nextUrl.searchParams.get('credentialId')?.trim() ||
    null;

  return withTenantRls(prisma, session.tenantId, async (tx) => {
    const user = await resolveCanonicalUserForSession(tx, session);
    if (!user) {
      return NextResponse.json(
        { error: 'active user session required' },
        { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    let deletedCount = 0;
    if (credentialId && !body?.all) {
      deletedCount = Number(
        await tx.$executeRaw`
          DELETE FROM webauthn_credentials
          WHERE id = ${credentialId}
            AND user_id = ${user.id}::uuid
            AND tenant_id = ${session.tenantId}::uuid
        `,
      );
    } else {
      deletedCount = Number(
        await tx.$executeRaw`
          DELETE FROM webauthn_credentials
          WHERE user_id = ${user.id}::uuid
            AND tenant_id = ${session.tenantId}::uuid
        `,
      );
    }

    return NextResponse.json(
      { ok: true, deletedCount },
      { headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  });
}
