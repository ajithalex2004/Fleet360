export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { prisma } from '@/lib/prisma';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { nextIncidentNumber } from '@/lib/dispatch/ambulance-sync';
import { incidentSlaTargetMinutes } from '@/lib/incidents/sla-escalation-engine';
import { ACTIVE_INCIDENT_STATUSES } from '@/lib/incidents/constants';
import { notifyIncidentLiveChanged } from '@/lib/realtime/publish';
import { publishEvent } from '@/lib/agents/orchestrator';
import { logAuditInTx } from '@/lib/audit';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

const zero = () => Promise.resolve([{ count: BigInt(0) }]);

// ── POST — create a new incident ─────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  const { response, createdIncident } = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        incidentType,
        severity = 'MEDIUM',
        description,
        location,
        vehicleId,
        driverId,
        incidentDate,
        injuriesReported = false,
        policeReport = false,
        policeReportNo,
        actionTaken,
        lat,
        lng,
        moduleSource = 'FLEET_OPS',
      } = body as {
        incidentType?: string;
        severity?: string;
        description?: string;
        location?: string;
        vehicleId?: string | null;
        driverId?: string | null;
        incidentDate?: string;
        injuriesReported?: boolean;
        policeReport?: boolean;
        policeReportNo?: string | null;
        actionTaken?: string | null;
        lat?: number | string | null;
        lng?: number | string | null;
        moduleSource?: string;
      };

      if (!incidentType) {
        return {
          response: NextResponse.json({ error: 'incidentType is required' }, { status: 400 }),
          createdIncident: null,
        };
      }

      // Validate optional vehicle / driver ownership strictly inside tenant
      if (vehicleId) {
        const [veh] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text FROM vehicles WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL LIMIT 1`,
          vehicleId,
          tenantId,
        );
        if (!veh) {
          return {
            response: NextResponse.json({ error: 'Selected vehicle not found in this tenant' }, { status: 404 }),
            createdIncident: null,
          };
        }
      }
      if (driverId) {
        const [drv] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text FROM drivers WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL LIMIT 1`,
          driverId,
          tenantId,
        );
        if (!drv) {
          return {
            response: NextResponse.json({ error: 'Selected driver not found in this tenant' }, { status: 404 }),
            createdIncident: null,
          };
        }
      }

      const today = new Date();
      const parsedDate = incidentDate ? new Date(incidentDate) : today;
      const effDate = Number.isNaN(parsedDate.getTime()) ? today : parsedDate;
      const parsedLat = lat !== '' && lat != null ? Number(lat) : null;
      const parsedLng = lng !== '' && lng != null ? Number(lng) : null;
      const effLat = parsedLat != null && Number.isFinite(parsedLat) ? parsedLat : null;
      const effLng = parsedLng != null && Number.isFinite(parsedLng) ? parsedLng : null;

      const incidentNo = await nextIncidentNumber(tx);

      // Primary insert including P0 geospatial columns (lat/lng) + structured safety fields
      let inserted = await bestEffortInTx(tx, 'incidents.POST.insertFull', () =>
        tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
          `INSERT INTO operations.incidents (
             id, tenant_id, incident_no, incident_type, severity, status,
             description, location, vehicle_id, driver_id, incident_date,
             injuries_reported, police_report, police_report_no, action_taken,
             module_source, lat, lng, created_at, updated_at
           ) VALUES (
             gen_random_uuid(), $1, $2, $3, $4, 'OPEN',
             $5, $6, $7, $8, $9,
             $10, $11, $12, $13,
             $14, $15, $16, NOW(), NOW()
           )
           RETURNING id::text, incident_no`,
          tenantId,
          incidentNo,
          incidentType,
          severity,
          description ?? null,
          location ?? null,
          vehicleId || null,
          driverId || null,
          effDate,
          Boolean(injuriesReported),
          Boolean(policeReport),
          policeReportNo || null,
          actionTaken || null,
          moduleSource || 'FLEET_OPS',
          effLat,
          effLng,
        ),
      );

      // Backwards-compatible fallback only if P0 lat/lng columns haven't been migrated yet (preserves vehicle_id & driver_id!)
      if (!inserted?.[0]) {
        inserted = await tx.$queryRawUnsafe<Array<{ id: string; incident_no: string }>>(
          `INSERT INTO operations.incidents (
             id, tenant_id, incident_no, incident_type, severity, status,
             description, location, vehicle_id, driver_id, incident_date,
             injuries_reported, police_report, police_report_no, action_taken,
             module_source, created_at, updated_at
           ) VALUES (
             gen_random_uuid(), $1, $2, $3, $4, 'OPEN',
             $5, $6, $7, $8, $9,
             $10, $11, $12, $13,
             $14, NOW(), NOW()
           )
           RETURNING id::text, incident_no`,
          tenantId,
          incidentNo,
          incidentType,
          severity,
          description ?? null,
          location ?? null,
          vehicleId || null,
          driverId || null,
          effDate,
          Boolean(injuriesReported),
          Boolean(policeReport),
          policeReportNo || null,
          actionTaken || null,
          moduleSource || 'FLEET_OPS',
        );
      }

      const row = inserted[0];
      const slaMin = incidentSlaTargetMinutes(severity);
      const slaDeadlineIso = new Date(Date.now() + slaMin * 60_000).toISOString();
      await bestEffortInTx(tx, 'incidents.POST.setSlaDeadline', () =>
        tx.$executeRawUnsafe(
          `UPDATE operations.incidents
              SET sla_deadline = $1::timestamptz, updated_at = NOW()
            WHERE id::text = $2 AND tenant_id::text = $3`,
          slaDeadlineIso,
          row.id,
          tenantId,
        ),
      );
      const created = {
        id: row.id,
        incidentNo: row.incident_no,
        incidentType,
        severity,
      };

      await logAuditInTx({
        tenantId,
        entityType: 'Incident',
        entityId:   row.id,
        action:     'CREATE',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Created ${severity} ${incidentType} incident ${row.incident_no} (${moduleSource})`,
      }, tx);

      return {
        response: NextResponse.json(
          { success: true, id: row.id, incidentNo: row.incident_no },
          { status: 201 },
        ),
        createdIncident: created,
      };
    } catch (err) {
      console.error('[incidents POST]', err);
      return {
        response: NextResponse.json({ error: 'Failed to create incident' }, { status: 500 }),
        createdIncident: null,
      };
    }
  });

  // Trigger real-time SSE + Incident Auto-Triage Agent AFTER transaction commits, in a detached RLS scope
  if (createdIncident) {
    const inc = createdIncident;
    notifyIncidentLiveChanged(tenantId, 'incident.created', {
      incidentId: inc.id,
      incidentNo: inc.incidentNo,
      incidentType: inc.incidentType,
      severity: inc.severity,
    });
    void runOutsideRlsScope(() =>
      publishEvent({
        tenant_id:  tenantId,
        agent_id:   'incident-triage',
        event_type: 'incident.created',
        entity_id:  inc.id,
        payload:    {
          incidentId:   inc.id,
          incidentNo:   inc.incidentNo,
          incidentType: inc.incidentType,
          severity:     inc.severity,
        },
      }),
    ).catch((err) => console.warn('[incidents POST] incident.created event dispatch failed:', err));
  }

  return response;
}

// ── GET — dashboard stats + paginated/filtered incidents list ────────────────

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const sp           = new URL(req.url).searchParams;
      const page         = Math.max(1, parseInt(sp.get('page') ?? '1', 10) || 1);
      const limit        = Math.min(200, Math.max(1, parseInt(sp.get('limit') ?? '50', 10) || 50));
      const offset       = (page - 1) * limit;
      const status       = sp.get('status')       ?? '';
      const severity     = sp.get('severity')     ?? '';
      const type         = sp.get('type')         ?? '';
      const moduleSource = sp.get('moduleSource') ?? '';
      const search       = (sp.get('search')      ?? '').trim();
      const dateFrom     = sp.get('dateFrom')     ?? '';
      const dateTo       = sp.get('dateTo')       ?? '';

      const conds: string[] = ['i.tenant_id::text = $1'];
      const vals: unknown[] = [tenantId];

      if (status === 'ACTIVE') {
        vals.push([...ACTIVE_INCIDENT_STATUSES]);
        conds.push(`i.status = ANY($${vals.length}::text[])`);
      } else if (status && status !== 'ALL') {
        vals.push(status);
        conds.push(`i.status = $${vals.length}`);
      }
      if (severity && severity !== 'ALL') {
        vals.push(severity);
        conds.push(`i.severity = $${vals.length}`);
      }
      if (type && type !== 'ALL') {
        vals.push(type);
        conds.push(`i.incident_type = $${vals.length}`);
      }
      if (moduleSource && moduleSource !== 'ALL') {
        vals.push(moduleSource);
        conds.push(`i.module_source = $${vals.length}`);
      }
      if (search) {
        vals.push(`%${search}%`);
        const p = vals.length;
        conds.push(`(i.incident_no ILIKE $${p} OR i.description ILIKE $${p} OR i.location ILIKE $${p} OR i.police_report_no ILIKE $${p})`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`i.incident_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`i.incident_date < ($${vals.length}::date + INTERVAL '1 day')`);
      }

      const where = `WHERE ${conds.join(' AND ')}`;

      const [
        totalIncidents,
        openIncidents,
        resolvedToday,
        ambulanceVehicles,
        ambulanceAvailable,
        criticalAlerts,
        filteredCount,
      ] = await Promise.all([
        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count FROM operations.incidents WHERE tenant_id::text = $1`,
          tenantId,
        ).catch(zero),

        // Count ALL active/open statuses (fixes undercount that only matched status = 'OPEN')
        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count
             FROM operations.incidents
            WHERE tenant_id::text = $1
              AND status = ANY($2::text[])`,
          tenantId,
          [...ACTIVE_INCIDENT_STATUSES],
        ).catch(zero),

        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count
             FROM operations.incidents
            WHERE tenant_id::text = $1
              AND status IN ('RESOLVED', 'CLOSED')
              AND DATE(COALESCE(resolved_at, updated_at)) = CURRENT_DATE`,
          tenantId,
        ).catch(zero),

        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count
             FROM vehicles
            WHERE tenant_id::text = $1 AND deleted_at IS NULL AND vehicle_usage = 'AMBULANCE'`,
          tenantId,
        ).catch(zero),

        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count
             FROM vehicles
            WHERE tenant_id::text = $1 AND deleted_at IS NULL AND vehicle_usage = 'AMBULANCE' AND status = 'AVAILABLE'`,
          tenantId,
        ).catch(zero),

        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count
             FROM alerts
            WHERE tenant_id::text = $1 AND severity = 'CRITICAL' AND status != 'RESOLVED'`,
          tenantId,
        ).catch(zero),

        tx.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count FROM operations.incidents i ${where}`,
          ...vals,
        ).catch(zero),
      ]);

      type EnrichedIncidentRow = {
        id: string;
        incident_no: string | null;
        incident_type: string;
        severity: string | null;
        status: string | null;
        description: string | null;
        incident_date: Date | string;
        location: string | null;
        created_at: Date | string;
        updated_at?: Date | string | null;
        vehicle_id?: string | null;
        driver_id?: string | null;
        vehicle_plate?: string | null;
        driver_name?: string | null;
        injuries_reported?: boolean | null;
        police_report?: boolean | null;
        police_report_no?: string | null;
        module_source?: string | null;
        lat?: number | null;
        lng?: number | null;
        ambulance_call_id?: string | null;
        vehicle_grounded?: boolean | null;
        work_order_id?: string | null;
        work_order_no?: string | null;
        estimated_cost_aed?: number | null;
        sla_deadline?: Date | string | null;
        sla_breached_at?: Date | string | null;
        ai_severity?: string | null;
        triage_score?: number | null;
        dispatch_priority?: string | null;
        ai_recommendation?: string | null;
      };

      const limitIdx = vals.length + 1;
      const offsetIdx = vals.length + 2;

      const incidents =
        (await bestEffortInTx(tx, 'incidents.GET.enriched', () =>
          tx.$queryRawUnsafe<EnrichedIncidentRow[]>(
            `SELECT
               i.id::text, i.incident_no, i.incident_type, i.severity, i.status,
               i.description, i.incident_date, i.location, i.created_at, i.updated_at,
               i.vehicle_id::text, i.driver_id::text,
               i.injuries_reported, i.police_report, i.police_report_no, i.module_source,
               i.lat, i.lng, i.ambulance_call_id::text,
               i.vehicle_grounded, i.work_order_id, i.work_order_no,
               i.estimated_cost_aed::float8, i.sla_deadline, i.sla_breached_at,
               COALESCE(v.plate_number, v.license_plate, v.registration_no) AS vehicle_plate,
               COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS driver_name,
               t.ai_severity, t.triage_score::float8, t.dispatch_priority, t.ai_recommendation
             FROM operations.incidents i
             LEFT JOIN vehicles v ON v.id::text = i.vehicle_id::text AND v.tenant_id::text = $1
             LEFT JOIN drivers d  ON d.id::text = i.driver_id::text  AND d.tenant_id::text = $1
             LEFT JOIN incident_triage_assessments t
               ON t.incident_id = i.id::text AND (t.tenant_id IS NULL OR t.tenant_id = $1)
             ${where}
             ORDER BY i.incident_date DESC, i.created_at DESC
             LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
            ...vals,
            limit,
            offset,
          ),
        )) ??
        (await bestEffortInTx(tx, 'incidents.GET.basic', () =>
          tx.$queryRawUnsafe<EnrichedIncidentRow[]>(
            `SELECT
               i.id::text, i.incident_no, i.incident_type, i.severity, i.status,
               i.description, i.incident_date, i.location, i.created_at, i.updated_at,
               i.vehicle_id::text, i.driver_id::text,
               i.injuries_reported, i.police_report, i.police_report_no, i.module_source
             FROM operations.incidents i
             ${where}
             ORDER BY i.incident_date DESC, i.created_at DESC
             LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
            ...vals,
            limit,
            offset,
          ),
        )) ??
        [];

      const totalFiltered = Number(filteredCount[0]?.count ?? 0);

      return NextResponse.json({
        totalIncidents:     Number(totalIncidents[0]?.count     ?? 0),
        openIncidents:      Number(openIncidents[0]?.count      ?? 0),
        resolvedToday:      Number(resolvedToday[0]?.count      ?? 0),
        ambulanceVehicles:  Number(ambulanceVehicles[0]?.count  ?? 0),
        ambulanceAvailable: Number(ambulanceAvailable[0]?.count ?? 0),
        criticalAlerts:     Number(criticalAlerts[0]?.count     ?? 0),
        pagination: {
          page,
          limit,
          total: totalFiltered,
          pages: Math.max(1, Math.ceil(totalFiltered / limit)),
        },
        incidents: incidents.map((i) => ({
          ...i,
          incident_date:   i.incident_date   instanceof Date ? i.incident_date.toISOString()   : i.incident_date   ?? null,
          created_at:      i.created_at      instanceof Date ? i.created_at.toISOString()      : i.created_at      ?? null,
          updated_at:      i.updated_at      instanceof Date ? i.updated_at.toISOString()      : i.updated_at      ?? null,
          sla_deadline:    i.sla_deadline    instanceof Date ? i.sla_deadline.toISOString()    : i.sla_deadline    ?? null,
          sla_breached_at: i.sla_breached_at instanceof Date ? i.sla_breached_at.toISOString() : i.sla_breached_at ?? null,
        })),
      });
    } catch (err) {
      console.error('[incidents GET]', err);
      return NextResponse.json({
        totalIncidents: 0, openIncidents: 0, resolvedToday: 0,
        ambulanceVehicles: 0, ambulanceAvailable: 0, criticalAlerts: 0,
        pagination: { page: 1, limit: 50, total: 0, pages: 1 },
        incidents: [],
      });
    }
  });
}
