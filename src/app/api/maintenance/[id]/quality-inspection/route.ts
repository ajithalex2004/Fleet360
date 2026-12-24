export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { syncVehicleWithRepair } from '@/lib/maintenance/vehicle-status';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { MaintenanceStatus } from '@/types/maintenance';
import { statusKey } from '@/lib/maintenance/approval-rules';
import { canInspect, findRequest, parseInspection } from '@/lib/maintenance/job-cards';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  publishInspectionPassed,
  publishInspectionFailed,
} from '@/lib/maintenance/publish-event';

// GET /api/maintenance/[id]/quality-inspection
// Returns the latest (or all) quality inspection records for a request.
export async function GET(
    _request: NextRequest,
    props: { params: Promise<{ id: string }> },
) {
    const params = await props.params;

    const authz = requireAuthorizedTenant({ headers: _request.headers, nextUrl: _request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
            const { id } = params;

            const inspections = await tx.qualityInspection.findMany({
                where: { requestId: id, tenantId },
                orderBy: { createdAt: 'desc' },
            });

            return NextResponse.json(JSON.parse(JSON.stringify(inspections)));
        } catch (e) {
            console.error('Failed to fetch quality inspections:', e);
            return NextResponse.json(
                { error: 'Could not load or save the inspection' },
                { status: 500 },
            );
        }
  });
}


// POST /api/maintenance/[id]/quality-inspection
// Creates (or replaces) a quality inspection for the request.
// Body: { inspectorId?, inspectorName?, checklist, notes?, overallResult }
//   overallResult: 'PASS' | 'FAIL' | 'PENDING'
//
// Side-effect: advances MaintenanceRequest.status:
//   PASS  → Ready For Service
//   FAIL  → Inspection Failed
export async function POST(
    request: NextRequest,
    props: { params: Promise<{ id: string }> },
) {
    const params = await props.params;

    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
            const { id } = params;
            const parsed = parseInspection(stripTenantOwnershipFields(await request.json().catch(() => ({}))));
            if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
            const { overallResult, inspectorId, inspectorName, notes, checklist } = parsed.data;

            const existing = await findRequest(tx, tenantId, id);
            if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 });
            if (overallResult !== 'PENDING' && !canInspect(existing.status)) {
                return NextResponse.json(
                    { error: `An inspection can only be recorded while the vehicle is in repair (this request is "${existing.status ?? 'not started'}")` },
                    { status: 409 },
                );
            }

            const inspection = await tx.qualityInspection.create({
                data: {
                    tenantId,
                    requestId:     id,
                    inspectorId,
                    inspectorName,
                    overallResult,
                    notes,
                    inspectedAt:   overallResult !== 'PENDING' ? new Date() : null,
                    checklist:     checklist as Prisma.InputJsonValue,
                },
            });

            // Advance request status based on result + publish inspection event
            if (overallResult === 'PASS' || overallResult === 'FAIL') {
                // Statuses are stored in Title Case; this wrote READY_FOR_SERVICE /
                // INSPECTION_FAILED, which no screen or report recognises.
                const nextStatus = overallResult === 'PASS'
                    ? MaintenanceStatus.READY_FOR_SERVICE
                    : MaintenanceStatus.INSPECTION_FAILED;

                const mr = await tx.maintenanceRequest.update({
                    where: { id },
                    data:  { status: nextStatus },
                });
                await syncVehicleWithRepair(tx, tenantId, existing, mr);
                if (statusKey(existing.status) !== statusKey(nextStatus)) {
                    await tx.statusHistory.create({
                        data: {
                            tenantId,
                            maintenanceRequestId: id,
                            status: nextStatus,
                            date: new Date(),
                            note: `Quality inspection: ${overallResult}`,
                            actor: inspectorName ?? authz.userId ?? 'system',
                        },
                    });
                }

                const mrTenantId = mr.tenantId;
                if (mrTenantId) {
                    const inspectedAt = inspection.inspectedAt
                        ? new Date(inspection.inspectedAt).toISOString()
                        : new Date().toISOString();

                    const qcPayload = {
                        requestId:     id,
                        vehicleId:     mr.vehicleId   ?? '',
                        tenantId:      mrTenantId,
                        requestNumber: mr.workOrderNo ?? null,
                        garageId:      mr.garageId    ?? null,
                        garageName:    null,
                        occurredAt:    inspectedAt,
                    };
                    if (overallResult === 'PASS') {
                        await publishInspectionPassed(id, tenantId, qcPayload);
                    } else {
                        await publishInspectionFailed(id, tenantId, qcPayload);
                    }
                }
            }

            return NextResponse.json(
                JSON.parse(JSON.stringify(inspection)),
                { status: 201 },
            );
        } catch (e) {
            console.error('Failed to create quality inspection:', e);
            return NextResponse.json(
                { error: 'Could not load or save the inspection' },
                { status: 500 },
            );
        }
  });
}

