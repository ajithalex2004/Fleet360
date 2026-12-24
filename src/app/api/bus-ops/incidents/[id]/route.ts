import { requireBusOpsRequest } from '@/lib/bus-ops/access';
export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { afterIncidentClosed } from '@/lib/incidents/follow-up';
import { COMPLETED_STATUS_VALUES } from '@/lib/incidents/dispatch-lifecycle';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const policyError = await requireBusOpsRequest(req);
  if (policyError) return policyError;
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {

      try {
        const incident = await tx.tripIncident.findFirst({ where: { id: params.id, tenantId } });
        if (!incident) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        return NextResponse.json(incident);
      } catch {
        return NextResponse.json({ error: 'Failed to fetch' }, { status: 500 });
      }
  });
}


export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const policyError = await requireBusOpsRequest(req);
  if (policyError) return policyError;
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId } = authz;

  let closed = false;
  const res = await withTenantRls(prisma, tenantId, async (tx) => {

      try {
        const existing = await tx.tripIncident.findFirst({ where: { id: params.id, tenantId }, select: { id: true, status: true } });
        if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        if (body.status === 'RESOLVED' && !body.resolvedAt) body.resolvedAt = new Date();
        const incident = await tx.tripIncident.update({ where: { id: params.id }, data: { ...body, updatedAt: new Date() } });
        const done = (s: string | null) => (COMPLETED_STATUS_VALUES as readonly string[]).includes(s ?? '');
        closed = done(incident.status) && !done(existing.status);
        return NextResponse.json(incident);
      } catch {
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
      }
  });
  if (closed) afterIncidentClosed(tenantId, params.id);
  return res;
}


export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const policyError = await requireBusOpsRequest(req);
  if (policyError) return policyError;
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });

  if (!authz.ok) {

    return NextResponse.json({ error: authz.error }, { status: authz.status });

  }

  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {

      try {
        const existing = await tx.tripIncident.findFirst({ where: { id: params.id, tenantId }, select: { id: true } });
        if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        await tx.tripIncident.delete({ where: { id: params.id } });
        return NextResponse.json({ success: true });
        } catch {
        return NextResponse.json({ error: 'Failed to delete' }, { status: 500 });
      }
  });
}

