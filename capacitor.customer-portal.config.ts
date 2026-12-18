/**
 * Capacitor configuration for the Fleet360 Customer Portal Android/iOS mobile app.
 *
 * Wraps the live production Customer Portal (`/customer-portal`) in a native
 * Capacitor shell with camera access (fault photo uploads), native status bar,
 * splash screen, and HTTPS-only transport (`cleartext: false`).
 *
 * Build the Android APK (or Play Store AAB) with:
 *   npm run apk:customer:debug
 *   npm run apk:customer:release
 *   npm run apk:customer:bundle
 *
 * Override the target server URL via `CAP_CUSTOMER_PORTAL_URL` (for staging or
 * white-label custom domains).
 */
import type { CapacitorConfig } from '@capacitor/cli';

const serverUrl =
  process.env.CAP_CUSTOMER_PORTAL_URL?.trim() ||
  'https://fleet360-app-production.up.railway.app/customer-portal';

const config: CapacitorConfig = {
  appId: 'com.fleet360.customerportal',
  appName: 'Fleet360 Customer Portal',
  webDir: 'out/driver',
  backgroundColor: '#0F172A',
  server: {
    url: serverUrl,
    androidScheme: 'https',
    cleartext: false,
    allowNavigation: [
      'fleet360-app-production.up.railway.app',
      '*.fleet360.ae',
      'fleet360.ae',
    ],
  },
  plugins: {
    Camera: {},
    SplashScreen: {
      launchShowDuration: 600,
      backgroundColor: '#0F172A',
      androidSplashResourceName: 'splash',
      iosContentMode: 'cover',
      showSpinner: true,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#2563EB',
    },
    Keyboard: {
      resize: 'body',
      resizeOnFullScreen: true,
    },
  },
};

export default config;
