import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import {
  isAllowedProviderApiUrl,
  normalizeProviderPayload,
  parseProviderId,
  samplePayloadForProvider,
  TELEMATICS_PROVIDERS,
  type TelematicsProviderId,
} from '@/lib/telematics/provider-adapters';
import {
  decryptConnectorCredentials,
  encryptConnectorCredentials,
  generateTelematicsApiKey,
  hashTelematicsKey,
} from '@/lib/telematics/connectors-db';

// Mock Prisma, RLS webhook wrapper, and gateway ingest for route handler unit tests
const { mockWithWebhookTenant, mockProcessTelemetryBatch } = vi.hoisted(() => ({
  mockWithWebhookTenant: vi.fn(),
  mockProcessTelemetryBatch: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withWebhookTenant: mockWithWebhookTenant,
}));
vi.mock('@/lib/telematics/gateway-ingest', async () => {
  const actual = await vi.importActual<typeof import('@/lib/telematics/gateway-ingest')>(
    '@/lib/telematics/gateway-ingest',
  );
  return {
    ...actual,
    processTelemetryBatch: mockProcessTelemetryBatch,
  };
});

import { POST as ingestPost } from '@/app/api/telematics/ingest/[provider]/route';

describe('Turnkey Telematics Connectors — Certified Provider Adapters', () => {
  it('exposes all 5 certified providers in catalog', () => {
    expect(TELEMATICS_PROVIDERS.map((p) => p.id)).toEqual([
      'teltonika',
      'ruptela',
      'wialon',
      'geotab',
      'samsara',
    ]);
    expect(parseProviderId('TELTONIKA')).toBe('teltonika');
    expect(parseProviderId('  Samsara ')).toBe('samsara');
    expect(parseProviderId('unknown-vendor')).toBeNull();
  });

  it('normalizes Teltonika Codec 8/8E AVL JSON with latlng + IO element IDs', () => {
    const payload = {
      imei: '352093089123456',
      vehicle_name: 'DXB-TRK-104',
      timestamp: 1765700000000,
      latlng: '25.041820,55.140210',
      speed: 78,
      angle: 135,
      altitude: 22,
      satellites: 13,
      io: {
        '239': 1,        // Ignition ON
        '16': 148250000, // 148,250 km (meters -> km)
        '89': 76,        // Fuel %
        '66': 13850,     // 13.85 V (mV -> V)
        '36': 2100,      // RPM
        '115': 89,       // Coolant °C
        '253': 2,        // Harsh braking
        '236': 1,        // SOS alarm
      },
    };

    const res = normalizeProviderPayload('teltonika', payload);
    expect(res.provider).toBe('teltonika');
    expect(res.pings).toHaveLength(1);
    const p = res.pings[0];
    expect(p.imei).toBe('352093089123456');
    expect(p.latitude).toBeCloseTo(25.04182, 5);
    expect(p.longitude).toBeCloseTo(55.14021, 5);
    expect(p.speedKmh).toBe(78);
    expect(p.headingDeg).toBe(135);
    expect(p.ignition).toBe(true);
    expect(p.odometerKm).toBeCloseTo(148250, 1);
    expect(p.fuelLevelPercent).toBe(76);
    expect(p.batteryVoltage).toBeCloseTo(13.85, 2);
    expect(p.engineRpm).toBe(2100);
    expect(p.coolantTempC).toBe(89);
    expect(p.harshBraking).toBe(true);
    expect(p.sosPanic).toBe(true);
    expect(res.externalLabels['352093089123456']).toBe('DXB-TRK-104');
  });

  it('normalizes Ruptela TrustTrack multi-record JSON with IO elements', () => {
    const payload = {
      imei: '868446041234567',
      object_name: 'AUH-BUS-22',
      records: [
        {
          timestamp: 1765700100,
          gps: { latitude: 24.4539, longitude: 54.3773, speed: 62, heading: 95, satellites: 11 },
          io_elements: {
            '409': 1,       // Ignition ON
            '65': 92410000, // 92,410 km (meters -> km)
            '207': 81,      // Fuel %
            '29': 27400,    // 27.4 V (mV -> V)
            '136': 1,       // Harsh braking
          },
        },
      ],
    };

    const res = normalizeProviderPayload('ruptela', payload);
    expect(res.pings).toHaveLength(1);
    const p = res.pings[0];
    expect(p.imei).toBe('868446041234567');
    expect(p.latitude).toBeCloseTo(24.4539, 4);
    expect(p.longitude).toBeCloseTo(54.3773, 4);
    expect(p.odometerKm).toBeCloseTo(92410, 1);
    expect(p.fuelLevelPercent).toBe(81);
    expect(p.batteryVoltage).toBeCloseTo(27.4, 1);
    expect(p.ignition).toBe(true);
    expect(p.harshBraking).toBe(true);
    expect(res.externalLabels['868446041234567']).toBe('AUH-BUS-22');
  });

  it('normalizes Wialon IPS webhook AND Wialon Remote API search_items feed', () => {
    const ipsPayload = {
      uid: '356895090112233',
      nm: 'SHJ-VAN-09',
      t: 1765700200,
      pos: { y: 25.3463, x: 55.4209, s: 54, c: 215, z: 12, sc: 10 },
      p: { ign: 1, odo: 118420, fuel_lvl: 69, pwr_ext: 14.1, rpm: 1620, sos: 1 },
    };
    const ips = normalizeProviderPayload('wialon', ipsPayload);
    expect(ips.pings).toHaveLength(1);
    expect(ips.pings[0].latitude).toBeCloseTo(25.3463, 4);
    expect(ips.pings[0].longitude).toBeCloseTo(55.4209, 4);
    expect(ips.pings[0].speedKmh).toBe(54);
    expect(ips.pings[0].odometerKm).toBe(118420);
    expect(ips.pings[0].sosPanic).toBe(true);
    expect(ips.externalLabels['356895090112233']).toBe('SHJ-VAN-09');

    const apiPayload = {
      items: [
        {
          id: 99182,
          uid: '356895090999888',
          nm: 'DXB-PRIME-01',
          pos: { y: 25.1972, x: 55.2744, s: 88, c: 180, t: 1765700300 },
          lmsg: { p: { ign: 1, odo: 210500, fuel_lvl: 55 } },
        },
      ],
    };
    const api = normalizeProviderPayload('wialon', apiPayload);
    expect(api.pings).toHaveLength(1);
    expect(api.pings[0].imei).toBe('356895090999888');
    expect(api.pings[0].speedKmh).toBe(88);
    expect(api.pings[0].odometerKm).toBe(210500);
    expect(api.externalLabels['356895090999888']).toBe('DXB-PRIME-01');
  });

  it('normalizes Geotab MyGeotab LogRecord + StatusData + ExceptionEvent bundle', () => {
    const payload = {
      logRecords: [
        {
          device: { id: 'b12A', serialNumber: 'G9-AB12-34CD', name: 'DXB-REEFER-7' },
          dateTime: '2026-12-14T08:00:00.000Z',
          latitude: 24.9964,
          longitude: 55.0612,
          speed: 74,
          bearing: 310,
        },
      ],
      statusData: [
        { device: { id: 'b12A' }, diagnostic: { id: 'DiagnosticOdometerId' }, data: 204500000 },
        { device: { id: 'b12A' }, diagnostic: { id: 'DiagnosticFuelLevelId' }, data: 64 },
        { device: { id: 'b12A' }, diagnostic: { id: 'DiagnosticIgnitionId' }, data: 1 },
      ],
      exceptionEvents: [
        { device: { id: 'b12A' }, rule: { name: 'RuleHarshBrakingId' } },
      ],
    };

    const res = normalizeProviderPayload('geotab', payload);
    expect(res.pings).toHaveLength(1);
    const p = res.pings[0];
    expect(p.imei).toBe('G9-AB12-34CD');
    expect(p.odometerKm).toBeCloseTo(204500, 1);
    expect(p.fuelLevelPercent).toBe(64);
    expect(p.ignition).toBe(true);
    expect(p.harshBraking).toBe(true);
    expect(res.externalLabels['G9-AB12-34CD']).toBe('DXB-REEFER-7');
  });

  it('normalizes Samsara Webhooks v2 (mph -> km/h, meters -> km, mV -> V)', () => {
    const payload = {
      eventId: 'evt_9001',
      eventType: 'VehicleStatsUpdated',
      eventTime: '2026-12-14T08:05:00.000Z',
      data: {
        vehicle: {
          id: '281474980123456',
          name: 'JEBEL-ALI-TRK-04',
          externalIds: { 'samsara.serial': 'SAM-GV42-991' },
        },
        gps: {
          latitude: 25.1124,
          longitude: 55.2005,
          speedMilesPerHour: 50, // 80.4672 km/h
          headingDegrees: 188,
          time: '2026-12-14T08:05:00.000Z',
        },
        obdOdometerMeters: { value: 164800000 },
        fuelPercent: { value: 71 },
        engineStates: { value: 'On' },
        batteryMilliVolts: { value: 13900 },
        behaviorLabel: 'harshAcceleration',
      },
    };

    const res = normalizeProviderPayload('samsara', payload);
    expect(res.pings).toHaveLength(1);
    const p = res.pings[0];
    expect(p.imei).toBe('SAM-GV42-991');
    expect(p.speedKmh).toBeCloseTo(80.47, 1);
    expect(p.odometerKm).toBeCloseTo(164800, 1);
    expect(p.fuelLevelPercent).toBe(71);
    expect(p.ignition).toBe(true);
    expect(p.batteryVoltage).toBeCloseTo(13.9, 1);
    expect(p.harshAcceleration).toBe(true);
    expect(res.externalLabels['SAM-GV42-991']).toBe('JEBEL-ALI-TRK-04');
  });

  it('round-trips samplePayloadForProvider across all 5 providers', () => {
    const providers: TelematicsProviderId[] = ['teltonika', 'ruptela', 'wialon', 'geotab', 'samsara'];
    for (const provider of providers) {
      const sample = samplePayloadForProvider(provider, `DEV-${provider.toUpperCase()}-01`, `FLEET-${provider}`);
      const res = normalizeProviderPayload(provider, sample);
      expect(res.pings.length, `${provider} sample should yield at least 1 valid ping`).toBeGreaterThanOrEqual(1);
      expect(res.pings[0].latitude).not.toBe(0);
      expect(res.pings[0].longitude).not.toBe(0);
    }
  });
});

describe('Turnkey Telematics Connectors — Crypto & SSRF Guards', () => {
  const originalEncKey = process.env.TELEMATICS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.TELEMATICS_ENCRYPTION_KEY = 'unit-test-telematics-secret-32chars-minimum';
  });

  afterEach(() => {
    if (originalEncKey === undefined) delete process.env.TELEMATICS_ENCRYPTION_KEY;
    else process.env.TELEMATICS_ENCRYPTION_KEY = originalEncKey;
  });

  it('generates prefixed per-tenant SHA-256 API keys', () => {
    const gen = generateTelematicsApiKey('teltonika');
    expect(gen.rawKey.startsWith('fl360_tel_telt_')).toBe(true);
    expect(gen.keyHash).toBe(hashTelematicsKey(gen.rawKey));
    expect(gen.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(gen.keyPrefix).toBe(gen.rawKey.slice(0, 19));
  });

  it('encrypts & decrypts outbound credentials with AES-256-GCM random IV', () => {
    const creds = { apiToken: 'samsara_api_secret_token_123' };
    const ct1 = encryptConnectorCredentials(creds);
    const ct2 = encryptConnectorCredentials(creds);
    expect(ct1).toBeTruthy();
    expect(ct1?.startsWith('v1:')).toBe(true);
    expect(ct1).not.toBe(ct2); // unique random IV every time
    expect(decryptConnectorCredentials(ct1)).toEqual(creds);
    expect(decryptConnectorCredentials(ct2)).toEqual(creds);

    // Tampered auth tag must throw
    const tampered = ct1!.slice(0, -2) + (ct1!.endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptConnectorCredentials(tampered)).toThrow();
  });

  it('enforces strict HTTPS provider host allowlist against SSRF', () => {
    expect(isAllowedProviderApiUrl('samsara', 'https://api.samsara.com')).toBe(true);
    expect(isAllowedProviderApiUrl('samsara', 'https://api.eu.samsara.com')).toBe(true);
    expect(isAllowedProviderApiUrl('wialon', 'https://hst-api.wialon.com')).toBe(true);
    expect(isAllowedProviderApiUrl('geotab', 'https://my.geotab.com')).toBe(true);

    // Blocked: HTTP, loopback, cloud metadata, arbitrary domains, cross-provider host
    expect(isAllowedProviderApiUrl('samsara', 'http://api.samsara.com')).toBe(false);
    expect(isAllowedProviderApiUrl('samsara', 'https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedProviderApiUrl('samsara', 'https://localhost:8080')).toBe(false);
    expect(isAllowedProviderApiUrl('samsara', 'https://evil.example.com')).toBe(false);
    expect(isAllowedProviderApiUrl('wialon', 'https://api.samsara.com')).toBe(false);
    expect(isAllowedProviderApiUrl('teltonika', 'https://api.samsara.com')).toBe(false);
  });
});

describe('POST /api/telematics/ingest/[provider] — Auth & Tenant Isolation', () => {
  beforeEach(() => {
    mockWithWebhookTenant.mockReset();
    mockProcessTelemetryBatch.mockReset();
  });

  it('returns 400 for unsupported provider without touching DB', async () => {
    const req = new NextRequest('https://fleet360.test/api/telematics/ingest/fakevendor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telematics-Key': 'fl360_tel_fake_123' },
      body: JSON.stringify({ imei: '123', lat: 25, lng: 55 }),
    });
    const res = await ingestPost(req, { params: Promise.resolve({ provider: 'fakevendor' }) });
    expect(res.status).toBe(400);
    expect(mockWithWebhookTenant).not.toHaveBeenCalled();
  });

  it('returns 401 when X-Telematics-Key is missing', async () => {
    const req = new NextRequest('https://fleet360.test/api/telematics/ingest/teltonika', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'victim-tenant' },
      body: JSON.stringify(samplePayloadForProvider('teltonika')),
    });
    const res = await ingestPost(req, { params: Promise.resolve({ provider: 'teltonika' }) });
    expect(res.status).toBe(401);
    expect(mockWithWebhookTenant).not.toHaveBeenCalled();
  });

  it('returns 401 when API key does not match any active connector even with spoofed x-tenant-id', async () => {
    mockWithWebhookTenant.mockResolvedValueOnce(null);
    const req = new NextRequest('https://fleet360.test/api/telematics/ingest/samsara', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telematics-Key': 'fl360_tel_sams_invalid_key',
        'x-tenant-id': 'victim-tenant',
      },
      body: JSON.stringify({
        tenantId: 'victim-tenant',
        ...samplePayloadForProvider('samsara'),
      }),
    });
    const res = await ingestPost(req, { params: Promise.resolve({ provider: 'samsara' }) });
    expect(res.status).toBe(401);
    expect(mockProcessTelemetryBatch).not.toHaveBeenCalled();
  });

  it('resolves tenant strictly from key hash and ignores spoofed x-tenant-id / body.tenantId', async () => {
    const fakeTx = {
      $queryRawUnsafe: vi.fn()
        // 1. identifyFn connector lookup
        .mockResolvedValueOnce([
          { id: '11111111-1111-4111-8111-111111111111', tenant_id: 'tenant-owner-real', provider: 'TELTONIKA' },
        ])
        // 2. syncMappings existing mappings
        .mockResolvedValueOnce([])
        // 3. syncMappings tenant vehicles
        .mockResolvedValueOnce([
          { id: 'veh-1', device_id: '864201047281920', vehicle_code: 'DXB-01', license_plate: 'A-1001', vin: null },
        ]),
      $executeRawUnsafe: vi.fn().mockResolvedValue(1),
    };

    mockWithWebhookTenant.mockImplementationOnce(
      async (
        _prisma: unknown,
        identifyFn: (tx: typeof fakeTx) => Promise<string | null>,
        handleFn: (ctx: { tx: typeof fakeTx; tenantId: string }) => Promise<unknown>,
      ) => {
        const tenantId = await identifyFn(fakeTx);
        if (!tenantId) return null;
        return handleFn({ tx: fakeTx, tenantId });
      },
    );

    mockProcessTelemetryBatch.mockResolvedValueOnce({
      totalReceived: 1,
      processed: 1,
      matchedVehicles: 1,
      unmatchedImeis: [],
      alertsTriggered: 0,
      errors: [],
    });

    const req = new NextRequest('https://fleet360.test/api/telematics/ingest/teltonika', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telematics-Key': 'fl360_tel_telt_valid_key',
        'x-tenant-id': 'attacker-spoofed-tenant',
      },
      body: JSON.stringify({
        tenantId: 'attacker-spoofed-tenant',
        ...samplePayloadForProvider('teltonika', '864201047281920', 'DXB-01'),
      }),
    });

    const res = await ingestPost(req, { params: Promise.resolve({ provider: 'teltonika' }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.provider).toBe('teltonika');
    expect(json.mappedCount).toBe(1);
    expect(mockProcessTelemetryBatch).toHaveBeenCalledWith(
      'tenant-owner-real',
      expect.arrayContaining([expect.objectContaining({ imei: '864201047281920' })]),
    );
  });
});

describe('Turnkey Telematics Migration SQL — Fail-Closed RLS Integrity', () => {
  it('enables & forces RLS and grants fleet360_app on both new tables with zero destructive SQL', () => {
    const sqlPath = path.join(
      process.cwd(),
      'prisma/migrations/20261214120000_telematics_turnkey_connectors/migration.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.telematics_connectors');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.telematics_device_mappings');
    expect(sql).toContain('ALTER TABLE public.telematics_connectors ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.telematics_connectors FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.telematics_device_mappings ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.telematics_device_mappings FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON public.telematics_connectors TO fleet360_app');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON public.telematics_device_mappings TO fleet360_app');
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
  });
});
