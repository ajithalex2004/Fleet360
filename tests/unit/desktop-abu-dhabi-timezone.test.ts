import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ABU_DHABI_OFFSET_MINUTES,
  formatAbuDhabiIsoDate,
  formatAbuDhabiDateTimeLocalInput,
  parseAbuDhabiDateTimeLocalToIso,
} from '@/lib/time/abu-dhabi';
import { resolveLocation } from '@/lib/telematics/location-resolver';

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Abu Dhabi UTC+4:00 desktop portal helpers', () => {
  it('exposes fixed +240 min offset and converts UTC rollover dates to Abu Dhabi calendar day', () => {
    expect(ABU_DHABI_OFFSET_MINUTES).toBe(240);
    // 2026-12-05 21:30 UTC == 2026-12-06 01:30 UTC+4:00
    expect(formatAbuDhabiIsoDate('2026-12-05T21:30:00.000Z')).toBe('2026-12-06');
    expect(formatAbuDhabiIsoDate('2026-12-05T19:59:59.000Z')).toBe('2026-12-05');
  });

  it('round-trips datetime-local inputs strictly in Abu Dhabi UTC+4:00', () => {
    const iso = '2026-12-05T06:15:00.000Z';
    const localVal = formatAbuDhabiDateTimeLocalInput(iso);
    expect(localVal).toBe('2026-12-05T10:15');
    expect(parseAbuDhabiDateTimeLocalToIso(localVal)).toBe(iso);
    // Passes through explicit offsets unchanged
    expect(parseAbuDhabiDateTimeLocalToIso('2026-12-05T10:15:00+04:00')).toBe(iso);
  });

  it('telematics location resolver stamps pings strictly in Abu Dhabi UTC+4:00', () => {
    const resolved = resolveLocation(24.4587, 54.3838, '2026-12-05T06:15:30.000Z');
    expect(resolved).not.toBeNull();
    expect(resolved?.timeFormatted).toBe('10:15:30 AM UTC+4:00');
    expect(resolved?.dateFormatted).toContain('2026');
  });
});

describe('Desktop Admin Portals strictly use Abu Dhabi UTC+4:00 formatting', () => {
  const SWEPT_PORTALS = [
    'src/app/(app)/fleet/telematics/page.tsx',
    'src/components/shared/FleetLiveMap.tsx',
    'src/lib/telematics/location-resolver.ts',
    'src/app/(app)/service-tickets/dispatch/page.tsx',
    'src/app/(app)/service-tickets/routes/page.tsx',
    'src/app/(app)/service-tickets/components/ticket-field-execution-panel.tsx',
    'src/app/(app)/service-tickets/components/context-drawer-360.tsx',
    'src/app/(app)/service-tickets/technicians/page.tsx',
    'src/app/(app)/service-tickets/inventory/page.tsx',
    'src/app/(app)/service-tickets/sla/config/page.tsx',
    'src/app/(app)/service-tickets/csat/page.tsx',
    'src/app/(app)/logistics/page.tsx',
    'src/app/(app)/logistics/control-tower/page.tsx',
    'src/app/(app)/logistics/dispatch/page.tsx',
    'src/app/(app)/logistics/tracking/page.tsx',
    'src/app/(app)/logistics/customer-tracking/page.tsx',
    'src/app/(app)/logistics/analytics/page.tsx',
    'src/app/(app)/logistics/shipping-requests/page.tsx',
    'src/app/(app)/logistics/marketplace/page.tsx',
    'src/app/(app)/logistics/trips/page.tsx',
    'src/app/(app)/logistics/quotes/page.tsx',
    'src/app/(app)/logistics/drivers/page.tsx',
    'src/app/(app)/logistics/vehicles/page.tsx',
    'src/app/(app)/logistics/drayage/page.tsx',
    'src/components/logistics/drayage/assignment/ChainJobsModal.tsx',
    'src/components/logistics/drayage/assignment/MergeJobsModal.tsx',
    'src/components/logistics/drayage/assignment/UrgentDemurragePanel.tsx',
    'src/app/(app)/logistics/drayage/tracking/page.tsx',
    'src/app/(app)/logistics/drayage/payments/page.tsx',
    'src/app/(app)/logistics/drayage/portal/page.tsx',
    'src/app/(app)/logistics/drayage/containers/page.tsx',
    'src/app/(app)/logistics/drayage/reports/page.tsx',
    'src/app/(app)/logistics/drayage/analytics/page.tsx',
    'src/components/logistics/drayage/DrayageCorridorLiveMap.tsx',
  ];

  it('imports shared Abu Dhabi UTC+4:00 helpers across all swept desktop portals', () => {
    for (const rel of SWEPT_PORTALS) {
      const src = readSrc(rel);
      expect(src, `${rel} should import @/lib/time/abu-dhabi`).toContain('@/lib/time/abu-dhabi');
      expect(src, `${rel} should not call raw toLocaleTimeString`).not.toMatch(/\.toLocaleTimeString\s*\(/);
      expect(src, `${rel} should not call raw toLocaleDateString`).not.toMatch(/\.toLocaleDateString\s*\(/);
    }
  });

  it('Dispatch Board and Routes planner do not use browser getTimezoneOffset or bare UTC slice(11,16)', () => {
    const dispatchSrc = readSrc('src/app/(app)/service-tickets/dispatch/page.tsx');
    expect(dispatchSrc).not.toContain('getTimezoneOffset');
    expect(dispatchSrc).toContain('ABU_DHABI_OFFSET_MINUTES');
    expect(dispatchSrc).toContain('parseAbuDhabiDateTimeLocalToIso');

    const routesSrc = readSrc('src/app/(app)/service-tickets/routes/page.tsx');
    expect(routesSrc).not.toContain('.toISOString().slice(11, 16)');
    expect(routesSrc).toContain('formatAbuDhabiTime');
  });
});
