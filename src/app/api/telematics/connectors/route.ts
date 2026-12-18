export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET  /api/telematics/connectors — List certified provider catalog, tenant connectors,
 *      auto-discovered/mapped devices, and tenant vehicles for 1-click Live Vehicle Mapping.
 * POST /api/telematics/connectors — 1-click creation of a certified provider connector
 *      (issues a SHA-256 hashed per-tenant API key, returned ONCE in the response).
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import {
  parseProviderId,
  samplePayloadForProvider,
  TELEMATICS_PROVIDERS,
} from '@/lib/telematics/provider-adapters';
import {
  createConnector,
  listConnectors,
  listDeviceMappings,
  TelematicsConnectorError,
} from '@/lib/telematics/connectors-db';

function buildPublicOrigin(req: NextRequest): string {
  const proto = req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', '') || 'https';
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host;
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant(req, { allowPlatformSwitch: true });
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  const { tenantId } = authz;

  try {
    const data = await withTenantRls(prisma, tenantId, async (tx) => {
      const connectors = await listConnectors(tx, tenantId);
      const mappings = await listDeviceMappings(tx, tenantId);
      const vehicles = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          vehicle_code: string | null;
          license_plate: string | null;
          make: string | null;
          model: string | null;
          device_id: string | null;
          status: string | null;
        }>
      >(
        `SELECT id, vehicle_code, license_plate, make, model, device_id, status
           FROM public.vehicles
          WHERE tenant_id = $1 AND deleted_at IS NULL
          ORDER BY vehicle_code ASC NULLS LAST, license_plate ASC NULLS LAST`,
        tenantId,
      );

      return {
        providers: TELEMATICS_PROVIDERS,
        connectors,
        mappings,
        vehicles: vehicles.map((v) => ({
          id: v.id,
          vehicleCode: v.vehicle_code,
          licensePlate: v.license_plate,
          make: v.make,
          model: v.model,
          deviceId: v.device_id,
          status: v.status,
        })),
        origin: buildPublicOrigin(req),
      };
    });

    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    captureException(err, { context: 'telematics.connectors.list' });
    return NextResponse.json(
      { ok: false, error: 'Failed to load telematics connectors.' },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant(req, { allowPlatformSwitch: true });
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  const { tenantId, userId } = authz;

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

  const apiCredentials =
    body.apiCredentials && typeof body.apiCredentials === 'object' && !Array.isArray(body.apiCredentials)
      ? (body.apiCredentials as Record<string, string>)
      : null;

  try {
    const created = await withTenantRls(prisma, tenantId, async (tx) => {
      return createConnector(tx, tenantId, {
        provider,
        displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
        ingestionMode:
          body.ingestionMode === 'WEBHOOK' ||
          body.ingestionMode === 'API_POLL' ||
          body.ingestionMode === 'HYBRID'
            ? body.ingestionMode
            : undefined,
        apiBaseUrl: typeof body.apiBaseUrl === 'string' ? body.apiBaseUrl : null,
        apiCredentials,
        actorId: userId,
      });
    });

    const origin = buildPublicOrigin(req);
    const webhookUrl = `${origin}${created.connector.webhookPath}`;
    const samplePayload = samplePayloadForProvider(provider);
    const curlExample = [
      `curl -X POST "${webhookUrl}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "X-Telematics-Key: ${created.rawApiKey}" \\`,
      `  -d '${JSON.stringify(samplePayload)}'`,
    ].join('\n');

    return NextResponse.json(
      {
        ok: true,
        connector: created.connector,
        rawApiKey: created.rawApiKey,
        webhookUrl,
        samplePayload,
        curlExample,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof TelematicsConnectorError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'telematics.connectors.create' });
    return NextResponse.json(
      { ok: false, error: 'Failed to create telematics connector.' },
      { status: 500 },
    );
  }
}
