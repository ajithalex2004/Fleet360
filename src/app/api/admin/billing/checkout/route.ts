export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/billing/checkout
 *
 * Body: { plan: 'STANDARD' | 'PROFESSIONAL' | 'ENTERPRISE', currency?: 'usd' | 'aed' }
 *
 * Creates a Stripe Checkout Session for the requested plan and returns
 * the hosted URL. Stripe Tax is enabled so UAE VAT (5%) is handled
 * automatically. Stripe creates the Subscription on success; the
 * subsequent webhook syncs the plan to the tenant.
 *
 * Authorization: TENANT_ADMIN of this tenant or SUPER_ADMIN.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { getStripe, getOrCreateCustomer, getPriceId, isStripeConfigured } from '@/lib/billing';
import { getPublicOrigin } from '@/lib/public-origin';
import { logAudit } from '@/lib/audit';
import { captureException } from '@/lib/sentry';
import { withAuditedAction } from '@/lib/audited-action';

export const runtime = 'nodejs';

async function handlePOST(req: NextRequest) {
  if (!isStripeConfigured()) {
    return NextResponse.json({ ok: false, error: 'Stripe is not configured. Set STRIPE_SECRET_KEY.' }, { status: 503 });
  }

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ ok: false, error: authz.error }, { status: authz.status });
  }
  const { tenantId, userId, role } = authz;

  if (role !== 'TENANT_ADMIN' && role !== 'SUPER_ADMIN') {
    return NextResponse.json({ ok: false, error: 'Only tenant admins can manage billing.' }, { status: 403 });
  }

  let body: {
    plan?: string;
    currency?: string;
    editionId?: string;
    successPath?: string;
    cancelPath?: string;
  };
  try {
    const raw = await req.json();
    body = (raw && typeof raw === 'object' ? stripTenantOwnershipFields(raw as Record<string, unknown>) : {}) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const plan     = String(body.plan ?? '').toUpperCase();
  const currency = (String(body.currency ?? 'usd').toLowerCase() === 'aed' ? 'aed' : 'usd') as 'usd' | 'aed';
  const editionId = typeof body.editionId === 'string' ? body.editionId.trim().slice(0, 64) : '';
  if (plan !== 'STANDARD' && plan !== 'PROFESSIONAL' && plan !== 'ENTERPRISE') {
    return NextResponse.json({ ok: false, error: 'Invalid plan.' }, { status: 400 });
  }

  const priceId = getPriceId(plan as 'STANDARD' | 'PROFESSIONAL' | 'ENTERPRISE', currency);
  if (!priceId) {
    return NextResponse.json({
      ok: false,
      error: `No Stripe price configured for ${plan}/${currency.toUpperCase()}. Run scripts/stripe-bootstrap.ts and set the STRIPE_PRICE_${plan}_${currency.toUpperCase()} env var.`,
    }, { status: 503 });
  }

  // Only allow safe relative redirect paths starting with a single '/'
  const safeRelative = (raw: unknown, fallback: string): string => {
    if (typeof raw !== 'string') return fallback;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return fallback;
    return trimmed;
  };

  try {
    const customerId = await getOrCreateCustomer(tenantId);
    const stripe = getStripe();

    const baseUrl = getPublicOrigin(req);
    const successPath = safeRelative(
      body.successPath,
      '/admin/subscription?upgrade=success&session_id={CHECKOUT_SESSION_ID}',
    );
    const cancelPath = safeRelative(
      body.cancelPath,
      '/admin/subscription/upgrade?canceled=1',
    );
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}${successPath}`,
      cancel_url:  `${baseUrl}${cancelPath}`,
      automatic_tax: { enabled: true },
      tax_id_collection: { enabled: true },
      customer_update: { name: 'auto', address: 'auto' },
      allow_promotion_codes: true,
      subscription_data: {
        metadata: {
          tenant_id: tenantId,
          plan,
          currency,
          ...(editionId ? { edition_id: editionId } : {}),
        },
      },
      metadata: {
        tenant_id: tenantId,
        plan,
        currency,
        requested_by: userId ?? '',
        ...(editionId ? { edition_id: editionId } : {}),
      },
    });

    void logAudit({
      tenantId,
      userId: userId ?? undefined, userRole: role,
      entityType: 'Subscription',
      action: 'CREATE',
      details: `Checkout session created for ${plan}/${currency.toUpperCase()} → ${session.id}`,
    });

    return NextResponse.json({ ok: true, url: session.url, sessionId: session.id });
    } catch (err) {
    captureException(err, { context: 'billing.checkout', tags: { tenantId } });
    return NextResponse.json({ ok: false, error: 'Failed to create checkout session.' }, { status: 500 });
  }
}

// Privileged writes are always audited (src/lib/audited-action.ts).
export const POST = withAuditedAction(handlePOST);
