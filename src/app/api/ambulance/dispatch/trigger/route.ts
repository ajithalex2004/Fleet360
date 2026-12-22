export const dynamic = 'force-dynamic';

/**
 * POST /api/ambulance/dispatch/trigger  { jobId, mode? }
 *
 * Re-runs the dispatch engine for an existing AMBULANCE job of the caller's
 * tenant, for the ER Dispatch Board. Gated on Ambulance Management; creating
 * new dispatch jobs, or dispatching any other service type, stays with the
 * Dispatch module's /api/dispatch/trigger.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { POST as dispatchTriggerPOST } from '@/app/api/dispatch/trigger/route';
import { AMBULANCE_SERVICE_TYPE, forwardedPost, isUuid } from '@/lib/ambulance/dispatch-proxy';

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  const raw = await req.json().catch(() => null);
  const body = (raw && typeof raw === 'object' ? stripTenantOwnershipFields(raw) : null) as { jobId?: unknown; mode?: unknown } | null;
  const jobId = body?.jobId;
  if (!isUuid(jobId)) {
    return NextResponse.json({ error: 'jobId of an existing ambulance dispatch job is required' }, { status: 400 });
  }

  const job = await withTenantRls(prisma, tenantId, (tx) => tx.$queryRawUnsafe<Array<{ service_type: string | null }>>(
    `SELECT service_type FROM dispatch_jobs WHERE id = $1::uuid AND tenant_id = $2 LIMIT 1`,
    jobId, tenantId,
  ));
  if (!job[0]) {
    return NextResponse.json({ error: 'Dispatch job not found' }, { status: 404 });
  }
  if (job[0].service_type !== AMBULANCE_SERVICE_TYPE) {
    return NextResponse.json({ error: 'Only ambulance dispatch jobs can be dispatched here' }, { status: 403 });
  }

  const forward: Record<string, unknown> = { jobId };
  if (typeof body?.mode === 'string') forward.mode = body.mode;
  return dispatchTriggerPOST(forwardedPost(req, '/api/dispatch/trigger', forward));
}
