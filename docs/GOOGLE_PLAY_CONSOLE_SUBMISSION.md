# Google Play Console Submission Packet — Fleet360 Driver & Field Technician

Use this ready-to-paste submission kit to publish **Fleet360 Driver** (`com.fleet360.driver`) and **Fleet360 Field Technician** (`com.fleet360.technician`) to Google Play Console.

---

## 1. Verified Release App Bundles (`.aab`) Ready to Upload

Location on release workstation: `c:\Dev\Fleet360\dist-release\`

| App | Package Name | Target SDK | 16 KB Page-Size | Bundle File |
|---|---|---|---|---|
| **Fleet360 Driver** | `com.fleet360.driver` | **API 36 (Android 16)** | Compliant (0 misaligned `.so`) | `Fleet360-Driver-v1.2.6-release.aab` (`versionCode 28`) |
| **Fleet360 Field Technician** | `com.fleet360.technician` | **API 36 (Android 16)** | Compliant (0 misaligned `.so`) | `Fleet360-Technician-v1.2.4-release.aab` (`versionCode 25`) |

Store Graphics (exact Google Play dimensions) in `c:\Dev\Fleet360\dist-release\play-store-assets\`:
- `driver-icon-512.png` (`512 × 512` PNG) & `driver-feature-1024x500.png` (`1024 × 500` PNG)
- `technician-icon-512.png` (`512 × 512` PNG) & `technician-feature-1024x500.png` (`1024 × 500` PNG)

---

## 2. Public Compliance URLs (Live & Unauthenticated HTTP 200)

- **Privacy Policy URL**: `https://fleet360-app-production.up.railway.app/privacy`
- **Account Deletion URL** *(Data Safety form)*: `https://fleet360-app-production.up.railway.app/account-deletion`
- **Support / Developer Contact Email**: `support@fleet360.ae` (or `privacy@fleet360.ae`)

---

## 3. Store Listing Copy (Ready to Paste)

### App A — Fleet360 Driver (`com.fleet360.driver`)
- **App Name**: `Fleet360 Driver`
- **Category**: `Business` (or `Maps & Navigation`)
- **Short Description** *(78 / 80 chars)*:
  `Port container drayage, live GPS dispatch, ePOD & ramp ETC for Fleet360 fleets`
- **Full Description**:
  ```text
  Fleet360 Driver (LogiXL-Connect) is the official enterprise companion app for commercial drayage, logistics, and fleet drivers operating on the Fleet360 platform.

  KEY CAPABILITIES
  • My Jobs (Active & History): View assigned L1 import deliveries, L2 empty returns, and street-turn jobs with single-tap stage progression.
  • 1-Tap Ramp Offload ETC: Broadcast expected offload completion windows (1/2/3/4 hours) directly to dispatchers and consignees.
  • Live GPS Telemetry & Geofencing: Automatic online duty presence on sign-in with real-time corridor tracking and automated terminal/warehouse arrival detection.
  • Electronic Proof of Delivery (ePOD) & Expenses: Capture delivery photos, consignee e-signatures, gate passes, and expense receipts in seconds.
  • Turn-by-Turn Navigation: Launch Google Maps routing directly from any job card.
  • Hardware Biometric Sign-In: Fast, secure Fingerprint / Face Unlock backed by AndroidKeyStore.
  • Instant Dispatch Push Alerts: Real-time FCM notifications for new assignments, token updates, and dispatch instructions.
  • Enterprise Governance: Completed jobs are automatically locked read-only to protect audit integrity, with all timestamps standardized to UAE Abu Dhabi time (UTC+4:00).

  NOTE: Requires an active Fleet360 corporate tenant account provisioned by your fleet operator.
  ```

### App B — Fleet360 Field Technician (`com.fleet360.technician`)
- **App Name**: `Fleet360 Field Technician`
- **Category**: `Business` (or `Productivity`)
- **Short Description** *(79 / 80 chars)*:
  `Offline-first FSM app for HVAC, MEP & FM field technicians with e-Sign FSR PDFs`
- **Full Description**:
  ```text
  Fleet360 Field Technician is the official enterprise Field Service Management (FSM) mobile application for HVAC, MEP, Electrical, and Facilities Management teams running on Fleet360.

  KEY CAPABILITIES
  • Offline-First Sync: Built-in IndexedDB job cache and photo queue keep technicians productive in basements, plant rooms, and low-signal sites.
  • 250 m GPS Geofenced Check-In & Live Dispatch: Automatic on-duty GPS heartbeat for closest-technician routing and verified on-site arrivals.
  • QR, Barcode & NFC/RFID Asset Scanning: Instantly identify site equipment, service history, and AMC warranty entitlements.
  • Digital SOP Checklists & Van Stock: Complete mandatory safety/inspection checklists and record spare-part consumption directly against work orders.
  • Dual e-Sign Field Service Reports (FSR): Capture before/after site photos plus technician and customer signatures to auto-generate branded FSR PDFs.
  • Multilingual RTL Support: Full English, Arabic, and Urdu interface support.
  • Hardware Biometric Sign-In & Instant FCM Push: Fast Fingerprint / Face Unlock login and instant dispatch alerts.
  • Audit-Grade Completion Lock: Completed jobs lock automatically from post-completion edits, with Abu Dhabi (UTC+4:00) timestamps across app and FSR PDFs.

  NOTE: Requires an active Fleet360 corporate tenant account provisioned by your organization.
  ```

---

## 4. App Content & Policy Declarations (Play Console → Policy → App Content)

### A. Data Safety Form (Both Apps)
- **Does your app collect or share any required user data types?** → **Yes**
- **Is all of the user data collected by your app encrypted in transit?** → **Yes** (HTTPS/TLS)
- **Do you provide a way for users to request that their data is deleted?** → **Yes** → URL: `https://fleet360-app-production.up.railway.app/account-deletion`
- **Data Types Collected** *(Collected: Yes · Shared with third parties: No · Purpose: App functionality, Account management)*:
  - **Personal info**: Name, Email address, User IDs, Phone number
  - **Location**: Approximate location, Precise location *(required for dispatch, geofenced check-in, and corridor tracking)*
  - **Photos and videos**: Photos *(optional — user-captured ePOD, DVIR, and FSR evidence photos)*
  - **Device or other IDs**: Firebase Cloud Messaging (FCM) push token *(for dispatch alerts)*
- **Biometrics**: Not collected/transmitted (processed strictly locally via Android `BiometricPrompt` / `AndroidKeyStore`).

### B. Sensitive Permissions Declarations

1. **Location Permissions (`ACCESS_BACKGROUND_LOCATION`)**:
   - *Core functionality justification*:
     > Fleet360 is a B2B commercial fleet & field-service dispatch application. While a driver or technician is signed in on an active shift, continuous GPS telemetry (including when the screen is locked or Google Maps navigation is in the foreground) is required to update real-time fleet location on the tenant's live dispatch board, trigger automatic geofenced arrivals at port terminals / customer sites, compute live customer ETAs, and alert dispatchers to delays. A persistent Android foreground-service notification is displayed whenever tracking is active, and tracking stops immediately on sign-out.
   - *Tip*: Record a 30-second screen recording on an Android phone showing (1) login, (2) prominent location permission prompt, (3) foreground tracking notification while navigating, and (4) stopping on logout — upload that unlisted YouTube link in the Play Console Location Declaration form.

2. **Foreground Service Permissions (`FOREGROUND_SERVICE_LOCATION`, `FOREGROUND_SERVICE_DATA_SYNC`)**:
   - `location`: Powers live on-duty vehicle/technician GPS heartbeat and geofenced site check-in while the driver uses turn-by-turn navigation or works with the screen locked.
   - `dataSync`: Synchronizes offline-captured ePOD/FSR photos, SOP checklists, and job-stage transitions back to the Fleet360 dispatch server when cellular connectivity recovers.

3. **App Access (Restricted Login)**:
   - Select **"All or some functionality in my app is restricted"** and provide a dedicated **Google Play Reviewer Demo Account** (tenant code / email + password for a non-production sandbox tenant or demo driver/technician account) so Google's review team can sign in and test all screens.

4. **Advertising ID / Target Audience / Ads**:
   - Contains ads: **No**
   - Target age group: **18 and over** (Enterprise workforce tool)
   - Government app / News app / Financial features / Health: **No**

---

## 5. Step-by-Step Play Console Upload Sequence

1. Open **Google Play Console** → **All apps** → **Create app** (create two separate apps: `Fleet360 Driver` and `Fleet360 Field Technician`).
2. Complete **App Content** first (Privacy Policy URL, Data Safety, Ads, Target Audience, App Access, Location & Foreground Service declarations).
3. Complete **Main Store Listing** using the copy above and the PNG assets in `dist-release\play-store-assets\`.
4. Go to **Testing → Internal testing** → **Create new release**:
   - Accept **Google Play App Signing** (Google manages the final distribution key while validating uploads against your `fleet360-upload-keystore.jks`).
   - Upload `Fleet360-Driver-v1.2.6-release.aab` (for Driver) and `Fleet360-Technician-v1.2.4-release.aab` (for Technician).
   - Add release notes → **Next** → **Save & publish to Internal testing**.
5. **CRITICAL POST-UPLOAD STEP (Firebase FCM)**:
   - In Play Console, go to **Setup → App signing** for each app.
   - Copy Google Play's **App signing key certificate SHA-256** (and SHA-1).
   - Add that Play App Signing SHA-256 into **Firebase Console** (`fleet360-5aa58` → Project Settings → `com.fleet360.driver` & `com.fleet360.technician`) alongside your existing upload keystore SHA-256!
6. Add internal testers (email list) → install via the Play Store Internal Testing opt-in link → smoke-test → promote release to **Closed testing / Production**!
