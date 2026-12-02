export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/technicians/location
 * Live GPS heartbeat for field technicians powering the Dispatch Live Field Map.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { AVAILABILITY_STATUSES, checkFsmPermission } from '@/lib/service-tickets/workforce';
import { WorkforceError, getUserFsmScopes } from '@/lib/service-tickets/workforce-db';
import { upsertTechnicianGpsLocation } from '@/lib/service-tickets/dispatch-db';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  const userEmail = (req.headers.get('x-user-email') || '').trim().toLowerCase();
  const platformRole = req.headers.get('x-user-role') || '';

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const requestedTechId = typeof body.technicianId === 'string' ? body.technicianId.trim() : '';
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const accuracyM = body.accuracyM !== undefined && body.accuracyM !== null ? Number(body.accuracyM) : null;
  const batteryPctRaw = body.batteryPct !== undefined && body.batteryPct !== null ? Math.round(Number(body.batteryPct)) : null;
  const batteryPct =
    batteryPctRaw !== null && Number.isFinite(batteryPctRaw)
      ? Math.max(0, Math.min(100, batteryPctRaw))
      : null;
  const availRaw = typeof body.availabilityStatus === 'string' ? body.availabilityStatus.toUpperCase() : null;
  const availabilityStatus =
    availRaw && (AVAILABILITY_STATUSES as readonly string[]).includes(availRaw) ? availRaw : null;

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180 ||
    (latitude === 0 && longitude === 0)
  ) {
    return NextResponse.json({ ok: false, error: 'Invalid latitude or longitude.' }, { status: 400 });
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      // Resolve the signed-in caller's own technician profile so mobile APK
      // background heartbeats work without hardcoding technicianId and
      // field technicians cannot spoof another technician's GPS coordinates.
      const ownRows =
        userId || userEmail
          ? await tx.$queryRawUnsafe<Array<{ id: string }>>(
              `SELECT id::text
                 FROM fsm_technicians
                WHERE tenant_id = $1
                  AND deleted_at IS NULL
                  AND (
                    ($2 <> '' AND user_id = $2)
                    OR ($3 <> '' AND LOWER(email) = $3)
                  )
                ORDER BY CASE WHEN $2 <> '' AND user_id = $2 THEN 0 ELSE 1 END
                LIMIT 1`,
              tenantId,
              userId ?? '',
              userEmail,
            )
          : [];
      const ownTechId = ownRows[0]?.id ?? '';

      let resolvedTechId = requestedTechId || ownTechId;
      if (!resolvedTechId) {
        return NextResponse.json(
          { ok: false, error: 'No active technician profile linked to this account.' },
          { status: 404 },
        );
      }

      // If caller targets a different technician profile than their own, enforce dispatch/workforce permission
      if (requestedTechId && requestedTechId !== ownTechId) {
        const scopes = await getUserFsmScopes(tx, tenantId, userId ?? '');
        const canAssign = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'dispatch:assign' });
        const canWrite = checkFsmPermission({ platformRole, fsmScopes: scopes, action: 'workforce:write' });
        if (!canAssign.allowed && !canWrite.allowed) {
          return NextResponse.json(
            { ok: false, error: 'You can only update GPS location for your own technician profile.' },
            { status: 403 },
          );
        }
        resolvedTechId = requestedTechId;
      }

      await upsertTechnicianGpsLocation(tx, tenantId, resolvedTechId, {
        latitude,
        longitude,
        accuracyM: accuracyM !== null && Number.isFinite(accuracyM) ? accuracyM : null,
        batteryPct,
        availabilityStatus,
      });
      return NextResponse.json({
        ok: true,
        technicianId: resolvedTechId,
        recordedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (err instanceof WorkforceError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
      }
      captureException(err, { context: 'fsm.technicians.location', tags: { tenantId } });
      return NextResponse.json({ ok: false, error: 'Failed to update technician location.' }, { status: 500 });
    }
  });
}
