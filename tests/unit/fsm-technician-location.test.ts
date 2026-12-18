import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const OWN_TECH_ID = '65716900-d695-4893-9323-343aa4f82fcd';
const OTHER_TECH_ID = 'cb08695c-8401-4bec-a1f7-37c93eebd260';
const TENANT_ID = '35ad69c6-0451-4210-8ec3-01472c902e15';
const USER_ID = 'f7f3d0ea-382d-4778-ac35-03a2153fd982';

const { mockQueryRawUnsafe, mockExecuteRawUnsafe } = vi.hoisted(() => ({
  mockQueryRawUnsafe: vi.fn(),
  mockExecuteRawUnsafe: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $executeRawUnsafe: mockExecuteRawUnsafe,
    $queryRawUnsafe: mockQueryRawUnsafe,
    $transaction: vi.fn(async (cb: (tx: Record<string, unknown>) => unknown) =>
      cb({
        $executeRawUnsafe: mockExecuteRawUnsafe,
        $queryRawUnsafe: mockQueryRawUnsafe,
      }),
    ),
  },
}));

vi.mock('@/lib/rls', () => ({
  withTenantRls: vi.fn(async (_prisma: unknown, _tenantId: string, cb: (tx: Record<string, unknown>) => unknown) =>
    cb({
      $executeRawUnsafe: mockExecuteRawUnsafe,
      $queryRawUnsafe: mockQueryRawUnsafe,
    }),
  ),
}));

import { POST } from '@/app/api/service-tickets/technicians/location/route';

function makeReq(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest('https://fleet360.example.com/api/service-tickets/technicians/location', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tenant-id': TENANT_ID,
      'x-user-id': USER_ID,
      'x-user-email': 'alex@exlsolutions.ae',
      'x-user-role': 'FIELD_TECHNICIAN',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/service-tickets/technicians/location', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteRawUnsafe.mockResolvedValue(1);
    mockQueryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM fsm_technicians')) {
        return [{ id: OWN_TECH_ID }];
      }
      if (sql.includes('FROM fsm_user_territory_scopes')) {
        return [{ id: 's-1', user_id: USER_ID, fsm_role: 'FSM_TECHNICIAN', territory_id: null, team_id: null }];
      }
      return [];
    });
  });

  it('auto-resolves signed-in technicianId when omitted and records GPS + clamped batteryPct', async () => {
    const res = await POST(
      makeReq({
        latitude: 25.1586,
        longitude: 55.2367,
        accuracyM: 9,
        batteryPct: 140,
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.technicianId).toBe(OWN_TECH_ID);

    expect(mockExecuteRawUnsafe).toHaveBeenCalledTimes(1);
    const args = mockExecuteRawUnsafe.mock.calls[0];
    expect(args[0]).toContain('INSERT INTO fsm_technician_locations');
    expect(args[1]).toBe(TENANT_ID);
    expect(args[2]).toBe(OWN_TECH_ID);
    expect(args[3]).toBe(25.1586);
    expect(args[4]).toBe(55.2367);
    expect(args[5]).toBe(9);
    expect(args[6]).toBe(100);
  });

  it('blocks a FIELD_TECHNICIAN from spoofing another technician GPS location (403)', async () => {
    const res = await POST(
      makeReq({
        technicianId: OTHER_TECH_ID,
        latitude: 25.25,
        longitude: 55.3,
      }),
    );
    expect(res.status).toBe(403);
    expect(mockExecuteRawUnsafe).not.toHaveBeenCalled();
  });

  it('allows a TENANT_ADMIN or FSM_DISPATCHER to update another technician GPS location', async () => {
    const res = await POST(
      makeReq(
        {
          technicianId: OTHER_TECH_ID,
          latitude: 25.25,
          longitude: 55.3,
          accuracyM: 12,
        },
        { 'x-user-role': 'TENANT_ADMIN' },
      ),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.technicianId).toBe(OTHER_TECH_ID);
  });

  it('rejects (0, 0) and out-of-range coordinates with 400', async () => {
    const zeroRes = await POST(makeReq({ latitude: 0, longitude: 0 }));
    expect(zeroRes.status).toBe(400);

    const oobRes = await POST(makeReq({ latitude: 95, longitude: 55.2 }));
    expect(oobRes.status).toBe(400);
  });

  it('returns 404 when no technicianId is provided and caller has no technician profile', async () => {
    mockQueryRawUnsafe.mockResolvedValue([]);
    const res = await POST(makeReq({ latitude: 25.15, longitude: 55.23 }));
    expect(res.status).toBe(404);
  });
});
