export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { hasIncidentCoordinateColumns, parseIncidentCoordinates } from '@/lib/incidents/coordinates';
const zero = () => Promise.resolve([{ count: BigInt(0) }]);

// ── POST — create a new incident ─────────────────────────────────────────────

export async function POST(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const {
          incidentType, severity = 'MEDIUM', description, location,
          vehicleId, driverId, incidentDate,
        } = body;

        if (!incidentType) {
          return NextResponse.json({ error: 'incidentType is required' }, { status: 400 });
        }

        // Optional point from the reporter's GPS or a map pin.
        const coords = parseIncidentCoordinates(body);
        if (!coords.ok) {
          return NextResponse.json({ error: coords.error }, { status: 400 });
        }
        const point = coords.value;
        // Stored only once migration 20261222090000_incident_coordinates has
        // run; before that the incident is saved with its text location.
        const storePoint = point !== null && await hasIncidentCoordinateColumns(tx);

        const typedLocation = typeof location === 'string' && location.trim() ? location.trim() : null;
        const locationText = typedLocation
          ?? (point ? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}` : null);

        // Generate incident number: INC-YYYYMMDD-XXXX
        const today = new Date();
        const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
        const rand = Math.floor(Math.random() * 9000) + 1000;
        const incidentNo = `INC-${dateStr}-${rand}`;

        const columns = [
          'tenant_id', 'incident_no', 'incident_type', 'severity', 'description', 'location',
          'vehicle_id', 'driver_id', 'incident_date',
        ];
        const values: unknown[] = [
          tenantId, incidentNo, incidentType, severity,
          description ?? null, locationText,
          vehicleId ?? null, driverId ?? null,
          incidentDate ? new Date(incidentDate) : today,
        ];
        if (storePoint && point) {
          columns.push('latitude', 'longitude', 'location_accuracy_m', 'location_source');
          values.push(point.latitude, point.longitude, point.accuracyM, point.source);
        }
        const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');

        // A failed statement aborts the transaction, so there is no retry
        // here: the old "fallback" insert ran on an already-aborted
        // transaction and could never succeed.
        await tx.$executeRawUnsafe(
          `INSERT INTO operations.incidents
             (id, ${columns.join(', ')}, status, created_at, updated_at)
           VALUES
             (gen_random_uuid(), ${placeholders}, 'OPEN', NOW(), NOW())`,
          ...values,
        );

        return NextResponse.json({ success: true, incidentNo, coordinatesSaved: storePoint }, { status: 201 });
        } catch (err) {
        console.error('[incidents POST]', err);
        return NextResponse.json({ error: 'Failed to create incident' }, { status: 500 });
      }
  });
}


// ── GET ?view=list — paged, filtered incident list ───────────────────────────
//
// The Active Incidents and Reports pages used to reuse the dashboard payload
// below, which only carries the 20 most recent rows, so their search, filters
// and counts silently ignored everything older. This mode filters and pages
// in SQL and returns tenant-wide counts alongside the page.

const ACTIVE_STATUSES = ['REPORTED', 'OPEN', 'UNDER_INVESTIGATION', 'IN_PROGRESS', 'ESCALATED'];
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
  else if (status !== 'ALL') add(p => `i.status = ${p}`, status);
  if (severity !== 'ALL') add(p => `i.severity = ${p}`, severity);
  if (type !== 'ALL') add(p => `i.incident_type = ${p}`, type);
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
    add(p => `(i.incident_no ILIKE ${p} OR i.description ILIKE ${p} OR i.location ILIKE ${p})`, pattern);
  }
  const whereSql = where.join(' AND ');

  return withTenantRls(prisma, tenantId, async (tx) => {
    const [totalRows, countRows, typeRows] = await Promise.all([
      tx.$queryRawUnsafe<Array<{ count: bigint }>>(
        `SELECT COUNT(*) AS count FROM operations.incidents i WHERE ${whereSql}`,
        ...values,
      ),
      tx.$queryRawUnsafe<Array<{ active: bigint; escalated: bigint; investigating: bigint; resolved: bigint; critical: bigint }>>(
        `SELECT COUNT(*) FILTER (WHERE status = ANY($2::text[]))                          AS active,
                COUNT(*) FILTER (WHERE status = 'ESCALATED')                              AS escalated,
                COUNT(*) FILTER (WHERE status = 'UNDER_INVESTIGATION')                    AS investigating,
                COUNT(*) FILTER (WHERE status = 'RESOLVED')                               AS resolved,
                COUNT(*) FILTER (WHERE severity = 'CRITICAL' AND status = ANY($2::text[])) AS critical
           FROM operations.incidents WHERE tenant_id::text = $1`,
        tenantId, ACTIVE_STATUSES,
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
        active:        Number(c?.active ?? 0),
        escalated:     Number(c?.escalated ?? 0),
        investigating: Number(c?.investigating ?? 0),
        resolved:      Number(c?.resolved ?? 0),
        critical:      Number(c?.critical ?? 0),
      },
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
            `SELECT COUNT(*) as count FROM operations.incidents WHERE status = 'OPEN'`,
          ).catch(zero),

          tx.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) as count FROM operations.incidents WHERE status = 'RESOLVED' AND DATE(updated_at) = CURRENT_DATE`,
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

