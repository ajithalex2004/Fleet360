export const dynamic = 'force-dynamic';

/**
 * Incident Damaged-Vehicle Auto-Grounding & Workshop Work Order Bridge (P1 Parity)
 * ---------------------------------------------------------------------------------
 * POST /api/incidents/[id]/ground-vehicle
 *
 * Atomically executes all safety & maintenance grounding steps inside `withTenantRls`:
 *  1. Locks the damaged vehicle (`FOR UPDATE`) and transitions `vehicles.status = 'MAINTENANCE'`
 *  2. Marks any linked `driver_availability` / `ambulance_capabilities` rows as `OFFLINE` / `MAINTENANCE`
 *     so neither Dispatch nor Fleet Operations can accidentally assign a damaged asset
 *  3. Generates a collision-free `FWO-NNNNNN` work order in `public.fleet_work_orders`
 *     using a tenant-scoped `pg_advisory_xact_lock`
 *  4. Links `vehicle_grounded = TRUE`, `work_order_id`, `work_order_no`, and `estimated_cost_aed`
 *     on `operations.incidents` + appends a timeline note + logs audit
 *  5. Broadcasts live SSE notifications across Incidents, Maintenance Action Centre, and Ambulance CAD
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import {
  notifyAmbulanceCadChanged,
  notifyIncidentLiveChanged,
  notifyMaintenanceChanged,
} from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  const { response, groundedMeta } = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const bodyRaw = await req.json().catch(() => ({}));
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        vehicleId: bodyVehicleId,
        damageDescription,
        estimatedCostAed,
        priority = 'HIGH',
      } = body as {
        vehicleId?: string | null;
        damageDescription?: string | null;
        estimatedCostAed?: number | string | null;
        priority?: string;
      };

      type IncRow = {
        id: string;
        incident_no: string | null;
        incident_type: string | null;
        severity: string | null;
        description: string | null;
        vehicle_id: string | null;
        vehicle_grounded?: boolean | null;
        work_order_no?: string | null;
      };
      const incRows =
        (await bestEffortInTx(tx, 'incidents.ground.loadFull', () =>
          tx.$queryRawUnsafe<IncRow[]>(
            `SELECT id::text, incident_no, incident_type, severity, description,
                    vehicle_id::text, vehicle_grounded, work_order_no
               FROM operations.incidents
              WHERE id::text = $1 AND tenant_id::text = $2
              FOR UPDATE`,
            incidentId,
            tenantId,
          ),
        )) ??
        (await tx.$queryRawUnsafe<IncRow[]>(
          `SELECT id::text, incident_no, incident_type, severity, description, vehicle_id::text
             FROM operations.incidents
            WHERE id::text = $1 AND tenant_id::text = $2
            FOR UPDATE`,
          incidentId,
          tenantId,
        ));

      const inc = incRows[0];
      if (!inc) {
        return {
          response: NextResponse.json({ error: 'Incident not found' }, { status: 404 }),
          groundedMeta: null as { vehicleId: string; plateNumber: string | null; workOrderNo: string | null; isAmbulance: boolean } | null,
        };
      }

      const targetVehicleId = bodyVehicleId?.trim() || inc.vehicle_id;
      if (!targetVehicleId) {
        return {
          response: NextResponse.json(
            { error: 'No vehicle linked to this incident. Select a vehicleId to ground.' },
            { status: 400 },
          ),
          groundedMeta: null,
        };
      }

      // Lock damaged vehicle inside tenant
      const [vehicle] = await tx.$queryRawUnsafe<Array<{
        id: string;
        plate_number: string | null;
        status: string | null;
        vehicle_usage: string | null;
      }>>(
        `SELECT id::text,
                COALESCE(plate_number, license_plate, registration_no) AS plate_number,
                status,
                vehicle_usage
           FROM vehicles
          WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL
          FOR UPDATE`,
        targetVehicleId,
        tenantId,
      );
      if (!vehicle) {
        return {
          response: NextResponse.json({ error: 'Vehicle not found in this tenant' }, { status: 404 }),
          groundedMeta: null,
        };
      }

      // 1. Ground vehicle -> MAINTENANCE
      await tx.$executeRawUnsafe(
        `UPDATE vehicles SET status = 'MAINTENANCE', updated_at = NOW()
          WHERE id::text = $1 AND tenant_id::text = $2`,
        targetVehicleId,
        tenantId,
      );

      // 2. Pull vehicle out of live dispatch & ambulance readiness pools
      await bestEffortInTx(tx, 'incidents.ground.offlineDriver', () =>
        tx.$executeRawUnsafe(
          `UPDATE driver_availability
              SET status = 'OFFLINE', current_job_id = NULL, updated_at = NOW()
            WHERE vehicle_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
          targetVehicleId,
          tenantId,
        ),
      );
      await bestEffortInTx(tx, 'incidents.ground.maintAmbulanceCap', () =>
        tx.$executeRawUnsafe(
          `UPDATE ambulance_capabilities
              SET operational_status = 'MAINTENANCE', updated_at = NOW()
            WHERE vehicle_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
          targetVehicleId,
          tenantId,
        ),
      );

      // 3. Create collision-free Maintenance Work Order (`fleet_work_orders`)
      const woPriority = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(String(priority).toUpperCase())
        ? String(priority).toUpperCase()
        : inc.severity === 'CRITICAL'
          ? 'CRITICAL'
          : 'HIGH';
      const woDescription = [
        `[AUTO-GROUNDED FROM INCIDENT ${inc.incident_no ?? incidentId}]`,
        damageDescription?.trim() || inc.description || `${inc.incident_type ?? 'Safety'} incident damage inspection required prior to return-to-service.`,
      ].join(' ');

      let workOrderId: string | null = null;
      let workOrderNo: string | null = inc.work_order_no ?? null;

      if (!workOrderNo && UUID_RE.test(targetVehicleId)) {
        const createdWo = await bestEffortInTx(tx, 'incidents.ground.createWorkOrder', async () => {
          await tx.$queryRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
            `fwo_number:${tenantId}`,
          );
          const countRows = await tx.$queryRawUnsafe<Array<{ cnt: bigint }>>(
            `SELECT COUNT(*) AS cnt FROM fleet_work_orders WHERE tenant_id = $1`,
            tenantId,
          );
          const nextNum = Number(countRows[0]?.cnt ?? 0) + 1;
          const woNum = `FWO-${String(nextNum).padStart(6, '0')}`;
          const insertedWo = await tx.$queryRawUnsafe<Array<{ id: string; wo_number: string }>>(
            `INSERT INTO fleet_work_orders (
               wo_number, vehicle_id, description, status, priority, wo_type,
               requested_by, tenant_id, created_at, updated_at
             ) VALUES (
               $1, $2::uuid, $3, 'OPEN', $4, 'CORRECTIVE',
               $5, $6, NOW(), NOW()
             )
             RETURNING id::text, wo_number`,
            woNum,
            targetVehicleId,
            woDescription,
            woPriority,
            req.headers.get('x-user-id') ?? 'Incident Command',
            tenantId,
          );
          return insertedWo[0] ?? null;
        });

        if (createdWo) {
          workOrderId = createdWo.id;
          workOrderNo = createdWo.wo_number;
        }
      }

      // 4. Mark incident grounded + link work order + store estimated repair cost
      const parsedCost = estimatedCostAed !== '' && estimatedCostAed != null ? Number(estimatedCostAed) : null;
      const effCost = parsedCost != null && Number.isFinite(parsedCost) && parsedCost >= 0 ? parsedCost : null;

      await bestEffortInTx(tx, 'incidents.ground.updateIncident', () =>
        tx.$executeRawUnsafe(
          `UPDATE operations.incidents
              SET vehicle_id         = COALESCE(vehicle_id, $1),
                  vehicle_grounded   = TRUE,
                  work_order_id      = COALESCE($2::uuid, work_order_id),
                  work_order_no      = COALESCE($3, work_order_no),
                  estimated_cost_aed = COALESCE($4, estimated_cost_aed),
                  updated_at         = NOW()
            WHERE id::text = $5 AND tenant_id::text = $6`,
          targetVehicleId,
          workOrderId,
          workOrderNo,
          effCost,
          incidentId,
          tenantId,
        ),
      );

      // 5. Append automatic incident timeline note & audit trail
      const actor = req.headers.get('x-user-id') ?? 'Safety Command';
      await bestEffortInTx(tx, 'incidents.ground.addNote', () =>
        tx.$executeRawUnsafe(
          `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id)
           VALUES ($1, 'ESCALATION', $2, $3, $4)`,
          incidentId,
          `Vehicle ${vehicle.plate_number ?? targetVehicleId} grounded (status → MAINTENANCE)${workOrderNo ? ` & Workshop Work Order ${workOrderNo} opened` : ''}${effCost != null ? ` · Est. damage AED ${effCost.toLocaleString()}` : ''}.`,
          actor,
          tenantId,
        ),
      );

      await logAuditInTx({
        tenantId,
        entityType: 'Incident',
        entityId: incidentId,
        action: 'GROUND_VEHICLE',
        userId: actor,
        details: `Grounded vehicle ${vehicle.plate_number ?? targetVehicleId} to MAINTENANCE${workOrderNo ? ` with work order ${workOrderNo}` : ''}`,
      }, tx);

      return {
        response: NextResponse.json({
          ok: true,
          incidentId,
          vehicleId: targetVehicleId,
          plateNumber: vehicle.plate_number,
          vehicleStatus: 'MAINTENANCE',
          vehicleGrounded: true,
          workOrderId,
          workOrderNo,
          estimatedCostAed: effCost,
        }),
        groundedMeta: {
          vehicleId: targetVehicleId,
          plateNumber: vehicle.plate_number,
          workOrderNo,
          isAmbulance: (vehicle.vehicle_usage ?? '').toUpperCase() === 'AMBULANCE',
        },
      };
    } catch (err) {
      console.error('[incidents/:id/ground-vehicle POST]', err);
      return {
        response: NextResponse.json({ error: 'Failed to ground vehicle & create work order' }, { status: 500 }),
        groundedMeta: null,
      };
    }
  });

  if (groundedMeta) {
    notifyIncidentLiveChanged(tenantId, 'incident.vehicle.grounded', {
      incidentId,
      vehicleId: groundedMeta.vehicleId,
      plateNumber: groundedMeta.plateNumber,
      workOrderNo: groundedMeta.workOrderNo,
    });
    notifyMaintenanceChanged(tenantId, {
      incidentId,
      vehicleId: groundedMeta.vehicleId,
      workOrderNo: groundedMeta.workOrderNo,
    });
    if (groundedMeta.isAmbulance) {
      notifyAmbulanceCadChanged(tenantId, 'ambulance.unit.grounded', {
        vehicleId: groundedMeta.vehicleId,
      });
    }
  }

  return response;
}
