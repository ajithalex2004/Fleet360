export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/routes/[id]/cancellation
 *   Who a cancellation would message: active students on the route, and the
 *   ones with no guardian phone or email.
 *
 * GET ...?since=<cancelledAt from the cancel action>
 *   How the messages are going. "sent" means a provider accepted a message for
 *   at least one guardian; it is not proof of delivery.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant } from '@/lib/tenant-context';

interface StudentRow {
  id: string;
  name: string;
  guardian1_name: string | null;
  guardian1_phone: string | null;
  guardian2_name: string | null;
  guardian2_phone: string | null;
  has_contact: boolean;
  /** null = no message attempt logged yet. */
  sent: boolean | null;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id } = await props.params;

  const sinceParam = req.nextUrl.searchParams.get('since');
  const since = sinceParam ? new Date(sinceParam) : null;
  if (since && Number.isNaN(since.getTime())) {
    return NextResponse.json({ error: 'Invalid since' }, { status: 400 });
  }

  try {
    const rows = await withTenantRls(prisma, tenantId, (tx) => tx.$queryRawUnsafe<StudentRow[]>(`
      SELECT s.id::text AS id,
             CONCAT_WS(' ', s.first_name, s.last_name) AS name,
             s.guardian1_name, s.guardian1_phone, s.guardian2_name, s.guardian2_phone,
             COALESCE(NULLIF(TRIM(s.guardian1_phone), ''), NULLIF(TRIM(s.guardian1_email), ''),
                      NULLIF(TRIM(s.guardian2_phone), ''), NULLIF(TRIM(s.guardian2_email), '')) IS NOT NULL AS has_contact,
             (SELECT BOOL_OR(n.reached_guardian1 OR n.reached_guardian2)
                FROM school_bus_guardian_notifications n
               WHERE n.student_id = s.id AND n.kind = 'ROUTE_CANCELLED'
                 AND n.sent_at >= $3::timestamptz) AS sent
        FROM school_bus_students s
       WHERE s.route_id = $1::uuid AND s.tenant_id = $2
         AND s.deleted_at IS NULL AND s.is_active = true
       ORDER BY s.last_name, s.first_name
    `, id, tenantId, (since ?? new Date()).toISOString()));

    const person = (r: StudentRow) => ({
      id: r.id,
      name: r.name,
      guardians: [
        { name: r.guardian1_name, phone: r.guardian1_phone },
        { name: r.guardian2_name, phone: r.guardian2_phone },
      ].filter((g) => g.name || g.phone),
    });

    return NextResponse.json({
      students: rows.length,
      noContact: rows.filter((r) => !r.has_contact).length,
      ...(since && {
        sent: rows.filter((r) => r.sent === true).length,
        notSent: rows.filter((r) => r.sent === false).map(person),
        waiting: rows.filter((r) => r.sent === null).map(person),
      }),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[school-bus/routes/[id]/cancellation GET]', err);
    return NextResponse.json({ error: 'Failed to load guardian messages' }, { status: 500 });
  }
}
