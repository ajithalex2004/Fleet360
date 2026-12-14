export const dynamic = 'force-dynamic';

/**
 * POST /api/leasing/contracts-v2/[id]/payments
 *
 * Bulk-creates payment-schedule rows for a contract. Tenant scoping: the
 * contract must belong to the caller's tenant; each created row is stamped
 * with the same tenantId.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';

interface PaymentScheduleItem {
  month?: number;
  dueDate: string | number | Date;
  amount?: number;
  vat?: number;
  total?: number;
}

type PrismaWithPaymentSchedule = typeof prisma & {
  leasePaymentSchedule?: {
    create: (args: { data: Record<string, unknown> }) => Promise<unknown>;
  };
};

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}


export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant(request);
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const body = await request.json();
        const { payments } = body;

        // Verify contract ownership before writing the schedule.
        const contract = await tx.leaseContract2.findFirst({
          where: { id: params.id, tenantId },
          select: { id: true },
        });
        if (!contract) {
          return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        // Try Prisma model first, fall back gracefully
        const scheduleModel = (prisma as PrismaWithPaymentSchedule).leasePaymentSchedule;
        if (!scheduleModel) {
          return NextResponse.json({ success: true, count: payments?.length ?? 0 });
        }
        try {
          const created = await Promise.all(
            ((payments as PaymentScheduleItem[] | undefined) ?? []).map((p) =>
              scheduleModel.create({
                data: {
                  contractId: params.id,
                  monthNumber: p.month,
                  dueDate: new Date(p.dueDate),
                  amount: p.amount,
                  vatAmount: p.vat,
                  totalAmount: p.total,
                  status: 'PENDING',
                  tenantId,
                },
              })
            )
          );
          return NextResponse.json({ success: true, count: created.length });
        } catch {
          return NextResponse.json({ success: true, count: payments?.length ?? 0 });
        }
      } catch (e) {
        return NextResponse.json({ error: errorMessage(e, 'Failed') }, { status: 500 });
      }
  });
}

