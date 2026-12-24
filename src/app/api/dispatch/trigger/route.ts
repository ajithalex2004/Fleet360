export const dynamic = 'force-dynamic';

/**
 * POST /api/dispatch/trigger
 * Creates a dispatch job (or re-triggers an existing jobId) and runs the dispatch engine.
 *
 * Body:
 *   jobId? (to re-trigger an existing job)
 *   OR:
 *   serviceType, priority?, bookingId?,
 *   pickupLat, pickupLng, dropoffLat?, dropoffLng?,
 *   originLat?, originLng?, destLat?, destLng?,
 *   originAddress?, destinationAddress?, scheduledPickup?, passengerCount?,
 *   zoneId?, slaDeadline?, maxAttempts?, metadata?
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { scheduleDispatchInBackground } from '@/lib/dispatch/engine';
import {
  slaMinutesForAmbulancePriority,
  syncAmbulanceCallFromDispatch,
} from '@/lib/dispatch/ambulance-sync';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import { logAudit } from '@/lib/audit';
import type { ServiceType, DispatchPriority } from '@/lib/dispatch/types';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  const baseUrl = `${req.nextUrl.protocol}//${req.nextUrl.host}`;

  const { response, jobToRun, ssePayload } = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        jobId: existingJobId,
        serviceType,
        priority = 'NORMAL',
        mode,
        bookingId,
        incidentId,
        pickupLat,
        pickupLng,
        dropoffLat,
        dropoffLng,
        originLat,
        originLng,
        destLat,
        destLng,
        originAddress,
        destinationAddress,
        scheduledPickup,
        passengerCount,
        zoneId,
        slaDeadline,
        maxAttempts = 3,
        metadata,
      } = body as {
        jobId?:       string;
        serviceType?: ServiceType;
        priority?:    DispatchPriority;
        mode?:        string;
        bookingId?:   string;
        incidentId?:  string;
        pickupLat?:   number;
        pickupLng?:   number;
        dropoffLat?:  number;
        dropoffLng?:  number;
        originLat?:   number;
        originLng?:   number;
        destLat?:     number;
        destLng?:     number;
        originAddress?: string;
        destinationAddress?: string;
        scheduledPickup?: string;
        passengerCount?: number;
        zoneId?:      string;
        slaDeadline?: string;
        maxAttempts?: number;
        metadata?:    Record<string, unknown>;
      };

      // Support re-triggering an existing job by jobId
      if (existingJobId) {
        const [existing] = await tx.$queryRawUnsafe<{ id: string; service_type: string; priority: string }[]>(
          `SELECT id, service_type, priority FROM dispatch_jobs WHERE id = $1::uuid AND tenant_id = $2 LIMIT 1`,
          existingJobId,
          tenantId,
        );
        if (!existing) {
          return {
            response: NextResponse.json({ error: 'Dispatch job not found' }, { status: 404 }),
            jobToRun: null as string | null,
            ssePayload: null as { eventType: string; payload: Record<string, unknown> } | null,
          };
        }

        const promoteEmergency = mode === 'AMBULANCE_PRIORITY';
        await tx.$executeRawUnsafe(
          `UPDATE dispatch_jobs
           SET status = CASE WHEN status IN ('PENDING', 'RETRYING') THEN status ELSE 'RETRYING' END,
               priority = CASE WHEN $3 AND service_type = 'AMBULANCE' AND priority NOT IN ('EMERGENCY', 'P1', 'P2') THEN 'P1' ELSE priority END,
               updated_at = NOW()
           WHERE id = $1::uuid AND tenant_id = $2`,
          existingJobId,
          tenantId,
          promoteEmergency,
        );

        return {
          response: NextResponse.json({ ok: true, jobId: existingJobId, status: 'SEARCHING' }),
          jobToRun: existingJobId,
          ssePayload: existing.service_type === 'AMBULANCE'
            ? {
                eventType: 'ambulance.dispatch.retriggered',
                payload: { jobId: existingJobId, priority: promoteEmergency ? 'P1' : existing.priority },
              }
            : null,
        };
      }

      if (!tenantId) {
        return {
          response: NextResponse.json({ error: 'tenantId is required' }, { status: 400 }),
          jobToRun: null as string | null,
          ssePayload: null as { eventType: string; payload: Record<string, unknown> } | null,
        };
      }
      if (!serviceType) {
        return {
          response: NextResponse.json({ error: 'serviceType is required' }, { status: 400 }),
          jobToRun: null as string | null,
          ssePayload: null as { eventType: string; payload: Record<string, unknown> } | null,
        };
      }

      // School Bus uses a separate route-assignment engine
      if (serviceType === 'SCHOOL_BUS') {
        return {
          response: NextResponse.json({ error: 'Use /api/school-bus/routes/[id]/assign for school bus dispatch' }, { status: 400 }),
          jobToRun: null as string | null,
          ssePayload: null as { eventType: string; payload: Record<string, unknown> } | null,
        };
      }

      const effPriority: DispatchPriority =
        serviceType === 'AMBULANCE' && mode === 'AMBULANCE_PRIORITY' && priority === 'NORMAL'
          ? 'P1'
          : priority;
      const effSlaDeadline =
        slaDeadline
          ? new Date(slaDeadline).toISOString()
          : serviceType === 'AMBULANCE'
            ? new Date(Date.now() + slaMinutesForAmbulancePriority(effPriority) * 60_000).toISOString()
            : null;

      const effPickupLat  = pickupLat  ?? originLat  ?? null;
      const effPickupLng  = pickupLng  ?? originLng  ?? null;
      const effDropoffLat = dropoffLat ?? destLat    ?? null;
      const effDropoffLng = dropoffLng ?? destLng    ?? null;
      const metaJson      = JSON.stringify(metadata ?? {});

      // Create dispatch job (populating both pickup_* and origin_* columns)
      const [row] = await tx.$queryRawUnsafe<{ id: string }[]>(`
        INSERT INTO dispatch_jobs
          (tenant_id, booking_id, service_type, priority,
           pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
           origin_lat, origin_lng, dest_lat, dest_lng,
           origin_address, destination_address, scheduled_pickup, passenger_count,
           zone_id, sla_deadline, max_attempts, metadata, meta)
        VALUES
          ($1, $2, $3, $4,
           $5, $6, $7, $8,
           $5, $6, $7, $8,
           $9, $10, $11::timestamptz, $12,
           $13, $14::timestamptz, $15, $16::jsonb, $16::jsonb)
        RETURNING id
      `,
        tenantId,
        bookingId ?? null,
        serviceType,
        effPriority,
        effPickupLat,
        effPickupLng,
        effDropoffLat,
        effDropoffLng,
        originAddress ?? null,
        destinationAddress ?? null,
        scheduledPickup ? new Date(scheduledPickup).toISOString() : null,
        passengerCount ?? 1,
        zoneId     ?? null,
        effSlaDeadline,
        maxAttempts,
        metaJson,
      );

      const jobId = row.id;

      // Keep clinical ambulance_calls table in lockstep for every AMBULANCE dispatch job
      let ambulanceCallId: string | null = null;
      if (serviceType === 'AMBULANCE') {
        const metaObj = (metadata ?? {}) as Record<string, unknown>;
        ambulanceCallId = await syncAmbulanceCallFromDispatch(tx, {
          tenantId,
          jobId,
          dispatchStatus: 'PENDING',
          priority:       effPriority,
          pickupLocation: originAddress ?? null,
          destination:    destinationAddress ?? (typeof metaObj.destinationFacility === 'string' ? metaObj.destinationFacility : null),
          pickupLat:      effPickupLat,
          pickupLng:      effPickupLng,
          chiefComplaint: typeof metaObj.patientCondition === 'string' ? metaObj.patientCondition : null,
          incidentId:     incidentId ?? (typeof metaObj.incidentId === 'string' ? metaObj.incidentId : null),
          requiredLevel:  typeof metaObj.requiredAmbulanceLevel === 'string' ? metaObj.requiredAmbulanceLevel : 'BLS',
        });
      }

      // Audit
      void logAudit({
        tenantId,
        entityType: 'DispatchJob',
        entityId:   jobId,
        action:     'CREATE',
        details:    `Dispatch job created — ${serviceType} / ${effPriority}`,
        ipAddress:  req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? undefined,
      });

      return {
        response: NextResponse.json({ ok: true, jobId, ambulanceCallId, status: 'SEARCHING' }, { status: 201 }),
        jobToRun: jobId,
        ssePayload: serviceType === 'AMBULANCE'
          ? {
              eventType: 'ambulance.call.created',
              payload: { jobId, callId: ambulanceCallId, priority: effPriority },
            }
          : null,
      };
    } catch (err) {
      console.error('[dispatch/trigger]', err);
      return {
        response: NextResponse.json({ error: String(err) }, { status: 500 }),
        jobToRun: null as string | null,
        ssePayload: null as { eventType: string; payload: Record<string, unknown> } | null,
      };
    }
  });

  if (ssePayload) {
    notifyAmbulanceCadChanged(tenantId, ssePayload.eventType, ssePayload.payload);
  }
  if (jobToRun) {
    scheduleDispatchInBackground(jobToRun, baseUrl, tenantId);
  }

  return response;
}
