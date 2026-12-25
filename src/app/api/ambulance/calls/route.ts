export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { minutesBetween } from '@/lib/ambulance/call-lifecycle';
import { hasAmbulancePickupCoordinateColumns, parseIncidentCoordinates } from '@/lib/incidents/coordinates';
/**
 * Ambulance Dispatch Calls API
 * Auto-creates `ambulance_calls` table.
 *
 * Lifecycle: src/lib/ambulance/call-lifecycle.ts
 *
 * GET  /api/ambulance/calls?status=&date=&vehicleId=
 * POST /api/ambulance/calls  — log new emergency call
 *
 * The pickup point (pickupLatitude / pickupLongitude / pickupAccuracyM /
 * pickupLocationSource, from GPS or a map pin) is stored once migration
 * 20261222090100_ambulance_call_pickup_coordinates has added its columns.
 */

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const { searchParams } = new URL(req.url);
        const status    = searchParams.get('status')    ?? '';
        const date      = searchParams.get('date')      ?? '';
        const vehicleId = searchParams.get('vehicleId') ?? '';
        const limit     = Math.min(100, Number(searchParams.get('limit') ?? 50));

        const conds: string[] = [];
        const params: unknown[] = [];
        let pi = 1;

        if (status)    { conds.push(`c.status = $${pi++}`);      params.push(status); }
        if (vehicleId) { conds.push(`c.vehicle_id = $${pi++}`);  params.push(vehicleId); }
        if (date)      { conds.push(`DATE(c.call_received_at) = $${pi++}::date`); params.push(date); }

        const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

        type CallRow = {
          id: string; call_no: string; status: string; priority: string;
          caller_name: string | null; caller_phone: string | null;
          patient_name: string | null; patient_age: number | null; patient_gender: string | null;
          chief_complaint: string | null; pickup_location: string; destination: string | null;
          vehicle_id: string | null; vehicle_plate: string | null; vehicle_model: string | null;
          driver_id: string | null; driver_name: string | null; paramedic_name: string | null;
          call_received_at: string; dispatched_at: string | null; on_scene_at: string | null;
          transport_start_at: string | null; at_hospital_at: string | null; cleared_at: string | null;
          response_time_min: number | null; scene_time_min: number | null; transport_time_min: number | null;
          notes: string | null;
          // Present once the pickup-coordinate migration has run (c.*).
          pickup_latitude?: number | null; pickup_longitude?: number | null;
          pickup_accuracy_m?: number | null; pickup_location_source?: string | null;
        };

        const calls = await tx.$queryRawUnsafe<CallRow[]>(
          `SELECT c.*,
                  v.plate_number AS vehicle_plate,
                  v.model AS vehicle_model,
                  NULLIF(TRIM(CONCAT(d.first_name, ' ', d.last_name)), '') AS driver_name
             FROM ambulance_calls c
             LEFT JOIN vehicles v ON v.id = c.vehicle_id
             LEFT JOIN drivers d  ON d.id::text = c.driver_id::text
             ${where}
             ORDER BY c.call_received_at DESC
             LIMIT $${pi}`,
          ...params, limit
        );

        // Summary stats (all-time / today)
        const today = new Date().toISOString().slice(0, 10);
        type StatRow = { status: string; cnt: bigint };
        const stats = await tx.$queryRawUnsafe<StatRow[]>(
          `SELECT status, COUNT(*) AS cnt FROM ambulance_calls GROUP BY status`
        );

        type AvgRow = { avg_response: number | null };
        const avgResponse = await tx.$queryRawUnsafe<AvgRow[]>(
          `SELECT AVG(response_time_min) AS avg_response FROM ambulance_calls WHERE response_time_min IS NOT NULL AND DATE(call_received_at) >= NOW() - INTERVAL '30 days'`
        );

        const statusMap = Object.fromEntries(stats.map(s => [s.status, Number(s.cnt)]));

        return NextResponse.json({
          calls: calls.map(c => ({
            id: c.id, callNo: c.call_no, status: c.status, priority: c.priority,
            callerName: c.caller_name, callerPhone: c.caller_phone,
            patientName: c.patient_name, patientAge: c.patient_age, patientGender: c.patient_gender,
            chiefComplaint: c.chief_complaint, pickupLocation: c.pickup_location, destination: c.destination,
            vehicleId: c.vehicle_id, vehiclePlate: c.vehicle_plate, vehicleModel: c.vehicle_model,
            driverId: c.driver_id, driverName: c.driver_name, paramedicName: c.paramedic_name,
            callReceivedAt: c.call_received_at, dispatchedAt: c.dispatched_at,
            onSceneAt: c.on_scene_at, transportStartAt: c.transport_start_at,
            atHospitalAt: c.at_hospital_at, clearedAt: c.cleared_at,
            responseTimeMin: c.response_time_min, // From the timestamps: scene_time_min was once saved from the time of the call.
            sceneTimeMin: minutesBetween(c.on_scene_at, c.transport_start_at),
            transportTimeMin: minutesBetween(c.transport_start_at, c.at_hospital_at), notes: c.notes,
            pickupLat: c.pickup_latitude ?? null, pickupLng: c.pickup_longitude ?? null,
            pickupAccuracyM: c.pickup_accuracy_m ?? null, pickupLocationSource: c.pickup_location_source ?? null,
          })),
          stats: {
            callReceived:  statusMap['CALL_RECEIVED']  ?? 0,
            dispatched:    statusMap['DISPATCHED']      ?? 0,
            enRoute:       statusMap['EN_ROUTE']        ?? 0,
            onScene:       statusMap['ON_SCENE']        ?? 0,
            transporting:  statusMap['TRANSPORTING']    ?? 0,
            atHospital:    statusMap['AT_HOSPITAL']     ?? 0,
            cleared:       statusMap['CLEARED']         ?? 0,
            avgResponseMin: Math.round(Number(avgResponse[0]?.avg_response ?? 0)),
            today,
          },
        });
        } catch (err) {
        console.error('[ambulance/calls GET]', err);
        return NextResponse.json({ error: 'Failed to load calls' }, { status: 500 });
      }
  });
}


export async function POST(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const {
          priority = 'MEDIUM', callerName, callerPhone,
          patientName, patientAge, patientGender, chiefComplaint,
          pickupLocation, destination, vehicleId, driverId, paramedicName, notes,
        } = body;

        const coords = parseIncidentCoordinates({
          latitude: body.pickupLatitude, longitude: body.pickupLongitude,
          locationAccuracyM: body.pickupAccuracyM, locationSource: body.pickupLocationSource,
        });
        if (!coords.ok) {
          return NextResponse.json({ error: coords.error.replace(/^latitude|^longitude|^locationAccuracyM|^locationSource/, m => `pickup ${m}`) }, { status: 400 });
        }
        const point = coords.value;
        const pickupText = typeof pickupLocation === 'string' && pickupLocation.trim()
          ? pickupLocation.trim()
          : point ? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}` : '';
        if (!pickupText) {
          return NextResponse.json({ error: 'Pickup location is required' }, { status: 400 });
        }
        if (driverId && !UUID_RE.test(String(driverId))) {
          return NextResponse.json({ error: 'driverId is not valid' }, { status: 400 });
        }
        const storePoint = point !== null && await hasAmbulancePickupCoordinateColumns(tx);

        // Generate call number: AMB-YYYYMMDD-XXXX
        const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const rand = Math.floor(Math.random() * 9000) + 1000;
        const callNo = `AMB-${dateStr}-${rand}`;

        const columns = [
          'tenant_id', 'call_no', 'priority', 'caller_name', 'caller_phone', 'patient_name', 'patient_age',
          'patient_gender', 'chief_complaint', 'pickup_location', 'destination', 'vehicle_id', 'driver_id',
          'paramedic_name', 'notes',
        ];
        const values: unknown[] = [
          tenantId, callNo, priority, callerName || null, callerPhone || null,
          patientName || null, patientAge || null, patientGender || null,
          chiefComplaint || null, pickupText, destination || null,
          vehicleId || null, driverId || null, paramedicName || null, notes || null,
        ];
        if (storePoint && point) {
          columns.push('pickup_latitude', 'pickup_longitude', 'pickup_accuracy_m', 'pickup_location_source');
          values.push(point.latitude, point.longitude, point.accuracyM, point.source);
        }

        type NewCall = { id: string; call_no: string };
        const [call] = await tx.$queryRawUnsafe<NewCall[]>(
          `INSERT INTO ambulance_calls (${columns.join(', ')})
           VALUES (${values.map((_, i) => (columns[i] === 'driver_id' ? `$${i + 1}::uuid` : `$${i + 1}`)).join(', ')})
           RETURNING id, call_no`,
          ...values,
        );

        return NextResponse.json({ id: call.id, callNo: call.call_no, coordinatesSaved: storePoint }, { status: 201 });
        } catch (err) {
        console.error('[ambulance/calls POST]', err);
        return NextResponse.json({ error: 'Failed to create call' }, { status: 500 });
      }
  });
}

