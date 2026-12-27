export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { STUDENT_ROUTE_JOIN, blankToNull, dateOnly, isUuid, routeExists } from '@/lib/school-bus-students';
/**
 * GET    /api/school-bus/students/[id]  — single student detail
 * PATCH  /api/school-bus/students/[id]  — update student
 * DELETE /api/school-bus/students/[id]  — soft-delete (archive)
 */

const notFound = () => NextResponse.json({ error: 'Student not found' }, { status: 404 });

export async function GET(_: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        if (!isUuid(params.id)) return notFound();

        type StudentDetail = {
          id: string; student_code: string; first_name: string; last_name: string;
          date_of_birth: string | null; grade: string | null; section: string | null;
          school_name: string | null; route_id: string | null; route_name: string | null;
          pickup_stop: string | null; dropoff_stop: string | null; rfid_card: string | null;
          guardian1_name: string | null; guardian1_phone: string | null; guardian1_email: string | null;
          guardian2_name: string | null; guardian2_phone: string | null; guardian2_email: string | null;
          medical_notes: string | null; photo_url: string | null;
          is_active: boolean; enrollment_date: string; created_at: string; updated_at: string;
        };

        const [s] = await tx.$queryRawUnsafe<StudentDetail[]>(
          `SELECT s.*, r.route_name
             FROM school_bus_students s
             ${STUDENT_ROUTE_JOIN}
            WHERE s.id = $1::uuid AND s.tenant_id = $2 AND s.deleted_at IS NULL`,
          params.id,
          tenantId,
        );
        if (!s) return notFound();

        return NextResponse.json({
          id: s.id, studentCode: s.student_code,
          firstName: s.first_name, lastName: s.last_name,
          fullName: `${s.first_name} ${s.last_name}`,
          dateOfBirth: dateOnly(s.date_of_birth), grade: s.grade, section: s.section,
          schoolName: s.school_name, routeId: s.route_id, routeName: s.route_name,
          pickupStop: s.pickup_stop, dropoffStop: s.dropoff_stop, rfidCard: s.rfid_card,
          guardian1: { name: s.guardian1_name, phone: s.guardian1_phone, email: s.guardian1_email },
          guardian2: { name: s.guardian2_name, phone: s.guardian2_phone, email: s.guardian2_email },
          medicalNotes: s.medical_notes, photoUrl: s.photo_url,
          isActive: s.is_active, enrollmentDate: dateOnly(s.enrollment_date),
          createdAt: s.created_at, updatedAt: s.updated_at,
        });
        } catch (err) {
        console.error('[school-bus/students/:id GET]', err);
        return NextResponse.json({ error: 'Failed to load student' }, { status: 500 });
      }
  });
}


export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        if (!isUuid(params.id)) return notFound();
        const bodyRaw = await req.json();
      const body = stripTenantOwnershipFields(bodyRaw);
        const fields: string[] = [];
        const vals: unknown[] = [];
        let pi = 1;

        const allowed: Record<string, string> = {
          firstName: 'first_name', lastName: 'last_name', dateOfBirth: 'date_of_birth',
          grade: 'grade', section: 'section', schoolName: 'school_name',
          routeId: 'route_id', pickupStop: 'pickup_stop', dropoffStop: 'dropoff_stop',
          rfidCard: 'rfid_card',
          guardian1Name: 'guardian1_name', guardian1Phone: 'guardian1_phone', guardian1Email: 'guardian1_email',
          guardian2Name: 'guardian2_name', guardian2Phone: 'guardian2_phone', guardian2Email: 'guardian2_email',
          medicalNotes: 'medical_notes', photoUrl: 'photo_url', isActive: 'is_active',
          enrollmentDate: 'enrollment_date',
        };

        const casts: Record<string, string> = {
          dateOfBirth: '::date', enrollmentDate: '::date', routeId: '::uuid', isActive: '::boolean',
        };
        // NOT NULL columns: a blank one keeps its value, except a blank name, which is refused.
        const required = new Set(['firstName', 'lastName', 'enrollmentDate', 'isActive']);

        for (const [key, col] of Object.entries(allowed)) {
          if (!(key in body)) continue;
          const value = blankToNull(body[key]);
          if (value === null && (key === 'firstName' || key === 'lastName')) {
            return NextResponse.json({ error: 'First and last name are required' }, { status: 400 });
          }
          if (value === null && required.has(key)) continue;
          fields.push(`${col} = $${pi++}${casts[key] ?? ''}`);
          vals.push(value);
        }
        if (!fields.length) return NextResponse.json({ error: 'No fields to update' }, { status: 400 });

        const routeId = blankToNull(body.routeId);
        if (routeId !== null && !(await routeExists(tx, tenantId, routeId))) {
          return NextResponse.json({ error: 'Bus route not found' }, { status: 400 });
        }

        fields.push(`updated_at = NOW()`);
        vals.push(params.id, tenantId);

        const updated = await tx.$executeRawUnsafe(
          `UPDATE school_bus_students SET ${fields.join(', ')} WHERE id = $${pi}::uuid AND tenant_id = $${pi + 1} AND deleted_at IS NULL`,
          ...vals
        );
        if (updated === 0) return notFound();

        return NextResponse.json({ ok: true });
        } catch (err) {
        console.error('[school-bus/students/:id PATCH]', err);
        return NextResponse.json({ error: 'Failed to update student' }, { status: 500 });
      }
  });
}


export async function DELETE(_: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  const authz = requireAuthorizedTenant({ headers: _.headers, nextUrl: _.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        if (!isUuid(params.id)) return notFound();
        const archived = await tx.$executeRawUnsafe(
          `UPDATE school_bus_students SET deleted_at = NOW(), is_active = false WHERE id = $1::uuid AND tenant_id = $2 AND deleted_at IS NULL`,
          params.id,
          tenantId,
        );
        if (archived === 0) return notFound();
        return NextResponse.json({ ok: true });
        } catch (err) {
        console.error('[school-bus/students/:id DELETE]', err);
        return NextResponse.json({ error: 'Failed to archive student' }, { status: 500 });
      }
  });
}

