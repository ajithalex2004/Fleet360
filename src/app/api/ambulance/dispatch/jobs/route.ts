export const dynamic = 'force-dynamic';

/**
 * GET /api/ambulance/dispatch/jobs — AMBULANCE dispatch jobs for the ER
 * Dispatch Board. Same query parameters and response as
 * /api/dispatch/jobs, always limited to serviceType=AMBULANCE, and gated on
 * Ambulance Management instead of Dispatch (src/lib/ambulance/dispatch-proxy.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { GET as dispatchJobsGET } from '@/app/api/dispatch/jobs/route';
import { ambulanceReadRequest } from '@/lib/ambulance/dispatch-proxy';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  return dispatchJobsGET(ambulanceReadRequest(req, '/api/dispatch/jobs'));
}
