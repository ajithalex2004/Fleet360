import { requireBusOpsRequest } from '@/lib/bus-ops/access';
export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { cacheRead, privateCacheControl, revalidateCache } from '@/lib/server-cache';
import { raiseAlert } from '@/lib/alerts/raise';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { hasIncidentCoordinateColumns, parseIncidentCoordinates } from '@/lib/incidents/coordinates';
import { findIncidentZone, incidentZoneColumnsExist } from '@/lib/incidents/zone';
import { incidentSourceColumnsExist } from '@/lib/incidents/source';
import { MEDICAL_INCIDENT, createAmbulanceCallForIncident } from '@/lib/incidents/create';
import { afterIncidentReported } from '@/lib/incidents/follow-up';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { tenantHasModule } from '@/lib/module-policies';
import type { Prisma } from '@prisma/client';
const CACHE_TAG = 'bus-ops:incidents';

// Runs inside unstable_cache (via cacheRead), which strips Next.js request
// context - next/headers() is unavailable there, so the plain prisma client's
// header-based auto-scoping middleware never engages and RLS (force-applied
// to fleet360_app regardless of the WHERE clause) filters out every row for
// every tenant. withTenantRls sets app.tenant_id explicitly from the
// argument instead of relying on headers, matching the pattern already used
// correctly in src/app/api/bus-ops/plan/route.ts.
const getIncidents = cacheRead(
  async (tenantId: string, status: string | null, severity: string | null) => {
    return withTenantRls(prisma, tenantId, (tx) => tx.tripIncident.findMany({
      where: {
        tenantId,
        ...(status   ? { status }   : {}),
        ...(severity ? { severity } : {}),
      },
      orderBy: { incidentDate: 'desc' },
    }));
  },
  [CACHE_TAG],
  30,
);

export async function GET(req: NextRequest) {
  const policyError = await requireBusOpsRequest(req);
  if (policyError) return policyError;
  try {
    const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

    if (!authz.ok) {

      return NextResponse.json({ error: authz.error }, { status: authz.status });

    }

    const { tenantId } = authz;
    const { searchParams } = new URL(req.url);
    const status   = searchParams.get('status');
    const severity = searchParams.get('severity');

    const incidents = await getIncidents(tenantId, status, severity);
    return NextResponse.json(incidents, {
      headers: { 'Cache-Control': privateCacheControl(30, 120) },
    });
    } catch {
    return NextResponse.json({ error: 'Failed to fetch' }, { status: 500 });
  }
}

const SEV_TO_ALERT: Record<string, string> = {
  LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH', CRITICAL: 'CRITICAL',
};

export async function POST(req: NextRequest) {
  const policyError = await requireBusOpsRequest(req);
  if (policyError) return policyError;

  try {
    const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

    if (!authz.ok) {

      return NextResponse.json({ error: authz.error }, { status: authz.status });

    }

    const { tenantId } = authz;

  let createdId: string | null = null;
  const res = await withTenantRls(prisma, tenantId, async (tx) => {

        const bodyRaw = await req.json();
      const stripped = stripTenantOwnershipFields(bodyRaw);
        // The GPS / map point is not part of the Prisma model (its columns
        // come from migration 20261222090000_incident_coordinates and may not
        // exist yet), so it is taken out of the body before the create and
        // stored with its own UPDATE once the columns exist.
        const {
          latitude, longitude, locationAccuracyM, locationSource, ...body
        } = stripped as Record<string, unknown>;
        const coords = parseIncidentCoordinates({ latitude, longitude, locationAccuracyM, locationSource });
        if (!coords.ok) {
          return NextResponse.json({ error: coords.error }, { status: 400 });
        }
        const point = coords.value;
        if (point && !(typeof body.location === 'string' && body.location.trim())) {
          body.location = `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
        }
        const count = await tx.tripIncident.count({ where: { tenantId } });
        const incidentNo = body.incidentNo ?? `INC-${String(count + 1).padStart(5, '0')}`;
        const source = req.headers.get('x-incident-source') ?? body.source ?? 'ops-ui';
        const incident = await tx.tripIncident.create({
          data: { ...body, incidentNo, tenantId } as Prisma.TripIncidentUncheckedCreateInput,
        });

        // Incident source for the Incident Source Report: the driver app or the ops UI.
        if (await incidentSourceColumnsExist(tx)) {
          await tx.$executeRawUnsafe(
            `UPDATE operations.incidents SET incident_source = $1 WHERE id::text = $2 AND tenant_id::text = $3`,
            source === 'driver-app' ? 'DRIVER' : 'CONTROL_ROOM', incident.id, tenantId,
          );
        }

        let coordinatesSaved = false;
        if (point && await hasIncidentCoordinateColumns(tx)) {
          await tx.$executeRawUnsafe(
            `UPDATE operations.incidents
                SET latitude = $1, longitude = $2, location_accuracy_m = $3, location_source = $4
              WHERE id::text = $5 AND tenant_id::text = $6`,
            point.latitude, point.longitude, point.accuracyM, point.source, incident.id, tenantId,
          );
          coordinatesSaved = true;
          if (await incidentZoneColumnsExist(tx)) {
            const zone = await findIncidentZone(tx, tenantId, { lat: point.latitude, lng: point.longitude });
            await tx.$executeRawUnsafe(
              `UPDATE operations.incidents SET in_zone = $1, zone_place_id = $2 WHERE id::text = $3 AND tenant_id::text = $4`,
              zone.inZone, zone.placeId, incident.id, tenantId,
            );
          }
        }

        // A medical incident also becomes an emergency call, for tenants with
        // Ambulance Management. The incident is kept if the call fails.
        if (incident.incidentType === MEDICAL_INCIDENT && await tenantHasModule(tenantId, 'ambulance-mgmt')) {
          await bestEffortInTx(tx, 'bus-ops-incidents.ambulance-call', () => createAmbulanceCallForIncident(tx, {
            tenantId, incidentId: incident.id, incidentNo: incident.incidentNo, severity: incident.severity,
            description: incident.description, location: incident.location, point,
          }));
        }

        // Alert Engine — reference migration. Instead of writing tx.alert
        // directly with a hardcoded severity map, publish alert.condition_detected
        // and let AlertEngineConsumer resolve severity / channels / recipients /
        // SLA using the tenant's AlertRule for VEHICLE_BREAKDOWN.
        //
        // The code below deliberately keeps mapping of incident types → alert
        // codes minimal (only BREAKDOWN → VEHICLE_BREAKDOWN). Other incident
        // types still surface via the ops incidents page; a follow-up can map
        // ACCIDENT / DELAY / MEDICAL to their own codes with their own rules.
        const codeForType: Record<string, string | undefined> = {
          BREAKDOWN: 'VEHICLE_BREAKDOWN',
        };
        const alertCode = codeForType[incident.incidentType ?? ''];
        if (alertCode) {
          const originLabel = source === 'driver-app' ? 'driver app' : 'operations UI';
          // Best-effort — raiseAlert already swallows its own errors unless
          // throwOnError is set; keeping the top-level await lets the outbox
          // write land in the same request if the publish is fast.
          await raiseAlert({
            tenantId,
            code:         alertCode,
            sourceModule: 'bus-ops',
            subjectType:  incident.vehicleId ? 'Vehicle' : 'Other',
            subjectId:    incident.vehicleId ?? incident.id,
            title:        `Incident ${incidentNo} · ${incident.incidentType}`,
            description:  [
              `Reported via ${originLabel}.`,
              incident.location ? `Location: ${incident.location}.` : null,
              incident.description ? `Details: ${incident.description}` : null,
            ].filter(Boolean).join(' '),
            severity: (SEV_TO_ALERT[incident.severity ?? 'LOW'] ?? 'MEDIUM') as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
            context: {
              incidentId:   incident.id,
              incidentNo,
              incidentType: incident.incidentType,
              vehicleId:    incident.vehicleId,
              driverId:     incident.driverId,
              location:     incident.location,
              latitude:     point?.latitude ?? null,
              longitude:    point?.longitude ?? null,
              source,
            },
          });
        }

        revalidateCache([CACHE_TAG]);
        createdId = incident.id;
        return NextResponse.json({ ...incident, coordinatesSaved }, { status: 201 });
    });
  if (createdId) afterIncidentReported(tenantId, createdId);
  return res;
  } catch (e) {
    console.error('[incidents.POST]', e);
    return NextResponse.json({ error: 'Failed to create' }, { status: 500 });
  }
}

