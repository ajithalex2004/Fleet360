import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  typeRows: [] as Array<Record<string, unknown>>,
  mappingRows: [] as Array<Record<string, unknown>>,
  ruleRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: unknown[]) => {
      db.queries.push({ sql, params });
      if (sql.includes('FROM service_types')) return db.typeRows;
      if (sql.includes('FROM service_module_mapping')) return db.mappingRows;
      if (sql.includes('FROM service_rules')) return db.ruleRows;
      return [];
    }),
  },
}));

vi.mock('@/lib/service-config/schema', () => ({
  ensureSeededForTenant: vi.fn(async () => undefined),
}));

vi.mock('@/lib/service-config/scopes-schema', () => ({
  ensureRootScope: vi.fn(async () => 'scope-root'),
  loadScopeChain: vi.fn(async (_tenantId: string, leafScopeId: string) =>
    leafScopeId === 'scope-branch'
      ? [
          { id: 'scope-branch', name: 'Dubai Branch', level: 'BRANCH', isRoot: false },
          { id: 'scope-root', name: 'Tenant Root', level: 'COMPANY', isRoot: true },
        ]
      : [{ id: 'scope-root', name: 'Tenant Root', level: 'COMPANY', isRoot: true }],
  ),
}));

import { loadServiceConfig, loadServiceConfigsBatch } from '@/lib/service-config/load';

const TENANT = '45eb28d1-5b53-47ef-8d94-c3adbaec06f2';

beforeEach(() => {
  db.queries = [];
  db.typeRows = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      tenant_id: TENANT,
      category_id: 'cat-1',
      key: 'HVAC_REPAIR',
      name: 'HVAC Repair',
      description: 'Cooling faults',
      icon: 'Wrench',
      tone: 'violet',
      default_priority: 'High',
      sort_order: 10,
      is_system: false,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      tenant_id: TENANT,
      category_id: 'cat-1',
      key: 'ELECTRICAL_FAULT',
      name: 'Electrical Fault',
      description: 'Power issues',
      icon: 'Zap',
      tone: 'amber',
      default_priority: 'Critical',
      sort_order: 20,
      is_system: false,
    },
  ];
  db.mappingRows = [
    {
      service_type_id: '11111111-1111-4111-8111-111111111111',
      linked_module: 'SERVICE_TICKETING',
      sub_module: 'FSM',
      workflow_engine_enabled: true,
      notification_engine_enabled: true,
      approval_engine_enabled: false,
      finance_engine_enabled: false,
      dispatch_engine_enabled: true,
    },
    {
      service_type_id: '22222222-2222-4222-8222-222222222222',
      linked_module: 'SERVICE_TICKETING',
      sub_module: 'FSM',
      workflow_engine_enabled: true,
      notification_engine_enabled: true,
      approval_engine_enabled: true,
      finance_engine_enabled: false,
      dispatch_engine_enabled: true,
    },
  ];
  db.ruleRows = [
    {
      service_type_id: '11111111-1111-4111-8111-111111111111',
      category: 'ticketing',
      scope_id: 'scope-root',
      rules: { ticketPrefix: 'HVC', priorityMatrix: { Low: 48, Medium: 12, High: 4, Critical: 2 } },
    },
    {
      service_type_id: '11111111-1111-4111-8111-111111111111',
      category: 'ticketing',
      scope_id: 'scope-branch',
      rules: { ticketPrefix: 'DXB-HVC', priorityMatrix: { Low: 24, Medium: 8, High: 2, Critical: 1 } },
    },
    {
      service_type_id: '22222222-2222-4222-8222-222222222222',
      category: 'approval',
      scope_id: 'scope-root',
      rules: { approvalRequired: true },
    },
  ];
});

describe('loadServiceConfigsBatch', () => {
  it('short-circuits with zero DB queries for an empty key list', async () => {
    const res = await loadServiceConfigsBatch(TENANT, []);
    expect(res.size).toBe(0);
    expect(db.queries).toHaveLength(0);
  });

  it('loads multiple service types in exactly 3 SQL queries (types + mappings + rules)', async () => {
    const res = await loadServiceConfigsBatch(TENANT, ['HVAC_REPAIR', 'ELECTRICAL_FAULT', 'HVAC_REPAIR']);
    expect(res.size).toBe(2);
    expect(db.queries).toHaveLength(3);
    expect(db.queries[0].sql).toContain('FROM service_types');
    expect(db.queries[1].sql).toContain('FROM service_module_mapping');
    expect(db.queries[2].sql).toContain('FROM service_rules');

    const hvac = res.get('HVAC_REPAIR')!;
    expect(hvac.type.name).toBe('HVAC Repair');
    expect(hvac.mapping?.linkedModule).toBe('SERVICE_TICKETING');
    expect(hvac.rules.ticketing.ticketPrefix).toBe('HVC');
    expect(hvac.configured.ticketing).toBe(true);
    expect(hvac.configured.approval).toBe(false);

    const elec = res.get('ELECTRICAL_FAULT')!;
    expect(elec.rules.approval.approvalRequired).toBe(true);
    expect(elec.configured.approval).toBe(true);
  });

  it('respects leaf-to-root scope inheritance precedence when a child scope overrides a category', async () => {
    const res = await loadServiceConfigsBatch(TENANT, ['HVAC_REPAIR'], 'scope-branch');
    const hvac = res.get('HVAC_REPAIR')!;
    expect(hvac.rules.ticketing.ticketPrefix).toBe('DXB-HVC');
    expect(hvac.rules.ticketing.priorityMatrix.High).toBe(2);
    expect(hvac.configuredAtScope.ticketing).toBe('scope-branch');
  });

  it('loadServiceConfig delegates to batch loader and returns null when key is absent', async () => {
    db.typeRows = [];
    const missing = await loadServiceConfig(TENANT, 'NON_EXISTENT');
    expect(missing).toBeNull();
    // Should stop right after service_types returns empty (no mapping/rules query)
    expect(db.queries).toHaveLength(1);
  });
});
