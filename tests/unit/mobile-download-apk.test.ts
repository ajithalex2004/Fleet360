import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/mobile/download-apk/route';

describe('GET /api/mobile/download-apk', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('redirects to the GitHub Release Technician APK v1.2.5 when no local APK exists on disk', async () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    vi.stubEnv('TECHNICIAN_APK_DOWNLOAD_URL', '');

    const res = await GET(new NextRequest('https://fleet360.example.com/api/mobile/download-apk?app=technician'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://github.com/ajithalex2004/Fleet360/releases/download/technician-v1.2.5/Fleet360-Technician.apk',
    );
  });

  it('redirects to the GitHub Release Driver APK v1.2.14 when no local APK exists on disk', async () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    vi.stubEnv('DRIVER_APK_DOWNLOAD_URL', '');

    const res = await GET(new NextRequest('https://fleet360.example.com/api/mobile/download-apk?app=driver'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://github.com/ajithalex2004/Fleet360/releases/download/driver-v1.2.14/Fleet360-Driver.apk',
    );
  });

  it('honors an https TECHNICIAN_APK_DOWNLOAD_URL override and rejects non-https URLs', async () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);

    vi.stubEnv('TECHNICIAN_APK_DOWNLOAD_URL', 'https://cdn.fleet360.ae/releases/Fleet360-Technician-v2.apk');
    const custom = await GET(new NextRequest('https://fleet360.example.com/api/mobile/download-apk?app=technician'));
    expect(custom.status).toBe(302);
    expect(custom.headers.get('location')).toBe('https://cdn.fleet360.ae/releases/Fleet360-Technician-v2.apk');

    vi.stubEnv('TECHNICIAN_APK_DOWNLOAD_URL', 'javascript:alert(1)');
    const fallback = await GET(new NextRequest('https://fleet360.example.com/api/mobile/download-apk?app=technician'));
    expect(fallback.status).toBe(302);
    expect(fallback.headers.get('location')).toBe(
      'https://github.com/ajithalex2004/Fleet360/releases/download/technician-v1.2.5/Fleet360-Technician.apk',
    );
  });

  it('streams local Fleet360-Technician.apk directly when present on disk', async () => {
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => String(p).endsWith('Fleet360-Technician.apk'));
    vi.spyOn(fs, 'statSync').mockReturnValue({ mtimeMs: 1_750_000_000_000 } as fs.Stats);
    vi.spyOn(fs, 'readFileSync').mockReturnValue(Buffer.from('PK\x03\x04mock-apk'));

    const res = await GET(new NextRequest('https://fleet360.example.com/api/mobile/download-apk?app=technician'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Fleet360-Technician.apk"');
  });
});
