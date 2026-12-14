export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/telematics/ingest/[provider]
 *
 * Certified per-tenant external webhook ingestion endpoint for:
 *   - teltonika (Codec 8 / 8E AVL JSON, Flespi / AWS IoT / FOTA WEB bridge)
 *   - ruptela   (TrustTrack / FM-Eco4 / FM-Pro4 / Trace5 JSON)
 *   - wialon    (Wialon IPS / Retranslator JSON & Search Items)
 *   - geotab    (MyGeotab LogRecord / StatusData / ExceptionEvent)
 *   - samsara   (Samsara Webhooks v2 & Fleet Vehicle Stats Feed)
 *
 * Authentication: per-tenant SHA-256 hashed API key in `X-Telematics-Key`,
 * `Authorization: Bearer ...`, `X-Api-Key`, or `?key=...`, resolved inside
 * `withWebhookTenant` against `public.telematics_connectors`.
 * Client-supplied tenant headers and body tenant ownership fields are stripped.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withWebhookTenant } from '@/lib/rls';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import {
  normalizeProviderPayload,
  parseProviderId,
} from '@/lib/telematics/provider-adapters';
import {
  hashTelematicsKey,
  syncMappingsAndRewritePings,
  TelematicsConnectorError,
} from '@/lib/telematics/connectors-db';
import { processTelemetryBatch } from '@/lib/telematics/gateway-ingest';

function extractTelematicsKey(req: NextRequest): string {
  const telematicsHeader = req.headers.get('x-telematics-key')?.trim();
  if (telematicsHeader) return telematicsHeader;
  const auth = req.headers.get('authorization')?.trim() ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const apiKeyHeader = req.headers.get('x-api-key')?.trim();
  if (apiKeyHeader) return apiKeyHeader;
  return req.nextUrl.searchParams.get('key')?.trim() ?? '';
}

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ provider: string }> },
) {
  const { provider: rawProvider } = await props.params;
  const provider = parseProviderId(rawProvider);
  if (!provider) {
    return NextResponse.json(
      {
        ok: false,
        error: `Unsupported telematics provider "${rawProvider}". Supported: teltonika, ruptela, wialon, geotab, samsara.`,
      },
      { status: 400 },
    );
  }

  const rawKey = extractTelematicsKey(req);
  if (!rawKey) {
    return NextResponse.json(
      { ok: false, error: 'Missing X-Telematics-Key credential.' },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    const parsed = await req.json();
    body = Array.isArray(parsed)
      ? parsed.map((item) =>
          item && typeof item === 'object' && !Array.isArray(item)
            ? stripTenantOwnershipFields(item as Record<string, unknown>)
            : item,
        )
      : parsed && typeof parsed === 'object'
        ? stripTenantOwnershipFields(parsed as Record<string, unknown>)
        : parsed;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400 });
  }

  const keyHash = hashTelematicsKey(rawKey);
  const providerCode = provider.toUpperCase();
  let matchedConnectorId: string | null = null;

  try {
    const outcome = await withWebhookTenant(
      prisma,
      async (tx) => {
        const [row] = await tx.$queryRawUnsafe<
          Array<{ id: string; tenant_id: string; provider: string }>
        >(
          `SELECT id::text, tenant_id, provider
             FROM public.telematics_connectors
            WHERE key_hash = $1
              AND provider = $2
              AND is_active = TRUE
              AND deleted_at IS NULL
            LIMIT 1`,
          keyHash,
          providerCode,
        );
        if (!row) return null;
        matchedConnectorId = row.id;
        return row.tenant_id;
      },
      async ({ tx, tenantId }) => {
        const normalized = normalizeProviderPayload(provider, body);
        if (normalized.pings.length === 0) {
          return {
            status: 422 as const,
            payload: {
              ok: false,
              provider,
              error: `No valid ${provider} telemetry coordinates or device identifier found in payload.`,
              received: Array.isArray(body) ? body.length : 1,
            },
          };
        }

        const { resolvedPings, autoDiscoveredCount, mappedCount } =
          await syncMappingsAndRewritePings(
            tx,
            tenantId,
            matchedConnectorId,
            provider,
            normalized.pings,
            normalized.externalLabels,
          );

        const ingestResult = await processTelemetryBatch(tenantId, resolvedPings);

        if (matchedConnectorId) {
          await tx.$executeRawUnsafe(
            `UPDATE public.telematics_connectors
                SET last_ingested_at = NOW(),
                    total_pings_ingested = total_pings_ingested + $3,
                    last_error = NULL,
                    updated_at = NOW()
              WHERE tenant_id = $1 AND id = $2::uuid AND deleted_at IS NULL`,
            tenantId,
            matchedConnectorId,
            normalized.pings.length,
          );
        }

        return {
          status: 200 as const,
          payload: {
            ok: true,
            provider,
            connectorId: matchedConnectorId,
            autoDiscoveredCount,
            mappedCount,
            ...ingestResult,
            timestamp: new Date().toISOString(),
          },
        };
      },
    );

    if (!outcome) {
      return NextResponse.json(
        { ok: false, error: `Invalid or inactive ${provider} telematics API key.` },
        { status: 401 },
      );
    }

    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    if (err instanceof TelematicsConnectorError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: `telematics.ingest.${provider}` });
    return NextResponse.json(
      { ok: false, error: `Failed to ingest ${provider} telemetry batch.` },
      { status: 500 },
    );
  }
}
