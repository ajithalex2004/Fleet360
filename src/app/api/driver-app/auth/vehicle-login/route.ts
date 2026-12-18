export const dynamic = 'force-dynamic';

/**
 * src/app/api/driver-app/auth/vehicle-login/route.ts
 *
 * Bind the signed-in driver to a vehicle by Vehicle Code or License Plate,
 * and return the tenant's available vehicles (prioritizing LOGISTICS usage
 * for Logistics drivers) with strict profile assignment matching.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { signSession } from '@/lib/tenant-session';
import { bearerToken } from '@/lib/secure-compare';
import { isSessionRevokedInPostgres, verifySessionDurable } from '@/lib/auth/durable-session-revocation';
import { residencyClaimForTenant } from '@/lib/db-router';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { getDriverTenantContext } from '@/lib/driver-session';
import { matchDriverProfileForUser } from '@/lib/drivers/driver-login-user';
import { recordDrayageDriverLocationPing, recordDrayageDriverLogin } from '@/lib/logistics/drayage-domain';
import { emitDrayageEvent } from '@/lib/logistics/drayage-events';
import { sessionPermissionsFor } from '@/lib/authz/session-permissions';

const VEHICLE_SELECT = {
  id: true,
  vehicleCode: true,
  licensePlate: true,
  plateNumber: true,
  registrationNo: true,
  make: true,
  model: true,
  year: true,
  type: true,
  vehicleUsage: true,
  deviceId: true,
  odometerReading: true,
} as const;

type DriverRef = {
  id: string;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  driverType: string | null;
  assignedVehicleId?: string | null;
};

type CallerAuth =
  | { ok: true; tenantId: string; userId: string; permissions?: string[] | null; sid?: string }
  | { ok: false; status: number };

/**
 * The caller: a signed driver token (the APK sends it as a Bearer token or
 * the xl-driver-session cookie) first, else the request's verified identity.
 * Each handler passes in its own requireAuthorizedTenant() result.
 */
async function resolveCallerAuth(
  req: NextRequest,
  authz: ReturnType<typeof requireAuthorizedTenant>,
): Promise<CallerAuth> {
  const candidateTokens = [
    bearerToken(req.headers),
    req.cookies.get('xl-driver-session')?.value,
    req.cookies.get('xl-session')?.value,
  ].filter((t): t is string => Boolean(t));
  const hasSuppliedToken = candidateTokens.length > 0;
  const driverCtx = await getDriverTenantContext(req);
  if (driverCtx?.userId && driverCtx?.tenantId) {
    let verified: Awaited<ReturnType<typeof verifySessionDurable>> = null;
    for (const tok of candidateTokens) {
      verified = await verifySessionDurable(tok).catch(() => null);
      if (verified) break;
    }
    return {
      ok: true,
      tenantId: driverCtx.tenantId,
      userId: driverCtx.userId,
      permissions: verified?.permissions ?? null,
      sid: verified?.sid,
    };
  }
  // Never fall back to Edge-injected headers when the caller supplied a token
  // that failed durable verification (prevents resurrecting a revoked session
  // after a Redis outage/flush!).
  if (hasSuppliedToken) {
    return { ok: false, status: 401 };
  }
  if (!authz.ok || !authz.userId) {
    return { ok: false, status: authz.ok ? 401 : authz.status };
  }
  const sid = req.headers.get('x-session-id')?.trim() || undefined;
  const rawIat = req.headers.get('x-session-iat');
  const parsedIat = rawIat ? Number(rawIat) : NaN;
  const issuedAtMs = Number.isFinite(parsedIat) && parsedIat > 0 ? parsedIat : 0;
  const rev = await isSessionRevokedInPostgres({
    sid,
    userId: authz.userId,
    tenantId: authz.tenantId,
    issuedAtMs,
  });
  if (rev.revoked) {
    return { ok: false, status: 401 };
  }
  return { ok: true, tenantId: authz.tenantId, userId: authz.userId, sid };
}

/**
 * The caller's own driver profile, resolved in O(1) via `drivers.id = userId`
 * or the explicit `drivers.user_id = userId` foreign key, with fallback to
 * `matchDriverProfileForUser` (which self-heals `drivers.user_id`).
 */
async function callerDriver(userId: string, tenantId: string): Promise<DriverRef | null> {
  const direct = await prisma.driver.findFirst({
    where: { id: userId, tenantId, deletedAt: null },
    select: {
      id: true,
      name: true,
      firstName: true,
      lastName: true,
      email: true,
      driverType: true,
      assignedVehicleId: true,
    },
  });
  if (direct) return direct;

  // Fallback when the session carries User.id and `drivers.user_id` or email/employeeId links it:
  // matchDriverProfileForUser resolves safely and self-heals `drivers.user_id`.
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, employeeId: true, userType: true },
    });
    if (!user) return null;

    const matchedId = await matchDriverProfileForUser(prisma, tenantId, user);
    if (!matchedId) return null;

    return prisma.driver.findFirst({
      where: { id: matchedId, tenantId, deletedAt: null },
      select: {
        id: true,
        name: true,
        firstName: true,
        lastName: true,
        email: true,
        driverType: true,
        assignedVehicleId: true,
      },
    });
  } catch {
    return null;
  }
}

const displayName = (d: DriverRef) =>
  d.name || [d.firstName, d.lastName].filter(Boolean).join(' ') || 'Driver';

const effectivePlate = (v: {
  licensePlate: string | null;
  plateNumber?: string | null;
  registrationNo?: string | null;
  vehicleCode: string | null;
}) => v.licensePlate || v.plateNumber || v.registrationNo || v.vehicleCode || null;

export async function POST(req: NextRequest) {
  const authz = await resolveCallerAuth(req, requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl }));
  if (!authz.ok) {
    return NextResponse.json(
      { error: 'Sign in first, then choose your vehicle.' },
      { status: authz.status },
    );
  }
  const { tenantId, userId } = authz;

  try {
    const rawBody = await req.json().catch(() => ({}));
    const body = stripTenantOwnershipFields(rawBody as Record<string, unknown>);

    const vehicleIdentifier =
      typeof body.vehicleIdentifier === 'string' ? body.vehicleIdentifier.trim() : '';
    if (!vehicleIdentifier) {
      return NextResponse.json(
        { error: 'Vehicle ID / Code or Plate Number is required.' },
        { status: 400 },
      );
    }
    const compact = vehicleIdentifier.replace(/[^a-zA-Z0-9]/g, '');

    const outcome = await withTenantRls(prisma, tenantId, async () => {
      // Exact matches in the caller's own tenant only (a partial-match
      // fallback across every tenant's LOGISTICS vehicles was removed).
      const vehicle = await prisma.vehicle.findFirst({
        where: {
          tenantId,
          deletedAt: null,
          OR: [
            { vehicleCode: { equals: vehicleIdentifier, mode: 'insensitive' } },
            { licensePlate: { equals: vehicleIdentifier, mode: 'insensitive' } },
            { plateNumber: { equals: vehicleIdentifier, mode: 'insensitive' } },
            { registrationNo: { equals: vehicleIdentifier, mode: 'insensitive' } },
            ...(compact && compact !== vehicleIdentifier
              ? [
                  { licensePlate: { equals: compact, mode: 'insensitive' as const } },
                  { plateNumber: { equals: compact, mode: 'insensitive' as const } },
                  { vehicleCode: { equals: compact, mode: 'insensitive' as const } },
                ]
              : []),
          ],
        },
        select: { ...VEHICLE_SELECT, assignedDriverId: true },
      });

      if (!vehicle) return { kind: 'no-vehicle' as const };

      const driver = await callerDriver(userId, tenantId);
      if (!driver) return { kind: 'no-driver' as const };

      const trimmedDeviceId = (vehicle.deviceId ?? '').trim();
      const canActivateMobileTracking = trimmedDeviceId === '';

      const odoNum =
        body.odometerReading != null && body.odometerReading !== ''
          ? Number(body.odometerReading)
          : null;
      const validOdo =
        odoNum !== null && !Number.isNaN(odoNum) && odoNum > 0 ? odoNum : null;

      // The odometer can only move forward: reject a reading below the vehicle's last recorded value
      const currentOdo = vehicle.odometerReading != null ? Number(vehicle.odometerReading) : null;
      if (validOdo !== null && currentOdo !== null && validOdo < currentOdo) {
        return { kind: 'odometer-too-low' as const, currentOdo };
      }

      const rawLat = body.latitude != null ? Number(body.latitude) : (body.lat != null ? Number(body.lat) : NaN);
      const rawLng = body.longitude != null ? Number(body.longitude) : (body.lng != null ? Number(body.lng) : NaN);
      const isDummyDubai =
        !Number.isNaN(rawLat) &&
        !Number.isNaN(rawLng) &&
        Math.abs(rawLat - 25.2048) < 0.0005 &&
        Math.abs(rawLng - 55.2708) < 0.0005;
      const hasLiveLoginCoords =
        !Number.isNaN(rawLat) &&
        !Number.isNaN(rawLng) &&
        (rawLat !== 0 || rawLng !== 0) &&
        !isDummyDubai;
      const loginSpeedKmh =
        body.speedKmh != null && !Number.isNaN(Number(body.speedKmh)) && Number(body.speedKmh) >= 0
          ? Number(body.speedKmh)
          : 0;
      const loginHeading =
        body.heading != null && !Number.isNaN(Number(body.heading))
          ? Number(body.heading)
          : 0;

      // Clear this driver from any other vehicle they were previously logged into
      await prisma.vehicle
        .updateMany({
          where: { tenantId, assignedDriverId: driver.id, id: { not: vehicle.id } },
          data: { assignedDriverId: null },
        })
        .catch(() => {});

      // Bind the logged-in driver (and odometer reading if provided) to this vehicle
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: {
          assignedDriverId: driver.id,
          ...(validOdo !== null ? { odometerReading: BigInt(Math.round(validOdo)) } : {}),
        },
      });

      // Remove any legacy hardcoded Downtown Dubai (25.2048, 55.2708) placeholder pings for this vehicle
      await prisma
        .$executeRawUnsafe(
          `DELETE FROM fleet.bus_gps_pings
            WHERE vehicle_id = $1
              AND tenant_id = $2
              AND ABS(latitude - 25.2048) < 0.0005
              AND ABS(longitude - 55.2708) < 0.0005`,
          vehicle.id,
          tenantId,
        )
        .catch(() => {});

      let effectiveLat = hasLiveLoginCoords ? rawLat : NaN;
      let effectiveLng = hasLiveLoginCoords ? rawLng : NaN;

      if (!hasLiveLoginCoords) {
        // Look up the most recent REAL GPS coordinate for this driver or vehicle from drayage jobs/vehicles/pings
        const recentRealRows = await prisma
          .$queryRawUnsafe<Array<{ lat: number | null; lng: number | null }>>(
            `SELECT current_lat AS lat, current_lng AS lng
               FROM logistics_drayage_jobs
              WHERE tenant_id = $1
                AND current_lat IS NOT NULL
                AND current_lng IS NOT NULL
                AND NOT (ABS(current_lat - 25.2048) < 0.0005 AND ABS(current_lng - 55.2708) < 0.0005)
                AND NOT (ABS(current_lat - 25.0112) < 0.0005 AND ABS(current_lng - 55.0612) < 0.0005)
                AND (
                  assigned_vehicle_id = $2
                  OR assigned_driver_id = $3
                )
              ORDER BY updated_at DESC
              LIMIT 1`,
            tenantId,
            vehicle.id,
            driver.id,
          )
          .catch(() => []);

        if (recentRealRows[0]?.lat != null && recentRealRows[0]?.lng != null) {
          effectiveLat = Number(recentRealRows[0].lat);
          effectiveLng = Number(recentRealRows[0].lng);
        }
      }

      // Immediately ensure an ACTIVE driver shift bound to this vehicle so Telematics & Dispatch show Online
      await recordDrayageDriverLogin(prisma, {
        tenantId,
        driverId: driver.id,
        driverName: displayName(driver),
        vehicleId: vehicle.id,
        vehiclePlate: effectivePlate(vehicle),
      }).catch(() => {});

      if (!Number.isNaN(effectiveLat) && !Number.isNaN(effectiveLng) && (effectiveLat !== 0 || effectiveLng !== 0)) {
        await recordDrayageDriverLocationPing(prisma, {
          tenantId,
          jobId: 'LOGIN_PING',
          latitude: effectiveLat,
          longitude: effectiveLng,
          speedKmh: loginSpeedKmh,
          heading: loginHeading,
          location: typeof body.location === 'string' ? body.location : null,
          actor: displayName(driver),
          driverId: driver.id,
          driverName: displayName(driver),
          vehicleId: vehicle.id,
          vehiclePlate: effectivePlate(vehicle),
        }).catch(() => {});
      } else if (canActivateMobileTracking) {
        try {
          const lastKnown = await prisma.busGpsPing.findFirst({
            where: { vehicleId: vehicle.id, tenantId },
            orderBy: { occurredAt: 'desc' },
            select: { latitude: true, longitude: true, headingDeg: true },
          });
          if (
            lastKnown &&
            !(Math.abs(lastKnown.latitude - 25.2048) < 0.0005 && Math.abs(lastKnown.longitude - 55.2708) < 0.0005)
          ) {
            await prisma.busGpsPing.create({
              data: {
                tenantId,
                vehicleId: vehicle.id,
                latitude: lastKnown.latitude,
                longitude: lastKnown.longitude,
                speedKmh: loginSpeedKmh,
                headingDeg: lastKnown.headingDeg ?? 0,
                accuracyM: 5,
                occurredAt: new Date(),
                source: 'DRIVER_APP',
              },
            });
          }
        } catch {
          // Ignore if bus_gps_pings table is not present
        }
      }

      const driverLinkRows = await prisma
        .$queryRawUnsafe<Array<{ user_id: string | null }>>(
          `SELECT user_id FROM drivers WHERE id::text = $1 AND tenant_id = $2 AND deleted_at IS NULL LIMIT 1`,
          driver.id,
          tenantId,
        )
        .catch(() => []);
      const driverUserId = driverLinkRows[0]?.user_id?.trim() || null;

      return {
        kind: 'ok' as const,
        vehicle,
        driver,
        driverUserId,
        trimmedDeviceId,
        canActivateMobileTracking,
        validOdo,
        hasLiveLoginCoords: !Number.isNaN(effectiveLat) && !Number.isNaN(effectiveLng),
        rawLat: effectiveLat,
        rawLng: effectiveLng,
      };
    });

    if (outcome.kind === 'no-vehicle') {
      return NextResponse.json(
        {
          error: `No vehicle found matching "${vehicleIdentifier}". Please check your Plate Number or Vehicle Code.`,
        },
        { status: 404 },
      );
    }
    if (outcome.kind === 'odometer-too-low') {
      return NextResponse.json(
        {
          error: `Odometer cannot be less than the last recorded reading: ${outcome.currentOdo.toLocaleString('en-US')} km`,
          code: 'ODOMETER_BELOW_CURRENT',
          currentOdometer: outcome.currentOdo,
        },
        { status: 400 },
      );
    }
    if (outcome.kind === 'no-driver') {
      return NextResponse.json(
        { error: 'Your account is not linked to a driver profile in this organisation.' },
        { status: 403 },
      );
    }

    const { vehicle, driver, driverUserId, trimmedDeviceId, canActivateMobileTracking, validOdo, hasLiveLoginCoords, rawLat, rawLng } = outcome;

    if (hasLiveLoginCoords) {
      emitDrayageEvent(tenantId, {
        type: 'telemetry_ping',
        action: 'driver_login_location',
        vehicleId: vehicle.id,
        lat: rawLat,
        lng: rawLng,
      });
    }

    let driverPermissions: string[] = Array.isArray(authz.permissions) ? [...authz.permissions] : [];
    try {
      const resolvedUserId = driverUserId || userId;
      const freshPermissions = await sessionPermissionsFor(resolvedUserId, tenantId);
      if (freshPermissions.length > 0) {
        driverPermissions = freshPermissions;
      }
    } catch {
      // Keep existing caller permissions (or []) when lookup is unavailable.
    }

    const sessionToken = await signSession({
      userId: driver.id,
      tenantId,
      plan: 'DRIVER',
      role: 'DRIVER',
      permissions: driverPermissions,
      ...(authz.sid ? { sid: authz.sid } : {}),
      ttlMs: 24 * 60 * 60 * 1000,
      ...(await residencyClaimForTenant(tenantId)),
    });

    const effectiveOdometer =
      validOdo ?? (vehicle.odometerReading != null ? Number(vehicle.odometerReading) : null);
    const resolvedPlate = effectivePlate(vehicle);

    const response = NextResponse.json({
      ok: true,
      sessionToken,
      vehicle: {
        id: vehicle.id,
        vehicleCode: vehicle.vehicleCode || resolvedPlate,
        licensePlate: resolvedPlate,
        make: vehicle.make,
        model: vehicle.model,
        year: vehicle.year ? Number(vehicle.year) : null,
        vehicleUsage: vehicle.vehicleUsage || 'LOGISTICS',
        deviceId: trimmedDeviceId,
        isDeviceBlank: canActivateMobileTracking,
        canActivateMobileTracking,
        odometerReading: effectiveOdometer,
      },
      driver: {
        id: driver.id,
        name: displayName(driver),
        assignedVehicleId: driver.assignedVehicleId ?? null,
      },
      message: canActivateMobileTracking
        ? 'Signed in successfully. Hardware Device ID is blank — Mobile GPS tracking is available.'
        : `Signed in successfully. Vehicle has hardware GPS device (${trimmedDeviceId}) — Mobile tracking is disabled.`,
    });

    const cookieOpts = {
      sameSite: 'lax' as const,
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 24 * 60 * 60,
    };
    response.cookies.set('xl-driver-session', sessionToken, { ...cookieOpts, httpOnly: true });
    response.cookies.set('xl-driver-vehicle-id', vehicle.id, { ...cookieOpts, httpOnly: false });
    return response;
  } catch (err) {
    console.error('[api/driver-app/auth/vehicle-login POST]', err);
    return NextResponse.json({ error: 'Login failed' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const authz = await resolveCallerAuth(req, requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl }));
  if (!authz.ok) {
    return NextResponse.json({ hasSession: false });
  }
  const { tenantId, userId } = authz;

  try {
    return await withTenantRls(prisma, tenantId, async () => {
      const driver = await callerDriver(userId, tenantId);
      const driverJson = driver
        ? {
            id: driver.id,
            name: displayName(driver),
            driverType: driver.driverType ?? null,
            assignedVehicleId: driver.assignedVehicleId ?? null,
          }
        : null;

      if (req.nextUrl.searchParams.get('list') === 'true') {
        const isLogisticsDriver = driver?.driverType?.toUpperCase() === 'LOGISTICS';

        // The caller's own tenant only: the list used to include every
        // tenant's LOGISTICS vehicles.
        let vehicles = await prisma.vehicle.findMany({
          where: {
            tenantId,
            deletedAt: null,
            ...(isLogisticsDriver
              ? {
                  OR: [
                    { vehicleUsage: 'LOGISTICS' },
                    ...(driver
                      ? [
                          { assignedDriverId: driver.id },
                          ...(driver.assignedVehicleId ? [{ id: driver.assignedVehicleId }] : []),
                        ]
                      : []),
                  ],
                }
              : {}),
          },
          select: { ...VEHICLE_SELECT, assignedDriverId: true },
          orderBy: [{ vehicleCode: 'asc' }, { licensePlate: 'asc' }],
          take: 150,
        });

        // Fallback if tenant has vehicles whose vehicleUsage column was not set yet
        if (vehicles.length === 0) {
          vehicles = await prisma.vehicle.findMany({
            where: { tenantId, deletedAt: null },
            select: { ...VEHICLE_SELECT, assignedDriverId: true },
            orderBy: [{ vehicleCode: 'asc' }, { licensePlate: 'asc' }],
            take: 150,
          });
        }

        const assignedVehicleRow =
          vehicles.find(
            (v) =>
              Boolean(driver?.assignedVehicleId && v.id === driver.assignedVehicleId) ||
              Boolean(driver && v.assignedDriverId === driver.id) ||
              v.assignedDriverId === userId,
          ) || null;

        const effectiveAssignedVehicleId =
          driver?.assignedVehicleId ?? assignedVehicleRow?.id ?? null;

        const resolvedDriverJson = driverJson
          ? { ...driverJson, assignedVehicleId: effectiveAssignedVehicleId }
          : assignedVehicleRow
            ? { id: userId, name: 'Driver', driverType: null, assignedVehicleId: assignedVehicleRow.id }
            : null;

        const mappedVehicles = vehicles.map((v) => {
          const isBlank = (v.deviceId ?? '').trim() === '';
          const isAssignedToMe = Boolean(
            (effectiveAssignedVehicleId && effectiveAssignedVehicleId === v.id) ||
              (driver && v.assignedDriverId === driver.id) ||
              v.assignedDriverId === userId,
          );
          const plate = effectivePlate(v);
          return {
            id: v.id,
            vehicleCode: v.vehicleCode || plate,
            licensePlate: plate,
            make: v.make,
            model: v.model,
            year: v.year ? Number(v.year) : null,
            vehicleUsage: v.vehicleUsage || (isLogisticsDriver ? 'LOGISTICS' : null),
            deviceId: (v.deviceId ?? '').trim(),
            isDeviceBlank: isBlank,
            canActivateMobileTracking: isBlank,
            odometerReading: v.odometerReading != null ? Number(v.odometerReading) : null,
            isAssignedToMe,
          };
        });

        // Assigned vehicle(s) first so the app pre-selects them, but the driver can still pick another.
        const orderedVehicles = [
          ...mappedVehicles.filter((v) => v.isAssignedToMe),
          ...mappedVehicles.filter((v) => !v.isAssignedToMe),
        ];

        return NextResponse.json({
          hasSession: true,
          userId,
          tenantId,
          driver: resolvedDriverJson,
          vehicles: orderedVehicles,
        });
      }

      // Only trust xl-driver-vehicle-id cookie if xl-driver-session cookie matches the active caller
      const rawDriverCookie = req.cookies.get('xl-driver-session')?.value;
      const verifiedDriverCookie = rawDriverCookie
        ? await verifySessionDurable(rawDriverCookie).catch(() => null)
        : null;
      const isDriverCookieForCaller = Boolean(
        verifiedDriverCookie &&
          verifiedDriverCookie.tenantId === tenantId &&
          (verifiedDriverCookie.userId === userId ||
            (driver && verifiedDriverCookie.userId === driver.id)),
      );

      const cookieVehicleId = isDriverCookieForCaller
        ? req.cookies.get('xl-driver-vehicle-id')?.value
        : undefined;

      let vehicle = cookieVehicleId
        ? await prisma.vehicle.findFirst({
            where: { id: cookieVehicleId, tenantId, deletedAt: null },
            select: VEHICLE_SELECT,
          })
        : null;
      if (!vehicle && driver) {
        vehicle = await prisma.vehicle.findFirst({
          where: {
            tenantId,
            deletedAt: null,
            OR: [
              ...(driver.assignedVehicleId ? [{ id: driver.assignedVehicleId }] : []),
              { assignedDriverId: driver.id },
            ],
          },
          select: VEHICLE_SELECT,
        });
      }

      if (!vehicle) {
        return NextResponse.json({ hasSession: true, userId, tenantId, driver: driverJson, vehicle: null });
      }

      const trimmedDeviceId = (vehicle.deviceId ?? '').trim();
      const isDeviceBlank = trimmedDeviceId === '';
      const plate = effectivePlate(vehicle);
      return NextResponse.json({
        hasSession: true,
        userId,
        tenantId,
        driver: driverJson,
        vehicle: {
          id: vehicle.id,
          vehicleCode: vehicle.vehicleCode || plate,
          licensePlate: plate,
          make: vehicle.make,
          model: vehicle.model,
          year: vehicle.year ? Number(vehicle.year) : null,
          vehicleUsage: vehicle.vehicleUsage,
          deviceId: trimmedDeviceId,
          isDeviceBlank,
          canActivateMobileTracking: isDeviceBlank,
          odometerReading: vehicle.odometerReading != null ? Number(vehicle.odometerReading) : null,
        },
      });
    });
  } catch (err) {
    console.error('[api/driver-app/auth/vehicle-login GET]', err);
    return NextResponse.json({ hasSession: false, error: 'Could not load the driver session.' });
  }
}
