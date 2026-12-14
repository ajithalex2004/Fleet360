export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/finance/peppol/webhook/[provider]
 *
 * Certified per-tenant inbound status callback endpoint for UAE MoF Accredited
 * Service Providers (Pagero, Avalara, ClearTax, Sovos, Custom AS4, UAE MoF Sandbox)
 * delivering asynchronous 5-Corner Peppol & FTA TDDS clearance/rejection events.
 *
 * Authentication: per-tenant SHA-256 hashed secret in `X-Peppol-Webhook-Key`
 * (or `Authorization: Bearer ...` / `X-Webhook-Secret`), resolved inside
 * `withWebhookTenant` against `public.peppol_asp_connectors`.
 * Client tenant headers and ownership fields are stripped.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withWebhookTenant } from '@/lib/rls';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import {
  CERTIFIED_ASP_PROVIDER_IDS,
  hashAspWebhookSecret,
  isValidAspProvider,
  parseAspWebhookPayload,
  type AspProviderId,
} from '@/lib/finance/peppol-asp-connector';
import {
  applyTransmissionStatusUpdate,
  type PeppolTransmissionRow,
} from '@/lib/finance/peppol-db';

function extractWebhookSecret(req: NextRequest): string {
  const headerKey = req.headers.get('x-peppol-webhook-key')?.trim();
  if (headerKey) return headerKey;
  const altHeader = req.headers.get('x-webhook-secret')?.trim();
  if (altHeader) return altHeader;
  const auth = req.headers.get('authorization')?.trim() ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return '';
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  const { provider: rawProvider } = await params;
  const normalizedProvider = rawProvider.trim().toUpperCase();
  if (!isValidAspProvider(normalizedProvider)) {
    return NextResponse.json(
      {
        ok: false,
        error: `Unsupported UAE Peppol ASP provider "${rawProvider}". Supported: ${CERTIFIED_ASP_PROVIDER_IDS.map((p) => p.toLowerCase()).join(', ')}.`,
      },
      { status: 400 },
    );
  }
  const provider: AspProviderId = normalizedProvider;

  const rawSecret = extractWebhookSecret(req);
  if (!rawSecret) {
    return NextResponse.json(
      { ok: false, error: 'Missing X-Peppol-Webhook-Key credential.' },
      { status: 401 },
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: 'Webhook body must be a JSON object.' }, { status: 400 });
    }
    body = stripTenantOwnershipFields(parsed as Record<string, unknown>);
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400 });
  }

  const secretHash = hashAspWebhookSecret(rawSecret);

  try {
    const outcome = await withWebhookTenant(
      prisma,
      async (tx) => {
        const rows = await tx.$queryRawUnsafe<
          Array<{ id: string; tenant_id: string; provider: string }>
        >(
          `SELECT id::text, tenant_id, provider
             FROM public.peppol_asp_connectors
            WHERE webhook_secret_hash = $1
              AND provider = $2
              AND is_active = TRUE
              AND deleted_at IS NULL
            LIMIT 1`,
          secretHash,
          provider,
        );
        return rows[0]?.tenant_id ?? null;
      },
      async ({ tx, tenantId }) => {
        const event = parseAspWebhookPayload(provider, body);
        if (!event.submissionId && !event.aspDocumentId && !event.documentNumber) {
          return {
            status: 422 as const,
            payload: {
              ok: false,
              error: 'Callback payload must contain submissionId, aspDocumentId/documentId, or documentNumber.',
            },
          };
        }

        const matched = await tx.$queryRawUnsafe<PeppolTransmissionRow[]>(
          `SELECT * FROM public.peppol_transmissions
            WHERE tenant_id = $1
              AND (
                ($2::text IS NOT NULL AND submission_id = $2)
                OR ($3::text IS NOT NULL AND asp_document_id = $3)
                OR ($4::text IS NOT NULL AND document_number = $4)
              )
            ORDER BY transmitted_at DESC
            LIMIT 1`,
          tenantId,
          event.submissionId,
          event.aspDocumentId,
          event.documentNumber,
        );

        if (!matched[0]) {
          return {
            status: 404 as const,
            payload: {
              ok: false,
              error: 'No matching Peppol transmission found for this tenant.',
            },
          };
        }

        const updated = await applyTransmissionStatusUpdate(tx, tenantId, matched[0], {
          peppolStatus: event.peppolStatus,
          ftaStatus: event.ftaStatus,
          ftaClearanceId: event.ftaClearanceId,
          ftaClearedAt: event.ftaStatus === 'CLEARED' ? new Date().toISOString() : null,
          note: event.note,
          errorDetails: event.errorDetails,
          actor: `webhook:${provider.toLowerCase()}`,
        });

        return {
          status: 200 as const,
          payload: {
            ok: true,
            transmissionId: updated?.id ?? matched[0].id,
            submissionId: matched[0].submission_id,
            peppolStatus: updated?.peppol_status ?? event.peppolStatus,
            ftaStatus: updated?.fta_status ?? event.ftaStatus,
            ftaClearanceId: updated?.fta_clearance_id ?? event.ftaClearanceId,
          },
        };
      },
    );

    if (!outcome) {
      return NextResponse.json(
        { ok: false, error: 'Invalid webhook secret or provider mismatch.' },
        { status: 401 },
      );
    }

    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    console.error('[POST /api/finance/peppol/webhook/[provider]]', err);
    return NextResponse.json({ ok: false, error: 'Failed to process ASP status webhook' }, { status: 500 });
  }
}
