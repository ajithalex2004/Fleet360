export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/telematics/connectors/mappings
 *
 * 1-click live vehicle mapping / unmapping / ignoring between an external
 * telematics provider device (IMEI, Wialon UID, Geotab Device ID, Samsara
 * Vehicle ID) and a Fleet360 vehicle in the caller's tenant.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { parseProviderId } from '@/lib/telematics/provider-adapters';
import {
  TelematicsConnectorError,
  upsertDeviceMapping,
} from '@/lib/telematics/connectors-db';

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant(req, { allowPlatformSwitch: true });
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  const { tenantId } = authz;

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const provider = parseProviderId(body.provider);
  if (!provider) {
    return NextResponse.json(
      { ok: false, error: 'Valid provider is required (teltonika, ruptela, wialon, geotab, samsara).' },
      { status: 400 },
    );
  }

  const externalDeviceId = typeof body.externalDeviceId === 'string' ? body.externalDeviceId.trim() : '';
  if (!externalDeviceId) {
    return NextResponse.json(
      { ok: false, error: 'externalDeviceId is required.' },
      { status: 400 },
    );
  }

  const vehicleId =
    body.vehicleId === null || body.vehicleId === ''
      ? null
      : typeof body.vehicleId === 'string'
        ? body.vehicleId.trim()
        : null;

  const mappingStatus =
    body.mappingStatus === 'MAPPED' ||
    body.mappingStatus === 'UNMAPPED' ||
    body.mappingStatus === 'IGNORED'
      ? body.mappingStatus
      : undefined;

  try {
    const mapping = await withTenantRls(prisma, tenantId, async (tx) => {
      // Explicit tenant guard query for mapping verification
      if (vehicleId) {
        const [owned] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM public.vehicles WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL LIMIT 1`,
          tenantId,
          vehicleId,
        );
        if (!owned) {
          throw new TelematicsConnectorError('Selected vehicle not found in your tenant.', 404);
        }
      }

      return upsertDeviceMapping(tx, tenantId, {
        provider,
        externalDeviceId,
        vehicleId,
        externalLabel: typeof body.externalLabel === 'string' ? body.externalLabel : null,
        connectorId: typeof body.connectorId === 'string' ? body.connectorId : null,
        mappingStatus,
      });
    });

    return NextResponse.json({ ok: true, mapping });
  } catch (err) {
    if (err instanceof TelematicsConnectorError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'telematics.connectors.mappings.upsert' });
    return NextResponse.json(
      { ok: false, error: 'Failed to save live vehicle mapping.' },
      { status: 500 },
    );
  }
}
