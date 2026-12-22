/**
 * tests/unit/incidents-list-route.test.ts
 *
 * GET /api/incidents?view=list — the paged, filtered list behind the Active
 * Incidents and Reports pages (they used to see only the 20 newest rows):
 *  - filters, search and paging go into parameterised SQL, scoped to the tenant
 *  - LIKE wildcards in the search text are escaped
 *  - page size is capped and an out-of-range page is clamped to the last page
 *  - KPI counts and the type list come back alongside the page
 *  - without view=list the dashboard payload is unchanged (LIMIT 20)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const state = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  total: 0,
}));

const tx = vi.hoisted(() => ({
  $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
    state.queries.push({ sql, args });
    if (/FILTER \(WHERE/.test(sql)) {
      return [{ active: 7n, awaiting: 2n, en_route: 3n, on_scene: 4n, critical: 1n }];
    }
    if (/SELECT DISTINCT incident_type/.test(sql)) {
      return [{ incident_type: 'ACCIDENT' }, { incident_type: 'MEDICAL' }];
    }
    if (/SELECT COUNT\(\*\) AS count/.test(sql)) return [{ count: BigInt(state.total) }];
    if (/SELECT COUNT\(\*\) as count/.test(sql)) return [{ count: 0n }];
    return [{
      id: 'i1', incident_no: 'INC-1', incident_type: 'ACCIDENT', severity: 'HIGH', status: 'OPEN',
      description: 'd', location: 'l', incident_date: new Date('2026-01-02T00:00:00Z'), created_at: null,
    }];
  },
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, _t: string, fn: (t: typeof tx) => Promise<T>) => fn(tx),
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a' }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/incidents/route';
import { ACTIVE_STATUS_VALUES } from '@/lib/incidents/dispatch-lifecycle';

const call = (qs: string) => GET(new NextRequest(`http://x/api/incidents?${qs}`));
const listQuery = () => state.queries.find(q => /ORDER BY i\.incident_date DESC NULLS LAST/.test(q.sql))!;

beforeEach(() => { state.queries = []; state.total = 0; });

describe('GET /api/incidents?view=list', () => {
  it('pushes status, severity, type and search into tenant-scoped SQL', async () => {
    state.total = 120;
    const res = await call('view=list&status=ACTIVE&severity=critical&type=ACCIDENT&q=50%_off&page=2&pageSize=25');
    const body = await res.json();

    const list = listQuery();
    expect(list.sql).toContain('i.tenant_id::text = $1');
    expect(list.sql).toContain('status = ANY($2::text[])');
    expect(list.sql).toContain('severity = $3');
    expect(list.sql).toContain('incident_type = $4');
    expect(list.sql).toMatch(/i\.incident_no ILIKE \$5 OR i\.description ILIKE \$5 OR i\.location ILIKE \$5/);
    expect(list.sql).toContain('LEFT JOIN incident_triage_assessments t ON t.incident_id = i.id::text');
    expect(list.sql).toContain('LIMIT 25 OFFSET 25');
    expect(list.args).toEqual([
      'tenant-a',
      // Active = dispatch-lifecycle statuses before COMPLETED/CANCELLED, plus legacy / Bus Ops values.
      [...ACTIVE_STATUS_VALUES],
      'CRITICAL',
      'ACCIDENT',
      '%50\\%\\_off%',
    ]);

    expect(body).toMatchObject({
      total: 120, page: 2, pageSize: 25, pageCount: 5,
      counts: { active: 7, awaiting: 2, enRoute: 3, onScene: 4, critical: 1 },
      types: ['ACCIDENT', 'MEDICAL'],
    });
    expect(body.incidents[0].incident_date).toBe('2026-01-02T00:00:00.000Z');
  });

  it('treats ALL as no filter and maps a status to its stored values', async () => {
    await call('view=list&status=ALL');
    expect(listQuery().sql).not.toMatch(/status =/);
    state.queries = [];
    // A lifecycle status also matches the legacy values that mean the same.
    await call('view=list&status=COMPLETED');
    expect(listQuery().sql).toContain('i.status = ANY($2::text[])');
    expect(listQuery().args).toEqual(['tenant-a', ['COMPLETED', 'RESOLVED', 'CLOSED']]);
    state.queries = [];
    await call('view=list&status=MOVING');
    expect(listQuery().args).toEqual(['tenant-a', ['MOVING']]);
  });

  it('caps the page size and clamps a page past the end', async () => {
    state.total = 450;
    const body = await (await call('view=list&pageSize=5000&page=99')).json();
    expect(body).toMatchObject({ pageSize: 200, pageCount: 3, page: 3 });
    expect(listQuery().sql).toContain('LIMIT 200 OFFSET 400');
  });

  it('falls back to defaults for junk paging values', async () => {
    const body = await (await call('view=list&page=-3&pageSize=abc')).json();
    expect(body).toMatchObject({ page: 1, pageSize: 50, pageCount: 1 });
    expect(listQuery().sql).toContain('LIMIT 50 OFFSET 0');
  });

  it('leaves the dashboard payload alone without view=list', async () => {
    const body = await (await call('')).json();
    expect(body).toHaveProperty('totalIncidents');
    expect(body).not.toHaveProperty('pageCount');
    expect(state.queries.some(q => /LIMIT 20/.test(q.sql))).toBe(true);
  });
});
