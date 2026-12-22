export const dynamic = 'force-dynamic';

/**
 * Incident types and their KPI targets (the guide's Incident type master).
 *
 * GET /api/incidents/types[?active=1]  — built-in types overlaid with the tenant's saved ones
 * PUT /api/incidents/types             { code?, name, nameAr?, responseKpiInsideMin?,
 *                                        responseKpiOutsideMin?, clearanceKpiMin?, active?, sortOrder? }
 *   Saves (creates or updates) one type. Built-in types are edited the same
 *   way; save one inactive to hide it from the Report form.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { listIncidentTypes, parseTypeInput } from '@/lib/incidents/types';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const activeOnly = req.nextUrl.searchParams.get('active') === '1';

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { types, editable } = await listIncidentTypes(tx, tenantId);
      return NextResponse.json({ editable, types: activeOnly ? types.filter((t) => t.active) : types });
    } catch (err) {
      console.error('[incident types GET]', err);
      return NextResponse.json({ error: 'Failed to load incident types' }, { status: 500 });
    }
  });
}

export async function PUT(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = parseTypeInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const t = parsed.value;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { editable } = await listIncidentTypes(tx, tenantId);
      if (!editable) {
        return NextResponse.json({ error: 'Incident types need migration 20261224090000_incident_types_kpi to be applied' }, { status: 503 });
      }
      await tx.$executeRawUnsafe(
        `INSERT INTO operations.incident_types
           (tenant_id, code, name, name_ar, response_kpi_inside_min, response_kpi_outside_min, clearance_kpi_min, active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (tenant_id, code) DO UPDATE SET
           name = EXCLUDED.name, name_ar = EXCLUDED.name_ar,
           response_kpi_inside_min = EXCLUDED.response_kpi_inside_min,
           response_kpi_outside_min = EXCLUDED.response_kpi_outside_min,
           clearance_kpi_min = EXCLUDED.clearance_kpi_min,
           active = EXCLUDED.active, sort_order = EXCLUDED.sort_order, updated_at = NOW()`,
        tenantId, t.code, t.name, t.nameAr, t.responseKpiInsideMin, t.responseKpiOutsideMin, t.clearanceKpiMin, t.active, t.sortOrder,
      );
      const { types } = await listIncidentTypes(tx, tenantId);
      return NextResponse.json({ success: true, type: types.find((x) => x.code === t.code), types });
    } catch (err) {
      console.error('[incident types PUT]', err);
      return NextResponse.json({ error: 'Failed to save incident type' }, { status: 500 });
    }
  });
}
