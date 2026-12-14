export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/onboarding/setup
 *
 * Authenticated TENANT_ADMIN / SUPER_ADMIN endpoint for running or re-running
 * the self-service onboarding workspace setup steps (Departments CSV import,
 * Customer Entities / Sites CSV import, Staff invitations, and Customer Portal
 * invitations) strictly under tenant RLS.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { withAuditedAction } from '@/lib/audited-action';
import { bootstrapOnboardingWorkspace } from '@/lib/onboarding/bootstrap-workspace';

const DepartmentSchema = z.object({
  name: z.string().min(1).max(80),
  code: z.string().max(24).optional().default(''),
});

const SiteSchema = z.object({
  customerName: z.string().min(1).max(120),
  siteName: z.string().min(1).max(120),
  siteCode: z.string().max(24).optional().default(''),
  address: z.string().max(200).optional().default(''),
  city: z.string().max(80).optional().default('Dubai'),
  contactPerson: z.string().max(100).optional().default(''),
  contactMobile: z.string().max(40).optional().default(''),
  contactEmail: z.string().max(160).optional().default(''),
});

const StaffInviteSchema = z.object({
  email: z.string().email().max(254),
  firstName: z.string().max(80).optional().default(''),
  lastName: z.string().max(80).optional().default(''),
  roleCode: z.string().max(48).optional().default('OPERATIONS_MANAGER'),
  departmentName: z.string().max(80).optional().default(''),
});

const CustomerInviteSchema = z.object({
  customerName: z.string().min(1).max(120),
  email: z.string().email().max(254),
  fullName: z.string().max(120).optional().default(''),
  phone: z.string().max(40).optional().default(''),
  portalScope: z.enum(['FSM', 'TRANSPORT', 'BOTH']).optional().default('FSM'),
});

const SetupBodySchema = z.object({
  country: z.string().max(20).optional(),
  departments: z.array(DepartmentSchema).max(100).optional(),
  sites: z.array(SiteSchema).max(100).optional(),
  staffInvites: z.array(StaffInviteSchema).max(50).optional(),
  customerInvites: z.array(CustomerInviteSchema).max(50).optional(),
});

async function handlePOST(req: NextRequest) {
  const authz = requireAuthorizedTenant(req, { allowPlatformSwitch: true });
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  if (authz.role !== 'TENANT_ADMIN' && authz.role !== 'SUPER_ADMIN') {
    return NextResponse.json({ ok: false, error: 'Only tenant admins can run onboarding setup.' }, { status: 403 });
  }
  const { tenantId, userId } = authz;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = SetupBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: 'Validation failed', details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const actor = await withTenantRls(prisma, tenantId, async (tx) => {
      const [u] = await tx.$queryRawUnsafe<
        Array<{ email: string | null; first_name: string | null; last_name: string | null }>
      >(
        `SELECT u.email, u.first_name, u.last_name
           FROM "User" u
           JOIN user_tenants ut ON ut.user_id = u.id
          WHERE ut.tenant_id = $1 AND u.id = $2
          LIMIT 1`,
        tenantId,
        userId,
      );
      return {
        email: u?.email ?? 'admin@fleet360.local',
        name: [u?.first_name, u?.last_name].filter(Boolean).join(' ') || 'Tenant Administrator',
      };
    });

    const summary = await bootstrapOnboardingWorkspace({
      tenantId,
      actorUserId: userId,
      actorName: actor.name,
      actorEmail: actor.email,
      country: parsed.data.country,
      departments: parsed.data.departments,
      sites: parsed.data.sites,
      staffInvites: parsed.data.staffInvites,
      customerInvites: parsed.data.customerInvites,
    });

    return NextResponse.json({ ok: true, setupSummary: summary });
  } catch (err) {
    captureException(err, { context: 'onboarding.setup', tags: { tenantId } });
    return NextResponse.json({ ok: false, error: 'Onboarding workspace setup failed.' }, { status: 500 });
  }
}

// Privileged writes are always audited (src/lib/audited-action.ts).
export const POST = withAuditedAction(handlePOST);
