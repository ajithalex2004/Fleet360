export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/biometric/status/route.ts
 *
 * Returns biometric enrollment status for the currently signed-in user
 * (Driver App, Technician App, or Staff Web PWA).
 *
 * Auth:
 *  - Verifies durable session directly via `resolveBiometricSession(req)`
 *    (Bearer token, `xl-session`, or `xl-driver-session`).
 *  - Deliberately returns `{ hasSession: false, hasBiometricRegistered: false }`
 *    (HTTP 200) without touching tenant tables when unauthenticated so the
 *    mobile launcher can cleanly show its login screen with zero enumeration.
 */

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import {
  BIOMETRIC_NO_STORE_HEADERS,
  isNativeAndroidCredential,
  resolveBiometricSession,
  resolveCanonicalUserForSession,
} from '@/lib/auth/biometric';

export async function GET(req: NextRequest) {
  const session = await resolveBiometricSession(req);
  if (!session) {
    return NextResponse.json(
      {
        hasSession: false,
        hasBiometricRegistered: false,
        hasWebAuthn: false,
        hasNativeAndroid: false,
        credentialCount: 0,
        usernameHint: undefined,
        devices: [],
      },
      { headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  }

  return withTenantRls(prisma, session.tenantId, async (tx) => {
    const user = await resolveCanonicalUserForSession(tx, session);
    if (!user) {
      return NextResponse.json(
        {
          hasSession: true,
          hasBiometricRegistered: false,
          hasWebAuthn: false,
          hasNativeAndroid: false,
          credentialCount: 0,
          usernameHint: undefined,
          devices: [],
        },
        { headers: BIOMETRIC_NO_STORE_HEADERS },
      );
    }

    const creds = await tx.$queryRaw<
      Array<{
        id: string;
        device_name: string;
        transports: string[] | null;
        public_key: string;
        last_used_at: Date | null;
        created_at: Date;
      }>
    >`
      SELECT id, device_name, transports, public_key, last_used_at, created_at
      FROM webauthn_credentials
      WHERE user_id = ${user.id}::uuid
        AND tenant_id = ${session.tenantId}::uuid
      ORDER BY last_used_at DESC NULLS LAST, created_at DESC
    `;

    const devices = creds.map((c) => {
      const native = isNativeAndroidCredential(c.transports, c.public_key);
      return {
        id: c.id,
        deviceName: c.device_name,
        mode: native ? ('native-android' as const) : ('webauthn' as const),
        lastUsedAt: c.last_used_at ? c.last_used_at.toISOString() : null,
        createdAt: c.created_at.toISOString(),
      };
    });

    const hasNativeAndroid = devices.some((d) => d.mode === 'native-android');
    const hasWebAuthn = devices.some((d) => d.mode === 'webauthn');

    return NextResponse.json(
      {
        hasSession: true,
        hasBiometricRegistered: devices.length > 0,
        hasWebAuthn,
        hasNativeAndroid,
        credentialCount: devices.length,
        usernameHint: user.email,
        devices,
      },
      { headers: BIOMETRIC_NO_STORE_HEADERS },
    );
  });
}
