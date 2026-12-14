export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET  /api/finance/peppol/connector — Active UAE MoF ASP connector (redacted), provider catalog & seller TRN/address readiness
 * PUT  /api/finance/peppol/connector — Create/update UAE MoF Accredited Service Provider connector (AES-256-GCM secret storage)
 * POST /api/finance/peppol/connector — Actions: { action: 'test' } (live handshake) | { action: 'rotate-webhook-secret' }
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
import {
  CERTIFIED_ASP_PROVIDER_IDS,
  PEPPOL_ASP_CATALOG,
  safeValidateAspUrl,
  testAspConnection,
  type AspEnvironment,
  type AspProviderId,
} from '@/lib/finance/peppol-asp-connector';
import {
  loadActiveAspConnector,
  loadTenantEinvoiceSeller,
  recordAspHealthCheck,
  rotateAspWebhookSecret,
  upsertActiveAspConnector,
} from '@/lib/finance/peppol-db';

const ASP_ADMIN_ROLES = new Set(['SUPER_ADMIN', 'TENANT_ADMIN', 'FINANCE_MANAGER', 'ADMIN', 'OWNER']);

const UpsertConnectorSchema = z.object({
  provider: z.enum(CERTIFIED_ASP_PROVIDER_IDS),
  environment: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
  displayName: z.string().max(120).optional(),
  apiBaseUrl: z.string().max(400).optional(),
  authUrl: z.string().max(400).nullable().optional(),
  clientId: z.string().max(200).nullable().optional(),
  clientSecret: z.string().max(500).nullable().optional(),
  apiKey: z.string().max(500).nullable().optional(),
  clearSecrets: z.boolean().optional(),
  peppolParticipantId: z.string().max(80).nullable().optional(),
  autoTransmitOnIssue: z.boolean().optional(),
});

const ActionSchema = z.object({
  action: z.enum(['test', 'rotate-webhook-secret']),
});

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  try {
    const data = await withTenantRls(prisma, tenantId, async (tx) => {
      // Run sequentially inside a single PostgreSQL transaction because both helpers
      // use SAVEPOINTs (concurrent Promise.all SAVEPOINTs collide on LIFO release).
      const connector = await loadActiveAspConnector(tx, tenantId);
      const sellerProfile = await loadTenantEinvoiceSeller(tx, tenantId);
      return {
        connector: connector.summary,
        readiness: sellerProfile?.readiness ?? null,
        catalog: PEPPOL_ASP_CATALOG,
      };
    });

    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    console.error('[GET /api/finance/peppol/connector]', err);
    return NextResponse.json({ ok: false, error: 'Failed to load UAE Peppol ASP connector' }, { status: 500 });
  }
}

async function handlePUT(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  if (!ASP_ADMIN_ROLES.has((authz.role || '').toUpperCase())) {
    return NextResponse.json(
      { ok: false, error: 'Only Tenant Admins or Finance Managers can configure UAE MoF ASP connectors.' },
      { status: 403 },
    );
  }
  const { tenantId, userId } = authz;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = UpsertConnectorSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: 'Validation failed', details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const input = parsed.data;
  if (input.provider !== 'UAE_MOF_SANDBOX') {
    if (input.apiBaseUrl && !safeValidateAspUrl(input.apiBaseUrl)) {
      return NextResponse.json(
        { ok: false, error: 'ASP API Base URL must be a valid public HTTPS URL.' },
        { status: 422 },
      );
    }
    if (input.authUrl && !safeValidateAspUrl(input.authUrl)) {
      return NextResponse.json(
        { ok: false, error: 'ASP OAuth2 Token URL must be a valid public HTTPS URL.' },
        { status: 422 },
      );
    }
  }

  try {
    const result = await withTenantRls(prisma, tenantId, async (tx) =>
      upsertActiveAspConnector(tx, tenantId, userId, {
        provider: input.provider as AspProviderId,
        environment: input.environment as AspEnvironment,
        displayName: input.displayName,
        apiBaseUrl: input.apiBaseUrl,
        authUrl: input.authUrl,
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        apiKey: input.apiKey,
        clearSecrets: input.clearSecrets,
        peppolParticipantId: input.peppolParticipantId,
        autoTransmitOnIssue: input.autoTransmitOnIssue,
      }),
    );

    return NextResponse.json({
      ok: true,
      connector: result.summary,
      ...(result.oneTimeWebhookSecret ? { oneTimeWebhookSecret: result.oneTimeWebhookSecret } : {}),
    });
  } catch (err) {
    console.error('[PUT /api/finance/peppol/connector]', err);
    return NextResponse.json({ ok: false, error: 'Failed to save UAE Peppol ASP connector' }, { status: 500 });
  }
}

async function handlePOST(req: NextRequest) {
  const authz = requireAuthorizedTenant(req);
  if (!authz.ok) return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  if (!authz.userId) return NextResponse.json({ ok: false, error: 'Authentication required' }, { status: 401 });
  if (!ASP_ADMIN_ROLES.has((authz.role || '').toUpperCase())) {
    return NextResponse.json(
      { ok: false, error: 'Only Tenant Admins or Finance Managers can manage ASP connectors.' },
      { status: 403 },
    );
  }
  const { tenantId, userId } = authz;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = ActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Invalid action (expected test or rotate-webhook-secret)' }, { status: 422 });
  }

  try {
    if (parsed.data.action === 'rotate-webhook-secret') {
      const rotated = await withTenantRls(prisma, tenantId, async (tx) =>
        rotateAspWebhookSecret(tx, tenantId, userId),
      );
      return NextResponse.json({
        ok: true,
        connector: rotated.summary,
        oneTimeWebhookSecret: rotated.oneTimeWebhookSecret,
      });
    }

    // Action: test live ASP connection OUTSIDE withTenantRls
    const loaded = await withTenantRls(prisma, tenantId, async (tx) => loadActiveAspConnector(tx, tenantId));
    const health = await testAspConnection(loaded.runtime);

    await withTenantRls(prisma, tenantId, async (tx) =>
      recordAspHealthCheck(tx, tenantId, loaded.runtime.id, health.status, health.message),
    );

    return NextResponse.json({
      ok: health.ok,
      health,
      provider: loaded.runtime.provider,
      environment: loaded.runtime.environment,
    });
  } catch (err) {
    console.error('[POST /api/finance/peppol/connector]', err);
    return NextResponse.json({ ok: false, error: 'Failed to execute ASP connector action' }, { status: 500 });
  }
}

export const PUT = withAuditedAction(handlePUT);
export const POST = withAuditedAction(handlePOST);
