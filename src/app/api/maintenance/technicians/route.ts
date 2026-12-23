export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant } from '@/lib/tenant-context';

// GET /api/maintenance/technicians
// The company's active technicians (Field Service > Technicians) as the work
// order screen offers them: id, name and skills only. The roster's own route
// needs the Field Service module and also returns pay rates and locations.
export async function GET(request: NextRequest) {
    const authz = requireAuthorizedTenant({ headers: request.headers, nextUrl: request.nextUrl });
    if (!authz.ok) {
      return NextResponse.json({ error: authz.error }, { status: authz.status });
    }
    const { tenantId } = authz;

    try {
        return await withTenantRls(prisma, tenantId, async (tx) => {
            const rows = await tx.$queryRaw<{ id: string; name: string; skills: string[] }[]>`
                SELECT t.id::text AS id, t.full_name AS name,
                       COALESCE(array_agg(s.skill_name ORDER BY s.skill_name) FILTER (WHERE s.id IS NOT NULL), '{}') AS skills
                  FROM fsm_technicians t
                  LEFT JOIN fsm_technician_skills s ON s.technician_id = t.id AND s.tenant_id = t.tenant_id
                 WHERE t.tenant_id = ${tenantId} AND t.deleted_at IS NULL AND t.is_active
                 GROUP BY t.id, t.full_name
                 ORDER BY t.full_name`;
            return NextResponse.json(rows.map((r) => ({
                id: r.id, name: r.name, specialization: r.skills, certifications: [], garageId: '',
            })));
        });
    } catch (e) {
        console.error('Failed to fetch technicians:', e);
        return NextResponse.json({ error: 'Could not load the technicians' }, { status: 500 });
    }
}
