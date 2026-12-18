export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/auth/me
 * Returns the current session's identity + nav permissions in one call.
 * Used by the admin layout to build a role-aware, permission-filtered sidebar.
 *
 * Response:
 * {
 *   userId, tenantId, tenantName, tenantCode, plan, role,
 *   navPermissions: Record<navKey, boolean>,  // only relevant for TENANT_ADMIN
 *   isSuperAdmin: boolean,
 *   isReadOnly: boolean,  // true when plan=TRIAL and not fleet
 * }
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { getBranding } from '@/lib/branding';
import { bearerToken } from '@/lib/secure-compare';
import { isSessionRevokedInPostgres } from '@/lib/auth/durable-session-revocation';

import { tenantModulesFor } from '@/lib/module-policies';
type PermRow   = { nav_key: string; enabled: boolean };
type ModuleRow = { module: string };

export async function GET(request: NextRequest) {
  const userId        = request.headers.get('x-user-id')        ?? '';
  const tenantId      = request.headers.get('x-tenant-id')      ?? '';
  const plan          = request.headers.get('x-tenant-plan')    ?? 'TRIAL';
  const role          = request.headers.get('x-user-role')      ?? '';
  const impersonatedBy = request.headers.get('x-impersonated-by') ?? '';

  if (!userId || !tenantId || !role) {
    return NextResponse.json(
      { error: 'Not authenticated' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  // Authoritative PostgreSQL revocation check (Track C): catches sessions
  // revoked during a Redis outage/flush and self-heals Redis on hit.
  const sessionId = request.headers.get('x-session-id')?.trim() || undefined;
  const rawIat = request.headers.get('x-session-iat');
  const parsedIat = rawIat ? Number(rawIat) : NaN;
  const issuedAtMs = Number.isFinite(parsedIat) && parsedIat > 0 ? parsedIat : 0;
  const rawToken =
    bearerToken(request.headers) ||
    request.cookies?.get('xl-session')?.value ||
    request.cookies?.get('xl-driver-session')?.value ||
    undefined;

  const durableRevocation = await isSessionRevokedInPostgres({
    rawToken,
    sid: sessionId,
    userId,
    tenantId,
    issuedAtMs,
  });
  if (durableRevocation.revoked) {
    return NextResponse.json(
      { error: 'Session revoked' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  const isSuperAdmin = role === 'SUPER_ADMIN';

  // Fetch nav permissions + enabled modules + branding in parallel.
  //
  // Scoped with withTenantRls: tenant_admin_nav_permissions, tenant_modules
  // and tenants are all RLS-protected. Unscoped, every one of these returns
  // zero rows once the app connects as a role that doesn't bypass RLS — and
  // because each has a .catch() fallback below, the failure is SILENT: the
  // user simply loads with no nav permissions, no modules and a blank tenant
  // name, rather than seeing an error.
  const [navPermissions, enabledModules, tenantInfo, branding] = await withTenantRls(
    prisma,
    tenantId,
    async (tx) => Promise.all([
    // 1. Nav permissions (admin sidebar toggles)
    isSuperAdmin
      ? Promise.resolve({} as Record<string, boolean>)
      : tx.$queryRawUnsafe<PermRow[]>(
          `SELECT nav_key, enabled FROM tenant_admin_nav_permissions WHERE tenant_id = $1`,
          tenantId,
        ).then(rows => {
          const obj: Record<string, boolean> = {};
          for (const r of rows) obj[r.nav_key] = r.enabled;
          return obj;
        }).catch(() => ({} as Record<string, boolean>)),

    // 2. Enabled modules for this tenant (used to filter platform landing page)
    isSuperAdmin
      ? Promise.resolve([] as string[])   // SUPER_ADMIN sees all — return empty = no restriction
      : tx.$queryRawUnsafe<ModuleRow[]>(
          `SELECT module FROM tenant_modules WHERE tenant_id = $1 AND is_enabled = true`,
          tenantId,
        // Module policies (default / per tenant / tier) applied to the stored switches.
        ).then(rows => tenantModulesFor(rows.map(r => r.module), plan))
        .catch(() => [] as string[]),

    // 3. Tenant display name, code & default language
    tx.$queryRawUnsafe<{ name: string; code: string | null; default_language: string | null }[]>(
      `SELECT name, code, default_language FROM tenants WHERE id = $1 LIMIT 1`,
      tenantId,
    ).then(rows => ({
      tenantName: rows[0]?.name ?? '',
      tenantCode: rows[0]?.code ?? null,
      defaultLanguage: rows[0]?.default_language ?? 'en',
    })).catch(() => ({ tenantName: '', tenantCode: null as string | null, defaultLanguage: 'en' })),

    // 4. White-label branding (best-effort). Uses its own client rather than
    //    tx, so it is not covered by this scope — see note in the PR.
    getBranding(tenantId).catch(() => null),
    ]),
    { skipSessionRevocationGuard: true },
  );

  // The signed-in user's own profile (mobile apps' "My Profile"). The User table is global
  // (no RLS), read the same way /api/admin/change-password reads it. Best-effort.
  const profileUser = await withPlatformAdmin(prisma, (tx) =>
    tx.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true, email: true, username: true, employeeId: true },
    }),
  ).catch(() => null);

  return NextResponse.json(
    {
      userId,
      tenantId,
      tenantName: tenantInfo.tenantName,
      tenantCode: tenantInfo.tenantCode,
      defaultLanguage: tenantInfo.defaultLanguage,
      plan,
      role,
      isSuperAdmin,
      navPermissions,
      enabledModules, // [] means "no restriction" for SUPER_ADMIN; non-empty = explicit whitelist
      impersonatedBy: impersonatedBy || null,
      branding,
      user: profileUser,
    },
    {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    }
  );
}
