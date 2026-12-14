export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * PATCH  /api/telematics/connectors/[id] —
 *   - action: 'rotate-key' → issues a fresh SHA-256 API key (returned once)
 *   - action: 'test-ping'  → runs a certified sample payload through the live
 *                            provider adapter, vehicle mapper, and telemetry pipeline
 *   - action: 'pull-sync'  → SSRF-validated outbound live pull sync (Samsara/Wialon/Geotab)
 *   - default              → updates displayName, isActive, apiBaseUrl, or pull credentials
 * DELETE /api/telematics/connectors/[id] — Soft-deletes & deactivates the connector.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import {
  normalizeProviderPayload,
  samplePayloadForProvider,
} from '@/lib/telematics/provider-adapters';
import {
  deleteConnector,
  executeProviderLiveFetch,
  getConnectorById,
  getConnectorPullConfig,
  recordConnectorIngestMetrics,
  rotateConnectorKey,
  syncMappingsAndRewritePings,
  TelematicsConnectorError,
  updateConnector,
  upsertDeviceMapping,
} from '@/lib/telematics/connectors-db';
import { processTelemetryBatch } from '@/lib/telematics/gateway-ingest';

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  const { id } = await props.params;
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

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'update';

  try {
    if (action === 'rotate-key') {
      const rotated = await withTenantRls(prisma, tenantId, async (tx) =>
        rotateConnectorKey(tx, tenantId, id),
      );
      return NextResponse.json({
        ok: true,
        connector: rotated.connector,
        rawApiKey: rotated.rawApiKey,
      });
    }

    if (action === 'test-ping') {
      const testOutcome = await withTenantRls(prisma, tenantId, async (tx) => {
        const connector = await getConnectorById(tx, tenantId, id);
        let externalDeviceId =
          typeof body.externalDeviceId === 'string' && body.externalDeviceId.trim()
            ? body.externalDeviceId.trim()
            : '';
        let label =
          typeof body.label === 'string' && body.label.trim()
            ? body.label.trim()
            : `${connector.providerCode}-TEST-01`;

        const requestedVehicleId =
          typeof body.vehicleId === 'string' && body.vehicleId.trim() ? body.vehicleId.trim() : null;

        if (requestedVehicleId) {
          const [veh] = await tx.$queryRawUnsafe<
            Array<{ id: string; device_id: string | null; vehicle_code: string | null; license_plate: string | null }>
          >(
            `SELECT id, device_id, vehicle_code, license_plate
               FROM public.vehicles
              WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
              LIMIT 1`,
            tenantId,
            requestedVehicleId,
          );
          if (veh) {
            if (!externalDeviceId) {
              externalDeviceId =
                veh.device_id ||
                `${connector.provider.slice(0, 3).toUpperCase()}-${veh.vehicle_code || veh.id.slice(0, 8)}`;
            }
            label = veh.license_plate || veh.vehicle_code || label;
            await upsertDeviceMapping(tx, tenantId, {
              provider: connector.provider,
              externalDeviceId,
              vehicleId: veh.id,
              externalLabel: label,
              connectorId: connector.id,
            });
          }
        }

        if (!externalDeviceId) {
          externalDeviceId = `${connector.provider.slice(0, 3).toUpperCase()}-DEMO-864201`;
        }

        const samplePayload = samplePayloadForProvider(connector.provider, externalDeviceId, label);
        const normalized = normalizeProviderPayload(connector.provider, samplePayload);

        const { resolvedPings, autoDiscoveredCount, mappedCount } =
          await syncMappingsAndRewritePings(
            tx,
            tenantId,
            connector.id,
            connector.provider,
            normalized.pings,
            normalized.externalLabels,
          );

        const ingestResult = await processTelemetryBatch(tenantId, resolvedPings);

        await recordConnectorIngestMetrics(tx, tenantId, connector.id, {
          pingsCount: normalized.pings.length,
          markIngested: true,
          errorMessage: null,
        });

        return {
          connector: await getConnectorById(tx, tenantId, id),
          samplePayload,
          autoDiscoveredCount,
          mappedCount,
          ingestResult,
        };
      });

      return NextResponse.json({ ok: true, ...testOutcome });
    }

    if (action === 'pull-sync') {
      // Phase 1: Read & validate SSRF-allowlisted config inside RLS tx (fast DB read)
      const pullConfig = await withTenantRls(prisma, tenantId, async (tx) =>
        getConnectorPullConfig(tx, tenantId, id),
      );

      // Phase 2: Perform outbound provider HTTP fetch OUTSIDE any Postgres transaction
      let fetched: Awaited<ReturnType<typeof executeProviderLiveFetch>>;
      try {
        fetched = await executeProviderLiveFetch(pullConfig);
      } catch (fetchErr) {
        const msg = fetchErr instanceof Error ? fetchErr.message : 'Outbound pull sync failed';
        await withTenantRls(prisma, tenantId, async (tx) =>
          recordConnectorIngestMetrics(tx, tenantId, id, {
            errorMessage: msg,
          }),
        );
        throw fetchErr;
      }

      // Phase 3: Persist mappings, telemetry pings & metrics inside RLS tx
      const syncOutcome = await withTenantRls(prisma, tenantId, async (tx) => {
        const { resolvedPings, autoDiscoveredCount, mappedCount } =
          await syncMappingsAndRewritePings(
            tx,
            tenantId,
            id,
            fetched.provider,
            fetched.pings,
            fetched.externalLabels,
          );

        const ingestResult = await processTelemetryBatch(tenantId, resolvedPings);

        await recordConnectorIngestMetrics(tx, tenantId, id, {
          pingsCount: fetched.pings.length,
          markIngested: fetched.pings.length > 0,
          markSynced: true,
          errorMessage: null,
        });

        return {
          connector: await getConnectorById(tx, tenantId, id),
          autoDiscoveredCount,
          mappedCount,
          ingestResult,
        };
      });

      return NextResponse.json({ ok: true, ...syncOutcome });
    }

    // Default: update connector metadata / active state / outbound credentials
    const apiCredentials =
      body.apiCredentials && typeof body.apiCredentials === 'object' && !Array.isArray(body.apiCredentials)
        ? (body.apiCredentials as Record<string, string>)
        : undefined;

    const updated = await withTenantRls(prisma, tenantId, async (tx) =>
      updateConnector(tx, tenantId, id, {
        displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
        isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
        apiBaseUrl:
          body.apiBaseUrl === null
            ? null
            : typeof body.apiBaseUrl === 'string'
              ? body.apiBaseUrl
              : undefined,
        apiCredentials,
        clearPullCredentials: body.clearPullCredentials === true,
      }),
    );

    return NextResponse.json({ ok: true, connector: updated });
  } catch (err) {
    if (err instanceof TelematicsConnectorError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: `telematics.connectors.patch.${action}` });
    return NextResponse.json(
      { ok: false, error: 'Failed to update telematics connector.' },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  const { id } = await props.params;
  const authz = requireAuthorizedTenant(req, { allowPlatformSwitch: true });
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  const { tenantId } = authz;

  try {
    await withTenantRls(prisma, tenantId, async (tx) => deleteConnector(tx, tenantId, id));
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TelematicsConnectorError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'telematics.connectors.delete' });
    return NextResponse.json(
      { ok: false, error: 'Failed to delete telematics connector.' },
      { status: 500 },
    );
  }
}
