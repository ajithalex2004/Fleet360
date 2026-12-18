export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/biometric/register/finish/route.ts
 *
 * Finish biometric enrollment for the currently signed-in user:
 *  - Standard WebAuthn: verifies attestation via `@simplewebauthn/server`
 *  - Native Android: verifies hardware Keystore ECDSA P-256 signature over the
 *    single-use server challenge before storing the SPKI public key
 */

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  BIOMETRIC_NO_STORE_HEADERS,
  NATIVE_ANDROID_SPKI_PREFIX,
  NATIVE_ANDROID_TRANSPORT,
  isValidNativeKeyId,
  resolveBiometricSession,
  resolveCanonicalUserForSession,
  resolveWebAuthnRpConfig,
  verifyNativeAndroidSignature,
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
    response?: unknown;
    name?: string;
    deviceName?: string;
    keyId?: string;
    publicKeySpkiBase64?: string;
    signatureBase64?: string;
  };
  const body = stripTenantOwnershipFields(bodyRaw ?? {});
  const mode = body?.mode === 'native-android' ? 'native-android' : 'webauthn';
  const deviceName = (
    (typeof body?.deviceName === 'string' && body.deviceName.trim()) ||
    (typeof body?.name === 'string' && body.name.trim()) ||
    `Device ${new Date().toISOString().slice(0, 10)}`
  ).slice(0, 100);

  return withTenantRls(prisma, session.tenantId, async (tx) => {
    const user = await resolveCanonicalUserForSession(tx, session);
    if (!user || !user.isActive) {
      return NextResponse.json(
        { error: 'active user session required' },
        { status: 401, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const challenges = await tx.$queryRaw<Array<{ challenge: string }>>`
      SELECT challenge FROM webauthn_challenges
      WHERE user_id = ${user.id}::uuid
        AND kind = 'register'
        AND expires_at > NOW()
      ORDER BY created_at DESC LIMIT 1
    `;
    const expectedChallenge = challenges[0]?.challenge;
    if (!expectedChallenge) {
      return NextResponse.json(
        { error: 'no active registration challenge in flight' },
        { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    if (mode === 'native-android') {
      const keyId = typeof body?.keyId === 'string' ? body.keyId.trim() : '';
      const publicKeySpkiBase64 =
        typeof body?.publicKeySpkiBase64 === 'string' ? body.publicKeySpkiBase64.trim() : '';
      const signatureBase64 =
        typeof body?.signatureBase64 === 'string' ? body.signatureBase64.trim() : '';

      if (!isValidNativeKeyId(keyId) || !publicKeySpkiBase64 || !signatureBase64) {
        return NextResponse.json(
          { error: 'keyId, publicKeySpkiBase64, and signatureBase64 required' },
          { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
        );
      }

      const storedPubKey = `${NATIVE_ANDROID_SPKI_PREFIX}${publicKeySpkiBase64}`;
      const verified = verifyNativeAndroidSignature(expectedChallenge, storedPubKey, signatureBase64);
      if (!verified) {
        return NextResponse.json(
          { error: 'native biometric key signature verification failed' },
          { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
        );
      }

      await tx.$executeRaw`
        INSERT INTO webauthn_credentials
          (id, user_id, tenant_id, public_key, counter, device_name, transports, last_used_at, created_at)
        VALUES
          (${keyId}, ${user.id}::uuid, ${session.tenantId}::uuid, ${storedPubKey}, 0, ${deviceName}, ARRAY[${NATIVE_ANDROID_TRANSPORT}]::text[], NOW(), NOW())
        ON CONFLICT (id) DO UPDATE SET
          public_key = EXCLUDED.public_key,
          device_name = EXCLUDED.device_name,
          transports = EXCLUDED.transports,
          last_used_at = NOW()
        WHERE webauthn_credentials.user_id = ${user.id}::uuid
          AND webauthn_credentials.tenant_id = ${session.tenantId}::uuid
      `;

      await tx.$executeRaw`
        DELETE FROM webauthn_challenges
        WHERE user_id = ${user.id}::uuid AND kind = 'register'
      `;

      return NextResponse.json(
        {
          ok: true,
          mode: 'native-android',
          credentialId: keyId,
          deviceName,
          email: user.email,
        },
        { headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    if (!body?.response) {
      return NextResponse.json(
        { error: 'response required' },
        { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const { rpID, expectedOrigins } = resolveWebAuthnRpConfig(req);

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
        expectedChallenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch (e) {
      return NextResponse.json(
        { error: `verification failed: ${e instanceof Error ? e.message : String(e)}` },
        { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    if (!verification.verified || !verification.registrationInfo) {
      return NextResponse.json(
        { error: 'verification failed' },
        { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const regInfo = verification.registrationInfo;
    const credentialId = regInfo.credentialID;
    const publicKey = Buffer.from(regInfo.credentialPublicKey).toString('base64');
    const counter = Number(regInfo.counter);

    await tx.$executeRaw`
      INSERT INTO webauthn_credentials
        (id, user_id, tenant_id, public_key, counter, device_name, transports, last_used_at, created_at)
      VALUES
        (${credentialId}, ${user.id}::uuid, ${session.tenantId}::uuid, ${publicKey}, ${counter}, ${deviceName}, ARRAY['internal']::text[], NOW(), NOW())
      ON CONFLICT (id) DO UPDATE SET
        counter = EXCLUDED.counter,
        device_name = EXCLUDED.device_name,
        last_used_at = NOW()
      WHERE webauthn_credentials.user_id = ${user.id}::uuid
        AND webauthn_credentials.tenant_id = ${session.tenantId}::uuid
    `;

    await tx.$executeRaw`
      DELETE FROM webauthn_challenges
      WHERE user_id = ${user.id}::uuid AND kind = 'register'
    `;

    return NextResponse.json(
      {
        ok: true,
        mode: 'webauthn',
        credentialId,
        deviceName,
        email: user.email,
      },
      { headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  });
}
