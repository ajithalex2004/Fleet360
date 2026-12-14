import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  EDITION_C_EXPANSION_PACKS,
  EDITION_C_MODULE_KEYS,
  PRODUCT_EDITIONS,
  getEditionModules,
  getExpansionPackApiPrefixes,
  getTenantEditionSummary,
  isEditionEnabled,
  isExpansionPackEnabled,
  toggleExpansionPackModules,
} from '@/lib/editions';
import { MODULE_BY_KEY, normalizeTenantModules } from '@/lib/modules';
import { FEATURES_BY_MODULE } from '@/lib/module-features';
import { moduleFromPath } from '@/lib/access-control';

const ROOT = process.cwd();

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.next', '.git', '.claude', 'dist'].includes(entry.name)) continue;
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Edition C GA — Legacy Cleanup & Zero mockData Guard', () => {
  it('has zero legacy mockData or localhost services/api files in src/', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/services/mockData.ts'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'src/services/api.ts'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'src/services/maintenance-api.ts'))).toBe(true);

    const srcFiles = walkSourceFiles(path.join(ROOT, 'src'));
    const mockNamedFiles = srcFiles.filter((f) => /mockData/i.test(path.basename(f)));
    expect(mockNamedFiles).toEqual([]);
  });

  it('has zero imports of mockData or legacy @/services/api anywhere in src/ or scripts/', () => {
    const files = [
      ...walkSourceFiles(path.join(ROOT, 'src')),
      ...walkSourceFiles(path.join(ROOT, 'scripts')),
    ];
    const offending: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (
        /from\s+['"][^'"]*services\/mockData['"]/.test(content) ||
        /from\s+['"]@\/services\/api['"]/.test(content)
      ) {
        offending.push(path.relative(ROOT, file).replace(/\\/g, '/'));
      }
    }
    expect(offending).toEqual([]);
  });

  it('has zero dead *_clean.tsx duplicate page files in src/app/', () => {
    const appFiles = walkSourceFiles(path.join(ROOT, 'src/app'));
    const duplicates = appFiles
      .filter((f) => /_clean\.(ts|tsx)$/.test(path.basename(f)))
      .map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));
    expect(duplicates).toEqual([]);
  });
});

describe('Edition C GA — Self-Contained Expansion Module Packaging', () => {
  it('packages all 6 self-contained Edition C expansion modules cleanly', () => {
    expect(EDITION_C_EXPANSION_PACKS.map((p) => p.id)).toEqual([
      'edition-c-fleet',
      'edition-c-workshop',
      'edition-c-rac',
      'edition-c-leasing',
      'edition-c-compliance',
      'edition-c-transit',
    ]);

    for (const pack of EDITION_C_EXPANSION_PACKS) {
      expect(pack.status).toBe('ga');
      expect(pack.modules.length).toBeGreaterThanOrEqual(1);
      for (const modKey of pack.modules) {
        const mod = MODULE_BY_KEY[modKey];
        expect(mod, `Module ${modKey} must exist in canonical MODULES registry`).toBeDefined();
        expect(mod.status).toBe('live');
        expect(FEATURES_BY_MODULE[modKey], `Feature flags must be registered for ${modKey}`).toBeDefined();
      }
      // Every expansion pack owns at least one real API prefix
      const prefixes = getExpansionPackApiPrefixes(pack.id);
      expect(prefixes.length, `Pack ${pack.id} must own API prefixes`).toBeGreaterThanOrEqual(1);
    }
  });

  it('maps every Edition C module API prefix accurately in moduleFromPath()', () => {
    expect(moduleFromPath('/api/fleet/vehicles')).toBe('fleet');
    expect(moduleFromPath('/api/telematics/connectors')).toBe('fleet');
    expect(moduleFromPath('/api/maintenance/sla-rules')).toBe('maintenance');
    expect(moduleFromPath('/api/maintenance-requests/123')).toBe('maintenance');
    expect(moduleFromPath('/api/work-orders')).toBe('maintenance');
    expect(moduleFromPath('/api/garages')).toBe('maintenance');
    expect(moduleFromPath('/api/rental/bookings')).toBe('rental');
    expect(moduleFromPath('/api/leasing/contracts')).toBe('leasing');
    expect(moduleFromPath('/api/compliance/salik')).toBe('compliance');
    expect(moduleFromPath('/api/documents')).toBe('compliance');
    expect(moduleFromPath('/api/bus-ops/schedules')).toBe('bus-ops');
    expect(moduleFromPath('/api/route-optimizer/run')).toBe('bus-ops');
    expect(moduleFromPath('/api/school-bus/students')).toBe('school-bus');
  });

  it('toggles individual Edition C expansion packs cleanly without side effects', () => {
    const start: string[] = ['fleet', 'finance'];
    const withRac = toggleExpansionPackModules(start, 'edition-c-rac', true);
    expect(withRac).toContain('rental');
    expect(withRac).toContain('fleet');
    expect(isExpansionPackEnabled('edition-c-rac', new Set(withRac))).toBe(true);
    expect(isExpansionPackEnabled('edition-c-leasing', new Set(withRac))).toBe(false);

    const withoutRac = toggleExpansionPackModules(withRac, 'edition-c-rac', false);
    expect(withoutRac).not.toContain('rental');
    expect(withoutRac).toContain('fleet');

    // Full Edition C module list normalizes cleanly for tenant_modules persistence
    const editionCMods = getEditionModules('edition-c-mobility');
    const normalized = normalizeTenantModules(editionCMods);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(isEditionEnabled('edition-c-mobility', new Set(normalized.modules))).toBe(true);
      const summary = getTenantEditionSummary(normalized.modules);
      expect(summary.activeEditions).toContain('edition-c-mobility');
      expect(summary.activeEditionCPacks).toHaveLength(EDITION_C_EXPANSION_PACKS.length);
    }

    // All 3 commercial editions have distinct codes and valid modules
    expect(PRODUCT_EDITIONS.map((e) => e.code)).toEqual(['EDITION_A', 'EDITION_B', 'EDITION_C']);
    expect(EDITION_C_MODULE_KEYS).toEqual(
      expect.arrayContaining(['fleet', 'driver-mgmt', 'maintenance', 'vendors', 'rental', 'leasing', 'compliance', 'bus-ops', 'school-bus']),
    );
  });
});

describe('Edition C GA — Zero ESLint Debt Lock', () => {
  it('keeps scripts/lint-baseline.json at 0 errors across all Edition C modules', () => {
    const baseline = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'scripts/lint-baseline.json'), 'utf8'),
    ) as { files: Record<string, Record<string, number>> };

    const editionCPatterns = [
      /^src\/(app\/\(app\)\/|app\/api\/|lib\/|components\/)(fleet|maintenance|rental|leasing|compliance|bus-ops|school-bus|rac-portal|leasing-portal|vendors)/,
      /^src\/services\//,
      /^src\/app\/(rac-portal|leasing-portal|operations\/dashboard)/,
    ];

    const violations = Object.keys(baseline.files)
      .map((f) => f.replace(/\\/g, '/'))
      .filter((f) => editionCPatterns.some((re) => re.test(f)));

    expect(
      violations,
      'Edition C modules must stay at 0 ESLint errors in scripts/lint-baseline.json',
    ).toEqual([]);
  });
});
