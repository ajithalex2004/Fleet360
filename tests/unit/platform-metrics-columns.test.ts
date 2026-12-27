/**
 * tests/unit/platform-metrics-columns.test.ts
 *
 * Eight of the /platform home page counts named a deleted_at or status column
 * their table does not have. Each error was swallowed and the count shown as 0.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'src/app/api/platform/metrics/route.ts'), 'utf8');
const counts = [...src.matchAll(/'((?:public|finance|operations|ai)\.\w+)',\s*`(SELECT COUNT[^`]*)`/g)]
  .map((m) => ({ table: m[1], sql: m[2] }));
const on = (table: string) => {
  const found = counts.filter((c) => c.table === table);
  expect(found.length, table).toBeGreaterThan(0);
  return found.map((c) => c.sql);
};

describe('platform home page counts', () => {
  it.each([
    'public.logistics_drayage_jobs', 'public.logistics_drayage_containers', 'public.school_bus_routes',
    'public.bookings', 'operations.incidents', 'public.outsource_requests', 'public.asset_registry',
  ])('%s has no deleted_at', (table) => {
    for (const sql of on(table)) expect(sql).not.toContain('deleted_at');
  });

  it('finance invoices use payment_status', () => {
    for (const sql of on('finance.finance_invoices')) expect(sql).not.toMatch(/(?<!payment_)status/);
  });

  it('compares the RFQ status enum as text', () => {
    for (const sql of on('public.outsource_requests')) {
      expect(sql).toContain('status::text');
      expect(sql).not.toContain('COALESCE(status');
    }
  });

  it('does not count finished incidents as open', () => {
    for (const sql of on('operations.incidents')) {
      for (const s of ['COMPLETED', 'CANCELLED', 'RESOLVED', 'CLOSED']) expect(sql).toContain(`'${s}'`);
    }
  });
});
