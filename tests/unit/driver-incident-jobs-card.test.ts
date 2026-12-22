/**
 * tests/unit/driver-incident-jobs-card.test.ts
 *
 * The driver app's Incident jobs card (src/components/driver/IncidentJobsCard.tsx):
 *  - every piece of text it shows has an Arabic and a Hindi translation
 *    (labels, stages, buttons, reasons, severities, built-in incident types)
 *  - the map link gives directions to the incident's GPS point, falling
 *    back to a search for the typed location
 *  - the incident type shows by name (the tenant's Arabic name in Arabic)
 *  - the APK's tracked copy of the Today page is identical to the web page
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { translateDriverText } from '@/lib/i18n/driver-app-i18n';
import { DELAY_REASONS, EXTERNAL_RESOURCES, REJECT_REASONS } from '@/lib/incidents/dispatch-lifecycle';
import { DRIVER_ACTIONS } from '@/lib/incidents/driver-actions';
import { BUILT_IN_TYPES } from '@/lib/incidents/types';
import { STAGE_LABEL, SEVERITY_LABEL, incidentMapUrl, incidentTypeLabel } from '@/components/driver/IncidentJobsCard';

const root = process.cwd();
const cardSource = fs.readFileSync(path.join(root, 'src/components/driver/IncidentJobsCard.tsx'), 'utf8');

describe('incident jobs card translations', () => {
  const literals = [...cardSource.matchAll(/\btr\('([^']+)'\)/g)].map((m) => m[1]);
  const shown = [
    ...literals,
    ...Object.values(STAGE_LABEL),
    ...Object.values(DRIVER_ACTIONS).map((a) => a.label),
    ...REJECT_REASONS, ...EXTERNAL_RESOURCES, ...DELAY_REASONS,
    ...Object.values(SEVERITY_LABEL),
    ...BUILT_IN_TYPES.map((t) => t.name),
  ];

  it('finds the card text it checks', () => {
    expect(literals).toEqual(expect.arrayContaining(['Incident jobs', 'Why are you rejecting this job?', 'Open in Maps']));
  });

  it.each(['ar', 'hi'] as const)('translates every string into %s', (lang) => {
    const missing = [...new Set(shown)].filter((t) => translateDriverText(t, lang) === t);
    expect(missing).toEqual([]);
  });
});

describe('incident jobs card helpers', () => {
  it('gives directions to the GPS point, else searches the typed location', () => {
    expect(incidentMapUrl({ latitude: 25.2, longitude: 55.27, location: 'E11' }))
      .toBe('https://www.google.com/maps/dir/?api=1&destination=25.2,55.27');
    expect(incidentMapUrl({ latitude: null, longitude: null, location: 'E11 Exit 32' }))
      .toBe('https://www.google.com/maps/search/?api=1&query=E11%20Exit%2032');
    expect(incidentMapUrl({ latitude: null, longitude: null, location: null })).toBeNull();
  });

  it('names the incident type in the driver’s language', () => {
    const tr = (t: string) => translateDriverText(t, 'hi');
    const job = { incident_type: 'BREAKDOWN', incident_type_name: 'Breakdown', incident_type_name_ar: 'عطل' };
    expect(incidentTypeLabel(job, 'ar', (t) => t)).toBe('عطل');
    expect(incidentTypeLabel(job, 'hi', tr)).toBe('ख़राबी');
    expect(incidentTypeLabel(job, 'en', (t) => t)).toBe('Breakdown');
    // A tenant's own type with no name sent: its code, readable.
    expect(incidentTypeLabel({ incident_type: 'DEBRIS_REMOVAL' }, 'en', (t) => t)).toBe('Debris removal');
  });
});

describe('driver APK sources', () => {
  it('keeps the tracked mobile-app Today page identical to the web page', () => {
    const web = fs.readFileSync(path.join(root, 'src/app/(driver)/driver-app/today/page.tsx'), 'utf8');
    const apk = fs.readFileSync(path.join(root, 'mobile-app/src/app/driver-app/today/page.tsx'), 'utf8');
    expect(apk === web).toBe(true);
  });
});
