# Fleet360 Android Play Store & MDM Release Signing Guide

Fleet360 ships two Android applications built from the shared Capacitor Android shell:

| App | Application ID | Primary Distribution |
|---|---|---|
| **Fleet360 Driver** (`LogiXL-Connect`) | `com.fleet360.driver` | Google Play Store (`.aab`) + Managed MDM / Sideload (`.apk`) |
| **Fleet360 Field Technician** (`Fleet360 Tech`) | `com.fleet360.technician` | Google Play Store (`.aab`) + Managed MDM / Sideload (`.apk`) |

---

## 1. Security Model (Zero Secrets in Git)

- Keystores (`*.jks`, `*.keystore`, `*.p12`), credential files (`keystore.properties`, `android/keystore.properties`), and release bundles (`*.aab`, `/dist-release/`) are **strictly gitignored**.
- `android/app/build.gradle` resolves signing credentials strictly from:
  1. **Environment variables** (recommended for CI/CD runners):
     - `FLEET360_RELEASE_STORE_FILE`
     - `FLEET360_RELEASE_STORE_PASSWORD`
     - `FLEET360_RELEASE_KEY_ALIAS`
     - `FLEET360_RELEASE_KEY_PASSWORD`
  2. **Local gitignored `android/keystore.properties`** (for developer release builds).
- A Gradle task-graph guard (`gradle.taskGraph.whenReady`) **fails fast** if `assembleRelease` or `bundleRelease` is invoked without release signing configured — preventing accidental unsigned or debug-signed release artifacts.

---

## 2. First-Time Release Keystore Generation

Run once on a trusted release workstation:

```powershell
.\scripts\generate-android-keystore.ps1
```

What it does:
1. Creates a **2048-bit RSA PKCS12** upload keystore (`SHA256withRSA`, 10,000-day validity) **outside the git repository** at `$HOME\.fleet360-signing\fleet360-upload-keystore.jks`.
2. Generates a cryptographically random 32-character password and writes it ONLY to gitignored `android\keystore.properties` and `$HOME\.fleet360-signing\keystore.properties` (never printed to stdout).
3. Prints the public **SHA-1** and **SHA-256** certificate fingerprints needed for Google Play App Signing and Firebase Console (`google-services.json` / FCM).

> **CRITICAL BACKUP REQUIREMENT:** Immediately back up `$HOME\.fleet360-signing\fleet360-upload-keystore.jks` and `$HOME\.fleet360-signing\keystore.properties` into your corporate password manager / offline vault. Losing the release keystore prevents pushing updates to existing MDM-installed apps (Google Play App Signing can reset an upload key, but direct MDM sideloading requires the original certificate).

---

## 3. Building Signed Play Store `.aab` & MDM Release `.apk`

Build **both** apps (`.aab` + `.apk`) with automatic `apksigner` (v1/v2/v3) & `jarsigner` cryptographic verification:

```powershell
.\scripts\build-android-release.ps1 `
  -App both `
  -DriverVersionName "1.2.5" -DriverVersionCode 27 `
  -TechnicianVersionName "1.2.3" -TechnicianVersionCode 24
```

Artifacts are written to gitignored `dist-release/`:
- `dist-release/Fleet360-Driver-v<ver>-release.aab` → **Upload to Google Play Console**
- `dist-release/Fleet360-Driver-v<ver>-release.apk` → **Distribute via MDM / Intune / GitHub Releases**
- `dist-release/Fleet360-Technician-v<ver>-release.aab` → **Upload to Google Play Console**
- `dist-release/Fleet360-Technician-v<ver>-release.apk` → **Distribute via MDM / Intune / GitHub Releases**

The build script automatically blocks any artifact signed with `CN=Android Debug`.

---

## 4. Google Play Console & Firebase Checklist

1. **Google Play App Signing**: Opt into Play App Signing when uploading the first `.aab` for `com.fleet360.driver` and `com.fleet360.technician`. Google Play signs end-user APKs with its Play-managed app signing key while validating uploads against your upload keystore.
2. **Firebase Console (FCM Push)**: Register both the **upload certificate SHA-256** (for MDM/release APK testing) AND Google Play's **App Signing certificate SHA-256** in Firebase Project Settings, then download updated `google-services.json` into gitignored `android/app/google-services.json` before release builds.
3. **Migrating Existing Field Devices from Legacy Debug-Signed APKs**:
   - Android enforces identical signing certificates for in-place upgrades.
   - Devices currently running an older **debug-signed** APK (`v1.2.4` Driver or `v1.2.2` Technician) must **uninstall the debug APK once** before installing the release-signed APK or Play Store build. All subsequent release updates upgrade seamlessly in place.
