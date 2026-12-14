import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  PINNED_LAUNCHERS,
  PLATFORM_DIRECTORY,
  applyLivePlatformMetrics,
  resolvePinnedLaunchers,
} from '@/app/platform/modules-directory';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('GA Blocker 1 — Security & Release Governance', () => {
  it('disables cleartext HTTP traffic in Capacitor config and AndroidManifest', () => {
    const capConfig = read('capacitor.config.ts');
    expect(capConfig).toContain("androidScheme: 'https'");
    expect(capConfig).toContain('cleartext: false');
    expect(capConfig).not.toMatch(/cleartext:\s*true/);

    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    expect(manifest).not.toContain('android:usesCleartextTraffic="true"');
  });

  it('closes KNOWN-DRIFT-001: zero untracked prisma/raw/*.sql files and blocking CI drift guards', () => {
    const rawDir = path.join(ROOT, 'prisma', 'raw');
    const sqlFiles = fs.existsSync(rawDir)
      ? fs.readdirSync(rawDir).filter((f) => f.toLowerCase().endsWith('.sql'))
      : [];
    expect(sqlFiles).toEqual([]);

    const ciYml = read('.github/workflows/ci.yml');
    expect(ciYml).not.toContain('KNOWN-DRIFT-001');
    expect(ciYml).toContain('check-no-raw-sql-drift.mjs');

    const migSafetyYml = read('.github/workflows/migration-safety.yml');
    expect(migSafetyYml).toContain('check-fresh-db-schema-coverage.cjs');
    expect(migSafetyYml).toContain('check-no-raw-sql-drift.mjs');

    const enumMig = read(
      'prisma/migrations/20261214100000_raw_catchup_notification_event_enum/migration.sql',
    );
    expect(enumMig).toContain('TRIP_SCHEDULED');
    expect(enumMig).toContain('BOARDING_MISSED');

    const tablesMig = read(
      'prisma/migrations/20261214100100_raw_catchup_alerts_vehicle_positions_and_indexes/migration.sql',
    );
    expect(tablesMig).toContain('public.bus_ops_vehicle_positions');
    expect(tablesMig).toContain('ENABLE ROW LEVEL SECURITY');
    expect(tablesMig).toContain('uq_alerts_open_dedupe');
  });

  it('replaces static /platform showcase KPIs with honest defaults and live tenant metric overlays', () => {
    const dirSrc = read('src/app/platform/modules-directory.ts');
    for (const fake of ['1,420', '1,166', '3,420', 'AED 42k', '+AED 42.4k', '84 Trips', '89 Routes']) {
      expect(dirSrc, `modules-directory.ts must not hardcode showcase metric "${fake}"`).not.toContain(
        fake,
      );
    }

    const overlaid = applyLivePlatformMetrics(PLATFORM_DIRECTORY, {
      fleet: [
        { label: 'Total Fleet', value: '14' },
        { label: 'Ready for Dispatch', value: '11' },
      ],
    });
    const fleetEntry = overlaid.find((m) => m.id === 'fleet');
    expect(fleetEntry?.metrics).toEqual([
      { label: 'Total Fleet', value: '14' },
      { label: 'Ready for Dispatch', value: '11' },
    ]);

    const pins = resolvePinnedLaunchers(overlaid, {
      dispatch: '6 Trips · 11 Ready',
      drayage: '4 Active · 9 Boxes',
    });
    expect(pins[0].metricSummary).toBe('6 Trips · 11 Ready');
    expect(pins[1].metricSummary).toBe('4 Active · 9 Boxes');
    expect(pins[2].metricSummary).toBe(PINNED_LAUNCHERS[2].metricSummary);

    const apiSrc = read('src/app/api/platform/metrics/route.ts');
    expect(apiSrc).toContain('requireAuthorizedTenant');
    expect(apiSrc).toContain('withTenantRls');
    expect(apiSrc).toContain('tenant_id');
  });
});
