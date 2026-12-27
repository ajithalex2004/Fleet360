export const dynamic = 'force-dynamic';

/**
 * GET /api/school-bus/incidents/[id]/approval
 *   Before the decision: how many students' guardians a message would go to.
 *   After it: who decided, and whose guardians were or were not messaged.
 *
 * POST /api/school-bus/incidents/[id]/approval
 *   Body: { decision: 'send', text } or { decision: 'dismiss' }.
 *   Decides once: a second decision is refused (409). Guardians are messaged
 *   only after the decision is saved. "approval" in the path makes the
 *   authorization policy ask for School Bus "approve".
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { cancellationReport } from '@/lib/school-bus-cancellation';
import { notifyGuardians } from '@/lib/school-bus-notify';
import { isUuid } from '@/lib/school-bus-students';
import {
  INCIDENT_DECISION, loadIncident, MAX_INCIDENT_TEXT, requireIncidentApprover, studentsToTell, type IncidentDecision,
} from '@/lib/school-bus-incidents';

type Props = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Incident report not found' }, { status: 404 });

export async function GET(req: NextRequest, props: Props) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  try {
    const { approver, refusal } = await requireIncidentApprover(req, authz);
    if (refusal) return refusal;
    const { tenantId } = approver;
    const { id } = await props.params;
    if (!isUuid(id)) return notFound();

    const result = await withTenantRls(prisma, tenantId, async (tx) => {
      const incident = await loadIncident(tx, tenantId, id);
      if (!incident) return null;
      const { report, decided } = incident;
      const counts = await cancellationReport(tx, {
        tenantId, kind: 'INCIDENT', incidentId: id, since: decided?.at ?? null,
        studentIds: decided ? decided.metadata.studentIds : await studentsToTell(tx, tenantId, report.tripId),
      });
      return {
        ...counts,
        decision: decided && {
          decision: decided.metadata.decision, text: decided.metadata.text,
          by: decided.metadata.decidedBy.name, at: decided.at,
        },
      };
    });
    if (!result) return notFound();
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[school-bus/incidents/[id]/approval GET]', err);
    return NextResponse.json({ error: 'Failed to load guardian messages' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, props: Props) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  try {
    const { approver, refusal } = await requireIncidentApprover(req, authz);
    if (refusal) return refusal;
    const { tenantId, userId, name } = approver;
    const { id } = await props.params;
    if (!isUuid(id)) return notFound();

    const { decision, text: rawText } = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as { decision?: unknown; text?: unknown };
    if (decision !== 'send' && decision !== 'dismiss') {
      return NextResponse.json({ error: "decision must be 'send' or 'dismiss'" }, { status: 400 });
    }
    const text = decision === 'send' && typeof rawText === 'string' ? rawText.trim() : '';
    if (decision === 'send' && (!text || text.length > MAX_INCIDENT_TEXT)) {
      return NextResponse.json({ error: `Write a message of up to ${MAX_INCIDENT_TEXT} characters for guardians.` }, { status: 400 });
    }

    const saved = await withTenantRls(prisma, tenantId, async (tx) => {
      const incident = await loadIncident(tx, tenantId, id, true);
      if (!incident) return null;
      const { report, decided } = incident;
      if (decided) return { already: decided.metadata };

      const studentIds = decision === 'send' ? await studentsToTell(tx, tenantId, report.tripId) : [];
      const record: IncidentDecision = {
        incidentId: id, decision, text: text || null, studentIds, decidedBy: { userId, name },
      };
      await tx.$executeRawUnsafe(
        `INSERT INTO school_bus_trip_events (tenant_id, trip_id, event_type, event_time, description, metadata)
         VALUES ($1, $2::uuid, '${INCIDENT_DECISION}', NOW(), $3, $4::jsonb)`,
        tenantId, report.tripId,
        decision === 'send' ? `Sent to guardians by ${name}: ${text}` : `${name} decided not to tell guardians`,
        JSON.stringify(record),
      );
      return { studentIds };
    });
    if (!saved) return notFound();
    if ('already' in saved) {
      const { decision: was, decidedBy } = saved.already!;
      return NextResponse.json({
        error: was === 'send'
          ? `${decidedBy.name} already sent this to guardians. Nothing more was sent.`
          : `${decidedBy.name} already decided not to tell guardians. Nothing was sent.`,
      }, { status: 409 });
    }

    // Only once the decision is saved. Not awaited: a full bus takes a while,
    // and GET reports who was messaged. Never throws.
    if (saved.studentIds.length > 0) {
      void notifyGuardians(tenantId, 'INCIDENT', saved.studentIds.map((studentId) => ({ studentId, details: text, incidentId: id })));
    }
    return NextResponse.json({ ok: true, students: saved.studentIds.length });
  } catch (err) {
    console.error('[school-bus/incidents/[id]/approval POST]', err);
    return NextResponse.json({ error: 'The decision was not saved. Please try again.' }, { status: 500 });
  }
}
