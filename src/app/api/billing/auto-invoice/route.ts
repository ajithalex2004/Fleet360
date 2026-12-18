export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls, withPlatformAdmin, type TxClient } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { withAuditedAction } from '@/lib/audited-action';
// ---------------------------------------------------------------------------
// billing_runs and the finance_invoices columns this route uses are owned
// by Prisma migrations:
//   20260809000000_adopt_finance_tables_with_rls  — finance_invoices
//   20260810000001_finance_extended_columns       — billing_runs + extra cols
//
// The old ensureTables() function that ran CREATE TABLE IF NOT EXISTS and
// ALTER TABLE ADD COLUMN at request time has been removed. Schema changes
// must go through Prisma migrations.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface Subscription {
  id:                string;
  tenant_id:         string;
  module_code:       string;
  plan_tier:         string;
  billing_cycle:     string;
  base_price:        string | number;
  currency:          string;
  max_vehicles:      string | number;
  max_users:         string | number;
  max_students:      string | number;
  next_billing_date: Date | string;
}

interface LineItem {
  description: string;
  quantity:    number;
  unit_price:  number;
  amount:      number;
}

interface BillingPreview {
  subscription_id: string;
  tenant_id:       string;
  tenant_name:     string;
  module_code:     string;
  invoice_number:  string;
  line_items:      LineItem[];
  subtotal:        number;
  vat_amount:      number;
  total_amount:    number;
  currency:        string;
  billing_cycle:   string;
  next_billing_date: string;
}

// ---------------------------------------------------------------------------
// Invoice number generator: SUB-YYYYMM-XXXX
// ---------------------------------------------------------------------------
async function nextInvoiceNumber(tx: TxClient, tenantId: string): Promise<string> {
  const ym     = new Date().toISOString().slice(0, 7).replace('-', '');
  const prefix = `SUB-${ym}`;

  type SeqRow = { last_seq: bigint | null };
  const [seqRow] = await tx.$queryRawUnsafe<SeqRow[]>(
    `SELECT MAX(CAST(SPLIT_PART(invoice_number, '-', 3) AS INTEGER)) AS last_seq
       FROM platform_subscription_invoices
      WHERE invoice_number LIKE $1
        AND tenant_id = $2`,
    `${prefix}-%`,
    tenantId,
  );

  const seq = (Number(seqRow?.last_seq ?? 0) + 1).toString().padStart(4, '0');
  return `${prefix}-${seq}`;
}

// ---------------------------------------------------------------------------
// Core billing logic for a single subscription (returns line items & totals)
// ---------------------------------------------------------------------------
async function computeBilling(tx: TxClient, sub: Subscription): Promise<{
  lineItems: LineItem[];
  subtotal:  number;
  vatAmount: number;
  total:     number;
}> {
  const basePrice   = Number(sub.base_price);
  const maxVehicles = Number(sub.max_vehicles);
  const maxUsers    = Number(sub.max_users);
  const maxStudents = Number(sub.max_students);
  const lineItems: LineItem[] = [];

  // 1. Base module license fee
  lineItems.push({
    description: `${sub.module_code} Module License — ${sub.plan_tier} (${sub.billing_cycle})`,
    quantity:    1,
    unit_price:  basePrice,
    amount:      basePrice,
  });

  // 2. Vehicle overage
  type CountRow = { cnt: bigint };
  const [vcRow] = await tx.$queryRawUnsafe<CountRow[]>(
    `SELECT COUNT(*) AS cnt FROM vehicles WHERE tenant_id = $1 AND deleted_at IS NULL`,
    sub.tenant_id
  );

  const vehicleCount   = Number(vcRow?.cnt ?? 0);
  const vehicleOverage = Math.max(0, vehicleCount - maxVehicles);
  if (vehicleOverage > 0) {
    const unitPrice = Math.round(basePrice * 0.02 * 100) / 100;
    lineItems.push({
      description: `Vehicle Overage (${vehicleOverage} vehicles over limit of ${maxVehicles})`,
      quantity:    vehicleOverage,
      unit_price:  unitPrice,
      amount:      Math.round(vehicleOverage * unitPrice * 100) / 100,
    });
  }

  // 3. User overage
  const [ucRow] = await tx.$queryRawUnsafe<CountRow[]>(
    `SELECT COUNT(*) AS cnt FROM user_tenants WHERE tenant_id = $1 AND is_active = TRUE`,
    sub.tenant_id
  );

  const userCount   = Number(ucRow?.cnt ?? 0);
  const userOverage = Math.max(0, userCount - maxUsers);
  if (userOverage > 0) {
    lineItems.push({
      description: `User Overage (${userOverage} users over limit of ${maxUsers})`,
      quantity:    userOverage,
      unit_price:  150,
      amount:      userOverage * 150,
    });
  }

  // 4. Student overage (SCHOOL_BUS only)
  if (sub.module_code === 'SCHOOL_BUS' && maxStudents > 0) {
    const [scRow] = await tx.$queryRawUnsafe<CountRow[]>(
      `SELECT COUNT(*) AS cnt FROM students WHERE tenant_id = $1 AND deleted_at IS NULL`,
      sub.tenant_id
    );

    const studentCount   = Number(scRow?.cnt ?? 0);
    const studentOverage = Math.max(0, studentCount - maxStudents);
    if (studentOverage > 0) {
      lineItems.push({
        description: `Student Overage (${studentOverage} students over limit of ${maxStudents})`,
        quantity:    studentOverage,
        unit_price:  8,
        amount:      studentOverage * 8,
      });
    }
  }

  const subtotal  = lineItems.reduce((sum, li) => sum + li.amount, 0);
  const vatAmount = Math.round(subtotal * 0.05 * 100) / 100;
  const total     = Math.round((subtotal + vatAmount) * 100) / 100;

  return { lineItems, subtotal, vatAmount, total };
}

// ---------------------------------------------------------------------------
// GET /api/billing/auto-invoice
// Returns billing runs list + last run summary
// ---------------------------------------------------------------------------
export async function GET(_req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: _req.headers, nextUrl: _req.nextUrl });

  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }

  const { tenantId } = authz;
  const isSuperAdmin =
    authz.role === 'SUPER_ADMIN' || _req.headers.get('x-user-role') === 'SUPER_ADMIN';
  if (!isSuperAdmin) {
    return NextResponse.json(
      { error: 'SUPER_ADMIN role required to view platform auto-invoicing runs' },
      { status: 403 },
    );
  }

  try {
    return await withTenantRls(prisma, tenantId, async (tx) => {
      type RunRow = {
        id: string;
        created_at: Date;
        run_date: Date;
        status: string;
        total_tenants: number | bigint;
        invoices_created: number | bigint;
        total_amount: string | number;
        errors: unknown;
        completed_at: Date | null;
      };

      const runs = await tx.$queryRawUnsafe<RunRow[]>(
        `SELECT * FROM billing_runs ORDER BY created_at DESC LIMIT 20`
      );

      const serializedRuns = runs.map(r => ({
        ...r,
        total_tenants:    Number(r.total_tenants),
        invoices_created: Number(r.invoices_created),
        total_amount:     Number(r.total_amount),
        run_date:         (r.run_date as Date)?.toISOString?.().split('T')[0] ?? r.run_date,
        created_at:       (r.created_at as Date)?.toISOString?.() ?? r.created_at,
        completed_at:     r.completed_at ? (r.completed_at as Date)?.toISOString?.() ?? r.completed_at : null,
      }));

      const lastRun = serializedRuns[0] ?? null;

      // Pending subscriptions count scoped to active tenant (or platform when super-admin queries)
      type PendingRow = { cnt: bigint };
      const [pendingRow] = await tx.$queryRawUnsafe<PendingRow[]>(
        `SELECT COUNT(*) AS cnt FROM tenant_module_subscriptions
          WHERE tenant_id = $1 AND status = 'ACTIVE' AND next_billing_date <= CURRENT_DATE`,
        tenantId,
      );

      return NextResponse.json({
        runs:              serializedRuns,
        last_run:          lastRun,
        pending_to_bill:   Number(pendingRow?.cnt ?? 0),
        total_runs:        serializedRuns.length,
      });
    });
  } catch (err) {
    console.error('[auto-invoice GET]', err);
    return NextResponse.json({ error: 'Failed to load billing runs', detail: String(err) }, { status: 500 });
  }
}


// ---------------------------------------------------------------------------
// POST /api/billing/auto-invoice
// action=run_billing  → full billing run (creates invoices)
// action=preview      → dry run, returns what would be billed
// ---------------------------------------------------------------------------
async function handlePOST(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }

  const isSuperAdmin = authz.role === 'SUPER_ADMIN' || req.headers.get('x-user-role') === 'SUPER_ADMIN';
  if (!isSuperAdmin) {
    return NextResponse.json({ error: 'SUPER_ADMIN role required for platform auto-invoicing' }, { status: 403 });
  }

  try {
    const bodyRaw = await req.json();
    const body = stripTenantOwnershipFields(bodyRaw);
    const action = body.action ?? 'run_billing';

    if (action !== 'run_billing' && action !== 'preview') {
      return NextResponse.json({ error: 'action must be run_billing or preview' }, { status: 400 });
    }

    return await withPlatformAdmin(prisma, async (tx) => {
      const today   = new Date().toISOString().split('T')[0];
      const isDryRun = action === 'preview';

      // ── 1. Create billing_run record (only for real runs) ──────────────────
      let runId: string | null = null;

      if (!isDryRun) {
        type RunInsRow = { id: string };
        const [runRow] = await tx.$queryRawUnsafe<RunInsRow[]>(
          `INSERT INTO billing_runs (run_date, status) VALUES ($1::date, 'RUNNING') RETURNING id`,
          today
        );
        runId = runRow.id;
      }

      // ── 2. Query all due ACTIVE subscriptions ──────────────────────────────
      const subscriptions = await tx.$queryRawUnsafe<Subscription[]>(
        `SELECT s.*
           FROM tenant_module_subscriptions s
          WHERE s.status = 'ACTIVE'
            AND s.next_billing_date <= CURRENT_DATE
          ORDER BY s.tenant_id, s.module_code`
      );

      // ── 3. Process each subscription ──────────────────────────────────────
      const previews:     BillingPreview[] = [];
      const errors:       Array<{ subscription_id: string; error: string }> = [];
      let   invoicesCreated = 0;
      let   totalAmount     = 0;
      const tenantsSeen     = new Set<string>();

      for (let i = 0; i < subscriptions.length; i++) {
        const sub = subscriptions[i];
        const savepointName = `sp_sub_${i}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${savepointName}`);

        try {
          tenantsSeen.add(sub.tenant_id);

          // 3a. Get tenant name
          type TenantRow = { name: string; contact_email: string | null };
          const [tenant] = await tx.$queryRawUnsafe<TenantRow[]>(
            `SELECT name, contact_email FROM tenants WHERE id = $1`,
            sub.tenant_id
          );

          const tenantName  = tenant?.name  ?? `Tenant ${sub.tenant_id}`;
          const tenantEmail = tenant?.contact_email ?? null;

          // 3b. Compute line items
          const { lineItems, subtotal, vatAmount, total } = await computeBilling(tx, sub);

          // Next billing date calculation
          const currentNbd = (sub.next_billing_date instanceof Date)
            ? sub.next_billing_date.toISOString().split('T')[0]
            : String(sub.next_billing_date).split('T')[0];

          const nextNbd = sub.billing_cycle === 'ANNUAL'
            ? (() => { const d = new Date(currentNbd); d.setFullYear(d.getFullYear() + 1); return d.toISOString().split('T')[0]; })()
            : (() => { const d = new Date(currentNbd); d.setMonth(d.getMonth() + 1); return d.toISOString().split('T')[0]; })();

          if (isDryRun) {
            // Preview only — generate a mock invoice number
            const previewNumber = `SUB-${today.slice(0, 7).replace('-', '')}-PREVIEW`;
            previews.push({
              subscription_id:   sub.id,
              tenant_id:         sub.tenant_id,
              tenant_name:       tenantName,
              module_code:       sub.module_code,
              invoice_number:    previewNumber,
              line_items:        lineItems,
              subtotal,
              vat_amount:        vatAmount,
              total_amount:      total,
              currency:          sub.currency,
              billing_cycle:     sub.billing_cycle,
              next_billing_date: nextNbd,
            });
            totalAmount += total;
            invoicesCreated++;
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
            continue;
          }

          // 3c/3d. Generate invoice number and INSERT into platform_subscription_invoices
          const invoiceNumber = await nextInvoiceNumber(tx, sub.tenant_id);
          const issueDate     = today;
          const dueDate       = (() => {
            const d = new Date(today);
            d.setDate(d.getDate() + 30);
            return d.toISOString().split('T')[0];
          })();

          await tx.$executeRawUnsafe(
            `INSERT INTO platform_subscription_invoices
               (invoice_number, client_name, client_email, module_code, plan_tier, billing_cycle,
                issue_date, due_date, subtotal, vat_amount, total_amount,
                payment_status, notes, line_items_json, tenant_id, currency, vat_rate, paid_amount)
             VALUES ($1, $2, $3, $4, $5, $6,
                     $7::date, $8::date,
                     $9, $10, $11,
                     'SENT', $12, $13::jsonb, $14, $15, 5.00, 0.00)
             ON CONFLICT (tenant_id, invoice_number) DO UPDATE
                SET subtotal = EXCLUDED.subtotal,
                    vat_amount = EXCLUDED.vat_amount,
                    total_amount = EXCLUDED.total_amount,
                    line_items_json = EXCLUDED.line_items_json,
                    updated_at = NOW()`,
            invoiceNumber,
            tenantName,
            tenantEmail,
            sub.module_code,
            sub.plan_tier,
            sub.billing_cycle,
            issueDate,
            dueDate,
            subtotal,
            vatAmount,
            total,
            `Auto-generated platform subscription invoice for ${sub.module_code} — ${sub.plan_tier}`,
            JSON.stringify(lineItems),
            sub.tenant_id,
            sub.currency ?? 'AED',
          );

          // 3e. Update subscription: next_billing_date + last_billed_date
          await tx.$executeRawUnsafe(
            `UPDATE tenant_module_subscriptions
                SET next_billing_date = $1::date,
                    last_billed_date  = $2::date,
                    updated_at        = NOW()
              WHERE id = $3::uuid`,
            nextNbd, today, sub.id
          );

          totalAmount += total;
          invoicesCreated++;
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);

        } catch (e) {
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
          console.error(`[auto-invoice] Sub ${sub.id} failed:`, e);
          errors.push({ subscription_id: sub.id, error: String(e) });
        }
      }

      // ── 4. Mark billing_run as COMPLETED ──────────────────────────────────
      if (!isDryRun && runId) {
        await tx.$executeRawUnsafe(
          `UPDATE billing_runs
              SET status           = $1,
                  total_tenants    = $2,
                  invoices_created = $3,
                  total_amount     = $4,
                  errors           = $5::jsonb,
                  completed_at     = NOW()
            WHERE id = $6::uuid`,
          errors.length > 0 ? 'FAILED' : 'COMPLETED',
          tenantsSeen.size,
          invoicesCreated,
          totalAmount,
          JSON.stringify(errors),
          runId
        );
      }

      // ── Response ───────────────────────────────────────────────────────────
      if (isDryRun) {
        return NextResponse.json({
          preview:            true,
          subscriptions_due:  subscriptions.length,
          unique_tenants:     tenantsSeen.size,
          invoices_to_create: previews.length,
          total_amount:       Math.round(totalAmount * 100) / 100,
          previews,
        });
      }

      return NextResponse.json({
        success:          true,
        run_id:           runId,
        total_tenants:    tenantsSeen.size,
        invoices_created: invoicesCreated,
        total_amount:     Math.round(totalAmount * 100) / 100,
        errors,
      });
    });
  } catch (err) {
    console.error('[auto-invoice POST]', err);
    return NextResponse.json({ error: 'Billing run failed', detail: String(err) }, { status: 500 });
  }
}


// Privileged writes are always audited (src/lib/audited-action.ts).
export const POST = withAuditedAction(handlePOST);
