export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls, type TxClient } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { runOutsideRlsScope } from '@/lib/rls-scope';
import { ensureHosSchema } from '@/lib/fleet/hos-schema';

import { requireAuthorizedTenant } from '@/lib/tenant-context';
type Row = Record<string, unknown>;

const query = <T = Row>(tx: TxClient, sql: string, ...v: unknown[]): Promise<T[]> =>
  tx.$queryRawUnsafe<T[]>(sql, ...v).catch(() => [] as T[]);

const exec = (tx: TxClient, sql: string, ...v: unknown[]): Promise<number> =>
  tx.$executeRawUnsafe(sql, ...v).catch(() => 0);

function ser<T>(v: T): T {
  return JSON.parse(
    JSON.stringify(v, (_, val) =>
      typeof val === 'bigint'
        ? Number(val)
        : val instanceof Date
          ? val.toISOString()
          : val,
    ),
  );
}

// HoS limits (UAE/GCC regulated transport)
const LIMITS = {
  MAX_DRIVING_24H_MINS: 10 * 60,   // 600 mins
  MAX_ON_DUTY_24H_MINS: 14 * 60,   // 840 mins
  MAX_DRIVING_7D_MINS: 56 * 60,    // 3360 mins
  MAX_ON_DUTY_8D_MINS: 70 * 60,    // 4200 mins
};

async function runViolationCheck(tx: TxClient, tenantId: string, driverId: string, driverName: string | null) {
  const now = new Date().toISOString();

  const [driving24h, onDuty24h, driving7d, onDuty8d] = await Promise.all([
    query<{ total_mins: unknown }>(
      tx,
      `SELECT COALESCE(SUM(duration_mins), 0) AS total_mins
       FROM hos_logs
       WHERE tenant_id = $1
         AND driver_id = $2
         AND duty_status = 'DRIVING'
         AND started_at >= NOW() - INTERVAL '24 hours'
         AND duration_mins IS NOT NULL`,
      tenantId,
      driverId,
    ),
    query<{ total_mins: unknown }>(
      tx,
      `SELECT COALESCE(SUM(duration_mins), 0) AS total_mins
       FROM hos_logs
       WHERE tenant_id = $1
         AND driver_id = $2
         AND duty_status IN ('DRIVING', 'ON_DUTY')
         AND started_at >= NOW() - INTERVAL '24 hours'
         AND duration_mins IS NOT NULL`,
      tenantId,
      driverId,
    ),
    query<{ total_mins: unknown }>(
      tx,
      `SELECT COALESCE(SUM(duration_mins), 0) AS total_mins
       FROM hos_logs
       WHERE tenant_id = $1
         AND driver_id = $2
         AND duty_status = 'DRIVING'
         AND started_at >= NOW() - INTERVAL '168 hours'
         AND duration_mins IS NOT NULL`,
      tenantId,
      driverId,
    ),
    query<{ total_mins: unknown }>(
      tx,
      `SELECT COALESCE(SUM(duration_mins), 0) AS total_mins
       FROM hos_logs
       WHERE tenant_id = $1
         AND driver_id = $2
         AND duty_status IN ('DRIVING', 'ON_DUTY')
         AND started_at >= NOW() - INTERVAL '192 hours'
         AND duration_mins IS NOT NULL`,
      tenantId,
      driverId,
    ),
  ]);

  const driv24 = Number(driving24h[0]?.total_mins ?? 0);
  const duty24 = Number(onDuty24h[0]?.total_mins ?? 0);
  const driv7d = Number(driving7d[0]?.total_mins ?? 0);
  const duty8d = Number(onDuty8d[0]?.total_mins ?? 0);

  const violations: Array<{
    type: string;
    severity: string;
    description: string;
    hoursExceeded: number;
  }> = [];

  if (driv24 > LIMITS.MAX_DRIVING_24H_MINS) {
    const exceeded = (driv24 - LIMITS.MAX_DRIVING_24H_MINS) / 60;
    violations.push({
      type: 'DAILY_DRIVING_LIMIT',
      severity: 'CRITICAL',
      description: `Driver exceeded 10-hour daily driving limit by ${exceeded.toFixed(2)} hours`,
      hoursExceeded: exceeded,
    });
  }

  if (duty24 > LIMITS.MAX_ON_DUTY_24H_MINS) {
    const exceeded = (duty24 - LIMITS.MAX_ON_DUTY_24H_MINS) / 60;
    violations.push({
      type: 'DAILY_ON_DUTY_LIMIT',
      severity: 'CRITICAL',
      description: `Driver exceeded 14-hour daily on-duty limit by ${exceeded.toFixed(2)} hours`,
      hoursExceeded: exceeded,
    });
  }

  if (driv7d > LIMITS.MAX_DRIVING_7D_MINS) {
    const exceeded = (driv7d - LIMITS.MAX_DRIVING_7D_MINS) / 60;
    violations.push({
      type: 'WEEKLY_DRIVING_LIMIT',
      severity: 'CRITICAL',
      description: `Driver exceeded 56-hour weekly driving limit by ${exceeded.toFixed(2)} hours`,
      hoursExceeded: exceeded,
    });
  }

  if (duty8d > LIMITS.MAX_ON_DUTY_8D_MINS) {
    const exceeded = (duty8d - LIMITS.MAX_ON_DUTY_8D_MINS) / 60;
    violations.push({
      type: 'WEEKLY_ON_DUTY_LIMIT',
      severity: 'CRITICAL',
      description: `Driver exceeded 70-hour 8-day on-duty limit by ${exceeded.toFixed(2)} hours`,
      hoursExceeded: exceeded,
    });
  }

  for (const v of violations) {
    const existing = await query<{ id: string }>(
      tx,
      `SELECT id FROM hos_violations
       WHERE tenant_id = $1
         AND driver_id = $2
         AND violation_type = $3
         AND DATE(occurred_at) = DATE($4::TIMESTAMPTZ)
         AND status = 'OPEN'
       LIMIT 1`,
      tenantId,
      driverId,
      v.type,
      now,
    );

    if (existing.length === 0) {
      await exec(
        tx,
        `INSERT INTO hos_violations (
           tenant_id, driver_id, driver_name, violation_type, occurred_at,
           severity, description, hours_exceeded, status
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8::numeric, 'OPEN')`,
        tenantId,
        driverId,
        driverName ?? null,
        v.type,
        now,
        v.severity,
        v.description,
        v.hoursExceeded,
      );
    }
  }
}

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  return withTenantRls(prisma, tenantId, async (tx) => {
    await ensureHosSchema();
    try {
      const sp = req.nextUrl.searchParams;
      const driverId = sp.get('driver_id');
      const dateFrom = sp.get('date_from');
      const dateTo = sp.get('date_to');
      const status = sp.get('status'); // 'ongoing' filters to ended_at IS NULL
      const limit = Math.min(parseInt(sp.get('limit') ?? '50', 10), 200);
      const offset = parseInt(sp.get('offset') ?? '0', 10);

      const conditions: string[] = ['tenant_id = $1'];
      const params: unknown[] = [tenantId];

      if (driverId) {
        params.push(driverId);
        conditions.push(`driver_id = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`started_at >= $${params.length}::TIMESTAMPTZ`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`started_at <= $${params.length}::TIMESTAMPTZ`);
      }
      if (status === 'ongoing') {
        conditions.push(`ended_at IS NULL`);
      }

      const where = `WHERE ${conditions.join(' AND ')}`;

      const countParams = [...params];
      params.push(limit, offset);

      const [countRows, rows] = await Promise.all([
        query<{ count: bigint }>(
          tx,
          `SELECT COUNT(*) AS count FROM hos_logs ${where}`,
          ...countParams,
        ),
        query<Row>(
          tx,
          `SELECT *,
             CASE
               WHEN ended_at IS NULL THEN EXTRACT(EPOCH FROM (NOW() - started_at)) / 60
               ELSE duration_mins
             END AS computed_duration_mins
           FROM hos_logs
           ${where}
           ORDER BY started_at DESC
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          ...params,
        ),
      ]);

      const total = Number(countRows[0]?.count ?? 0);

      return NextResponse.json(
        ser({
          data: rows,
          total,
          limit,
          offset,
          hasMore: offset + rows.length < total,
        }),
      );
    } catch (e) {
      console.error('Error fetching HoS logs:', e);
      return NextResponse.json({ error: 'Failed to fetch HoS logs' }, { status: 500 });
    }
  });
}

export async function POST(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) {
    return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const { tenantId } = authz;

  // Set when a log is saved; the violation check runs after the request's
  // transaction has committed (see below).
  let checkFor: { driverId: string; driverName: string | null } | null = null;

  const response = await withTenantRls(prisma, tenantId, async (tx) => {
    await ensureHosSchema();
    try {
      const body = await req.json();

      if (!body.driver_id || !body.duty_status || !body.started_at) {
        return NextResponse.json(
          { error: 'driver_id, duty_status, and started_at are required' },
          { status: 400 },
        );
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      const rows = await query<Row>(
        tx,
        `INSERT INTO hos_logs (
           id, tenant_id, driver_id, driver_name, vehicle_id, vehicle_code,
           duty_status, started_at, ended_at, duration_mins,
           location, notes, source, created_at, updated_at
         ) VALUES (
           $1::uuid, $2, $3, $4, $5, $6,
           $7, $8::timestamptz, $9::timestamptz, $10::int,
           $11, $12, $13, $14::timestamptz, $15::timestamptz
         ) RETURNING *`,
        id,
        tenantId,
        body.driver_id,
        body.driver_name ?? null,
        body.vehicle_id ?? null,
        body.vehicle_code ?? null,
        body.duty_status,
        body.started_at,
        body.ended_at ?? null,
        body.duration_mins ?? null,
        body.location ?? null,
        body.notes ?? null,
        body.source ?? 'MANUAL',
        now,
        now,
      );

      checkFor = { driverId: body.driver_id, driverName: body.driver_name ?? null };

      return NextResponse.json(ser(rows[0]), { status: 201 });
    } catch (e) {
      console.error('Error creating HoS log:', e);
      return NextResponse.json({ error: 'Failed to create HoS log' }, { status: 500 });
    }
  });

  // Violation check, best-effort and not awaited. It runs after the log's
  // transaction has committed, so it sees the new log, and in its own tenant
  // transaction outside the request's scope: started inside that scope it
  // would reuse the request's transaction, which closes when this handler
  // returns, and its reads and inserts would then fail.
  const pending = checkFor as { driverId: string; driverName: string | null } | null;
  if (pending) {
    void runOutsideRlsScope(() =>
      withTenantRls(prisma, tenantId, (tx) => runViolationCheck(tx, tenantId, pending.driverId, pending.driverName)),
    ).catch((e) => console.error('Violation check error:', e));
  }

  return response;
}
