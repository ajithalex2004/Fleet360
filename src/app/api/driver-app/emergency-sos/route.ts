export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { requireDriverActor } from '@/lib/driver-app-actor';
import { requireDriverSessionForTenant } from '@/lib/driver-session';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { raiseAlert } from '@/lib/alerts/raise';
import { logAudit } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { tenantHasModule } from '@/lib/module-policies';
import { parseIncidentCoordinates } from '@/lib/incidents/coordinates';
import { MEDICAL_INCIDENT, createAmbulanceCallForIncident, createSosIncident } from '@/lib/incidents/create';
import { afterIncidentReported } from '@/lib/incidents/follow-up';

export const runtime = 'nodejs';

/**
 * POST /api/driver-app/emergency-sos
 *
 * Dispatches a CRITICAL severity SOS / Panic alert to the 24/7 Operations Control Room
 *
 * Only an active driver of the session's tenant may raise it (see
 * src/lib/driver-app-actor.ts). The driver, name and vehicle on the alert
 * come from server-side records: the driver row, their IN_PROGRESS trip,
 * else their ACTIVE shift. For tenants with the Incidents module it also opens
 * a CRITICAL incident (one per emergency), and an ambulance call when the
 * emergency is medical. Identifiers in the body are ignored rather than
 * rejected, so an SOS is never blocked by a stale client value.
 *
 * `ok: true` means the alert was saved: the driver app shows "SOS sent" only
 * then. If it was not, the answer is 503 and the app offers a retry and the
 * emergency numbers. The incident is still opened, and a retry joins it.
 */
export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  // Verify the credential before opening a transaction, so requests without
  // a valid driver session never touch the database.
  const session = await requireDriverSessionForTenant(req, tenantId);
  if (session instanceof NextResponse) return session;

  const [hasIncidents, hasAmbulance] = await Promise.all([
    tenantHasModule(tenantId, 'incidents'), tenantHasModule(tenantId, 'ambulance-mgmt'),
  ]);

  let reported: string | null = null;
  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    const actor = await requireDriverActor(tx, session);
    if (actor instanceof NextResponse) return actor;

    try {
      const rawBody = await req.json().catch(() => ({}));
      const body = stripTenantOwnershipFields(rawBody);

      const {
        lat,
        lng,
        speedKmh = 0,
        emergencyType = 'GENERAL_EMERGENCY',
        notes,
      } = body;

      const vehicle = actor.activeTrip?.vehicle ?? actor.shiftVehicle;
      const vehiclePlate = vehicle?.plate ?? null;
      const driverName = actor.driverName;
      const userId = actor.driverId;
      const now = new Date();
      const subjectType = vehicle ? 'Vehicle' : 'Driver';
      const subjectId = vehicle?.id ?? actor.driverId;

      const medical = /MEDICAL/i.test(String(emergencyType));
      const coords = parseIncidentCoordinates({ latitude: lat, longitude: lng, locationSource: 'GPS' });
      const point = coords.ok ? coords.value : null;
      // The phone may have no position; the control room must not see "NaN".
      const where = point
        ? `Coords: (${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}). Speed: ${(Number(speedKmh) || 0).toFixed(0)} km/h.`
        : 'Location: not available.';

      // 1. Raise CRITICAL Alert into Outbox. The outbox row is written on this
      // transaction, so a failure needs the savepoint: without it the incident
      // below would be lost with the alert.
      const alert = await bestEffortInTx(tx, 'emergency-sos.alert', () => raiseAlert({
        throwOnError: true,
        tenantId,
        code: 'SOS_PANIC_TRIGGERED',
        sourceModule: 'driver-app',
        subjectType,
        subjectId,
        title: `🚨 DRIVER EMERGENCY SOS — ${vehiclePlate || 'Vehicle'}`,
        description: `Driver ${driverName} triggered emergency panic switch. ${where} Type: ${emergencyType}. Notes: ${notes || 'Immediate assistance requested'}.`,
        severity: 'CRITICAL',
        // A medical SOS is never swallowed by a general one sent in the same minute.
        dedupeKey: `SOS_PANIC:${medical ? 'MEDICAL:' : ''}${subjectId}:${Math.floor(now.getTime() / 60000)}`,
        actor: userId,
        context: {
          lat,
          lng,
          speedKmh,
          driverId: actor.driverId,
          vehicleId: vehicle?.id ?? null,
          tripId: actor.activeTrip?.id ?? null,
          vehiclePlate,
          driverName,
          emergencyType,
          notes,
          timestamp: now.toISOString(),
        },
      }));

      // 2. Open the incident. Best-effort: the alert above stands even if this fails.
      let incidentNo: string | null = null;
      if (hasIncidents) {
        const detail = `${driverName} pressed SOS${vehiclePlate ? ` in ${vehiclePlate}` : ''} (${String(emergencyType)}).${notes ? ` ${String(notes)}` : ''}`;
        const sos = await bestEffortInTx(tx, 'emergency-sos.incident', () => createSosIncident(tx, {
          tenantId, vehicleId: vehicle?.id ?? null, driverId: actor.driverId,
          medical, detail, point,
        }));
        if (sos) {
          incidentNo = sos.incidentNo;
          if (sos.created) reported = sos.id;
          if (hasAmbulance && sos.incidentType === MEDICAL_INCIDENT && (sos.created || sos.becameMedical)) {
            await bestEffortInTx(tx, 'emergency-sos.ambulance-call', () => createAmbulanceCallForIncident(tx, {
              tenantId, incidentId: sos.id, incidentNo, severity: 'CRITICAL', description: detail,
              location: sos.location, point,
            }));
          }
        }
      }

      // 3. Log Audit Trail. logAudit takes a single AuditPayload object, not
      // positional args — this call was built against an old signature, so
      // at runtime `prisma` (a PrismaClient) would have been passed in as
      // the whole payload and the intended fields silently dropped.
      await logAudit({
        tenantId,
        entityType: subjectType,
        entityId: subjectId,
        action: 'DRIVER_SOS_TRIGGERED',
        userId,
        userName: driverName,
        details: `Driver ${driverName} triggered emergency panic switch (${emergencyType}). ${where} Vehicle: ${vehiclePlate || 'unknown'}.${alert ? '' : ' The control room alert could NOT be saved.'}`,
      });

      // Returned, not thrown: the incident above must be kept.
      if (!alert) {
        return NextResponse.json({ ok: false, error: 'The SOS alert could not be saved', incidentNo }, { status: 503 });
      }

      return NextResponse.json({
        ok: true,
        message: '🚨 Emergency SOS alert dispatched to Operations Control Tower. Standby for contact.',
        timestamp: now.toISOString(),
        incidentNo,
      });
    } catch (err) {
      console.error('[api/driver-app/emergency-sos POST]', err);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Failed to dispatch SOS alert' },
        { status: 500 }
      );
    }
  });
  if (reported) afterIncidentReported(tenantId, reported);
  return res;
}
