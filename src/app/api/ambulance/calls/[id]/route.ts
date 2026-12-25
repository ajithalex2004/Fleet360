export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { bestEffortInTx } from '@/lib/db/best-effort';
import {
  CALL_STATUS_TIMESTAMP, type CallStatus, minutesBetween, nextCallStatus,
} from '@/lib/ambulance/call-lifecycle';
import { recordAmbulanceStep } from '@/lib/incidents/ambulance-link';
import { afterAmbulanceStep, afterIncidentClosed } from '@/lib/incidents/follow-up';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
/**
 * PATCH /api/ambulance/calls/[id]
 *   { action: 'advance', to? }  — next status; `to: 'EN_ROUTE'` is the optional step after DISPATCHED
 *   { action: 'assign', vehicleId, driverId, paramedicName }  — send an ambulance
 *   { action: 'update', notes?, destination?, patient…? }
 *
 * A call created from an incident carries each step to that incident
 * (src/lib/incidents/ambulance-link.ts).
 *
 * ambulance_calls.id and driver_id are UUID columns: Postgres refuses to
 * compare or fill them with a text parameter, hence the casts.
 */

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface CallRow {
  status: string; call_no: string; vehicle_id: string | null; vehicle: string | null; incident_id: string | null;
  dispatched_at: Date | null; on_scene_at: Date | null; transport_start_at: Date | null;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const by = req.headers.get('x-user-name') || req.headers.get('x-user-email') || req.headers.get('x-user-id') || 'Ambulance desk';

  // Announced after the commit, never for a change that rolled back.
  const done: { status: CallStatus | null; closedIncident: string | null } = { status: null, closedIncident: null };
  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    // The row is locked so two clicks cannot both read the same status. to_jsonb
    // reads incident_id as null until migration 20261229090000_ambulance_call_incident_link has run.
    const loadCall = async () => (await tx.$queryRawUnsafe<CallRow[]>(
      `SELECT c.status, c.call_no, c.vehicle_id, c.dispatched_at, c.on_scene_at, c.transport_start_at,
              to_jsonb(c)->>'incident_id' AS incident_id,
              (SELECT COALESCE(v.vehicle_code, v.plate_number) FROM vehicles v WHERE v.id = c.vehicle_id) AS vehicle
         FROM ambulance_calls c WHERE c.id::text = $1 AND c.tenant_id = $2 FOR UPDATE OF c`,
      params.id, tenantId,
    ))[0];
    const stepDone = async (status: CallStatus) => {
      done.status = status;
      const call = await loadCall();
      if (!call?.incident_id) return;
      done.closedIncident = await bestEffortInTx(tx, 'ambulance-call.incident', () => recordAmbulanceStep(tx, {
        tenantId, incidentId: call.incident_id as string, callNo: call.call_no, vehicle: call.vehicle, status, by,
      })) ?? null;
    };

    try {
      const body = stripTenantOwnershipFields(await req.json());
      const { action } = body;

      if (action === 'advance') {
        const call = await loadCall();
        if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

        const to = typeof body.to === 'string' ? body.to : null;
        const nextStatus = nextCallStatus(call.status, to);
        if (!nextStatus) {
          return NextResponse.json({ error: to ? `A ${call.status} call cannot move to ${to}` : 'No next status available' }, { status: 400 });
        }

        const sets = ['status = $1', 'updated_at = NOW()'];
        const vals: unknown[] = [nextStatus, params.id, tenantId];
        const stamp = CALL_STATUS_TIMESTAMP[nextStatus];
        if (stamp) sets.push(`${stamp} = NOW()`);
        const now = new Date();
        const [column, minutes] =
          nextStatus === 'ON_SCENE' ? ['response_time_min', minutesBetween(call.dispatched_at, now)]
          : nextStatus === 'TRANSPORTING' ? ['scene_time_min', minutesBetween(call.on_scene_at, now)]
          : nextStatus === 'AT_HOSPITAL' ? ['transport_time_min', minutesBetween(call.transport_start_at, now)]
          : [null, null];
        if (column) { vals.push(minutes); sets.push(`${column} = $${vals.length}::int`); }

        await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls SET ${sets.join(', ')} WHERE id::text = $2 AND tenant_id = $3`, ...vals,
        );

        // When cleared: mark vehicle as AVAILABLE again
        if (nextStatus === 'CLEARED' && call.vehicle_id) {
          await bestEffortInTx(tx, 'ambulance-call.release-vehicle', () => tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW() WHERE id = $1
               AND COALESCE(status, '') NOT IN ('MAINTENANCE', 'GROUNDED')`, call.vehicle_id,
          ));
        }

        await stepDone(nextStatus);
        return NextResponse.json({ ok: true, newStatus: nextStatus });
      }

      if (action === 'assign') {
        const { vehicleId, driverId, paramedicName } = body;
        if (driverId && !UUID_RE.test(String(driverId))) {
          return NextResponse.json({ error: 'driverId is not valid' }, { status: 400 });
        }
        const assigned = await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET vehicle_id = $1, driver_id = $2::uuid, paramedic_name = $3,
                  status = 'DISPATCHED', dispatched_at = NOW(), updated_at = NOW()
            WHERE id::text = $4 AND tenant_id = $5`,
          vehicleId || null, driverId || null, paramedicName || null, params.id, tenantId,
        );
        if (assigned === 0) return NextResponse.json({ error: 'Call not found' }, { status: 404 });
        // Mark vehicle as DISPATCHED
        if (vehicleId) {
          await bestEffortInTx(tx, 'ambulance-call.dispatch-vehicle', () => tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'DISPATCHED', updated_at = NOW() WHERE id = $1`, vehicleId,
          ));
        }
        await stepDone('DISPATCHED');
        return NextResponse.json({ ok: true, newStatus: 'DISPATCHED' });
      }

      if (action === 'update') {
        const { notes, destination, patientName, patientAge, patientGender, chiefComplaint } = body;
        const updated = await tx.$executeRawUnsafe(
          `UPDATE ambulance_calls
              SET notes = COALESCE($1, notes),
                  destination = COALESCE($2, destination),
                  patient_name = COALESCE($3, patient_name),
                  patient_age = COALESCE($4::int, patient_age),
                  patient_gender = COALESCE($5, patient_gender),
                  chief_complaint = COALESCE($6, chief_complaint),
                  updated_at = NOW()
            WHERE id::text = $7 AND tenant_id = $8`,
          notes ?? null, destination ?? null, patientName ?? null, patientAge ?? null, patientGender ?? null,
          chiefComplaint ?? null, params.id, tenantId,
        );
        if (updated === 0) return NextResponse.json({ error: 'Call not found' }, { status: 404 });
        return NextResponse.json({ ok: true });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    } catch (err) {
      done.status = done.closedIncident = null;
      console.error('[ambulance/calls/:id PATCH]', err);
      return NextResponse.json({ error: 'Failed to update call' }, { status: 500 });
    }
  });
  if (done.status) afterAmbulanceStep(tenantId, params.id, done.status);
  if (done.closedIncident) afterIncidentClosed(tenantId, done.closedIncident);
  return res;
}
