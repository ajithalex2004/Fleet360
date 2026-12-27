export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';

import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { STUDENT_ROUTE_JOIN, blankToNull, isUuid } from '@/lib/school-bus-students';
/**
 * GET  /api/school-bus/attendance?date=YYYY-MM-DD&routeId=&sessionType=
 * POST /api/school-bus/attendance  — mark single student or bulk
 *
 * sessionType: MORNING | AFTERNOON
 * status:      PRESENT | ABSENT | LATE | EXCUSED
 */

export async function GET(req: NextRequest) {

  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
        const { searchParams } = new URL(req.url);
        const date        = searchParams.get('date')        || new Date().toISOString().slice(0, 10);
        const routeId     = searchParams.get('routeId')     ?? '';
        const sessionType = searchParams.get('sessionType') || 'MORNING';
        const q           = searchParams.get('q')?.trim()   ?? '';

        if (routeId && !isUuid(routeId)) {
          return NextResponse.json({ error: 'Invalid routeId' }, { status: 400 });
        }

        type AttendanceRow = {
          id: string | null; student_id: string; student_code: string;
          first_name: string; last_name: string; grade: string | null; section: string | null;
          route_id: string | null; route_name: string | null; pickup_stop: string | null;
          guardian1_name: string | null; guardian1_phone: string | null;
          rfid_card: string | null; medical_notes: string | null;
          att_status: string | null; scanned_at: string | null; boarded_at: string | null;
          dropped_at: string | null; notified_at: string | null; notes: string | null;
          att_id: string | null;
        };

        const conditions: string[] = ['s.tenant_id = $3', 's.deleted_at IS NULL', 's.is_active = true'];
        const params: unknown[] = [date, sessionType, tenantId];
        let pi = 4;

        if (routeId) { conditions.push(`s.route_id = $${pi++}::uuid`); params.push(routeId); }
        if (q)       { conditions.push(`(s.first_name ILIKE $${pi} OR s.last_name ILIKE $${pi} OR s.student_code ILIKE $${pi})`); params.push(`%${q}%`); pi++; }

        const rows = await tx.$queryRawUnsafe<AttendanceRow[]>(
          `SELECT
              a.id AS att_id,
              s.id AS student_id, s.student_code, s.first_name, s.last_name,
              s.grade, s.section, s.route_id, r.route_name, s.pickup_stop,
              s.guardian1_name, s.guardian1_phone, s.rfid_card, s.medical_notes,
              COALESCE(a.status, 'ABSENT') AS att_status,
              a.scanned_at, a.boarded_at, a.dropped_at, a.notified_at, a.notes
           FROM school_bus_students s
           ${STUDENT_ROUTE_JOIN}
           LEFT JOIN school_bus_attendance a
             ON a.student_id = s.id AND a.date = $1::date AND a.session_type = $2
           WHERE ${conditions.join(' AND ')}
           ORDER BY s.last_name, s.first_name`,
          ...params
        );

        const present  = rows.filter(r => r.att_status === 'PRESENT').length;
        const absent   = rows.filter(r => r.att_status === 'ABSENT').length;
        const late     = rows.filter(r => r.att_status === 'LATE').length;
        const excused  = rows.filter(r => r.att_status === 'EXCUSED').length;
        const notified = rows.filter(r => r.notified_at).length;

        return NextResponse.json({
          date, sessionType,
          summary: { total: rows.length, present, absent, late, excused, notified },
          records: rows.map(r => ({
            attendanceId:   r.att_id,
            studentId:      r.student_id,
            studentCode:    r.student_code,
            firstName:      r.first_name,
            lastName:       r.last_name,
            fullName:       `${r.first_name} ${r.last_name}`,
            grade:          r.grade,
            section:        r.section,
            routeId:        r.route_id,
            routeName:      r.route_name,
            pickupStop:     r.pickup_stop,
            guardian1Name:  r.guardian1_name,
            guardian1Phone: r.guardian1_phone,
            rfidCard:       r.rfid_card,
            medicalNotes:   r.medical_notes,
            status:         r.att_status ?? 'ABSENT',
            scannedAt:      r.scanned_at,
            boardedAt:      r.boarded_at,
            droppedAt:      r.dropped_at,
            notifiedAt:     r.notified_at,
            notes:          r.notes,
          })),
        });
        } catch (err) {
        console.error('[school-bus/attendance GET]', err);
        return NextResponse.json({ error: 'Failed to load attendance' }, { status: 500 });
      }
  });
}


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
        const { action } = body;

        // action: 'mark' | 'bulk_mark' | 'notify_absent'

        if (action === 'mark') {
          const { studentId, date, sessionType, status, notes, boardedAt, droppedAt } = body;
          if (!studentId || !date || !sessionType || !status) {
            return NextResponse.json({ error: 'studentId, date, sessionType, status required' }, { status: 400 });
          }

          if (!isUuid(studentId)) return NextResponse.json({ error: 'Student not found' }, { status: 404 });

          // Selecting the student, not trusting the id: the foreign key alone
          // accepts another tenant's student.
          type AttRow = { id: string };
          const [att] = await tx.$queryRawUnsafe<AttRow[]>(
            `INSERT INTO school_bus_attendance (tenant_id, student_id, date, session_type, status, notes, boarded_at, dropped_at, scanned_at)
             SELECT s.tenant_id, s.id, $3::date, $4, $5, $6, $7::timestamptz, $8::timestamptz, NOW()
               FROM school_bus_students s
              WHERE s.tenant_id = $1 AND s.id = $2::uuid AND s.deleted_at IS NULL
             ON CONFLICT (student_id, date, session_type)
             DO UPDATE SET status = EXCLUDED.status, notes = EXCLUDED.notes,
               boarded_at = COALESCE(EXCLUDED.boarded_at, school_bus_attendance.boarded_at),
               dropped_at = COALESCE(EXCLUDED.dropped_at, school_bus_attendance.dropped_at),
               scanned_at = NOW(), updated_at = NOW()
             RETURNING id`,
            tenantId, studentId, date, sessionType, status,
            blankToNull(notes), blankToNull(boardedAt), blankToNull(droppedAt),
          );
          if (!att) return NextResponse.json({ error: 'Student not found' }, { status: 404 });
          return NextResponse.json({ id: att.id, ok: true });
        }

        if (action === 'bulk_mark') {
          // marks all students with same status (e.g., mark all present at start of route)
          const { studentIds, date, sessionType, status } = body;
          if (!Array.isArray(studentIds) || !studentIds.length || !date || !sessionType || !status) {
            return NextResponse.json({ error: 'studentIds, date, sessionType, status required' }, { status: 400 });
          }
          if (!studentIds.every(isUuid)) {
            return NextResponse.json({ error: 'Invalid studentIds' }, { status: 400 });
          }
          // One statement: every student is marked, or none and an error.
          const count = await tx.$executeRawUnsafe(
            `INSERT INTO school_bus_attendance (tenant_id, student_id, date, session_type, status, scanned_at)
             SELECT s.tenant_id, s.id, $3::date, $4, $5, NOW()
               FROM school_bus_students s
              WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND s.deleted_at IS NULL
             ON CONFLICT (student_id, date, session_type)
             DO UPDATE SET status = EXCLUDED.status, scanned_at = NOW(), updated_at = NOW()`,
            tenantId, studentIds, date, sessionType, status,
          );
          return NextResponse.json({ count, ok: true });
        }

        if (action === 'notify_absent') {
          // Simulate notifying guardians of absent students
          const { date, sessionType, routeId } = body;
          if (!date || !sessionType) {
            return NextResponse.json({ error: 'date, sessionType required' }, { status: 400 });
          }
          if (routeId && !isUuid(routeId)) {
            return NextResponse.json({ error: 'Invalid routeId' }, { status: 400 });
          }
          const params: unknown[] = [tenantId, date, sessionType];
          if (routeId) params.push(routeId);

          // Mark as notified (in a real system, this would trigger WhatsApp/SMS)
          type AbsentRow = { first_name: string; last_name: string; guardian1_phone: string | null };
          const absentStudents = await tx.$queryRawUnsafe<AbsentRow[]>(
            `UPDATE school_bus_attendance a
                SET notified_at = NOW(), updated_at = NOW()
               FROM school_bus_students s
              WHERE s.id = a.student_id AND a.tenant_id = $1
                AND a.date = $2::date AND a.session_type = $3
                AND a.status = 'ABSENT' AND a.notified_at IS NULL
                ${routeId ? 'AND s.route_id = $4::uuid' : ''}
              RETURNING s.first_name, s.last_name, s.guardian1_phone`,
            ...params,
          );

          return NextResponse.json({
            ok: true,
            notified: absentStudents.length,
            students: absentStudents.map(s => ({
              name: `${s.first_name} ${s.last_name}`,
              phone: s.guardian1_phone,
            })),
          });
        }

        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
        } catch (err) {
        console.error('[school-bus/attendance POST]', err);
        return NextResponse.json({ error: 'Failed to save attendance' }, { status: 500 });
      }
  });
}

