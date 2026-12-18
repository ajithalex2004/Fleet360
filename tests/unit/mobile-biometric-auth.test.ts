import crypto from 'crypto';
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import {
  NATIVE_ANDROID_SPKI_PREFIX,
  generateBiometricChallenge,
  isNativeAndroidCredential,
  isUuid,
  isValidNativeKeyId,
  resolveWebAuthnRpConfig,
  verifyNativeAndroidSignature,
} from '@/lib/auth/biometric';
import { GET as statusGet } from '@/app/api/driver-app/auth/biometric/status/route';
import { POST as registerPost, DELETE as registerDelete } from '@/app/api/driver-app/auth/biometric/register/route';
import { POST as registerFinishPost } from '@/app/api/driver-app/auth/biometric/register/finish/route';
import { POST as loginStartPost } from '@/app/api/driver-app/auth/biometric/login/start/route';
import { POST as loginFinishPost } from '@/app/api/driver-app/auth/biometric/login/finish/route';

describe('Biometric crypto & Relying Party config', () => {
  it('verifies valid P-256 (secp256r1) Android Keystore ECDSA signatures and rejects tampering', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const spkiBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const storedKey = `${NATIVE_ANDROID_SPKI_PREFIX}${spkiBase64}`;
    const challenge = generateBiometricChallenge();

    const sig = crypto.sign('sha256', Buffer.from(challenge, 'utf8'), privateKey).toString('base64');

    expect(verifyNativeAndroidSignature(challenge, storedKey, sig)).toBe(true);
    expect(verifyNativeAndroidSignature(`${challenge}x`, storedKey, sig)).toBe(false);
    expect(verifyNativeAndroidSignature(challenge, storedKey, Buffer.from('forged').toString('base64'))).toBe(false);
  });

  it('rejects non-P-256 keys (e.g. P-384 and RSA) for native Android biometric signatures', () => {
    const challenge = generateBiometricChallenge();
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const p384Spki = `${NATIVE_ANDROID_SPKI_PREFIX}${p384.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`;
    const p384Sig = crypto.sign('sha256', Buffer.from(challenge, 'utf8'), p384.privateKey).toString('base64');
    expect(verifyNativeAndroidSignature(challenge, p384Spki, p384Sig)).toBe(false);

    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaSpki = `${NATIVE_ANDROID_SPKI_PREFIX}${rsa.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`;
    const rsaSig = crypto.sign('sha256', Buffer.from(challenge, 'utf8'), rsa.privateKey).toString('base64');
    expect(verifyNativeAndroidSignature(challenge, rsaSpki, rsaSig)).toBe(false);
  });

  it('derives dynamic WebAuthn RP ID & allowlisted origins from Railway / custom domain headers without trusting foreign origins', () => {
    const req = new NextRequest('https://fleet360-app-production.up.railway.app/api/driver-app/auth/biometric/register', {
      headers: {
        'x-forwarded-host': 'fleet360-app-production.up.railway.app',
        'x-forwarded-proto': 'https',
        origin: 'https://evil.attacker.example',
      },
    });
    const cfg = resolveWebAuthnRpConfig(req, 'Fleet360 Field Technician');
    expect(cfg.rpID).toBe('fleet360-app-production.up.railway.app');
    expect(cfg.rpName).toBe('Fleet360 Field Technician');
    expect(cfg.expectedOrigins).toContain('https://fleet360-app-production.up.railway.app');
    expect(cfg.expectedOrigins).not.toContain('https://evil.attacker.example');
  });

  it('validates UUIDs, native key IDs, and transport detection helpers', () => {
    expect(isUuid('f7f3d0ea-382d-4778-ac35-03a2153fd982')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isValidNativeKeyId('f360_bio_0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isValidNativeKeyId('short')).toBe(false);
    expect(isValidNativeKeyId('bad key with spaces!')).toBe(false);
    expect(isNativeAndroidCredential(['android-keystore'])).toBe(true);
    expect(isNativeAndroidCredential(['internal'], 'spki:AAAA')).toBe(true);
    expect(isNativeAndroidCredential(['internal'], 'pQECAyYgASFY')).toBe(false);
  });
});

describe('Biometric API route auth & validation guards', () => {
  it('GET /status returns static false metadata when unauthenticated', async () => {
    const req = new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/status');
    const res = await statusGet(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.hasSession).toBe(false);
    expect(json.hasBiometricRegistered).toBe(false);
    expect(json.devices).toEqual([]);
  });

  it('POST and DELETE /register require a valid authenticated session (401)', async () => {
    const postRes = await registerPost(
      new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'native-android' }),
      }),
    );
    expect(postRes.status).toBe(401);

    const delRes = await registerDelete(
      new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/register', {
        method: 'DELETE',
      }),
    );
    expect(delRes.status).toBe(401);
  });

  it('POST /register/finish requires a valid authenticated session (401)', async () => {
    const res = await registerFinishPost(
      new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/register/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'native-android', keyId: 'f360_bio_0123456789abcdef' }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it('POST /login/start validates missing username (400)', async () => {
    const res = await loginStartPost(
      new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(400);
  });

  it('POST /login/finish rejects non-UUID userId with 400 before touching the database', async () => {
    const res = await loginFinishPost(
      new NextRequest('https://fleet360.ae/api/driver-app/auth/biometric/login/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'native-android', userId: 'not-a-uuid' }),
      }),
    );
    expect(res.status).toBe(400);
  });
});
