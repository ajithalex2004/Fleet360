/**
 * The admin created by POST /api/tenants/provision keeps their access after
 * the first session.
 *
 * Sign-up signed the full TENANT_ADMIN permissions into its own session but
 * assigned a new, empty company-owned role, so the next login resolved to no
 * permissions and every module answered 403.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

type Role = { id: string; code: string; name: string; tenantId: string | null; permissions: never[] };
type Membership = { userId: string; tenantId: string; roleId: string; isActive: boolean };

const db = vi.hoisted(() => ({
  roles: [] as Role[],
  memberships: [] as Membership[],
  tenants: [] as string[],
  signed: [] as Array<{ permissions: string[] }>,
}));

const tx = vi.hoisted(() => ({
  tenant: {
    findFirst: async () => null,
    create: async ({ data }: { data: { id: string } }) => { db.tenants.push(data.id); return data; },
  },
  tenantModule: { createMany: async () => ({ count: 0 }) },
  user: {
    findUnique: async () => null,
    create: async ({ data }: { data: object }) => data,
  },
  role: {
    findFirst: async ({ where }: { where: { code: string; tenantId: string | null } }) =>
      db.roles.find((r) => r.code === where.code && r.tenantId === where.tenantId) ?? null,
    findUnique: async ({ where }: { where: { tenantId_code: { tenantId: string; code: string } } }) =>
      db.roles.find((r) => r.code === where.tenantId_code.code && r.tenantId === where.tenantId_code.tenantId) ?? null,
    create: async ({ data }: { data: Omit<Role, 'permissions'> }) => {
      const role = { ...data, permissions: [] as never[] };
      db.roles.push(role);
      return role;
    },
  },
  userTenant: {
    create: async ({ data }: { data: Membership }) => { db.memberships.push(data); return data; },
    findUnique: async ({ where }: { where: { userId_tenantId: { userId: string; tenantId: string } } }) => {
      const m = db.memberships.find((x) =>
        x.userId === where.userId_tenantId.userId && x.tenantId === where.userId_tenantId.tenantId);
      return m ? { ...m, moduleAccess: null, role: db.roles.find((r) => r.id === m.roleId) } : null;
    },
  },
  $executeRawUnsafe: async () => 1,
  $queryRawUnsafe: async () => [],
}));

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRawUnsafe: async () => [] } }));
vi.mock('@/lib/handlers/tenant-bootstrap-handler', () => ({
  tenantBootstrapHandler: async (_req: unknown, _op: string, cb: (ctx: unknown) => unknown) =>
    cb({ tx, rescopeToTenant: async () => {} }),
}));
vi.mock('@/lib/tenant-session', () => ({
  signSession: async (claims: { permissions: string[] }) => { db.signed.push(claims); return 'tok'; },
}));
vi.mock('@/lib/email-templates', () => ({ appUrl: (p: string) => p, sendTemplatedEmail: async () => ({ sent: true }) }));
vi.mock('@/lib/billing', () => ({
  getPriceId: () => null, isStripeConfigured: () => false, startTrialForTenant: async () => {},
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/tenants/provision/route';
import { decide } from '@/lib/authz/policy';
import { resolveSessionPermissions } from '@/lib/authz/session-permissions';

const signUp = () => POST(new NextRequest('http://localhost/api/tenants/provision', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    companyName: 'New Co', domain: 'new.example', contactEmail: 'ceo@new.example',
    contactName: 'New Admin', selectedModules: ['logistics'], adminFirstName: 'New', adminLastName: 'Admin',
    adminPassword: 'a-long-test-password',
  }),
}));

describe('POST /api/tenants/provision: the new admin', () => {
  beforeEach(() => {
    db.roles = [{ id: 'platform-admin', code: 'TENANT_ADMIN', name: 'Tenant Administrator', tenantId: null, permissions: [] }];
    db.memberships = [];
    db.tenants = [];
    db.signed = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('has the same permissions at the next login as in the sign-up session', async () => {
    const res = await signUp();
    expect(res.status).toBeLessThan(300);

    const { userId, tenantId } = db.memberships[0];
    const permissions = await resolveSessionPermissions(tx as never, userId, tenantId);

    expect(permissions.length).toBeGreaterThan(0);
    expect([...permissions].sort()).toEqual([...new Set(db.signed[0].permissions)].sort());
    expect(decide(
      { pathname: '/api/logistics/driver-stats', method: 'GET' } as never,
      { role: 'TENANT_ADMIN', tenantId, permissions } as never,
    ).allow).toBe(true);
  });

  it('creates nothing when the platform role is missing', async () => {
    db.roles = [];
    const res = await signUp();
    expect(res.status).toBe(503);
    expect(db.tenants).toEqual([]);
    expect(db.memberships).toEqual([]);
    expect(db.signed).toEqual([]);
  });
});
