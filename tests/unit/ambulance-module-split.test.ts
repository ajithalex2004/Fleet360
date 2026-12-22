/**
 * tests/unit/ambulance-module-split.test.ts
 *
 * Ambulance Management ('ambulance-mgmt') split out of 'incidents':
 *  - registry: own module, owns /api/ambulance and the AMBULANCE account
 *    prefixes; the legacy 'ambulance' alias now points at it
 *  - permissions: appended to the catalogue (append-only claim bits); during
 *    the transition 'incidents' permissions also satisfy 'ambulance-mgmt'
 *    checks, in hasPermission(), the Go policy aliases and the UI, never the
 *    other way round
 *  - API policy: /api/ambulance/** (including the dispatch wrappers) needs
 *    ambulance-mgmt, not dispatch
 *  - tenants: 'incidents' grants 'ambulance-mgmt' only until the split
 *    migration's marker exists
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MODULE_BY_KEY, resolveModuleKey, PREFIX_TO_MODULE, LEGACY_MODULE_ALIASES } from '@/lib/modules';
import { moduleFromPath } from '@/lib/access-control';
import { ALL_PERMISSIONS, hasPermission } from '@/lib/permissions';
import { goPolicyDocument } from '@/lib/authz/go-policy';
import { decide } from '@/lib/authz/policy';
import { canOpenModule } from '@/lib/nav/module-visibility';
import { withAmbulanceGrandfather, AMBULANCE_SPLIT_MARKER } from '@/lib/ambulance-split';
import { MODULE_FEATURES } from '@/lib/module-features';

describe('registry', () => {
  it('has Ambulance Management as its own module owning /api/ambulance', () => {
    expect(MODULE_BY_KEY['ambulance-mgmt']).toMatchObject({ name: 'Ambulance Management', href: '/ambulance' });
    expect(MODULE_BY_KEY.incidents.apiPathPrefixes).toEqual(['/api/incidents']);
    expect(moduleFromPath('/api/ambulance/calls')).toBe('ambulance-mgmt');
    expect(moduleFromPath('/api/ambulance/dispatch/trigger')).toBe('ambulance-mgmt');
    expect(moduleFromPath('/api/incidents/abc')).toBe('incidents');
  });

  it('moves the legacy alias and the AMBULANCE account prefixes', () => {
    expect(LEGACY_MODULE_ALIASES.ambulance).toBe('ambulance-mgmt');
    expect(resolveModuleKey('ambulance')).toBe('ambulance-mgmt');
    expect(PREFIX_TO_MODULE['4600']).toBe('ambulance-mgmt');
    expect(PREFIX_TO_MODULE['5160']).toBe('ambulance-mgmt');
  });

  it('keeps the Emergency Response feature key, now owned by ambulance-mgmt', () => {
    const f = MODULE_FEATURES.find((x) => x.key === 'incidents.ambulance-dispatch');
    expect(f?.module).toBe('ambulance-mgmt');
  });
});

describe('permissions', () => {
  it('appends the six ambulance-mgmt permissions at the end of the catalogue', () => {
    const tail = ALL_PERMISSIONS.slice(-6).map((p) => `${p.module}:${p.action}:${p.resource}`);
    expect(tail).toEqual(['view', 'create', 'edit', 'delete', 'approve', 'export'].map((a) => `ambulance-mgmt:${a}:*`));
  });

  it("honours incidents permissions for ambulance-mgmt, but not the reverse", () => {
    expect(hasPermission(['incidents:view:*'], 'ambulance-mgmt', 'view')).toBe(true);
    expect(hasPermission(['incidents:*:*'], 'ambulance-mgmt', 'delete')).toBe(true);
    expect(hasPermission(['ambulance-mgmt:view:*'], 'incidents', 'view')).toBe(false);
    expect(hasPermission(['dispatch:*:*'], 'ambulance-mgmt', 'view')).toBe(false);
  });

  it('exports the same fallback to the Go policy', () => {
    const aliases = goPolicyDocument().moduleAliases['ambulance-mgmt'];
    expect(aliases).toEqual(expect.arrayContaining(['ambulance', 'incidents']));
    expect(goPolicyDocument().moduleAliases.incidents ?? []).not.toContain('ambulance');
  });

  it('lets the UI open the module with either permission set', () => {
    const viewer = (permissions: string[]) => ({ roleCode: 'DISPATCHER', enabledModules: ['ambulance-mgmt'], permissions });
    expect(canOpenModule('ambulance-mgmt', viewer(['incidents:view:*']))).toBe(true);
    expect(canOpenModule('ambulance-mgmt', viewer(['ambulance-mgmt:view:*']))).toBe(true);
    expect(canOpenModule('ambulance-mgmt', viewer(['dispatch:view:*']))).toBe(false);
    expect(canOpenModule('ambulance-mgmt', { ...viewer(['ambulance-mgmt:view:*']), enabledModules: ['incidents'] })).toBe(false);
  });
});

describe('API policy', () => {
  const subject = (permissions: string[]) => ({ role: 'DISPATCHER', tenantId: 't1', plan: 'ENTERPRISE', permissions });
  const allow = (pathname: string, method: string, permissions: string[]) =>
    decide({ pathname, method }, subject(permissions)).allow;

  it('requires ambulance-mgmt (or the transitional incidents fallback) for /api/ambulance', () => {
    expect(allow('/api/ambulance/calls', 'GET', ['ambulance-mgmt:view:*'])).toBe(true);
    expect(allow('/api/ambulance/calls', 'POST', ['ambulance-mgmt:create:*'])).toBe(true);
    expect(allow('/api/ambulance/calls', 'GET', ['incidents:view:*'])).toBe(true);
    expect(allow('/api/ambulance/calls', 'GET', ['fleet:view:*'])).toBe(false);
  });

  it('serves the ER board through ambulance-mgmt without the Dispatch module', () => {
    expect(allow('/api/ambulance/dispatch/jobs', 'GET', ['ambulance-mgmt:view:*'])).toBe(true);
    expect(allow('/api/ambulance/dispatch/trigger', 'POST', ['ambulance-mgmt:create:*'])).toBe(true);
    expect(allow('/api/dispatch/jobs', 'GET', ['ambulance-mgmt:view:*'])).toBe(false);
  });

  it('does not let ambulance-mgmt permissions into the incidents API', () => {
    expect(allow('/api/incidents', 'GET', ['ambulance-mgmt:view:*'])).toBe(false);
  });
});

describe('tenant grandfather rule', () => {
  it('adds ambulance-mgmt to incidents tenants only before the migration', () => {
    expect(withAmbulanceGrandfather(['incidents', 'fleet'], false)).toEqual(['incidents', 'fleet', 'ambulance-mgmt']);
    expect(withAmbulanceGrandfather(['incidents'], true)).toEqual(['incidents']);
    expect(withAmbulanceGrandfather(['fleet'], false)).toEqual(['fleet']);
    expect(withAmbulanceGrandfather(['incidents', 'ambulance-mgmt'], false)).toEqual(['incidents', 'ambulance-mgmt']);
  });
});

// ── tenantModulesFor with the migration marker ───────────────────────────────

const db = vi.hoisted(() => ({ marker: false }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRawUnsafe: async (sql: string, key: string) => {
      if (/FROM platform_settings/.test(sql) && key === 'module_split.ambulance_mgmt') return [{ n: db.marker ? 1 : 0 }];
      return []; // no saved module policies → registry defaults
    },
  },
}));
vi.mock('@/lib/plans', () => ({ listPlans: async () => [] }));

describe('tenantModulesFor', () => {
  beforeEach(async () => {
    const { _resetAmbulanceSplitCacheForTests } = await import('@/lib/module-policies');
    _resetAmbulanceSplitCacheForTests();
  });

  it('grants ambulance-mgmt to an incidents tenant until the marker exists', async () => {
    const { tenantModulesFor } = await import('@/lib/module-policies');
    db.marker = false;
    expect(await tenantModulesFor(['incidents'], 'ENTERPRISE')).toContain('ambulance-mgmt');
  });

  it('follows the stored rows once the migration has run', async () => {
    const { tenantModulesFor } = await import('@/lib/module-policies');
    db.marker = true;
    const mods = await tenantModulesFor(['incidents'], 'ENTERPRISE');
    expect(mods).toContain('incidents');
    expect(mods).not.toContain('ambulance-mgmt');
    expect(await tenantModulesFor(['incidents', 'ambulance-mgmt'], 'ENTERPRISE')).toContain('ambulance-mgmt');
    // The legacy key resolves to the new module.
    expect(await tenantModulesFor(['ambulance'], 'ENTERPRISE')).toContain('ambulance-mgmt');
  });

  it('uses the marker key the migration writes', () => {
    expect(AMBULANCE_SPLIT_MARKER).toBe('module_split.ambulance_mgmt');
  });
});
