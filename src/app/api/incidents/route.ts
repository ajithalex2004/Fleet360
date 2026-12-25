export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { parseIncidentCoordinates } from '@/lib/incidents/coordinates';
import { parseSourceAndCaller } from '@/lib/incidents/source';
import { contactNote, parseContact, vehicleTypeName } from '@/lib/incidents/contact';
import { parseIncidentDate } from '@/lib/incidents/incident-date';
import { IncidentInputError, MEDICAL_INCIDENT, createAmbulanceCallForIncident, insertIncident } from '@/lib/incidents/create';
import { afterIncidentReported, afterVehicleDispatched } from '@/lib/incidents/follow-up';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { tenantHasModule } from '@/lib/module-policies';
import {
  DispatchError, addIncidentNote, createDispatch, dispatchAvailable, listDispatches, syncIncidentStatus, vehicleLabel,
} from '@/lib/incidents/dispatch-db';
import {
  ACTIVE_STATUS_VALUES, COMPLETED_STATUS_VALUES, INCIDENT_STATUSES, type IncidentStatus, storedStatusesFor,
} from '@/lib/incidents/dispatch-lifecycle';

/** The most vehicles one report may send. */
const MAX_DISPATCH_AT_CREATION = 10;

const zero = () => Promise.resolve([{ count: BigInt(0) }]);

// ── POST — create a new incident ─────────────────────────────────────────────

export async function POST(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  // DispatchError (dispatching at creation) is thrown out of the transaction
  // so the incident is not kept without the dispatch the operator asked for.
  let created: { id: string; dispatchIds: string[] } | null = null;
  try {
    const res = await withTenantRls(prisma, tenantId, async (tx) => {
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const {
          incidentType, severity = 'MEDIUM', description, location,
          vehicleId, driverId, incidentDate,
        } = body;
        // Optional: free response vehicles to dispatch straight away (IMS guide 1.1).
        const dispatchVehicleIds: string[] = [...new Set<string>(
          [...(Array.isArray(body.dispatchVehicleIds) ? body.dispatchVehicleIds : []), body.dispatchVehicleId]
            .filter((v: unknown): v is string => typeof v === 'string' && v.trim() !== '').map((v: string) => v.trim()),
        )];
        if (dispatchVehicleIds.length > MAX_DISPATCH_AT_CREATION) {
          return NextResponse.json({ error: `At most ${MAX_DISPATCH_AT_CREATION} vehicles can be dispatched at once` }, { status: 400 });
        }

        if (!incidentType) {
          return NextResponse.json({ error: 'incidentType is required' }, { status: 400 });
        }

        // Optional point from the reporter's GPS or a map pin.
        const coords = parseIncidentCoordinates(body);
        if (!coords.ok) {
          return NextResponse.json({ error: coords.error }, { status: 400 });
        }
        const point = coords.value;
        const reporter = parseSourceAndCaller(body);
        if (!reporter.ok) {
          return NextResponse.json({ error: reporter.error }, { status: 400 });
        }
        const contact = parseContact(body);
        if (!contact.ok) return NextResponse.json({ error: contact.error }, { status: 400 });
        const when = parseIncidentDate(incidentDate);
        if (!when.ok) return NextResponse.json({ error: when.error }, { status: 400 });
        const typeId = contact.value.vehicleTypeId;
        const typeName = typeId ? await vehicleTypeName(tx, typeId) : null;
        if (typeId && !typeName) return NextResponse.json({ error: 'Vehicle type not found' }, { status: 400 });

        const inc = await insertIncident(tx, {
          tenantId, incidentType, severity, description, point, vehicleId, driverId,
          location: typeof location === 'string' ? location : null,
          incidentDate: when.value,
          source: reporter.source, callerMobile: reporter.callerMobile,
          contact: contact.value, zone: typeof body.zone === 'string' ? body.zone : null,
        });
        const { id, incidentNo } = inc;
        const by = req.headers.get('x-user-name') || req.headers.get('x-user-id') || 'Dispatcher';
        const kept = inc.contactSaved ? null : contactNote(contact.value, typeName);
        if (id && kept) await addIncidentNote(tx, { tenantId, incidentId: id, author: by, content: kept });

        let status: string = 'NEW';
        const dispatchIds: string[] = [];
        if (dispatchVehicleIds.length > 0 && id) {
          if (!(await dispatchAvailable(tx))) {
            throw new DispatchError('Incident dispatch needs migration 20261223090000_incident_dispatches to be applied', 503);
          }
          for (const vehicleId of dispatchVehicleIds) {
            dispatchIds.push(await createDispatch(tx, {
              tenantId, incidentId: id, vehicleId, by, additional: dispatchIds.length > 0,
            }));
          }
          status = await syncIncidentStatus(tx, tenantId, id);
          const sent = await listDispatches(tx, tenantId, id);
          await addIncidentNote(tx, {
            tenantId, incidentId: id, author: by,
            content: `${sent.length > 1 ? 'Vehicles' : 'Vehicle'} dispatched: ${
              sent.map((d) => `${vehicleLabel(d)}${d.driver_name ? ` (driver ${d.driver_name})` : ''}`).join(', ') || dispatchVehicleIds.join(', ')}`,
          });
        }

        // A medical incident also becomes an emergency call, for tenants with
        // Ambulance Management. The incident is kept if the call fails.
        let ambulanceCallNo: string | null = null;
        if (id && incidentType === MEDICAL_INCIDENT && await tenantHasModule(tenantId, 'ambulance-mgmt')) {
          ambulanceCallNo = await bestEffortInTx(tx, 'incidents.ambulance-call', () => createAmbulanceCallForIncident(tx, {
            tenantId, incidentId: id, incidentNo, severity, description: description ?? null,
            location: inc.location, point, callerMobile: reporter.callerMobile,
          })) ?? null;
        }

        if (id) created = { id, dispatchIds };
        return NextResponse.json({
          success: true, id, incidentNo, status, coordinatesSaved: inc.coordinatesSaved, ambulanceCallNo,
        }, { status: 201 });
    });
    // Saved: tell staff, start the triage and alert the driver.
    const saved = created as { id: string; dispatchIds: string[] } | null;
    if (saved) {
      afterIncidentReported(tenantId, saved.id);
      for (const dispatchId of saved.dispatchIds) afterVehicleDispatched(tenantId, dispatchId);
    }
    return res;
  } catch (err) {
    if (err instanceof IncidentInputError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof DispatchError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[incidents POST]', err);
    return NextResponse.json({ error: 'Failed to create incident' }, { status: 500 });
  }
}


// ── GET ?view=list — paged, filtered incident list ───────────────────────────
//
// The Active Incidents and Reports pages used to reuse the dashboard payload
// below, which only carries the 20 most recent rows, so their search, filters
// and counts silently ignored everything older. This mode filters and pages
// in SQL and returns tenant-wide counts alongside the page.

// Stored statuses, including the pre-lifecycle and Bus Ops values
// (src/lib/incidents/dispatch-lifecycle.ts).
const ACTIVE_STATUSES = [...ACTIVE_STATUS_VALUES];
const EN_ROUTE = ['DISPATCHED', 'JOB_RECEIVED', 'ACCEPTED', 'MOVING'];
const ON_SCENE = ['REACHED_LOCATION', 'EXTERNAL_SERVICE_REQUESTED', 'EXTERNAL_SERVICE_REACHED'];
const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

type ListRow = {
  id: string; incident_no: string | null; incident_type: string;
  severity: string | null; status: string | null; description: string | null;
  incident_date: Date | null; location: string | null; created_at: Date | null;
  triage_ai_severity: string | null; triage_severity_changed: boolean | null;
  triage_dispatch_priority: string | null;
};

function positiveInt(raw: string | null, fallback: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function listIncidents(req: NextRequest, tenantId: string) {
  const sp = req.nextUrl.searchParams;
  const status   = (sp.get('status') ?? 'ALL').trim().toUpperCase();
  const severity = (sp.get('severity') ?? 'ALL').trim().toUpperCase();
  const type     = (sp.get('type') ?? 'ALL').trim().toUpperCase();
  const q        = (sp.get('q') ?? '').trim();
  const pageSize = Math.min(positiveInt(sp.get('pageSize'), DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  const page     = positiveInt(sp.get('page'), 1);

  // Columns are qualified: the page query joins incident_triage_assessments,
  // which also has tenant_id and incident_type.
  const where: string[] = ['i.tenant_id::text = $1'];
  const values: unknown[] = [tenantId];
  const add = (clause: (p: string) => string, value: unknown) => {
    values.push(value);
    where.push(clause(`$${values.length}`));
  };

  if (status === 'ACTIVE') add(p => `i.status = ANY(${p}::text[])`, ACTIVE_STATUSES);
  else if (status !== 'ALL') {
    const stored = (INCIDENT_STATUSES as readonly string[]).includes(status)
      ? storedStatusesFor(status as IncidentStatus) : [status];
    add(p => `i.status = ANY(${p}::text[])`, stored);
  }
  if (severity !== 'ALL') add(p => `i.severity = ${p}`, severity);
  if (type !== 'ALL') add(p => `i.incident_type = ${p}`, type);
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
    add(p => `(i.incident_no ILIKE ${p} OR i.description ILIKE ${p} OR i.location ILIKE ${p})`, pattern);
  }
  const whereSql = where.join(' AND ');

  return withTenantRls(prisma, tenantId, async (tx) => {
    const [totalRows, countRows, statusRows, typeRows] = await Promise.all([
      tx.$queryRawUnsafe<Array<{ count: bigint }>>(
        `SELECT COUNT(*) AS count FROM operations.incidents i WHERE ${whereSql}`,
        ...values,
      ),
      tx.$queryRawUnsafe<Array<{ active: bigint; awaiting: bigint; en_route: bigint; on_scene: bigint; critical: bigint }>>(
        `SELECT COUNT(*) FILTER (WHERE status = ANY($2::text[]))                           AS active,
                COUNT(*) FILTER (WHERE status = ANY($3::text[]))                           AS awaiting,
                COUNT(*) FILTER (WHERE status = ANY($4::text[]))                           AS en_route,
                COUNT(*) FILTER (WHERE status = ANY($5::text[]))                           AS on_scene,
                COUNT(*) FILTER (WHERE severity = 'CRITICAL' AND status = ANY($2::text[])) AS critical
           FROM operations.incidents WHERE tenant_id::text = $1`,
        tenantId, ACTIVE_STATUSES, storedStatusesFor('NEW'), EN_ROUTE, ON_SCENE,
      ),
      tx.$queryRawUnsafe<Array<{ status: string | null; n: bigint }>>(
        `SELECT status, COUNT(*) AS n FROM operations.incidents WHERE tenant_id::text = $1 GROUP BY status`,
        tenantId,
      ),
      tx.$queryRawUnsafe<Array<{ incident_type: string }>>(
        `SELECT DISTINCT incident_type FROM operations.incidents
          WHERE tenant_id::text = $1 AND incident_type IS NOT NULL
          ORDER BY incident_type`,
        tenantId,
      ),
    ]);

    const total = Number(totalRows[0]?.count ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, pageCount);

    const rows = await tx.$queryRawUnsafe<ListRow[]>(
      `SELECT i.id, i.incident_no, i.incident_type, i.severity, i.status, i.description,
              i.incident_date, i.location, i.created_at,
              t.ai_severity       AS triage_ai_severity,
              t.severity_changed  AS triage_severity_changed,
              t.dispatch_priority AS triage_dispatch_priority
         FROM operations.incidents i
         LEFT JOIN incident_triage_assessments t ON t.incident_id = i.id::text
        WHERE ${whereSql}
        ORDER BY i.incident_date DESC NULLS LAST, i.created_at DESC NULLS LAST, i.id
        LIMIT ${pageSize} OFFSET ${(safePage - 1) * pageSize}`,
      ...values,
    );

    const c = countRows[0];
    // Per status, with the same legacy values a filter on that status matches.
    const statusCounts = Object.fromEntries(INCIDENT_STATUSES.map((s) => [
      s, statusRows.filter((r) => storedStatusesFor(s).includes(r.status ?? '')).reduce((n, r) => n + Number(r.n ?? 0), 0),
    ]));
    return NextResponse.json({
      incidents: rows.map(i => ({
        ...i,
        incident_date: i.incident_date?.toISOString?.() ?? null,
        created_at:    i.created_at?.toISOString?.()    ?? null,
      })),
      total,
      page: safePage,
      pageSize,
      pageCount,
      counts: {
        active:   Number(c?.active ?? 0),
        awaiting: Number(c?.awaiting ?? 0),
        enRoute:  Number(c?.en_route ?? 0),
        onScene:  Number(c?.on_scene ?? 0),
        critical: Number(c?.critical ?? 0),
      },
      statusCounts,
      totalIncidents: statusRows.reduce((n, r) => n + Number(r.n ?? 0), 0),
      types: typeRows.map(r => r.incident_type),
    });
  });
}

// ── GET — dashboard stats ─────────────────────────────────────────────────────

export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  if (req.nextUrl.searchParams.get('view') === 'list') {
    try {
      return await listIncidents(req, tenantId);
    } catch (err) {
      console.error('[incidents GET list]', err);
      return NextResponse.json({ error: 'Failed to load incidents' }, { status: 500 });
    }
  }

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const [
          totalIncidents,
          openIncidents,
          resolvedToday,
          ambulanceVehicles,
          ambulanceAvailable,
          criticalAlerts,
        ] = await Promise.all([
          // Use operations.incidents table if it exists; fall back gracefully
          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM operations.incidents`,
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM operations.incidents WHERE status = ANY($1::text[])`, ACTIVE_STATUSES,
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM operations.incidents WHERE status = ANY($1::text[]) AND DATE(updated_at) = CURRENT_DATE`,
            [...COMPLETED_STATUS_VALUES],
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM vehicles WHERE deleted_at IS NULL AND vehicle_usage = 'AMBULANCE'`,
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM vehicles WHERE deleted_at IS NULL AND vehicle_usage = 'AMBULANCE' AND status = 'AVAILABLE'`,
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM alerts WHERE severity = 'CRITICAL' AND status != 'RESOLVED'`,
          ).catch(zero),
        ]);

        // Recent incidents
        const incidents = await tx.$queryRawUnsafe<Array<{
          id: string; incident_no: string | null; incident_type: string;
          severity: string | null; status: string | null; description: string | null;
          incident_date: Date; location: string | null; created_at: Date;
        }>>(
          `SELECT id, incident_no, incident_type, severity, status, description,
                  incident_date, location, created_at
           FROM operations.incidents
           ORDER BY incident_date DESC
           LIMIT 20`,
        ).catch(() => [] as Array<{
          id: string; incident_no: string | null; incident_type: string;
          severity: string | null; status: string | null; description: string | null;
          incident_date: Date; location: string | null; created_at: Date;
        }>);

        return NextResponse.json({
          totalIncidents:     Number(totalIncidents[0]?.count    ?? 0),
          openIncidents:      Number(openIncidents[0]?.count     ?? 0),
          resolvedToday:      Number(resolvedToday[0]?.count     ?? 0),
          ambulanceVehicles:  Number(ambulanceVehicles[0]?.count  ?? 0),
          ambulanceAvailable: Number(ambulanceAvailable[0]?.count ?? 0),
          criticalAlerts:     Number(criticalAlerts[0]?.count     ?? 0),
          incidents: incidents.map(i => ({
            ...i,
            incident_date: i.incident_date?.toISOString?.() ?? null,
            created_at:    i.created_at?.toISOString?.()    ?? null,
          })),
        });
        } catch (err) {
        console.error('[incidents]', err);
        return NextResponse.json({
          totalIncidents: 0, openIncidents: 0, resolvedToday: 0,
          ambulanceVehicles: 0, ambulanceAvailable: 0, criticalAlerts: 0, incidents: [],
        });
      }
  });
}

