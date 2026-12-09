export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const DEFAULT_TECHNICIAN_APK_URL =
  'https://github.com/ajithalex2004/Fleet360/releases/download/technician-v1.2.5/Fleet360-Technician.apk';
const DEFAULT_DRIVER_APK_URL =
  'https://github.com/ajithalex2004/Fleet360/releases/download/driver-v1.2.10/Fleet360-Driver.apk';

function safeHttpsUrl(candidate: string | undefined, fallback?: string): string | null {
  for (const raw of [candidate, fallback]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:') return parsed.toString();
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

function redirectApk(hostedUrl: string): NextResponse {
  return new NextResponse(null, {
    status: 302,
    headers: {
      Location: hostedUrl,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const appType = (searchParams.get('app') || searchParams.get('type') || '').toLowerCase();

    if (appType === 'technician') {
      const publicTechApkPath = path.join(process.cwd(), 'public', 'Fleet360-Technician.apk');
      const rootTechApkPath = path.join(process.cwd(), 'Fleet360-Technician.apk');
      const candidates = [publicTechApkPath, rootTechApkPath].filter((p) => fs.existsSync(p));

      if (candidates.length > 0) {
        candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        const fileBuffer = fs.readFileSync(candidates[0]);
        return new NextResponse(fileBuffer, {
          headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            'Content-Disposition': 'attachment; filename="Fleet360-Technician.apk"',
            'Content-Length': String(fileBuffer.length),
            'Cache-Control': 'no-store, no-cache, must-revalidate',
          },
        });
      }

      const hostedUrl = safeHttpsUrl(process.env.TECHNICIAN_APK_DOWNLOAD_URL, DEFAULT_TECHNICIAN_APK_URL);
      if (hostedUrl) {
        return redirectApk(hostedUrl);
      }
      return NextResponse.json({ error: 'Technician APK binary not found' }, { status: 404 });
    }

    if (appType === 'driver') {
      const publicDriverApkPath = path.join(process.cwd(), 'public', 'Fleet360-Driver.apk');
      const rootDriverApkPath = path.join(process.cwd(), 'Fleet360-Driver.apk');
      const gradleReleaseOutputPath = path.join(process.cwd(), 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
      const gradleDebugOutputPath = path.join(process.cwd(), 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');

      const candidates = [publicDriverApkPath, rootDriverApkPath, gradleReleaseOutputPath, gradleDebugOutputPath].filter((p) => fs.existsSync(p));
      if (candidates.length === 0) {
        const hostedUrl = safeHttpsUrl(process.env.DRIVER_APK_DOWNLOAD_URL, DEFAULT_DRIVER_APK_URL);
        if (hostedUrl) {
          return redirectApk(hostedUrl);
        }
        return NextResponse.json({ error: 'Driver APK binary not found' }, { status: 404 });
      }

      // Pick the most recently modified APK binary
      candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      const resolved = candidates[0];

      const fileBuffer = fs.readFileSync(resolved);
      return new NextResponse(fileBuffer, {
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="Fleet360-Driver.apk"',
          'Content-Length': String(fileBuffer.length),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      });
    }

    const apkPath = path.join(process.cwd(), 'Fleet360 Booking App.apk');
    const fallbackPath = path.join(process.cwd(), 'public', 'Fleet360 Booking App.apk');

    const resolvedPath = fs.existsSync(apkPath) ? apkPath : fs.existsSync(fallbackPath) ? fallbackPath : null;

    if (!resolvedPath) {
      const hostedUrl = safeHttpsUrl(process.env.BOOKING_APK_DOWNLOAD_URL);
      if (hostedUrl) {
        return redirectApk(hostedUrl);
      }
      return NextResponse.json({ error: 'APK binary not found' }, { status: 404 });
    }

    const fileBuffer = fs.readFileSync(resolvedPath);

    return new NextResponse(fileBuffer, {
      headers: {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="Fleet360 Booking App.apk"',
        'Content-Length': String(fileBuffer.length),
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (err) {
    console.error('[api/mobile/download-apk GET]', err);
    return NextResponse.json({ error: 'Failed to download APK' }, { status: 500 });
  }
}
