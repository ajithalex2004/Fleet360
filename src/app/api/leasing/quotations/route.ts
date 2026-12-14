export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { lockSerialSeries } from '@/lib/leasing/serial-lock';

interface QuotationVehicleInput {
  vehicleType?: string;
  make?: string | null;
  model?: string | null;
  year?: number;
  quantity?: number | string;
  monthlyRate?: number | string;
}

interface QuotationLineItemInput {
  itemType?: string;
  description?: string;
  vehicleType?: string;
  quantity?: number | string;
  unitRate?: number | string | null;
  monthlyAmount?: number | string | null;
  totalAmount?: number | string | null;
  currency?: string;
  notes?: string | null;
}

/**
 * Quotation list (GET) + create (POST).
 *
 * Multi-tenant: every operation is scoped by x-tenant-id from the
 * middleware. Layer 2.5 fix that closes TENANT-001 for the quotation
 * surface. The schema-side tenantId column is set by the migration
 * `20260627000001_add_tenant_id_to_leasing_tables`.
 */
export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const quotations = await tx.leaseQuotation.findMany({
          where: { tenantId, deletedAt: null },
          include: {
            lineItems: true,
            vehicles:  true,
            lessee:    true,
          },
          orderBy: { createdAt: 'desc' },
        });

        const safe = quotations.map(q => ({
          ...q,
          vehicles:  Array.isArray(q.vehicles)  ? q.vehicles  : [],
          lineItems: Array.isArray(q.lineItems) ? q.lineItems : [],
        }));

        return NextResponse.json(safe);
      } catch (e) {
        console.error('GET /api/leasing/quotations error:', e);
        return NextResponse.json({ error: 'Failed to fetch quotations' }, { status: 500 });
      }
  });
}


export async function POST(request: NextRequest) {
  const authz = requireAuthorizedTenant(request);
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  try {
    const body = await request.json();

    // Strip relational/extra fields that aren't on the LeaseQuotation model
    const {
      vehicles, lineItems, items, deposit, totalAmount, mileageAllowance,
      lesseeId, monthlyRate, termMonths, ...quotationData
    } = body;
    delete quotationData.excessMileageRate;
    delete quotationData.lessee;
    delete quotationData.inquiry;
    delete quotationData.approvalSteps;
    delete quotationData.contracts;

    const baseMonthlyRate = quotationData.baseMonthlyRate ?? (monthlyRate != null ? Number(monthlyRate) : null);
    const totalMonthlyRate = quotationData.totalMonthlyRate ?? (monthlyRate != null ? Number(monthlyRate) : null);
    const totalContractValue = quotationData.totalContractValue ?? (totalAmount != null ? Number(totalAmount) : null);
    const securityDeposit = quotationData.securityDeposit ?? (deposit != null ? Number(deposit) : null);
    const mileageCap = quotationData.mileageCap ?? (mileageAllowance != null ? Number(mileageAllowance) : null);
    const durationMonths = quotationData.durationMonths != null
      ? Number(quotationData.durationMonths)
      : (termMonths != null ? Number(termMonths) : null);
    const resolvedLineItems = (Array.isArray(lineItems) && lineItems.length > 0)
      ? lineItems
      : (Array.isArray(items) && items.length > 0 ? items : null);

    // No UI today submits itemized lineItems directly — it collects one
    // aggregate cost per category instead (accessoriesCost, servicesCost,
    // etc., which map straight to LeaseQuotation's own columns). When the
    // caller doesn't supply explicit lineItems, derive one LeaseQuotationItem
    // per non-zero category from those aggregates so the itemized breakdown
    // the schema was built for is actually populated with real data, rather
    // than staying permanently empty. Explicit lineItems (if a future caller
    // sends granular entries) always take precedence.
    const autoLineItems: Array<{ itemType: string; description: string; amount: number }> = [];
    if (Number(quotationData.accessoriesCost) > 0) {
      autoLineItems.push({ itemType: 'ACCESSORY', description: 'Accessories', amount: Number(quotationData.accessoriesCost) });
    }
    if (Number(quotationData.servicesCost) > 0) {
      autoLineItems.push({ itemType: 'SERVICE', description: 'Additional services', amount: Number(quotationData.servicesCost) });
    }
    if (quotationData.insuranceIncluded && Number(quotationData.insuranceCost) > 0) {
      autoLineItems.push({ itemType: 'INSURANCE', description: 'Insurance', amount: Number(quotationData.insuranceCost) });
    }
    if (quotationData.maintenanceIncluded && Number(quotationData.maintenanceCost) > 0) {
      autoLineItems.push({ itemType: 'MAINTENANCE', description: 'Maintenance', amount: Number(quotationData.maintenanceCost) });
    }
    if (quotationData.driverIncluded && Number(quotationData.driverCost) > 0) {
      autoLineItems.push({ itemType: 'DRIVER', description: 'Driver services', amount: Number(quotationData.driverCost) });
    }

    const quotation = await withTenantRls(prisma, tenantId, async (tx) => {
      if (lesseeId) {
        const lesseeRecord = await tx.lessee.findFirst({
          where: { id: lesseeId, tenantId },
        });
        if (!lesseeRecord) {
          const err: Error & { statusCode?: number } = new Error(`Customer '${lesseeId}' not found in current tenant`);
          err.statusCode = 400;
          throw err;
        }
      }

      // G13: serialize quotation-number generation per tenant so two
      // concurrent creates can't compute the same count()+1.
      await lockSerialSeries(tx, tenantId, 'quotation');
      const countExisting = await tx.leaseQuotation.count({ where: { tenantId } });
      const quotationNumber = `QUO-${String(countExisting + 1).padStart(4, '0')}`;
      return tx.leaseQuotation.create({
      data: {
        ...quotationData,
        baseMonthlyRate,
        totalMonthlyRate,
        ...(totalContractValue != null ? { totalContractValue } : {}),
        ...(securityDeposit != null ? { securityDeposit } : {}),
        ...(mileageCap != null ? { mileageCap } : {}),
        ...(durationMonths != null ? { durationMonths } : {}),
        tenantId,
        quotationNumber,
        status: quotationData.status ?? 'NEW',
        ...(lesseeId ? { lessee: { connect: { id: lesseeId } } } : {}),
        ...(Array.isArray(vehicles) && vehicles.length > 0 ? {
          vehicles: {
            create: vehicles.map((v: QuotationVehicleInput) => ({
              vehicleType: v.vehicleType ?? 'SEDAN',
              make:        v.make        ?? null,
              model:       v.model       ?? null,
              year:        v.year        ?? new Date().getFullYear(),
              quantity:    Number(v.quantity)    || 1,
              monthlyRate: Number(v.monthlyRate) || 0,
              tenantId,
            })),
          },
        } : {}),
        ...(Array.isArray(resolvedLineItems) && resolvedLineItems.length > 0 ? {
          lineItems: {
            create: resolvedLineItems.map((li: QuotationLineItemInput) => ({
              itemType:      li.itemType ?? 'OTHER',
              description:   li.description || li.vehicleType || li.itemType || 'Item',
              quantity:      Number(li.quantity) || 1,
              unitRate:      li.unitRate      != null ? Number(li.unitRate)      : (li.monthlyAmount != null ? Number(li.monthlyAmount) : null),
              monthlyAmount: li.monthlyAmount != null ? Number(li.monthlyAmount) : null,
              totalAmount:   li.totalAmount   != null ? Number(li.totalAmount)   : null,
              currency:      li.currency ?? quotationData.currency ?? 'AED',
              notes:         li.notes ?? null,
              tenantId,
            })),
          },
        } : autoLineItems.length > 0 ? {
          lineItems: {
            create: autoLineItems.map(it => ({
              itemType:      it.itemType,
              description:   it.description,
              quantity:      1,
              unitRate:      it.amount,
              monthlyAmount: it.amount,
              totalAmount:   durationMonths ? it.amount * durationMonths : null,
              currency:      quotationData.currency ?? 'AED',
              tenantId,
            })),
          },
        } : {}),
      },
      // lessee: true so the row the frontend adds to its list immediately
      // after create has a real lessee.name — without it, the create
      // response's `lessee` field is missing (not just null), and every
      // subsequent optimistic status update in the wizard spreads that same
      // object forward, so the row shows blank/'-' for lessee until a full
      // page reload re-fetches from GET (which already included it).
      include: { lineItems: true, vehicles: true, lessee: true },
    });
    });

    return NextResponse.json({
      ...quotation,
      vehicles:  Array.isArray(quotation.vehicles)  ? quotation.vehicles  : [],
      lineItems: Array.isArray(quotation.lineItems) ? quotation.lineItems : [],
    }, { status: 201 });
    } catch (e: unknown) {
    const err = typeof e === 'object' && e !== null ? (e as { statusCode?: number; message?: string }) : undefined;
    const message = e instanceof Error ? e.message : err?.message;
    console.error('POST /api/leasing/quotations error:', message);
    const status = err?.statusCode ?? (message?.includes('not found in current tenant') ? 400 : 500);
    return NextResponse.json(
      { error: message ?? 'Failed to create quotation' },
      { status }
    );
  }
}
