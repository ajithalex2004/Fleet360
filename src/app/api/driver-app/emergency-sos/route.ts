export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { requireDriverActor } from '@/lib/driver-app-actor';
import { requireDriverSessionForTenant } from '@/lib/driver-session';
import { withTenantRls } from '@/lib/rls';
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { prisma } from '@/lib/prisma';
import { raiseAlert } from '@/lib/alerts/raise';
import { logAudit } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { scheduleDispatchInBackground } from '@/lib/dispatch/engine';
import {
  createDispatchJobForAmbulanceCall,
  nextAmbulanceCallNumber,
  nextIncidentNumber,
} from '@/lib/dispatch/ambulance-sync';
import { publishEvent } from '@/lib/agents/orchestrator';
import { notifyAmbulanceCadChanged, notifyIncidentLiveChanged } from '@/lib/realtime/publish';

export const runtime = 'nodejs';

const MEDICAL_SOS_TYPES = new Set([
  'MEDICAL',
  'MEDICAL_EMERGENCY',
  'INJURY',
  'ACCIDENT',
  'CRASH',
  'COLLISION',
  'HEALTH',
]);

/**
 * POST /api/driver-app/emergency-sos
 *
 * P0 Stabilized Emergency SOS Bridge:
 *  1. Raises CRITICAL `SOS_PANIC_TRIGGERED` alert into the Alert Outbox
 *  2. Automatically creates a `CRITICAL` incident in `operations.incidents` (`module_source = 'DRIVER_SOS'`)
 *     with live driver GPS coordinates, vehicle, and driver links
 *  3. For medical / accident / injury SOS types, automatically logs a paired `CRITICAL`
 *     `ambulance_calls` + `P1` `dispatch_jobs` record and triggers the RLS-scoped Auto-Dispatch Engine
 *  4. Publishes `incident.created` to trigger the AI Incident Auto-Triage Agent live
 */
export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const session = await requireDriverSessionForTenant(req, tenantId);
  if (session instanceof NextResponse) return session;

  const baseUrl = `${req.nextUrl.protocol}//${req.nextUrl.host}`;

  const { response, createdIncident, createdAmbulanceCall, dispatchJobToRun } = await withTenantRls(prisma, tenantId, async (tx) => {
    const actor = await requireDriverActor(tx, session);
    if (actor instanceof NextResponse) {
      return {
        response: actor,
        createdIncident: null,
        createdAmbulanceCall: null as { id: string; callNo: string } | null,
        dispatchJobToRun: null as string | null,
      };
    }

    try {
      const rawBody = await req.json().catch(() => ({}));
      const body = stripTenantOwnershipFields(rawBody);

      const {
        lat,
        lng,
        speedKmh = 0,
        emergencyType = 'GENERAL_EMERGENCY',
        notes,
        requestAmbulance,
      } = body as {
        lat?: number | string | null;
        lng?: number | string | null;
        speedKmh?: number | string;
        emergencyType?: string;
        notes?: string;
        requestAmbulance?: boolean;
      };

      const numLat = lat != null && lat !== '' ? Number(lat) : null;
      const numLng = lng != null && lng !== '' ? Number(lng) : null;
      const hasCoords = numLat != null && numLng != null && Number.isFinite(numLat) && Number.isFinite(numLng);
      const speed = Number.isFinite(Number(speedKmh)) ? Number(speedKmh) : 0;
      const normType = String(emergencyType || 'GENERAL_EMERGENCY').toUpperCase();
      const needsMedical = Boolean(requestAmbulance) || MEDICAL_SOS_TYPES.has(normType);

      const vehicle = actor.activeTrip?.vehicle ?? actor.shiftVehicle;
      const vehiclePlate = vehicle?.plate ?? null;
      const driverName = actor.driverName;
      const userId = actor.driverId;
      const now = new Date();
      const subjectType = vehicle ? 'Vehicle' : 'Driver';
      const subjectId = vehicle?.id ?? actor.driverId;
      const coordLabel = hasCoords ? `GPS (${numLat!.toFixed(5)}, ${numLng!.toFixed(5)})` : 'GPS unavailable';
      const description =
        `Driver ${driverName} triggered emergency SOS (${normType}). ` +
        `Vehicle: ${vehiclePlate || 'Unassigned'}. ${coordLabel}. Speed: ${speed.toFixed(0)} km/h. ` +
        `Notes: ${notes || 'Immediate assistance requested'}.`;

      // 1. Raise CRITICAL Alert into Outbox
      await raiseAlert({
        tenantId,
        code: 'SOS_PANIC_TRIGGERED',
        sourceModule: 'driver-app',
        subjectType,
        subjectId,
        title: `🚨 DRIVER EMERGENCY SOS — ${vehiclePlate || 'Vehicle'}`,
        description,
        severity: 'CRITICAL',
        dedupeKey: `SOS_PANIC:${subjectId}:${Math.floor(now.getTime() / 60000)}`,
        actor: userId,
        context: {
          lat: hasCoords ? numLat : null,
          lng: hasCoords ? numLng : null,
          speedKmh: speed,
          driverId: actor.driverId,
          vehicleId: vehicle?.id ?? null,
          tripId: actor.activeTrip?.id ?? null,
          vehiclePlate,
          driverName,
          emergencyType: normType,
          notes,
          timestamp: now.toISOString(),
        },
      });

      // 2. Auto-create CRITICAL Incident in operations.incidents
      const incidentNo = await nextIncidentNumber(tx);
      const incidentType = normType.includes('MEDICAL') || normType.includes('HEALTH') ? 'MEDICAL' : 'ACCIDENT';

      let incRows = await bestEffortInTx(tx, 'sos.createIncidentFull', () =>
        tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
          `INSERT INTO operations.incidents (
             id, tenant_id, incident_no, incident_type, severity, status,
             description, location, vehicle_id, driver_id, incident_date,
             injuries_reported, module_source, lat, lng, created_at, updated_at
           ) VALUES (
             gen_random_uuid(), $1, $2, $3, 'CRITICAL', 'ESCALATED',
             $4, $5, $6, $7, $8,
             $9, 'DRIVER_SOS', $10, $11, NOW(), NOW()
           )
           RETURNING id::text, incident_no`,
          tenantId,
          incidentNo,
          incidentType,
          description,
          `${vehiclePlate ? `${vehiclePlate} · ` : ''}${coordLabel}`,
          vehicle?.id ?? null,
          actor.driverId,
          now,
          needsMedical,
          hasCoords ? numLat : null,
          hasCoords ? numLng : null,
        ),
      );
      if (!incRows?.[0]) {
        incRows = await bestEffortInTx(tx, 'sos.createIncidentBasic', () =>
          tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
            `INSERT INTO operations.incidents (
               id, tenant_id, incident_no, incident_type, severity, status,
               description, location, vehicle_id, driver_id, incident_date,
               injuries_reported, module_source, created_at, updated_at
             ) VALUES (
               gen_random_uuid(), $1, $2, $3, 'CRITICAL', 'ESCALATED',
               $4, $5, $6, $7, $8,
               $9, 'DRIVER_SOS', NOW(), NOW()
             )
             RETURNING id::text, incident_no`,
            tenantId,
            incidentNo,
            incidentType,
            description,
            `${vehiclePlate ? `${vehiclePlate} · ` : ''}${coordLabel}`,
            vehicle?.id ?? null,
            actor.driverId,
            now,
            needsMedical,
          ),
        );
      }

      const createdIncidentId = incRows?.[0]?.id ?? null;
      const createdIncidentNo = incRows?.[0]?.incident_no ?? null;

  // 3. Auto-create CRITICAL Ambulance Call + P1 Dispatch Job for medical / crash SOS
      //    when the tenant has the Ambulance Management module enabled (or unrestricted legacy tenant)
      let ambulanceCallId: string | null = null;
      let ambulanceCallNo: string | null = null;
      let localDispatchJobId: string | null = null;
      if (needsMedical) {
        const modRows = await bestEffortInTx(tx, 'sos.checkAmbulanceModule', () =>
          tx.$queryRawUnsafe<Array<{ module: string; is_enabled: boolean | null }>>(
            `SELECT module, is_enabled FROM public.tenant_modules WHERE tenant_id = $1`,
            tenantId,
          ),
        );
        const hasRestriction = Array.isArray(modRows) && modRows.length > 0;
        const ambulanceModuleEnabled =
          !hasRestriction ||
          modRows.some((m) => (m.module === 'ambulance' || m.module === 'AMBULANCE') && m.is_enabled !== false);

        if (ambulanceModuleEnabled) {
          await ensureDispatchSchema();
          const callNo = await nextAmbulanceCallNumber(tx);
          const callRows = await bestEffortInTx(tx, 'sos.createAmbulanceCall', () =>
            tx.$queryRawUnsafe<Array<{ id: string; call_no: string }>>(
              `INSERT INTO ambulance_calls (
                 tenant_id, call_no, status, priority,
                 caller_name, chief_complaint, pickup_location,
                 pickup_lat, pickup_lng, required_level, incident_id, notes
               ) VALUES (
                 $1, $2, 'CALL_RECEIVED', 'CRITICAL',
                 $3, $4, $5,
                 $6, $7, 'ALS', $8, $9
               )
               RETURNING id::text, call_no`,
              tenantId,
              callNo,
              driverName,
              `Driver SOS (${normType}): ${notes || 'Immediate medical response requested'}`,
              `${vehiclePlate ? `${vehiclePlate} · ` : ''}${coordLabel}`,
              hasCoords ? numLat : null,
              hasCoords ? numLng : null,
              createdIncidentId,
              description,
            ),
          );
          ambulanceCallId = callRows?.[0]?.id ?? null;
          ambulanceCallNo = callRows?.[0]?.call_no ?? null;

          if (ambulanceCallId && ambulanceCallNo) {
            localDispatchJobId = await createDispatchJobForAmbulanceCall(tx, {
              tenantId,
              callId: ambulanceCallId,
              callNo: ambulanceCallNo,
              incidentId: createdIncidentId,
              priority: 'CRITICAL',
              pickupLocation: `${vehiclePlate ? `${vehiclePlate} · ` : ''}${coordLabel}`,
              pickupLat: hasCoords ? numLat : null,
              pickupLng: hasCoords ? numLng : null,
              requiredLevel: 'ALS',
              chiefComplaint: `Driver SOS (${normType})`,
            });

            if (createdIncidentId) {
              await bestEffortInTx(tx, 'sos.linkIncidentToCall', () =>
                tx.$executeRawUnsafe(
                  `UPDATE operations.incidents
                      SET ambulance_call_id = $1::uuid, updated_at = NOW()
                    WHERE id::text = $2 AND tenant_id::text = $3`,
                  ambulanceCallId,
                  createdIncidentId,
                  tenantId,
                ),
              );
            }
          }
        }
      }

      // 4. Audit Trail
      await logAudit({
        tenantId,
        entityType: subjectType,
        entityId: subjectId,
        action: 'DRIVER_SOS_TRIGGERED',
        userId,
        userName: driverName,
        details: `${description}${createdIncidentNo ? ` · Incident ${createdIncidentNo}` : ''}${ambulanceCallNo ? ` · Ambulance ${ambulanceCallNo}` : ''}`,
      });

      return {
        response: NextResponse.json({
          ok: true,
          message: '🚨 Emergency SOS alert dispatched to Operations Control Tower. Standby for contact.',
          timestamp: now.toISOString(),
          incidentId: createdIncidentId,
          incidentNo: createdIncidentNo,
          ambulanceCallId,
          ambulanceCallNo,
          dispatchJobId: localDispatchJobId,
        }),
        createdIncident: createdIncidentId
          ? { id: createdIncidentId, incidentNo: createdIncidentNo, incidentType }
          : null,
        createdAmbulanceCall: ambulanceCallId && ambulanceCallNo
          ? { id: ambulanceCallId, callNo: ambulanceCallNo }
          : null,
        dispatchJobToRun: localDispatchJobId,
      };
    } catch (err) {
      console.error('[api/driver-app/emergency-sos POST]', err);
      return {
        response: NextResponse.json(
          { error: err instanceof Error ? err.message : 'Failed to dispatch SOS alert' },
          { status: 500 },
        ),
        createdIncident: null,
        createdAmbulanceCall: null as { id: string; callNo: string } | null,
        dispatchJobToRun: null as string | null,
      };
    }
  });

  // Post-commit real-time SSE + background triggers in detached RLS scopes
  if (createdIncident) {
    notifyIncidentLiveChanged(tenantId, 'incident.sos', {
      incidentId: createdIncident.id,
      incidentNo: createdIncident.incidentNo,
      incidentType: createdIncident.incidentType,
      severity: 'CRITICAL',
      source: 'driver-sos',
    });
  }
  if (createdAmbulanceCall) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.call.created', {
      callId: createdAmbulanceCall.id,
      callNo: createdAmbulanceCall.callNo,
      priority: 'CRITICAL',
      source: 'driver-sos',
    });
  }
  if (dispatchJobToRun) {
    scheduleDispatchInBackground(dispatchJobToRun, baseUrl, tenantId);
  }
  if (createdIncident) {
    const inc = createdIncident;
    void runOutsideRlsScope(() =>
      publishEvent({
        tenant_id:  tenantId,
        agent_id:   'incident-triage',
        event_type: 'incident.created',
        entity_id:  inc.id,
        payload:    {
          incidentId:   inc.id,
          incidentNo:   inc.incidentNo,
          incidentType: inc.incidentType,
          severity:     'CRITICAL',
          source:       'driver-sos',
        },
      }),
    ).catch((err) => console.warn('[emergency-sos] incident.created publish failed:', err));
  }

  return response;
}
