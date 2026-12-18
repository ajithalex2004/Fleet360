# Fleet360 Customer Portal — Mobile App Guide (PWA & Android APK)

The Fleet360 Customer Portal (`/customer-portal`) supports **both** an instant installable Progressive Web App (Android & iOS) and a native Capacitor Android `.apk` / Play Store `.aab` package.

---

## Option 1: Installable Mobile App (PWA — Android & iOS)

Customers can install the portal straight to their phone home screen with zero App Store wait:

1. Enable **Field Services** (and/or **Transport Services**) for the customer in **Customer Management → Customer Portal Access** (`/customer-mgmt/portal-access`) and invite the customer's email address.
2. Customer opens their 7-day setup link (`/customer-portal/setup`), sets a password, and signs in at `/customer-portal/login`.
3. Tap **Install App** in the Customer Portal header:
   - **Android (Chrome / Edge):** Triggers the native install sheet and places the **Customer Portal** icon on the home screen (full-screen standalone mode with bottom tab bar).
   - **iOS (Safari):** Opens the 2-step guide (*Share → Add to Home Screen*).

Key PWA files:
- Manifest: `public/manifest-customer-portal.json` (`start_url: "/customer-portal"`, `display: "standalone"`, app shortcuts for **New Service Request** & **Active Requests**)
- Scoped Service Worker: `public/customer-portal-sw.js` (scoped to `/customer-portal`; never caches `/_next/` or `/api/` so updates and live ETA stay fresh)
- Mobile Shell: `src/app/customer-portal/portal-shell.tsx` (thumb-friendly bottom navigation bar + install prompt)

---

## Option 2: Native Android APK / Play Store AAB (Capacitor)

The Capacitor config lives in `capacitor.customer-portal.config.ts` (`com.fleet360.customerportal`, `cleartext: false`, `androidScheme: 'https'`) and compiles cleanly via `scripts/build-customer-portal-apk.ps1` without disturbing the Driver App Android project defaults.

### Prerequisites
- JDK 17+ (or Android Studio JBR 21, auto-detected by the script)
- Android SDK installed (set `ANDROID_HOME` or `android/local.properties`)
- For signed release builds: release keystore configured for Gradle (`android/keystore.properties`)

### Build Commands
```powershell
# Debug APK (instant sideload test on any Android device)
npm run apk:customer:debug

# Signed Release APK (outputs Fleet360-CustomerPortal.apk + dist-release/)
npm run apk:customer:release

# Signed Release APK + Google Play Store AAB bundle
npm run apk:customer:bundle
```

### White-Label Tenant / Customer Build Example (Full Icon, Splash, Theme Color & In-App Branding)
```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-customer-portal-apk.ps1 `
  -BuildType release `
  -VersionName "1.0.0" `
  -VersionCode 1 `
  -AppId "com.exlsolutions.customerportal" `
  -AppName "EXL Solutions Customer Portal" `
  -ShortName "EXL Portal" `
  -OutputSlug "EXL-CustomerPortal" `
  -IconPath "C:\path\to\exl-logo.png" `
  -ThemeColor "#0F766E" `
  -IconBgColor "#FFFFFF" `
  -BackgroundColor "#0F172A" `
  -BrandLogoUrl "https://fleet360-app-production.up.railway.app/logo-exl.png" `
  -Bundle
```

What `-IconPath` / `-ThemeColor` automatically generates (via `scripts/generate-android-brand-assets.mjs` using `sharp`, then cleanly restores defaults after build):
- All 5 Android densities (`mdpi`–`xxxhdpi`) for `ic_launcher.png`, `ic_launcher_round.png`, and adaptive `ic_launcher_foreground.png` (safe-zone padded).
- Adaptive icon background color (`values/ic_launcher_background.xml`) and Android `StatusBar` color (`-ThemeColor`).
- Portrait and landscape splash screens across all densities (`drawable-*`) centered on `-BackgroundColor` (or using `-SplashPath` if supplied).
- In-app login screen, header logo, Install App button, and mobile bottom navigation bar automatically adopt `brandName`, `brandColor`, and `brandLogo` (persisted in `localStorage` across routes).

### White-Labeled PWA Shareable Link (No APK Needed)
Share a branded URL directly with any customer — both Android and iOS browsers persist the branding automatically:
```text
https://fleet360-app-production.up.railway.app/customer-portal/login?brandName=EXL+Solutions+Portal&brandColor=%230F766E&brandLogo=%2Flogo-fleet360.png
```
*(Append `?brandReset=1` to clear cached white-label branding.)*
