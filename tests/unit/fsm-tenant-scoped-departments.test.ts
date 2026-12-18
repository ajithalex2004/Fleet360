import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import {
  buildTenantDepartments,
  listDepartments,
  normalizeDepartmentKey,
} from '@/lib/service-tickets/departments';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('FSM Tenant-Scoped Departments (Admin › Departments + Hierarchy)', () => {
  it('resolves ONLY the tenant own departments (e.g. EXL Solutions LLC) and never injects global Fleet/FM departments', () => {
    const resolved = buildTenantDepartments(
      [{ name: 'Operations', code: null, is_active: true }],
      [
        { name: 'Fleet Operations', code: 'FLT', is_active: true, region_name: 'Abu Dhabi' },
        { name: 'Transport & Logistics', code: 'TRANS', is_active: true, region_name: 'Abu Dhabi' },
        { name: 'Commercial & Rental', code: 'COMM', is_active: true, region_name: 'Abu Dhabi' },
      ],
    );

    expect(resolved.map((d) => ({ key: d.key, label: d.label }))).toEqual([
      { key: 'COMM', label: 'Commercial & Rental' },
      { key: 'FLT', label: 'Fleet Operations' },
      { key: 'OPERATIONS', label: 'Operations' },
      { key: 'TRANS', label: 'Transport & Logistics' },
    ]);

    const keys = resolved.map((d) => d.key);
    for (const forbidden of [
      'OPERATIONS_TRIAGE',
      'WORKSHOP_MAINTENANCE',
      'RECOVERY_DISPATCH',
      'SAFETY_COMPLIANCE',
      'CUSTOMER_SERVICE',
      'FACILITIES_CLEANING',
      'FM_HARD_SERVICES',
      'FM_SOFT_SERVICES',
      'FM_WORKPLACE',
      'FM_SECURITY_HSE',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it('deduplicates departments across multiple regions and merges Admin › Departments with Hierarchy', () => {
    const resolved = buildTenantDepartments(
      [{ name: 'Fleet Operations', code: null, is_active: false }],
      [
        { name: 'fleet operations', code: 'FLT', is_active: true, region_name: 'Dubai' },
        { name: 'Fleet Operations', code: 'FLT', is_active: true, region_name: 'Abu Dhabi' },
      ],
    );

    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      key: 'FLT',
      label: 'Fleet Operations',
      shortLabel: 'FLT',
      isActive: true,
    });
    expect(resolved[0].description).toContain('Dubai');
    expect(resolved[0].description).toContain('Abu Dhabi');
  });

  it('returns an empty list when a tenant has configured zero departments', () => {
    expect(buildTenantDepartments([], [])).toEqual([]);
  });

  it('normalizes arbitrary department names and codes into valid uppercase keys', () => {
    expect(normalizeDepartmentKey('FLT')).toBe('FLT');
    expect(normalizeDepartmentKey('Transport & Logistics')).toBe('TRANSPORT_LOGISTICS');
    expect(normalizeDepartmentKey('24x7 Dispatch')).toBe('DEPT_24X7_DISPATCH');
  });

  it('listDepartments queries only tenant_id-scoped rows and omits inactive departments by default', async () => {
    const TENANT_ID = '45eb28d1-5b53-47ef-8d94-c3adbaec06f2';
    const queryMock = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'd1', name: 'Operations', code: null, is_active: true },
        { id: 'd2', name: 'Archived Dept', code: 'ARC', is_active: false },
      ])
      .mockResolvedValueOnce([
        { id: 'h1', name: 'Fleet Operations', code: 'FLT', description: null, is_active: true, region_name: 'Abu Dhabi' },
      ]);

    const active = await listDepartments(TENANT_ID, { tx: { $queryRawUnsafe: queryMock } });
    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[0][1]).toBe(TENANT_ID);
    expect(queryMock.mock.calls[1][1]).toBe(TENANT_ID);
    expect(active.map((d) => d.label)).toEqual(['Fleet Operations', 'Operations']);
  });

  it('removes hardcoded TICKET_DEPARTMENTS initialization from FSM Workforce, Requests, and Forwarding UIs', () => {
    const techPage = read('src/app/(app)/service-tickets/technicians/page.tsx');
    expect(techPage).not.toContain('TICKET_DEPARTMENTS');

    const ticketsPage = read('src/app/(app)/service-tickets/page.tsx');
    expect(ticketsPage).not.toContain('TICKET_DEPARTMENTS');

    const forwardModal = read('src/app/(app)/service-tickets/components/forward-ticket-modal.tsx');
    expect(forwardModal).not.toContain('TICKET_DEPARTMENTS');

    const dispatchPage = read('src/app/(app)/service-tickets/dispatch/page.tsx');
    expect(dispatchPage).not.toContain('[{t.priority}]');
  });
});
