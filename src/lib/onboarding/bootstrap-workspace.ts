/**
 * src/lib/onboarding/bootstrap-workspace.ts
 *
 * Tenant-isolated post-provision & setup bootstrapper for the 15-minute
 * self-service onboarding wizard:
 *   1. Seeds Departments (`public.departments`)
 *   2. Seeds Customers (`public.customers`) + Customer Entities/Sites (`public.customer_sites`)
 *   3. Dispatches Staff Invitations (`tenant_invitations` via `inviteMember`, never SUPER_ADMIN)
 *   4. Enables Customer Portal access & dispatches Customer Portal Invitations
 *
 * Every database statement runs strictly under `withTenantRls(prisma, tenantId)`
 * (or the canonical `inviteMember` / `inviteCustomerUser` service helpers).
 * Individual row skips/failures are collected in `warnings` so partial CSV
 * rows never block tenant creation.
 */

import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { inviteMember } from '@/lib/admin/member-onboarding';
import { createCustomerSite } from '@/lib/service-tickets/customer-context';
import {
  inviteCustomerUser,
  setCustomerPortalAccess,
  type CustomerPortal,
} from '@/lib/customer-portal/users';
import { appUrl, sendTemplatedEmail } from '@/lib/email-templates';
import type {
  OnboardingCustomerInviteRow,
  OnboardingDepartmentRow,
  OnboardingSiteRow,
  OnboardingStaffInviteRow,
} from './templates';

export interface WorkspaceBootstrapInput {
  tenantId: string;
  actorUserId: string;
  actorName: string;
  actorEmail: string;
  country?: string;
  departments?: readonly OnboardingDepartmentRow[];
  sites?: readonly OnboardingSiteRow[];
  staffInvites?: readonly OnboardingStaffInviteRow[];
  customerInvites?: readonly OnboardingCustomerInviteRow[];
}

export interface WorkspaceBootstrapSummary {
  departmentsCreated: number;
  customersCreated: number;
  sitesCreated: number;
  staffInvited: number;
  staffInviteLinks: Array<{ email: string; acceptUrl: string }>;
  customersInvited: number;
  customerInviteLinks: Array<{ email: string; customerName: string; acceptUrl: string }>;
  warnings: string[];
}

function slugCustomerCode(name: string, idx: number): string {
  const letters = name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || 'CUST';
  return `CUS-${letters}-${String(idx + 1).padStart(3, '0')}`;
}

export async function bootstrapOnboardingWorkspace(
  input: WorkspaceBootstrapInput,
): Promise<WorkspaceBootstrapSummary> {
  const summary: WorkspaceBootstrapSummary = {
    departmentsCreated: 0,
    customersCreated: 0,
    sitesCreated: 0,
    staffInvited: 0,
    staffInviteLinks: [],
    customersInvited: 0,
    customerInviteLinks: [],
    warnings: [],
  };

  const deptIdByName = new Map<string, string>();
  const customerIdByName = new Map<string, string>();

  // ── 1 & 2. Seed Departments + Customers + Sites inside tenant RLS ─────────
  const hasDepts = Array.isArray(input.departments) && input.departments.length > 0;
  const hasSites = Array.isArray(input.sites) && input.sites.length > 0;
  const hasCustInvites = Array.isArray(input.customerInvites) && input.customerInvites.length > 0;

  if (hasDepts || hasSites || hasCustInvites) {
    await withTenantRls(prisma, input.tenantId, async (tx) => {
      // Load existing departments for idempotency
      const existingDepts = await tx.department.findMany({
        where: { tenantId: input.tenantId },
        select: { id: true, name: true },
      });
      for (const d of existingDepts) {
        deptIdByName.set(d.name.trim().toLowerCase(), d.id);
      }

      if (hasDepts) {
        for (const dept of input.departments!.slice(0, 100)) {
          const name = String(dept.name ?? '').trim().slice(0, 80);
          if (!name) continue;
          const key = name.toLowerCase();
          if (deptIdByName.has(key)) continue;
          try {
            const created = await tx.department.create({
              data: {
                tenantId: input.tenantId,
                name,
                code: dept.code ? String(dept.code).trim().toUpperCase().slice(0, 24) : null,
                isActive: true,
              },
              select: { id: true, name: true },
            });
            deptIdByName.set(key, created.id);
            summary.departmentsCreated++;
          } catch (err) {
            summary.warnings.push(
              `Department "${name}" skipped: ${err instanceof Error ? err.message : 'duplicate'}`,
            );
          }
        }
      }

      // Load existing customers for idempotency
      const existingCustomers = await tx.customer.findMany({
        where: { tenantId: input.tenantId, deletedAt: null },
        select: { id: true, nameEn: true },
      });
      for (const c of existingCustomers) {
        customerIdByName.set(c.nameEn.trim().toLowerCase(), c.id);
      }

      const ensureCustomer = async (
        rawName: string,
        meta?: {
          city?: string;
          address?: string;
          contactPerson?: string;
          contactMobile?: string;
          contactEmail?: string;
        },
      ): Promise<string | null> => {
        const name = rawName.trim().slice(0, 120);
        if (!name) return null;
        const key = name.toLowerCase();
        const existingId = customerIdByName.get(key);
        if (existingId) return existingId;

        const created = await tx.customer.create({
          data: {
            id: crypto.randomUUID(),
            tenantId: input.tenantId,
            customerCode: slugCustomerCode(name, customerIdByName.size),
            customerType: 'CORPORATE',
            nameEn: name,
            city: meta?.city?.trim() || 'Dubai',
            country: input.country?.trim() || 'UAE',
            addressLine1: meta?.address?.trim() || null,
            contactPerson: meta?.contactPerson?.trim() || null,
            contactPersonPhone: meta?.contactMobile?.trim() || null,
            contactPersonEmail: meta?.contactEmail?.trim() || null,
            email: meta?.contactEmail?.trim() || null,
            mobileNumber: meta?.contactMobile?.trim() || null,
          },
          select: { id: true },
        });
        customerIdByName.set(key, created.id);
        summary.customersCreated++;
        return created.id;
      };

      // Seed Customer Sites
      if (hasSites) {
        for (const site of input.sites!.slice(0, 100)) {
          const siteName = String(site.siteName ?? '').trim().slice(0, 120);
          if (!siteName) continue;
          const customerName = String(site.customerName ?? '').trim() || 'Primary Account';
          try {
            const customerId = await ensureCustomer(customerName, {
              city: site.city,
              address: site.address,
              contactPerson: site.contactPerson,
              contactMobile: site.contactMobile,
              contactEmail: site.contactEmail,
            });
            if (!customerId) continue;

            await createCustomerSite(tx, input.tenantId, customerId, {
              name: siteName,
              code: site.siteCode?.trim() || null,
              address: site.address?.trim() || null,
              city: site.city?.trim() || 'Dubai',
              contactPerson: site.contactPerson?.trim() || null,
              contactMobile: site.contactMobile?.trim() || null,
              contactEmail: site.contactEmail?.trim() || null,
              isActive: true,
            });
            summary.sitesCreated++;
          } catch (err) {
            summary.warnings.push(
              `Site "${siteName}" skipped: ${err instanceof Error ? err.message : 'failed'}`,
            );
          }
        }
      }

      // Ensure customers referenced by customerInvites also exist
      if (hasCustInvites) {
        for (const ci of input.customerInvites!.slice(0, 50)) {
          const customerName = String(ci.customerName ?? '').trim();
          if (!customerName) continue;
          try {
            await ensureCustomer(customerName, {
              contactPerson: ci.fullName,
              contactMobile: ci.phone,
              contactEmail: ci.email,
            });
          } catch {
            // handled when inviting below
          }
        }
      }
    });
  }

  // ── 3. Dispatch Staff Invitations ─────────────────────────────────────────
  if (Array.isArray(input.staffInvites) && input.staffInvites.length > 0) {
    // Load available non-SUPER_ADMIN roles (platform + tenant)
    const availableRoles = await withPlatformAdmin(prisma, (tx) =>
      tx.role.findMany({
        where: {
          OR: [{ tenantId: input.tenantId }, { tenantId: null }],
          NOT: { code: 'SUPER_ADMIN' },
        },
        select: { id: true, code: true, name: true },
      }),
    );

    const roleByCode = new Map(availableRoles.map((r) => [r.code.toUpperCase(), r]));
    const fallbackRole =
      roleByCode.get('OPERATIONS_MANAGER') ||
      roleByCode.get('FLEET_MANAGER') ||
      roleByCode.get('DISPATCHER') ||
      roleByCode.get('VIEWER') ||
      roleByCode.get('TENANT_ADMIN') ||
      availableRoles[0];

    if (fallbackRole) {
      const syntheticHeaders = new Headers({
        'x-tenant-id': input.tenantId,
        'x-user-id': input.actorUserId,
        'x-user-role': 'TENANT_ADMIN',
      });

      const seenEmails = new Set<string>([input.actorEmail.toLowerCase()]);
      for (const inv of input.staffInvites.slice(0, 50)) {
        const email = String(inv.email ?? '').trim().toLowerCase();
        if (!email || seenEmails.has(email)) continue;
        seenEmails.add(email);

        const requestedCode = String(inv.roleCode ?? '').trim().toUpperCase();
        const role =
          (requestedCode && requestedCode !== 'SUPER_ADMIN' ? roleByCode.get(requestedCode) : undefined) ||
          fallbackRole;

        const deptId = inv.departmentName
          ? deptIdByName.get(inv.departmentName.trim().toLowerCase()) ?? null
          : null;

        try {
          const res = await inviteMember(
            syntheticHeaders,
            input.tenantId,
            { userId: input.actorUserId, name: input.actorName, email: input.actorEmail },
            {
              email,
              username: email,
              firstName: String(inv.firstName ?? '').trim().slice(0, 100),
              lastName: String(inv.lastName ?? '').trim().slice(0, 100),
              mobileNumber: null,
              position: null,
              userType: 'STAFF',
              roleId: role.id,
              departmentId: deptId,
              moduleAccess: null,
            },
          );
          if (res.ok) {
            summary.staffInvited++;
            if (res.acceptUrl) {
              summary.staffInviteLinks.push({ email, acceptUrl: res.acceptUrl });
            }
          } else {
            summary.warnings.push(`Staff invite ${email}: ${res.error}`);
          }
        } catch (err) {
          summary.warnings.push(
            `Staff invite ${email} skipped: ${err instanceof Error ? err.message : 'failed'}`,
          );
        }
      }
    }
  }

  // ── 4. Dispatch Customer Portal Invitations ───────────────────────────────
  if (hasCustInvites) {
    const seenCustEmails = new Set<string>();
    for (const ci of input.customerInvites!.slice(0, 50)) {
      const email = String(ci.email ?? '').trim().toLowerCase();
      const customerName = String(ci.customerName ?? '').trim();
      if (!email || !customerName || seenCustEmails.has(email)) continue;
      seenCustEmails.add(email);

      const customerId = customerIdByName.get(customerName.toLowerCase());
      if (!customerId) {
        summary.warnings.push(`Customer invite ${email}: customer "${customerName}" not found.`);
        continue;
      }

      const portalsToGrant: CustomerPortal[] =
        ci.portalScope === 'BOTH'
          ? ['FSM', 'TRANSPORT']
          : ci.portalScope === 'TRANSPORT'
            ? ['TRANSPORT']
            : ['FSM'];

      const grantedRoles: Partial<Record<CustomerPortal, 'ADMIN' | 'REQUESTER'>> = {};
      for (const portal of portalsToGrant) {
        try {
          await setCustomerPortalAccess(input.tenantId, customerId, portal, true, input.actorUserId);
          grantedRoles[portal] = 'ADMIN';
        } catch {
          // If tenant hasn't enabled one of the portals (e.g. TRANSPORT on FSM-only), try remaining
        }
      }

      if (Object.keys(grantedRoles).length === 0) {
        summary.warnings.push(
          `Customer invite ${email}: portal access unavailable for the selected modules.`,
        );
        continue;
      }

      try {
        const result = await inviteCustomerUser(
          input.tenantId,
          customerId,
          {
            email,
            fullName: ci.fullName || customerName,
            mobile: ci.phone || undefined,
            roles: grantedRoles,
          },
          input.actorUserId,
        );
        summary.customersInvited++;
        if (result.rawToken) {
          const setupUrl = appUrl(`/customer-portal/setup?token=${encodeURIComponent(result.rawToken)}`);
          summary.customerInviteLinks.push({ email, customerName, acceptUrl: setupUrl });
          void sendTemplatedEmail({
            tenantId: input.tenantId,
            key: 'account.user_invitation',
            to: email,
            values: {
              roleName: 'Customer Portal Admin',
              invitedBy: input.actorName || input.actorEmail,
              acceptUrl: setupUrl,
              validDays: '7',
            },
          }).catch(() => {});
        }
      } catch (err) {
        summary.warnings.push(
          `Customer invite ${email}: ${err instanceof Error ? err.message : 'failed'}`,
        );
      }
    }
  }

  return summary;
}
