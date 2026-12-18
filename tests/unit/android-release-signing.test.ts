import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isPublicPath } from '@/lib/auth-route-policies';

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Android Play Store release signing (.aab / Release Keystore) governance', () => {
  it('blocks keystores, credential properties, AABs, and dist-release outputs in .gitignore', () => {
    const gitignore = readSrc('.gitignore');
    expect(gitignore).toContain('*.jks');
    expect(gitignore).toContain('*.keystore');
    expect(gitignore).toContain('*.p12');
    expect(gitignore).toContain('*.aab');
    expect(gitignore).toContain('keystore.properties');
    expect(gitignore).toContain('android/keystore.properties');
    expect(gitignore).toContain('/dist-release/');
  });

  it('release build.gradle template loads signing from env vars or keystore.properties and fails fast when missing', () => {
    const tpl = readSrc('scripts/templates/android-app-build.gradle.release.template');
    expect(tpl).toContain("System.getenv('FLEET360_RELEASE_STORE_FILE')");
    expect(tpl).toContain("System.getenv('FLEET360_RELEASE_STORE_PASSWORD')");
    expect(tpl).toContain("System.getenv('FLEET360_RELEASE_KEY_ALIAS')");
    expect(tpl).toContain("System.getenv('FLEET360_RELEASE_KEY_PASSWORD')");
    expect(tpl).toContain("rootProject.file('keystore.properties')");
    expect(tpl).toContain('signingConfigs {');
    expect(tpl).toContain('signingConfig signingConfigs.release');
    expect(tpl).toContain('enableV1Signing true');
    expect(tpl).toContain('enableV2Signing true');
    expect(tpl).toContain('enableV3Signing true');
    expect(tpl).toContain('gradle.taskGraph.whenReady');
    expect(tpl).toContain('throw new GradleException');
    // Must never embed literal passwords or debug signing in release buildType
    expect(tpl).not.toMatch(/storePassword\s+['"][^'"]+['"]/);
    expect(tpl).not.toMatch(/keyPassword\s+['"][^'"]+['"]/);
  });

  it('keystore generator refuses to write inside git repo and uses PKCS12 RSA-2048 SHA256withRSA', () => {
    const script = readSrc('scripts/generate-android-keystore.ps1');
    expect(script).toContain('-storetype PKCS12');
    expect(script).toContain('-keyalg RSA');
    expect(script).toContain('-keysize 2048');
    expect(script).toContain('-sigalg SHA256withRSA');
    expect(script).toContain('Refusing to create release keystore inside the git repository');
    expect(script).toContain('RandomNumberGenerator');
  });

  it('release build script builds both APK and AAB, verifies signatures, and blocks Android Debug certs', () => {
    const script = readSrc('scripts/build-android-release.ps1');
    expect(script).toContain(':app:assembleRelease');
    expect(script).toContain(':app:bundleRelease');
    expect(script).toContain('apksigner');
    expect(script).toContain('jarsigner');
    expect(script).toContain('CN=Android Debug');
    expect(script).toContain('Assert-ReleaseSignature');
  });

  it('Driver and Technician build scripts default to signed release builds and support -Bundle', () => {
    const driverScript = readSrc('scripts/build-driver-apk.ps1');
    const techScript = readSrc('scripts/build-technician-apk.ps1');
    for (const s of [driverScript, techScript]) {
      expect(s).toContain('[string]$BuildType = "release"');
      expect(s).toContain('[switch]$Bundle');
      expect(s).toContain(':app:assembleRelease');
      expect(s).toContain(':app:bundleRelease');
    }
  });

  it('enforces Google Play 16 KB page-size compliance (excludes 4 KB libsqlcipher.so) and public legal pages', () => {
    const tpl = readSrc('scripts/templates/android-app-build.gradle.release.template');
    expect(tpl).toContain("excludes += ['**/libsqlcipher.so']");

    const releaseScript = readSrc('scripts/build-android-release.ps1');
    expect(releaseScript).toContain('PLAY STORE 16 KB GUARD');

    // Google Play requires publicly accessible Privacy Policy & Account Deletion URLs
    expect(isPublicPath('/privacy')).toBe(true);
    expect(isPublicPath('/account-deletion')).toBe(true);

    const privacySrc = readSrc('src/app/privacy/page.tsx');
    expect(privacySrc).toContain('com.fleet360.driver');
    expect(privacySrc).toContain('com.fleet360.technician');
    expect(privacySrc).toContain('privacy@fleet360.ae');

    const deletionSrc = readSrc('src/app/account-deletion/page.tsx');
    expect(deletionSrc).toContain('com.fleet360.driver');
    expect(deletionSrc).toContain('com.fleet360.technician');
    expect(deletionSrc).toContain('privacy@fleet360.ae');
  });
});
