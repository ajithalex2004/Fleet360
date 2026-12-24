export const dynamic = 'force-dynamic';

/**
 * Ambulance Clinical Capabilities & Readiness API (P0 Stabilization)
 * -------------------------------------------------------------------
 * Manages `public.ambulance_capabilities` (BLS / ALS / ICU tier, on-board medical
 * equipment, paramedic certification & expiry, operational readiness) so the
 * Auto-Dispatch Engine's `getAmbulanceEligibleCandidates()` has live, tenant-scoped data.
 *
 * GET  /api/ambulance/capabilities  — list tenant ambulance units + capability profiles
 * POST /api/ambulance/capabilities  — upsert capability profile (+ optional availability check-in)
 * PUT  /api/ambulance/capabilities  — alias for POST upsert
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { ensureDispatchSchema } from '@/lib/dispatch/schema';
import { logAuditInTx } from '@/lib/audit';
import { bestEffortInTx } from '@/lib/db/best-effort';
import { notifyAmbulanceCadChanged } from '@/lib/realtime/publish';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';

const VALID_LEVELS = ['BLS', 'ALS', 'ICU'] as const;
const VALID_OP_STATUSES = ['READY', 'BUSY', 'MAINTENANCE', 'OFFLINE'] as const;

export const STANDARD_AMBULANCE_EQUIPMENT = [
  'defibrillator',
  'oxygen',
  'cardiac_monitor',
  'ventilator',
  'suction',
  'trauma_kit',
  'spinal_board',
  'infusion_pump',
  'incubator',
] as const;

interface CapabilityRow {
  vehicle_id: string;
  plate_number: string | null;
  make: string | null;
  model: string | null;
  vehicle_status: string | null;
  assigned_driver_id: string | null;
  level: string | null;
  equipment: unknown;
  paramedic_id: string | null;
  paramedic_name: string | null;
  paramedic_certified: boolean | null;
  certified_at: Date | string | null;
  expires_at: Date | string | null;
  operational_status: string | null;
  notes: string | null;
  availability_status: string | null;
  availability_zone_id: string | null;
}

function parseEquipment(raw: unknown): string[] {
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

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const rows = (await bestEffortInTx(tx, 'ambulance.capabilities.list', () =>
        tx.$queryRawUnsafe<CapabilityRow[]>(
          `SELECT
             v.id::text                                                   AS vehicle_id,
             COALESCE(v.plate_number, v.license_plate, v.registration_no) AS plate_number,
             v.make,
             v.model,
             v.status                                                     AS vehicle_status,
             v.assigned_driver_id::text                                   AS assigned_driver_id,
             ac.level,
             ac.equipment,
             ac.paramedic_id,
             COALESCE(NULLIF(TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')), ''), d.name) AS paramedic_name,
             ac.paramedic_certified,
             ac.certified_at,
             ac.expires_at,
             ac.operational_status,
             ac.notes,
             da.status                                                    AS availability_status,
             da.zone_id                                                   AS availability_zone_id
           FROM vehicles v
           LEFT JOIN ambulance_capabilities ac
             ON ac.vehicle_id = v.id::text
            AND (ac.tenant_id IS NULL OR ac.tenant_id = $1)
           LEFT JOIN driver_availability da
             ON (da.vehicle_id = v.id::text OR da.driver_id = COALESCE(ac.paramedic_id, v.assigned_driver_id::text))
            AND (da.tenant_id IS NULL OR da.tenant_id = $1)
           LEFT JOIN drivers d
             ON d.id::text = COALESCE(ac.paramedic_id, da.driver_id, v.assigned_driver_id::text)
            AND d.deleted_at IS NULL
            AND d.tenant_id::text = $1
           WHERE v.tenant_id::text = $1
             AND v.deleted_at IS NULL
             AND (
               v.vehicle_usage = 'AMBULANCE'
               OR UPPER(COALESCE(v.type, '')) LIKE '%AMBULANCE%'
               OR ac.vehicle_id IS NOT NULL
             )
           ORDER BY COALESCE(ac.operational_status, 'UNCONFIGURED') ASC, plate_number ASC`,
          tenantId,
        ),
      )) ?? [];

      const units = rows.map((r) => ({
        vehicleId:          r.vehicle_id,
        plateNumber:        r.plate_number,
        make:               r.make,
        model:              r.model,
        vehicleStatus:      r.vehicle_status,
        configured:         r.level != null,
        level:              (r.level ?? 'BLS') as 'BLS' | 'ALS' | 'ICU',
        equipment:          parseEquipment(r.equipment),
        paramedicId:        r.paramedic_id ?? r.assigned_driver_id,
        paramedicName:      r.paramedic_name,
        paramedicCertified: Boolean(r.paramedic_certified),
        certifiedAt:        r.certified_at instanceof Date ? r.certified_at.toISOString() : r.certified_at,
        expiresAt:          r.expires_at instanceof Date ? r.expires_at.toISOString() : r.expires_at,
        operationalStatus:  r.operational_status ?? 'OFFLINE',
        notes:              r.notes,
        availabilityStatus: r.availability_status ?? 'OFFLINE',
        zoneId:             r.availability_zone_id,
      }));

      return NextResponse.json({
        units,
        standardEquipment: STANDARD_AMBULANCE_EQUIPMENT,
        summary: {
          total: units.length,
          configured: units.filter((u) => u.configured).length,
          ready: units.filter((u) => u.configured && u.operationalStatus === 'READY' && u.paramedicCertified).length,
          alsOrIcu: units.filter((u) => u.configured && (u.level === 'ALS' || u.level === 'ICU')).length,
        },
      });
    } catch (err) {
      console.error('[ambulance/capabilities GET]', err);
      return NextResponse.json({ error: 'Failed to load ambulance capabilities' }, { status: 500 });
    }
  });
}

async function upsertCapability(req: NextRequest, tenantId: string) {
  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
      const {
        vehicleId,
        level = 'BLS',
        equipment = [],
        paramedicId,
        paramedicCertified = false,
        expiresAt,
        operationalStatus = 'READY',
        notes,
        zoneId,
        checkInAvailability = true,
      } = body as {
        vehicleId?: string;
        level?: string;
        equipment?: unknown;
        paramedicId?: string | null;
        paramedicCertified?: boolean;
        expiresAt?: string | null;
        operationalStatus?: string;
        notes?: string | null;
        zoneId?: string | null;
        checkInAvailability?: boolean;
      };

      if (!vehicleId || typeof vehicleId !== 'string') {
        return NextResponse.json({ error: 'vehicleId is required' }, { status: 400 });
      }
      const normLevel = String(level).toUpperCase();
      if (!(VALID_LEVELS as readonly string[]).includes(normLevel)) {
        return NextResponse.json({ error: `level must be one of: ${VALID_LEVELS.join(', ')}` }, { status: 400 });
      }
      const normStatus = String(operationalStatus).toUpperCase();
      if (!(VALID_OP_STATUSES as readonly string[]).includes(normStatus)) {
        return NextResponse.json({ error: `operationalStatus must be one of: ${VALID_OP_STATUSES.join(', ')}` }, { status: 400 });
      }

      // Verify vehicle belongs to tenant
      const [vehicle] = await tx.$queryRawUnsafe<Array<{ id: string; assigned_driver_id: string | null }>>(
        `SELECT id::text, assigned_driver_id::text
           FROM vehicles
          WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL
          LIMIT 1`,
        vehicleId,
        tenantId,
      );
      if (!vehicle) {
        return NextResponse.json({ error: 'Vehicle not found in this tenant' }, { status: 404 });
      }

      // Verify paramedic / driver if provided
      const effParamedicId = paramedicId ? String(paramedicId) : vehicle.assigned_driver_id;
      if (effParamedicId) {
        const [driver] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id::text FROM drivers WHERE id::text = $1 AND tenant_id::text = $2 AND deleted_at IS NULL LIMIT 1`,
          effParamedicId,
          tenantId,
        );
        if (!driver) {
          return NextResponse.json({ error: 'Assigned paramedic/driver not found in this tenant' }, { status: 404 });
        }
      }

      const cleanEquip = Array.isArray(equipment)
        ? Array.from(new Set(equipment.map((e) => String(e).trim().toLowerCase()).filter(Boolean)))
        : [];
      const parsedExpiry = expiresAt ? new Date(expiresAt) : null;
      if (parsedExpiry && Number.isNaN(parsedExpiry.getTime())) {
        return NextResponse.json({ error: 'Invalid expiresAt timestamp' }, { status: 400 });
      }

      await tx.$executeRawUnsafe(
        `INSERT INTO ambulance_capabilities (
           vehicle_id, tenant_id, level, equipment, paramedic_id,
           paramedic_certified, certified_at, expires_at, operational_status, notes, updated_at
         ) VALUES (
           $1, $2, $3, $4::jsonb, $5,
           $6, CASE WHEN $6 THEN NOW() ELSE NULL END, $7::timestamptz, $8, $9, NOW()
         )
         ON CONFLICT (vehicle_id) DO UPDATE SET
           tenant_id           = EXCLUDED.tenant_id,
           level               = EXCLUDED.level,
           equipment           = EXCLUDED.equipment,
           paramedic_id        = EXCLUDED.paramedic_id,
           paramedic_certified = EXCLUDED.paramedic_certified,
           certified_at        = CASE
                                   WHEN EXCLUDED.paramedic_certified AND ambulance_capabilities.certified_at IS NULL
                                   THEN NOW()
                                   WHEN NOT EXCLUDED.paramedic_certified THEN NULL
                                   ELSE ambulance_capabilities.certified_at
                                 END,
           expires_at          = EXCLUDED.expires_at,
           operational_status  = EXCLUDED.operational_status,
           notes               = EXCLUDED.notes,
           updated_at          = NOW()`,
        vehicleId,
        tenantId,
        normLevel,
        JSON.stringify(cleanEquip),
        effParamedicId ?? null,
        Boolean(paramedicCertified),
        parsedExpiry ? parsedExpiry.toISOString() : null,
        normStatus,
        notes ?? null,
      );

      // Sync vehicle availability & check driver into AMBULANCE availability pool when READY
      if (checkInAvailability && effParamedicId) {
        const availStatus = normStatus === 'READY' ? 'AVAILABLE' : normStatus === 'BUSY' ? 'BUSY' : 'OFFLINE';
        await bestEffortInTx(tx, 'ambulance.capabilities.syncAvailability', () =>
          tx.$executeRawUnsafe(
            `INSERT INTO driver_availability (
               driver_id, tenant_id, vehicle_id, status, service_types,
               zone_id, shift_start, shift_starts_at, last_ping, updated_at
             ) VALUES (
               $1, $2, $3, $4, '["AMBULANCE"]'::jsonb,
               $5, NOW(), NOW(), NOW(), NOW()
             )
             ON CONFLICT (driver_id) DO UPDATE SET
               tenant_id     = EXCLUDED.tenant_id,
               vehicle_id    = EXCLUDED.vehicle_id,
               status        = EXCLUDED.status,
               service_types = CASE
                                 WHEN driver_availability.service_types::text ILIKE '%AMBULANCE%'
                                 THEN driver_availability.service_types
                                 ELSE '["AMBULANCE"]'::jsonb
                               END,
               zone_id       = COALESCE(EXCLUDED.zone_id, driver_availability.zone_id),
               last_ping     = NOW(),
               updated_at    = NOW()`,
            effParamedicId,
            tenantId,
            vehicleId,
            availStatus,
            zoneId ?? null,
          ),
        );
      }

      if (normStatus === 'READY') {
        await bestEffortInTx(tx, 'ambulance.capabilities.vehicleReady', () =>
          tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'AVAILABLE', updated_at = NOW()
              WHERE id::text = $1 AND tenant_id::text = $2 AND status != 'IN_USE'`,
            vehicleId,
            tenantId,
          ),
        );
      } else if (normStatus === 'MAINTENANCE') {
        await bestEffortInTx(tx, 'ambulance.capabilities.vehicleMaint', () =>
          tx.$executeRawUnsafe(
            `UPDATE vehicles SET status = 'MAINTENANCE', updated_at = NOW()
              WHERE id::text = $1 AND tenant_id::text = $2`,
            vehicleId,
            tenantId,
          ),
        );
      }

      await logAuditInTx({
        tenantId,
        entityType: 'AmbulanceCapability',
        entityId:   vehicleId,
        action:     'UPSERT',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Configured ambulance ${vehicleId}: level=${normLevel}, status=${normStatus}, certified=${Boolean(paramedicCertified)}, equipment=${cleanEquip.join(',') || 'none'}`,
      }, tx);

      return NextResponse.json({
        ok: true,
        vehicleId,
        level: normLevel,
        operationalStatus: normStatus,
        paramedicCertified: Boolean(paramedicCertified),
        equipment: cleanEquip,
      });
    } catch (err) {
      console.error('[ambulance/capabilities POST]', err);
      return NextResponse.json({ error: 'Failed to save ambulance capability' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const res = await upsertCapability(req, authz.tenantId);
  if (res.status < 300) {
    notifyAmbulanceCadChanged(authz.tenantId, 'ambulance.capabilities.updated', {});
  }
  return res;
}

export async function PUT(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const res = await upsertCapability(req, authz.tenantId);
  if (res.status < 300) {
    notifyAmbulanceCadChanged(authz.tenantId, 'ambulance.capabilities.updated', {});
  }
  return res;
}

export async function DELETE(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;
  const vehicleId = new URL(req.url).searchParams.get('vehicleId') ?? '';
  if (!vehicleId) {
    return NextResponse.json({ error: 'vehicleId query parameter is required' }, { status: 400 });
  }

  const res = await withTenantRls(prisma, tenantId, async (tx) => {
    try {
      await ensureDispatchSchema();

      const deleted = await tx.$queryRawUnsafe<Array<{ vehicle_id: string; paramedic_id: string | null }>>(
        `DELETE FROM ambulance_capabilities
          WHERE vehicle_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)
          RETURNING vehicle_id, paramedic_id`,
        vehicleId,
        tenantId,
      );
      if (deleted.length === 0) {
        return NextResponse.json({ error: 'Ambulance capability profile not found' }, { status: 404 });
      }

      if (deleted[0].paramedic_id) {
        await bestEffortInTx(tx, 'ambulance.capabilities.deleteOffline', () =>
          tx.$executeRawUnsafe(
            `UPDATE driver_availability SET status = 'OFFLINE', updated_at = NOW()
              WHERE driver_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)`,
            deleted[0].paramedic_id,
            tenantId,
          ),
        );
      }

      await logAuditInTx({
        tenantId,
        entityType: 'AmbulanceCapability',
        entityId:   vehicleId,
        action:     'DELETE',
        userId:     req.headers.get('x-user-id') ?? 'system',
        details:    `Removed ambulance capability configuration for vehicle ${vehicleId}`,
      }, tx);

      return NextResponse.json({ ok: true, vehicleId });
    } catch (err) {
      console.error('[ambulance/capabilities DELETE]', err);
      return NextResponse.json({ error: 'Failed to delete ambulance capability' }, { status: 500 });
    }
  });

  if (res.status < 300) {
    notifyAmbulanceCadChanged(tenantId, 'ambulance.capabilities.deleted', { vehicleId });
  }
  return res;
}
