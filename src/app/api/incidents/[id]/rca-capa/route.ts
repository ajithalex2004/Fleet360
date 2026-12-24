export const dynamic = 'force-dynamic';

/**
 * Incident 5-Whys Root Cause Analysis (RCA) & CAPA Action Tracker API (P1 Parity)
 * --------------------------------------------------------------------------------
 * GET    /api/incidents/[id]/rca-capa             — fetch RCA + CAPA task list
 * PUT    /api/incidents/[id]/rca-capa             — upsert 5-Whys / Preventability / Fault RCA
 * POST   /api/incidents/[id]/rca-capa             — add Corrective or Preventive Action (CAPA)
 * PATCH  /api/incidents/[id]/rca-capa             — update CAPA status / verify completion
 * DELETE /api/incidents/[id]/rca-capa?capaId=...  — remove CAPA task
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { logAuditInTx } from '@/lib/audit';
import { notifyIncidentLiveChanged } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

const VALID_PREVENTABILITY = ['PREVENTABLE', 'NON_PREVENTABLE', 'CONTRIBUTING', 'PENDING'] as const;
const VALID_FAULT_PARTIES = ['DRIVER', 'THIRD_PARTY', 'MECHANICAL', 'ROAD_WEATHER', 'DISPATCH', 'UNKNOWN'] as const;
const VALID_CAPA_TYPES = ['CORRECTIVE', 'PREVENTIVE'] as const;
const VALID_CAPA_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const VALID_CAPA_STATUSES = ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFICATION', 'VERIFIED', 'OVERDUE'] as const;

interface RcaRow {
  id: string;
  incident_id: string;
  preventability: string;
  fault_party: string | null;
  primary_cause: string | null;
  contributing_factors: unknown;
  five_whys: unknown;
  root_cause_summary: string | null;
  lessons_learned: string | null;
  assessed_by: string | null;
  assessed_at: Date | string | null;
  updated_at: Date | string;
}

interface CapaRow {
  id: string;
  incident_id: string;
  action_type: string;
  title: string;
  description: string | null;
  owner_name: string;
  owner_email: string | null;
  due_date: Date | string | null;
  priority: string;
  status: string;
  completion_notes: string | null;
  verified_by: string | null;
  verified_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x)).filter(Boolean);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseFiveWhys(raw: unknown): Array<{ step: number; question: string; answer: string }> {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) arr = p;
    } catch {
      arr = [];
    }
  }
  return arr
    .map((item, idx) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        step: Number(obj.step ?? idx + 1) || idx + 1,
        question: String(obj.question ?? `Why #${idx + 1}`),
        answer: String(obj.answer ?? ''),
      };
    })
    .slice(0, 7);
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [inc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        incidentId,
        tenantId,
      );
      if (!inc) {
        return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      }

      const [rcaRows, capaRows] = await Promise.all([
        bestEffortInTx(tx, 'incidents.rca.get', () =>
          tx.$queryRawUnsafe<RcaRow[]>(
            `SELECT id::text, incident_id, preventability, fault_party, primary_cause,
                    contributing_factors, five_whys, root_cause_summary, lessons_learned,
                    assessed_by, assessed_at, updated_at
               FROM incident_rca
              WHERE incident_id = $1 AND tenant_id = $2
              LIMIT 1`,
            incidentId,
            tenantId,
          ),
        ),
        bestEffortInTx(tx, 'incidents.capa.list', () =>
          tx.$queryRawUnsafe<CapaRow[]>(
            `SELECT id::text, incident_id, action_type, title, description,
                    owner_name, owner_email, due_date, priority, status,
                    completion_notes, verified_by, verified_at, created_at, updated_at
               FROM incident_capa_actions
              WHERE incident_id = $1 AND tenant_id = $2
              ORDER BY
                CASE status WHEN 'OVERDUE' THEN 0 WHEN 'OPEN' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'PENDING_VERIFICATION' THEN 3 ELSE 4 END,
                due_date ASC NULLS LAST,
                created_at DESC`,
            incidentId,
            tenantId,
          ),
        ),
      ]);

      const rawRca = rcaRows?.[0] ?? null;
      const rca = rawRca
        ? {
            id: rawRca.id,
            incidentId: rawRca.incident_id,
            preventability: rawRca.preventability,
            faultParty: rawRca.fault_party ?? 'UNKNOWN',
            primaryCause: rawRca.primary_cause ?? '',
            contributingFactors: parseJsonStringArray(rawRca.contributing_factors),
            fiveWhys: parseFiveWhys(rawRca.five_whys),
            rootCauseSummary: rawRca.root_cause_summary ?? '',
            lessonsLearned: rawRca.lessons_learned ?? '',
            assessedBy: rawRca.assessed_by,
            assessedAt: rawRca.assessed_at instanceof Date ? rawRca.assessed_at.toISOString() : rawRca.assessed_at,
            updatedAt: rawRca.updated_at instanceof Date ? rawRca.updated_at.toISOString() : rawRca.updated_at,
          }
        : null;

      const capaActions = (capaRows ?? []).map((c) => ({
        id: c.id,
        incidentId: c.incident_id,
        actionType: c.action_type,
        title: c.title,
        description: c.description,
        ownerName: c.owner_name,
        ownerEmail: c.owner_email,
        dueDate: c.due_date instanceof Date ? c.due_date.toISOString().slice(0, 10) : c.due_date,
        priority: c.priority,
        status: c.status,
        completionNotes: c.completion_notes,
        verifiedBy: c.verified_by,
        verifiedAt: c.verified_at instanceof Date ? c.verified_at.toISOString() : c.verified_at,
        createdAt: c.created_at instanceof Date ? c.created_at.toISOString() : c.created_at,
      }));

      return NextResponse.json({ rca, capaActions });
    } catch (err) {
      console.error('[incidents/:id/rca-capa GET]', err);
      return NextResponse.json({ error: 'Failed to load RCA & CAPA data' }, { status: 500 });
    }
  });
}

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [inc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        incidentId,
        tenantId,
      );
      if (!inc) {
        return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      }

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        preventability = 'PENDING',
        faultParty = 'UNKNOWN',
        primaryCause,
        contributingFactors = [],
        fiveWhys = [],
        rootCauseSummary,
        lessonsLearned,
        assessedBy,
      } = body as {
        preventability?: string;
        faultParty?: string;
        primaryCause?: string | null;
        contributingFactors?: unknown;
        fiveWhys?: unknown;
        rootCauseSummary?: string | null;
        lessonsLearned?: string | null;
        assessedBy?: string | null;
      };

      const normPrev = String(preventability).toUpperCase();
      if (!(VALID_PREVENTABILITY as readonly string[]).includes(normPrev)) {
        return NextResponse.json(
          { error: `preventability must be one of: ${VALID_PREVENTABILITY.join(', ')}` },
          { status: 400 },
        );
      }
      const normFault = String(faultParty || 'UNKNOWN').toUpperCase();
      if (!(VALID_FAULT_PARTIES as readonly string[]).includes(normFault)) {
        return NextResponse.json(
          { error: `faultParty must be one of: ${VALID_FAULT_PARTIES.join(', ')}` },
          { status: 400 },
        );
      }

      const cleanFactors = parseJsonStringArray(contributingFactors);
      const cleanWhys = parseFiveWhys(fiveWhys);
      const assessor = assessedBy?.trim() || req.headers.get('x-user-id') || 'Safety Manager';

      const [saved] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO incident_rca (
           tenant_id, incident_id, preventability, fault_party, primary_cause,
           contributing_factors, five_whys, root_cause_summary, lessons_learned,
           assessed_by, assessed_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6::jsonb, $7::jsonb, $8, $9,
           $10, NOW(), NOW()
         )
         ON CONFLICT (incident_id) DO UPDATE SET
           preventability       = EXCLUDED.preventability,
           fault_party          = EXCLUDED.fault_party,
           primary_cause        = EXCLUDED.primary_cause,
           contributing_factors = EXCLUDED.contributing_factors,
           five_whys            = EXCLUDED.five_whys,
           root_cause_summary   = EXCLUDED.root_cause_summary,
           lessons_learned      = EXCLUDED.lessons_learned,
           assessed_by          = EXCLUDED.assessed_by,
           assessed_at          = NOW(),
           updated_at           = NOW()
         WHERE incident_rca.tenant_id = $1
         RETURNING id::text`,
        tenantId,
        incidentId,
        normPrev,
        normFault,
        primaryCause?.trim() || null,
        JSON.stringify(cleanFactors),
        JSON.stringify(cleanWhys),
        rootCauseSummary?.trim() || null,
        lessonsLearned?.trim() || null,
        assessor,
      );

      await bestEffortInTx(tx, 'incidents.rca.addNote', () =>
        tx.$executeRawUnsafe(
          `INSERT INTO incident_notes (incident_id, note_type, content, author, tenant_id)
           VALUES ($1, 'UPDATE', $2, $3, $4)`,
          incidentId,
          `Updated 5-Whys RCA: ${normPrev} (Fault: ${normFault})${primaryCause?.trim() ? ` · Primary cause: ${primaryCause.trim()}` : ''}`,
          assessor,
          tenantId,
        ),
      );

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentRCA',
        entityId: saved?.id ?? incidentId,
        action: 'UPSERT',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Saved RCA for incident ${incidentId}: preventability=${normPrev}, fault=${normFault}`,
      }, tx);

      return NextResponse.json({
        ok: true,
        id: saved?.id ?? null,
        preventability: normPrev,
        faultParty: normFault,
      });
    } catch (err) {
      console.error('[incidents/:id/rca-capa PUT]', err);
      return NextResponse.json({ error: 'Failed to save RCA assessment' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.rca.updated', { incidentId });
  }
  return res;
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const [inc] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM operations.incidents WHERE id::text = $1 AND tenant_id::text = $2 LIMIT 1`,
        incidentId,
        tenantId,
      );
      if (!inc) {
        return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
      }

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        actionType = 'CORRECTIVE',
        title,
        description,
        ownerName,
        ownerEmail,
        dueDate,
        priority = 'MEDIUM',
      } = body as {
        actionType?: string;
        title?: string;
        description?: string | null;
        ownerName?: string;
        ownerEmail?: string | null;
        dueDate?: string | null;
        priority?: string;
      };

      if (!title?.trim()) {
        return NextResponse.json({ error: 'CAPA action title is required' }, { status: 400 });
      }
      if (!ownerName?.trim()) {
        return NextResponse.json({ error: 'CAPA ownerName is required' }, { status: 400 });
      }
      const normType = String(actionType).toUpperCase();
      if (!(VALID_CAPA_TYPES as readonly string[]).includes(normType)) {
        return NextResponse.json({ error: `actionType must be one of: ${VALID_CAPA_TYPES.join(', ')}` }, { status: 400 });
      }
      const normPrio = String(priority).toUpperCase();
      if (!(VALID_CAPA_PRIORITIES as readonly string[]).includes(normPrio)) {
        return NextResponse.json({ error: `priority must be one of: ${VALID_CAPA_PRIORITIES.join(', ')}` }, { status: 400 });
      }

      const [created] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO incident_capa_actions (
           tenant_id, incident_id, action_type, title, description,
           owner_name, owner_email, due_date, priority, status
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8::date, $9, 'OPEN'
         )
         RETURNING id::text`,
        tenantId,
        incidentId,
        normType,
        title.trim(),
        description?.trim() || null,
        ownerName.trim(),
        ownerEmail?.trim() || null,
        dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : null,
        normPrio,
      );

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentCAPA',
        entityId: created.id,
        action: 'CREATE',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Created ${normType} CAPA "${title.trim()}" assigned to ${ownerName.trim()}`,
      }, tx);

      return NextResponse.json({ ok: true, id: created.id, status: 'OPEN' }, { status: 201 });
    } catch (err) {
      console.error('[incidents/:id/rca-capa POST]', err);
      return NextResponse.json({ error: 'Failed to create CAPA task' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.capa.created', { incidentId });
  }
  return res;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const { capaId, status, completionNotes, verifiedBy } = body as {
        capaId?: string;
        status?: string;
        completionNotes?: string | null;
        verifiedBy?: string | null;
      };

      if (!capaId || !status) {
        return NextResponse.json({ error: 'capaId and status are required' }, { status: 400 });
      }
      const normStatus = String(status).toUpperCase();
      if (!(VALID_CAPA_STATUSES as readonly string[]).includes(normStatus)) {
        return NextResponse.json(
          { error: `status must be one of: ${VALID_CAPA_STATUSES.join(', ')}` },
          { status: 400 },
        );
      }

      const verifier = normStatus === 'VERIFIED'
        ? (verifiedBy?.trim() || req.headers.get('x-user-id') || 'Safety Manager')
        : null;

      const updated = await tx.$executeRawUnsafe(
        `UPDATE incident_capa_actions
            SET status           = $1,
                completion_notes = COALESCE($2, completion_notes),
                verified_by      = CASE WHEN $1 = 'VERIFIED' THEN $3 ELSE verified_by END,
                verified_at      = CASE WHEN $1 = 'VERIFIED' THEN NOW() ELSE verified_at END,
                updated_at       = NOW()
          WHERE id = $4::uuid AND incident_id = $5 AND tenant_id = $6`,
        normStatus,
        completionNotes?.trim() || null,
        verifier,
        capaId,
        incidentId,
        tenantId,
      );
      if (updated === 0) {
        return NextResponse.json({ error: 'CAPA action not found' }, { status: 404 });
      }

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentCAPA',
        entityId: capaId,
        action: normStatus === 'VERIFIED' ? 'VERIFY' : 'UPDATE',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Updated CAPA ${capaId} status -> ${normStatus}`,
      }, tx);

      return NextResponse.json({ ok: true, capaId, status: normStatus });
    } catch (err) {
      console.error('[incidents/:id/rca-capa PATCH]', err);
      return NextResponse.json({ error: 'Failed to update CAPA task' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.capa.updated', { incidentId });
  }
  return res;
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const { id: incidentId } = await props.params;
  const capaId = new URL(req.url).searchParams.get('capaId') ?? '';
  if (!capaId) {
    return NextResponse.json({ error: 'capaId query parameter is required' }, { status: 400 });
  }

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const deleted = await tx.$executeRawUnsafe(
        `DELETE FROM incident_capa_actions
          WHERE id = $1::uuid AND incident_id = $2 AND tenant_id = $3`,
        capaId,
        incidentId,
        tenantId,
      );
      if (deleted === 0) {
        return NextResponse.json({ error: 'CAPA action not found' }, { status: 404 });
      }

      await logAuditInTx({
        tenantId,
        entityType: 'IncidentCAPA',
        entityId: capaId,
        action: 'DELETE',
        userId: req.headers.get('x-user-id') ?? 'system',
        details: `Deleted CAPA task ${capaId} from incident ${incidentId}`,
      }, tx);

      return NextResponse.json({ ok: true, capaId });
    } catch (err) {
      console.error('[incidents/:id/rca-capa DELETE]', err);
      return NextResponse.json({ error: 'Failed to delete CAPA task' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyIncidentLiveChanged(tenantId, 'incident.capa.deleted', { incidentId, capaId });
  }
  return res;
}
