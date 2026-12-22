export const dynamic = 'force-dynamic';

/**
 * GET /api/ambulance/dispatch/availability — ambulance units' availability
 * for the ER Dispatch Board. Same as /api/dispatch/availability, always
 * limited to serviceType=AMBULANCE, gated on Ambulance Management.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { GET as dispatchAvailabilityGET } from '@/app/api/dispatch/availability/route';
import { ambulanceReadRequest } from '@/lib/ambulance/dispatch-proxy';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  return dispatchAvailabilityGET(ambulanceReadRequest(req, '/api/dispatch/availability'));
}
