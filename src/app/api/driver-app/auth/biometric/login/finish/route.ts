export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/biometric/login/finish/route.ts
 *
 * Pre-login biometric assertion verification and session issuance.
 * Supports BOTH:
 *  - Standard W3C WebAuthn Passkeys (`verifyAuthenticationResponse`)
 *  - Native Android Keystore ECDSA P-256 (`verifyNativeAndroidSignature`)
 *
 * On cryptographic verification, consumes the single-use challenge, increments
 * the anti-replay counter, and issues full Fleet360 sessions (`xl-session`,
 * optional `xl-driver-session`, and Go `backendToken`) for Drivers, Field
 * Technicians, and Staff users alike.
 */

import { NextRequest, NextResponse } from 'next/server';
import { withPlatformAdmin } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import { trustedClientIp } from '@/lib/auth/setup-bootstrap';
import {
  clearLoginFailures,
  consumeLoginAttempt,
  releaseLoginIpSlotOnSuccess,
} from '@/lib/auth/auth-rate-limit';
import {
  BIOMETRIC_NO_STORE_HEADERS,
  isNativeAndroidCredential,
  isUuid,
  isValidNativeKeyId,
  issueFullBiometricSessionResponse,
  resolveWebAuthnRpConfig,
  verifyNativeAndroidSignature,
  type CanonicalBiometricUser,
} from '@/lib/auth/biometric';

export async function POST(req: NextRequest) {
  const bodyRaw = (await req.json().catch(() => ({}))) as {
    mode?: 'webauthn' | 'native-android';
    response?: { id?: string } & Record<string, unknown>;
    userId?: string;
    driverId?: string;
    keyId?: string;
    signature?: string;
    signatureBase64?: string;
    tenantId?: string;
  };
  const body = stripTenantOwnershipFields(bodyRaw ?? {});
  const mode = body?.mode === 'native-android' ? 'native-android' : 'webauthn';
  const targetUserId = (body?.userId || body?.driverId || '').trim();

  if (!isUuid(targetUserId)) {
    return NextResponse.json(
      { error: 'valid userId/driverId required' },
      { status: 400, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const ipAddress = trustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || '';
  const rateCheck = await consumeLoginAttempt(ipAddress, `bio_finish:${targetUserId}`);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: `Too many biometric login attempts. Retry after ${rateCheck.retryAfterSec}s.` },
      {
        status: 429,
        headers: { ...BIOMETRIC_NO_STORE_HEADERS, 'Retry-After': String(rateCheck.retryAfterSec) },
      },
    );
  }

  const verifiedResult = await withPlatformAdmin(prisma, async (tx): Promise<
    | { ok: true; user: CanonicalBiometricUser; preferredTenantId: string; methodLabel: 'WEBAUTHN' | 'ANDROID_KEYSTORE' }
    | { ok: false; status: number; error: string }
  > => {
    const challenges = await tx.$queryRaw<Array<{ challenge: string; user_id: string }>>`
      SELECT challenge, user_id FROM webauthn_challenges
      WHERE user_id = ${targetUserId}::uuid
        AND kind = 'login'
        AND expires_at > NOW()
      ORDER BY created_at DESC LIMIT 1
    `;
    const expectedChallengeRow = challenges[0];
    if (!expectedChallengeRow) {
      return { ok: false, status: 400, error: 'no active challenge in flight' };
    }

    const user = await tx.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        employeeId: true,
        userType: true,
        isActive: true,
      },
    });
    if (!user || !user.isActive) {
      return { ok: false, status: 401, error: 'account disabled or not found' };
    }

    if (mode === 'native-android') {
      const keyId = typeof body?.keyId === 'string' ? body.keyId.trim() : '';
      const signatureBase64 = (
        (typeof body?.signatureBase64 === 'string' && body.signatureBase64.trim()) ||
        (typeof body?.signature === 'string' && body.signature.trim()) ||
        ''
      );
      if (!isValidNativeKeyId(keyId) || !signatureBase64) {
        return { ok: false, status: 400, error: 'keyId and signature required' };
      }

      const credRows = await tx.$queryRaw<
        Array<{
          id: string;
          user_id: string;
          tenant_id: string;
          public_key: string;
          counter: bigint | number;
          transports: string[] | null;
        }>
      >`
        SELECT id, user_id, tenant_id, public_key, counter, transports
        FROM webauthn_credentials
        WHERE id = ${keyId} AND user_id = ${targetUserId}::uuid
        LIMIT 1
      `;
      const cred = credRows[0];
      if (!cred || !isNativeAndroidCredential(cred.transports, cred.public_key)) {
        return { ok: false, status: 400, error: 'unknown native biometric credential' };
      }

      const valid = verifyNativeAndroidSignature(
        expectedChallengeRow.challenge,
        cred.public_key,
        signatureBase64,
      );
      if (!valid) {
        return { ok: false, status: 400, error: 'native biometric verification failed' };
      }

      await tx.$executeRaw`
        UPDATE webauthn_credentials
        SET counter = counter + 1, last_used_at = NOW()
        WHERE id = ${cred.id}
      `;
      await tx.$executeRaw`
        DELETE FROM webauthn_challenges
        WHERE user_id = ${targetUserId}::uuid AND kind = 'login'
      `;

      return {
        ok: true,
        user,
        preferredTenantId: cred.tenant_id,
        methodLabel: 'ANDROID_KEYSTORE',
      };
    }

    if (!body?.response || typeof body.response.id !== 'string' || !body.response.id) {
      return { ok: false, status: 400, error: 'response + userId required' };
    }

    const credRows = await tx.$queryRaw<
      Array<{
        id: string;
        user_id: string;
        tenant_id: string;
        public_key: string;
        counter: bigint | number;
        transports: string[] | null;
      }>
    >`
      SELECT id, user_id, tenant_id, public_key, counter, transports
      FROM webauthn_credentials
      WHERE id = ${body.response.id} AND user_id = ${targetUserId}::uuid
      LIMIT 1
    `;
    const cred = credRows[0];
    if (!cred || isNativeAndroidCredential(cred.transports, cred.public_key)) {
      return { ok: false, status: 400, error: 'unknown credential' };
    }

    const { rpID, expectedOrigins } = resolveWebAuthnRpConfig(req);

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: body.response as unknown as Parameters<typeof verifyAuthenticationResponse>[0]['response'],
        expectedChallenge: expectedChallengeRow.challenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
        authenticator: {
          credentialID: cred.id,
          credentialPublicKey: Buffer.from(cred.public_key, 'base64'),
          counter: Number(cred.counter),
        },
        requireUserVerification: true,
      });
    } catch (e) {
      return {
        ok: false,
        status: 400,
        error: `verification failed: ${e instanceof Error ? e.message : String(e)}`,
      };
    }

    if (!verification.verified) {
      return { ok: false, status: 400, error: 'verification failed' };
    }

    await tx.$executeRaw`
      UPDATE webauthn_credentials
      SET counter = ${verification.authenticationInfo.newCounter}, last_used_at = NOW()
      WHERE id = ${cred.id}
    `;
    await tx.$executeRaw`
      DELETE FROM webauthn_challenges
      WHERE user_id = ${targetUserId}::uuid AND kind = 'login'
    `;

    return {
      ok: true,
      user,
      preferredTenantId: cred.tenant_id,
      methodLabel: 'WEBAUTHN',
    };
  });

  if (!verifiedResult.ok) {
    return NextResponse.json(
      { error: verifiedResult.error },
      { status: verifiedResult.status, headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  const response = await issueFullBiometricSessionResponse({
    user: verifiedResult.user,
    preferredTenantId: verifiedResult.preferredTenantId,
    ipAddress,
    userAgent,
    methodLabel: verifiedResult.methodLabel,
  });

  if (response.status === 200) {
    await clearLoginFailures(ipAddress, `bio:${verifiedResult.user.email.toLowerCase()}`, verifiedResult.user.id);
    await clearLoginFailures(ipAddress, `bio_finish:${targetUserId}`, verifiedResult.user.id);
    await releaseLoginIpSlotOnSuccess(ipAddress);
  }

  return response;
}
