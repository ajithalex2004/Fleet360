export const dynamic = 'force-dynamic';

/**
 * POST /api/service-tickets/recommend-technicians
 *
 * Smart AI Technician Assignment Engine for Field Service Management (zero DB migrations):
 *   1. Resolves ticket metadata, customer site GPS pin, service category/type, and territory.
 *   2. Auto-infers required trade skills (`inferRequiredSkillsForRequest`) from service type,
 *      category, title, and description (plus any dispatcher overrides in `requiredSkills`).
 *   3. Auto-matches the site's GPS pin to plotted Google Maps territories (`matchTerritoryForSite`).
 *   4. Loads active technicians, teams, today's shifts/leave blocks, and today's live job count
 *      per technician (deduplicating visits + assigned open tickets).
 *   5. Scores and ranks all technicians 0–100 via `scoreTechnicianForAssignment` (skills/certs,
 *      availability/shifts, department/territory, live GPS/home-base distance, and daily workload).
 *   6. When `useAi: true` and an AI key is configured, runs Gemini Flash via `aiGateway` to
 *      generate a contextual dispatcher rationale & practical dispatch tip grounded strictly
 *      in the eligible ranked candidates (falling back seamlessly to the deterministic rationale).
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withTenantRls } from '@/lib/rls';
import { requireAuthorizedTenant } from '@/lib/tenant-context';
import { captureException } from '@/lib/sentry';
import { aiGateway } from '@/lib/agents/gateway';
import {
  COMMON_FSM_SKILLS,
  buildDeterministicAssignmentRationale,
  inferRequiredSkillsForRequest,
  matchTerritoryForSite,
  scoreTechnicianForAssignment,
  type FsmTechnician,
  type FsmTechnicianShift,
  type TechnicianMatchRecommendation,
} from '@/lib/service-tickets/workforce';
import { listTeams, listTechnicians, listTerritories } from '@/lib/service-tickets/workforce-db';

export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

interface TicketLookupRow {
  id: string;
  readable_id: string | null;
  ticket_type: string;
  title: string;
  description: string | null;
  priority: string;
  custom_fields: unknown;
  territory_id: string | null;
  site_name: string | null;
  site_address: string | null;
  site_lat: string | number | null;
  site_lng: string | number | null;
  service_type_name: string | null;
  category_name: string | null;
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId } = authz;

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch {
    body = {};
  }

  const rawTicketId = typeof body.ticketId === 'string' && UUID_RE.test(body.ticketId.trim()) ? body.ticketId.trim() : null;
  const useAi = body.useAi === true;
  const overrideSkills = Array.isArray(body.requiredSkills)
    ? body.requiredSkills
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().toUpperCase())
    : null;

  const hasAiKey = Boolean(
    process.env.GOOGLE_AI_API_KEY || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY,
  );

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const now = new Date();
      const todayIso = now.toISOString().slice(0, 10);
      const dayStartIso = `${todayIso}T00:00:00.000Z`;
      const dayEndIso = `${todayIso}T23:59:59.999Z`;

      // 1. Load roster, teams, territories, and optional ticket metadata in parallel
      const ticketQuery = rawTicketId
        ? tx
            .$queryRawUnsafe<TicketLookupRow[]>(
              `SELECT st.id::text, st.readable_id, st.ticket_type, st.title, st.description,
                      st.priority, st.custom_fields, st.territory_id::text,
                      cs.name AS site_name, cs.address AS site_address,
                      cs.latitude AS site_lat, cs.longitude AS site_lng,
                      svt.name AS service_type_name, svc.name AS category_name
                 FROM service_tickets st
                 LEFT JOIN customer_sites cs ON cs.id = st.customer_site_id AND cs.deleted_at IS NULL
                 LEFT JOIN service_types svt ON svt.tenant_id = st.tenant_id AND svt.key = st.ticket_type AND svt.deleted_at IS NULL
                 LEFT JOIN service_categories svc ON svc.id = svt.category_id AND svc.tenant_id = st.tenant_id AND svc.deleted_at IS NULL
                WHERE st.id = $1::uuid AND st.tenant_id = $2 AND st.deleted_at IS NULL
                LIMIT 1`,
              rawTicketId,
              tenantId,
            )
            .catch(() => [] as TicketLookupRow[])
        : Promise.resolve([] as TicketLookupRow[]);

      const [technicians, teams, territories, ticketRows] = await Promise.all([
        listTechnicians(tx, tenantId, { activeOnly: true }),
        listTeams(tx, tenantId),
        listTerritories(tx, tenantId),
        ticketQuery,
      ]);

      const ticket = ticketRows[0] ?? null;
      const cf =
        ticket?.custom_fields && typeof ticket.custom_fields === 'object'
          ? (ticket.custom_fields as Record<string, unknown>)
          : {};

      const department =
        (typeof body.department === 'string' && body.department.trim()) ||
        (typeof cf.assignedDepartment === 'string' && cf.assignedDepartment.trim()) ||
        null;
      const title =
        (typeof body.title === 'string' && body.title.trim()) ||
        ticket?.title ||
        null;
      const description =
        (typeof body.description === 'string' && body.description.trim()) ||
        ticket?.description ||
        null;
      const ticketType =
        (typeof body.ticketType === 'string' && body.ticketType.trim()) ||
        ticket?.ticket_type ||
        null;
      const priority =
        (typeof body.priority === 'string' && body.priority.trim()) ||
        ticket?.priority ||
        null;
      const categoryName =
        ticket?.category_name ||
        (typeof cf.serviceCategoryName === 'string' ? cf.serviceCategoryName : null);
      const serviceTypeName =
        ticket?.service_type_name ||
        (typeof cf.serviceTypeName === 'string' ? cf.serviceTypeName : null);

      const siteLat = toNum(body.siteLat) ?? toNum(ticket?.site_lat);
      const siteLng = toNum(body.siteLng) ?? toNum(ticket?.site_lng);
      const siteName =
        (typeof body.siteName === 'string' && body.siteName.trim()) ||
        ticket?.site_name ||
        null;
      const siteAddress = ticket?.site_address ?? null;

      // 2. Resolve territory: explicit ticket/body territoryId first, else auto-match site GPS pin
      const explicitTerrId =
        (typeof body.territoryId === 'string' && UUID_RE.test(body.territoryId.trim()) ? body.territoryId.trim() : null) ||
        ticket?.territory_id ||
        null;

      const explicitTerr = explicitTerrId ? territories.find((t) => t.id === explicitTerrId) ?? null : null;
      const geoMatch = !explicitTerr ? matchTerritoryForSite(siteLat, siteLng, territories) : null;
      const resolvedTerritoryId = explicitTerr?.id ?? geoMatch?.territory.id ?? null;
      const matchedTerritory = explicitTerr
        ? {
            id: explicitTerr.id,
            name: explicitTerr.name,
            code: explicitTerr.code,
            distanceKm: null as number | null,
            withinRadius: true,
            source: 'EXPLICIT' as const,
          }
        : geoMatch
          ? {
              id: geoMatch.territory.id,
              name: geoMatch.territory.name,
              code: geoMatch.territory.code,
              distanceKm: geoMatch.distanceKm,
              withinRadius: geoMatch.withinRadius,
              source: 'GPS_MATCH' as const,
            }
          : null;

      // 3. Auto-infer required trade skills from service request metadata
      const inferredSkills = inferRequiredSkillsForRequest({
        ticketType,
        categoryName,
        serviceTypeName,
        title,
        description,
      });
      const activeRequiredSkills =
        overrideSkills !== null ? overrideSkills : inferredSkills.map((s) => s.code);

      // 4. Load today's shifts & active job workload counts in parallel
      const techIds = technicians.map((t) => t.id);
      const shiftsByTech = new Map<string, FsmTechnicianShift[]>();
      const todayJobCountByTech = new Map<string, number>();

      if (techIds.length > 0) {
        const [shiftRows, workloadRows] = await Promise.all([
          tx
            .$queryRawUnsafe<
              Array<{
                id: string;
                technician_id: string;
                entry_type: string;
                starts_at: string;
                ends_at: string;
                notes: string | null;
              }>
            >(
              `SELECT id::text, technician_id::text, entry_type, starts_at::text, ends_at::text, notes
                 FROM fsm_technician_shifts
                WHERE tenant_id = $1 AND technician_id = ANY($2::uuid[])
                  AND ends_at >= $3::timestamptz AND starts_at <= $4::timestamptz
                ORDER BY starts_at ASC`,
              tenantId,
              techIds,
              dayStartIso,
              dayEndIso,
            )
            .catch(() => []),
          tx
            .$queryRawUnsafe<Array<{ technician_id: string; job_count: string | number }>>(
              `SELECT technician_id::text, COUNT(DISTINCT ticket_id)::int AS job_count
                 FROM (
                   SELECT fc.technician_id, v.ticket_id
                     FROM fsm_visit_crew fc
                     JOIN fsm_work_visits v ON v.id = fc.visit_id AND v.tenant_id = fc.tenant_id
                    WHERE fc.tenant_id = $1
                      AND fc.technician_id = ANY($2::uuid[])
                      AND v.status NOT IN ('CANCELLED')
                      AND v.scheduled_end_at >= $3::timestamptz
                      AND v.scheduled_start_at <= $4::timestamptz
                   UNION
                   SELECT st.primary_technician_id AS technician_id, st.id AS ticket_id
                     FROM service_tickets st
                    WHERE st.tenant_id = $1
                      AND st.primary_technician_id = ANY($2::uuid[])
                      AND st.deleted_at IS NULL
                      AND st.status IN ('Assigned', 'In Progress', 'Acknowledged', 'Escalated')
                 ) combined
                GROUP BY technician_id`,
              tenantId,
              techIds,
              dayStartIso,
              dayEndIso,
            )
            .catch(() => []),
        ]);

        for (const sr of shiftRows) {
          const list = shiftsByTech.get(sr.technician_id) ?? [];
          list.push({
            id: sr.id,
            technicianId: sr.technician_id,
            entryType: sr.entry_type as FsmTechnicianShift['entryType'],
            startsAt: sr.starts_at,
            endsAt: sr.ends_at,
            notes: sr.notes,
          });
          shiftsByTech.set(sr.technician_id, list);
        }

        for (const wr of workloadRows) {
          todayJobCountByTech.set(wr.technician_id, Number(wr.job_count) || 0);
        }
      }

      // 5. Score & rank every active technician
      const skillNameByCode = new Map<string, string>(
        COMMON_FSM_SKILLS.map((s) => [s.code.toUpperCase(), s.name]),
      );
      const requiredSkillNames = activeRequiredSkills.map((c) => skillNameByCode.get(c) ?? c);

      const ranked: Array<{
        tech: FsmTechnician;
        shifts: FsmTechnicianShift[];
        rec: TechnicianMatchRecommendation;
        rationale: string;
      }> = technicians
        .map((tech) => {
          const shifts = shiftsByTech.get(tech.id) ?? [];
          const todayJobCount = todayJobCountByTech.get(tech.id) ?? 0;
          const rec = scoreTechnicianForAssignment({
            tech,
            department,
            territoryId: resolvedTerritoryId,
            requiredSkills: activeRequiredSkills,
            siteLat,
            siteLng,
            shifts,
            todayJobCount,
            now,
          });
          const rationale = buildDeterministicAssignmentRationale(tech, rec, {
            siteName,
            territoryName: matchedTerritory?.name ?? null,
            requiredSkillNames,
          });
          return { tech, shifts, rec, rationale };
        })
        .sort((a, b) => Number(b.rec.eligible) - Number(a.rec.eligible) || b.rec.score - a.rec.score);

      const topCandidate = ranked[0] ?? null;

      let aiRecommendation: {
        method: 'GEMINI' | 'SCORING_ENGINE';
        recommendedTechnicianId: string | null;
        recommendedTechnicianName: string | null;
        score: number | null;
        rationale: string;
        dispatchTip: string | null;
        aiAvailable: boolean;
      } = {
        method: 'SCORING_ENGINE',
        recommendedTechnicianId: topCandidate?.tech.id ?? null,
        recommendedTechnicianName: topCandidate?.tech.fullName ?? null,
        score: topCandidate?.rec.score ?? null,
        rationale: topCandidate
          ? topCandidate.rationale
          : 'No active technicians are configured in the workforce roster yet.',
        dispatchTip: null,
        aiAvailable: hasAiKey,
      };

      // 6. Optional Gemini Flash contextual analysis grounded strictly in eligible candidates
      const eligibleTop = ranked.filter((r) => r.rec.eligible).slice(0, 6);
      if (useAi && hasAiKey && eligibleTop.length > 0 && process.env.NODE_ENV !== 'test') {
        try {
          const candidateSummary = eligibleTop.map(({ tech, rec }) => ({
            id: tech.id,
            name: tech.fullName,
            department: tech.primaryDepartment,
            availability: tech.availabilityStatus,
            score: rec.score,
            distanceKm: rec.distanceKm,
            todayJobs: `${rec.todayJobCount ?? 0}/${rec.maxDailyJobs ?? tech.maxDailyJobs}`,
            territories: tech.territories.map((t) => `${t.territoryName}${t.isPrimary ? ' (Primary)' : ''}`),
            skills: tech.skills.map((s) => `${s.skillName} (L${s.proficiencyLevel})`),
            badges: rec.badges,
            warnings: rec.warnings,
          }));

          const systemPrompt =
            'You are a Field Service Dispatch AI Copilot. Pick the single best technician from the provided eligible candidates JSON and return STRICT JSON: ' +
            '{"recommendedTechnicianId": string, "rationale": string, "dispatchTip": string|null}. ' +
            'Rules: recommendedTechnicianId MUST exactly match one of the candidate ids. Rationale must be 1–2 concise factual sentences citing actual skills, distance, territory, and workload. dispatchTip is an optional short practical reminder (e.g. spares/safety/SLA) under 110 chars.';

          const userPrompt = JSON.stringify({
            request: {
              readableId: ticket?.readable_id ?? null,
              title,
              description: description ? description.slice(0, 400) : null,
              ticketType,
              categoryName,
              serviceTypeName,
              priority,
              department,
              siteName,
              matchedTerritory: matchedTerritory?.name ?? null,
              requiredSkills: requiredSkillNames,
            },
            candidates: candidateSummary,
          });

          const res = await aiGateway.chat(
            [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            {
              capabilityAlias: 'ECONOMY_TEXT',
              responseFormat: 'json',
              tenantId,
              agentId: 'fsm-smart-assign',
              eventType: 'FSM_SMART_ASSIGN',
            },
          );

          let cleaned = res.content.trim();
          if (cleaned.startsWith('```json')) cleaned = cleaned.replace(/^```json\s*/, '').replace(/\s*```$/, '');
          else if (cleaned.startsWith('```')) cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');

          const parsedAi = JSON.parse(cleaned) as {
            recommendedTechnicianId?: unknown;
            rationale?: unknown;
            dispatchTip?: unknown;
          };

          const picked =
            typeof parsedAi.recommendedTechnicianId === 'string'
              ? eligibleTop.find((c) => c.tech.id === parsedAi.recommendedTechnicianId)
              : null;

          if (picked && typeof parsedAi.rationale === 'string' && parsedAi.rationale.trim().length > 10) {
            aiRecommendation = {
              method: 'GEMINI',
              recommendedTechnicianId: picked.tech.id,
              recommendedTechnicianName: picked.tech.fullName,
              score: picked.rec.score,
              rationale: parsedAi.rationale.trim().slice(0, 320),
              dispatchTip:
                typeof parsedAi.dispatchTip === 'string' && parsedAi.dispatchTip.trim()
                  ? parsedAi.dispatchTip.trim().slice(0, 140)
                  : null,
              aiAvailable: true,
            };
          }
        } catch {
          // Non-fatal: retain deterministic smart recommendation
        }
      }

      return NextResponse.json({
        ok: true,
        context: {
          ticketId: ticket?.id ?? rawTicketId,
          readableId: ticket?.readable_id ?? null,
          title,
          ticketType,
          categoryName,
          serviceTypeName,
          department,
          priority,
          siteName,
          siteAddress,
          siteLat,
          siteLng,
          matchedTerritory,
          inferredSkills,
          activeRequiredSkills,
        },
        technicians: ranked,
        teams: teams.filter((tm) => tm.isActive),
        aiRecommendation,
      });
    } catch (err) {
      captureException(err, { context: 'fsm.recommend-technicians', tags: { tenantId } });
      return NextResponse.json(
        { ok: false, error: 'Failed to compute smart technician recommendations.' },
        { status: 500 },
      );
    }
  });
}
