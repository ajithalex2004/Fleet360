export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { ensureFleetSchema } from '@/lib/fleet/schema';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { sqlCast } from '@/lib/fleet/sql-cast';

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export async function GET(_: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  await ensureFleetSchema();
  return withTenantRls(prisma, tenantId, async (tx) => {
      try {
        const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(
          "SELECT * FROM fleet_vehicle_insurance WHERE id::text = $1", params.id
        );
        if (!rows.length) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        return NextResponse.json(rows[0]);
      } catch (e) {
        return NextResponse.json({ error: errorMessage(e, 'Failed to fetch') }, { status: 500 });
      }
  });
}


export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  await ensureFleetSchema();
  return withTenantRls(prisma, tenantId, async (tx) => {
      try {
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const now = new Date().toISOString();
        const fieldMap: Record<string, string> = {
          vehicleId: 'vehicle_id',
          policyNumber: 'policy_number',
          insurer: 'insurer',
          policyType: 'policy_type',
          startDate: 'start_date',
          endDate: 'end_date',
          premiumAmount: 'premium_amount',
          coverageAmount: 'coverage_amount',
          deductible: 'deductible',
          status: 'status',
          renewalReminderDays: 'renewal_reminder_days',
          documentUrl: 'document_url',
          notes: 'notes',
        };
        const sets: string[] = [`updated_at = $1::timestamptz`];
        const vals: unknown[] = [now];
        let idx = 2;
        for (const [key, col] of Object.entries(fieldMap)) {
          if (key in body) { sets.push(`${col} = $${idx++}${sqlCast('fleet_vehicle_insurance', col)}`); vals.push(body[key]); }
        }
        vals.push(params.id);
        await tx.$executeRawUnsafe(
          `UPDATE fleet_vehicle_insurance SET ${sets.join(', ')} WHERE id::text = $${idx}`, ...vals
        );
        // Sync vehicle expiry if endDate provided
        if (body.endDate) {
          const insRows = await tx.$queryRawUnsafe<Array<{ vehicle_id: unknown }>>(
            "SELECT vehicle_id FROM fleet_vehicle_insurance WHERE id::text = $1", params.id
          );
          if (insRows.length) {
            // vehicles.insurance_expiry (the column was misnamed here as
            // insurance_expiry_date, and the failed statement aborted the
            // transaction, so every end-date change failed).
            await tx.$executeRawUnsafe(
              "UPDATE vehicles SET insurance_expiry = $1::timestamptz WHERE id::text = $2",
              new Date(body.endDate).toISOString(), String(insRows[0].vehicle_id)
            );
          }
        }
        const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(
          "SELECT * FROM fleet_vehicle_insurance WHERE id::text = $1", params.id
        );
        return NextResponse.json(rows[0]);
      } catch (e) {
        return NextResponse.json({ error: errorMessage(e, 'Failed to update') }, { status: 500 });
      }
  });
}


export async function DELETE(_: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  await ensureFleetSchema();
  return withTenantRls(prisma, tenantId, async (tx) => {
      try {
        await tx.$executeRawUnsafe(
          "DELETE FROM fleet_vehicle_insurance WHERE id::text = $1", params.id
        );
        return NextResponse.json({ success: true });
        } catch (e) {
        return NextResponse.json({ error: errorMessage(e, 'Failed to delete') }, { status: 500 });
      }
  });
}

