export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/email-ingest
 * Inbound Email-to-Ticket webhook (Resend, SendGrid, Mailgun, Postmark, or generic JSON).
 *
 * Authenticates via per-tenant API key (`X-FSM-Ingest-Key` header, Bearer token, or `?key=`),
 * verified by SHA-256 hash against `fsm_ingestion_keys` inside `withWebhookTenant`.
 * Threads replies referencing existing ticket IDs (`TKT-...` / `FSM-SR-...`), or creates
 * a new Field Service ticket (`requestChannel: 'EMAIL'`) with automatic customer matching.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withWebhookTenant } from '@/lib/rls';
import { stripTenantOwnershipFields } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import { hashIngestionKey, ingestInboundEmail } from '@/lib/service-tickets/integrations-db';

export const runtime = 'nodejs';

function extractIngestKey(req: NextRequest): string {
  const headerKey = req.headers.get('x-fsm-ingest-key')?.trim();
  if (headerKey) return headerKey;
  const auth = req.headers.get('authorization')?.trim() ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return req.nextUrl.searchParams.get('key')?.trim() ?? '';
}

export async function POST(req: NextRequest) {
  const rawKey = extractIngestKey(req);
  if (!rawKey) {
    return NextResponse.json({ ok: false, error: 'Missing X-FSM-Ingest-Key credential.' }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = stripTenantOwnershipFields(await req.json());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400 });
  }

  const keyHash = hashIngestionKey(rawKey);
  let keyMeta: { id: string; defaultTicketType: string } | null = null;

  try {
    const result = await withWebhookTenant(
      prisma,
      async (tx) => {
        const [row] = await tx.$queryRawUnsafe<
          Array<{ id: string; tenant_id: string; default_ticket_type: string }>
        >(
          `SELECT id::text, tenant_id, default_ticket_type
             FROM fsm_ingestion_keys
            WHERE key_hash = $1
              AND source_type = 'INBOUND_EMAIL'
              AND is_active = TRUE
              AND deleted_at IS NULL
            LIMIT 1`,
          keyHash,
        );
        if (!row) return null;
        keyMeta = {
          id: row.id,
          defaultTicketType: row.default_ticket_type,
        };
        return row.tenant_id;
      },
      async ({ tx, tenantId }) => {
        if (keyMeta?.id) {
          await tx.$executeRawUnsafe(
            `UPDATE fsm_ingestion_keys SET last_used_at = NOW(), updated_at = NOW()
              WHERE tenant_id = $1 AND id = $2::uuid`,
            tenantId,
            keyMeta.id,
          );
        }
        return ingestInboundEmail(
          tx,
          tenantId,
          {
            defaultTicketType: keyMeta?.defaultTicketType ?? 'MAINTENANCE',
            actorId: null,
          },
          body,
        );
      },
    );

    if (!result) {
      return NextResponse.json({ ok: false, error: 'Invalid or inactive email ingestion key.' }, { status: 401 });
    }

    return NextResponse.json(
      { ok: true, ...result },
      { status: result.outcome === 'CREATED' ? 201 : 200 },
    );
  } catch (err) {
    if (err instanceof WorkforceError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    }
    captureException(err, { context: 'fsm.email_ingest' });
    return NextResponse.json({ ok: false, error: 'Failed to ingest inbound email.' }, { status: 500 });
  }
}
