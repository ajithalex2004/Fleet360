/**
 * Regression & security tests for Driver Mobile App job status authorization
 * (`POST /api/driver/jobs/[id]/status`) and driver session permission signing.
 *
 * Root cause prevented:
 *   Edge middleware previously mapped area `driver` to `m('logistics')` while
 *   driver session tokens carried `permissions: []`, causing every Driver App
 *   status update (`Job Accepted`, POD, chat, telemetry) to fail with 403.
 *
 * Invariants verified:
 *   1. Middleware allows signed DRIVER Bearer tokens (even legacy 24h tokens
 *      with `permissions: []`) to reach `/api/driver/jobs/[id]/status`.
 *   2. Middleware still blocks unauthenticated (401) and cross-tenant (403)
 *      requests to `/api/driver/jobs/[id]/status`.
 *   3. Handler enforces assigned-driver ownership INSIDE `withTenantRls` for
 *      DRIVER callers on job-scoped mutations (403 if not assigned, 404 if
 *      job missing), while permitting telemetry-only actions on synthetic IDs.
 *   4. Handler enforces durable session revocation for supplied DRIVER tokens.
 *   5. Handler enforces `logistics:create:*` via `loadModuleAccess` for
 *      non-driver staff callers (blocks VIEWER/non-logistics roles with 403).
 *   6. Driver token issuers (`login`, `biometric`, `vehicle-login`) sign
 *      resolved role permissions rather than hardcoded `permissions: []`.
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const state = vi.hoisted(() => ({
  rlsCalls: 0,
  jobRows: [] as Array<{ assigned_driver_id: string | null }>,
  driverMatchRows: [] as Array<{ id: string }>,
  statusRows: [] as Array<{ status: string | null }>,
  updateResult: { status: 'ACCEPTED', etcTime: null as string | null },
  driverCtx: null as null | { userId: string; tenantId: string; plan: string; role: string } | 'UNAUTH',
  staffPerms: [] as string[],
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(async () => {
      throw new Error('driver ownership query must run inside withTenantRls, not raw prisma');
    }),
  },
}));

vi.mock('@/lib/rls', () => ({
  withTenantRls: vi.fn(async (_p: unknown, _t: string, fn: (tx: unknown) => unknown) => {
    state.rlsCalls += 1;
    const tx = {
      $queryRawUnsafe: vi.fn(async (sql: string) => {
        if (sql.includes('SELECT assigned_driver_id FROM logistics_drayage_jobs')) {
          return state.jobRows;
        }
        if (sql.includes('SELECT id FROM drivers')) {
          return state.driverMatchRows;
        }
        if (sql.includes('SELECT status FROM logistics_drayage_jobs')) {
          return state.statusRows;
        }
        return [];
      }),
    };
    return fn(tx);
  }),
  withPlatformAdmin: vi.fn(async (_p: unknown, fn: (tx: unknown) => unknown) => fn({})),
}));

vi.mock('@/lib/driver-session', async () => {
  const { NextResponse } = await import('next/server.js');
  return {
    requireDriverSession: vi.fn(async () => {
      if (state.driverCtx === 'UNAUTH') {
        return NextResponse.json({ error: 'session required' }, { status: 401 });
      }
      if (state.driverCtx) return state.driverCtx;
      return NextResponse.json({ error: 'session required' }, { status: 401 });
    }),
  };
});

vi.mock('@/lib/authz/session-permissions', async (orig) => ({
  ...(await orig<typeof import('@/lib/authz/session-permissions')>()),
  sessionPermissionsFor: vi.fn(async () => state.staffPerms),
}));

vi.mock('@/lib/logistics/drayage-domain', () => ({
  updateDrayageJobExecutionStatus: vi.fn(async () => state.updateResult),
  recordDrayageDriverLogin: vi.fn(async () => ({ shiftId: 'shift-1' })),
  recordDrayageDriverLocationPing: vi.fn(async () => ({ jobId: 'DRIVER_TELEMETRY' })),
  recordDrayageDriverLogout: vi.fn(async () => ({ closedShifts: 1 })),
  submitJobPodEvidence: vi.fn(async () => ({ podId: 'pod-1' })),
  sendDispatchChatMessage: vi.fn(async () => ({ id: 'msg-1' })),
  acknowledgeDrayageAlert: vi.fn(async () => undefined),
  clearPortInspection: vi.fn(async () => undefined),
  submitDriverExpenseReceipt: vi.fn(async () => ({ receiptId: 'rec-1' })),
}));

vi.mock('@/lib/logistics/drayage-events', () => ({
  emitDrayageEvent: vi.fn(),
}));

import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { signSession } from '@/lib/tenant-session';
import { POST } from '@/app/api/driver/jobs/[id]/status/route';

const TENANT = '767aaca7-a588-4b2f-ae32-5111b09db0ce';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const DRIVER_ID = '85c84481-84b1-4283-b5ac-7c4639396b9c';
const OTHER_DRIVER_ID = '99999999-84b1-4283-b5ac-7c4639396b9c';
const JOB_ID = 'job-f117a7ea-5c9';

function makeReq(
  jobId: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
) {
  return new NextRequest(`http://localhost/api/driver/jobs/${jobId}/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/driver/jobs/[id]/status authorization', () => {
  const savedMode = process.env.AUTHZ_MODE;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTHZ_MODE = 'enforce';
    state.rlsCalls = 0;
    state.jobRows = [{ assigned_driver_id: DRIVER_ID }];
    state.driverMatchRows = [];
    state.statusRows = [{ status: 'ASSIGNED' }];
    state.updateResult = { status: 'ACCEPTED', etcTime: null };
    state.driverCtx = { userId: DRIVER_ID, tenantId: TENANT, plan: 'DRIVER', role: 'DRIVER' };
    state.staffPerms = [];
  });

  afterEach(() => {
    if (savedMode === undefined) delete process.env.AUTHZ_MODE;
    else process.env.AUTHZ_MODE = savedMode;
  });

  it('middleware allows a signed DRIVER Bearer token (including legacy empty-permissions tokens) on /api/driver/jobs/[id]/status', async () => {
    const legacyDriverToken = await signSession({
      userId: DRIVER_ID,
      tenantId: TENANT,
      plan: 'DRIVER',
      role: 'DRIVER',
      permissions: [],
    });
    const res = await middleware(
      new NextRequest(`http://localhost/api/driver/jobs/${JOB_ID}/status`, {
        method: 'POST',
        headers: { authorization: `Bearer ${legacyDriverToken}` },
      }),
    );
    expect(res.status).toBe(200);
  });

  it('middleware still denies unauthenticated (401) and cross-tenant (403) callers on /api/driver/jobs/[id]/status', async () => {
    const unauth = await middleware(
      new NextRequest(`http://localhost/api/driver/jobs/${JOB_ID}/status`, { method: 'POST' }),
    );
    expect(unauth.status).toBe(401);

    const driverToken = await signSession({
      userId: DRIVER_ID,
      tenantId: TENANT,
      plan: 'DRIVER',
      role: 'DRIVER',
      permissions: [],
    });
    const crossTenant = await middleware(
      new NextRequest(
        `http://localhost/api/driver/jobs/${JOB_ID}/status?tenantId=${OTHER_TENANT}`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${driverToken}` },
        },
      ),
    );
    expect(crossTenant.status).toBe(403);
    expect(await crossTenant.json()).toMatchObject({ reason: 'cross-tenant' });
  });

  it('handler accepts STATUS_UPDATE -> ACCEPTED for the assigned DRIVER and checks ownership under RLS', async () => {
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer valid-driver-token',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, jobId: JOB_ID, status: 'ACCEPTED' });
    expect(state.rlsCalls).toBeGreaterThanOrEqual(2);
  });

  it('handler rejects a DRIVER who is NOT assigned to the job with 403', async () => {
    state.jobRows = [{ assigned_driver_id: OTHER_DRIVER_ID }];
    state.driverMatchRows = [];
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer valid-driver-token',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'Driver is not assigned to this job' });
  });

  it('handler rejects a STATUS_UPDATE without a status instead of defaulting to PLACED_AT_RAMP', async () => {
    const { updateDrayageJobExecutionStatus } = await import('@/lib/logistics/drayage-domain');
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', rampBayNumber: 'B4' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer valid-driver-token',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'status is required for a status update' });
    expect(updateDrayageJobExecutionStatus).not.toHaveBeenCalled();
  });

  it('handler returns 404 when a DRIVER targets a nonexistent job', async () => {
    state.jobRows = [];
    const res = await POST(
      makeReq(
        'missing-job',
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer valid-driver-token',
        },
      ),
      { params: Promise.resolve({ id: 'missing-job' }) },
    );
    expect(res.status).toBe(404);
  });

  it('handler rejects a revoked DRIVER Bearer token with 401', async () => {
    state.driverCtx = 'UNAUTH';
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer revoked-token',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(401);
  });

  it('handler allows DRIVER telemetry actions on synthetic DRIVER_TELEMETRY id', async () => {
    state.jobRows = [];
    const res = await POST(
      makeReq(
        'DRIVER_TELEMETRY',
        { action: 'LOCATION_PING', latitude: 25.0657, longitude: 55.1713 },
        {
          'x-tenant-id': TENANT,
          'x-user-id': DRIVER_ID,
          'x-user-role': 'DRIVER',
          authorization: 'Bearer valid-driver-token',
        },
      ),
      { params: Promise.resolve({ id: 'DRIVER_TELEMETRY' }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true });
  });

  it('handler rejects non-driver VIEWER staff callers lacking logistics:create:* with 403', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.staffPerms = ['logistics:view:*'];
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': 'viewer-user-1',
          'x-user-role': 'VIEWER',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      reason: 'missing-permission',
      required: 'logistics:create:*',
    });
  });

  it('handler allows non-driver staff holding logistics:create:*', async () => {
    state.staffPerms = ['logistics:view:*', 'logistics:create:*', 'logistics:edit:*'];
    const res = await POST(
      makeReq(
        JOB_ID,
        { action: 'STATUS_UPDATE', status: 'ACCEPTED' },
        {
          'x-tenant-id': TENANT,
          'x-user-id': 'dispatcher-1',
          'x-user-role': 'DISPATCHER',
        },
      ),
      { params: Promise.resolve({ id: JOB_ID }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, status: 'ACCEPTED' });
  });

  it('driver session issuers sign resolved permissions instead of hardcoded empty arrays', () => {
    const root = path.resolve(__dirname, '../..');
    for (const rel of [
      'src/app/api/auth/login/route.ts',
      'src/lib/auth/biometric.ts',
      'src/app/api/driver-app/auth/vehicle-login/route.ts',
    ]) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      const driverSignBlock = src.match(/role:\s*'DRIVER'[\s\S]{0,120}/);
      expect(driverSignBlock, rel).not.toBeNull();
      expect(driverSignBlock![0], `${rel} must not hardcode permissions: []`).not.toContain(
        'permissions: []',
      );
    }
  });
});
