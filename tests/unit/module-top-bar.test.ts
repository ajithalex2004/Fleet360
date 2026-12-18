import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MODULE_CHROME_SEGMENTS, resolveModuleChrome } from '@/lib/nav/module-chrome';

const ROOT = process.cwd();
const APP_GROUP = path.join(ROOT, 'src', 'app', '(app)');

function filesUnder(dir: string, name: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, name));
    else if (entry.name === name) out.push(full);
  }
  return out;
}

describe('shared module top bar', () => {
  it('has a module name for every top-level module under src/app/(app)', () => {
    const modules = fs
      .readdirSync(APP_GROUP, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const missing = modules.filter((m) => !MODULE_CHROME_SEGMENTS.includes(m));
    expect(missing).toEqual([]);
  });

  it('resolves the module from the first URL segment', () => {
    expect(resolveModuleChrome('/logistics/drayage/assignment').moduleName).toBe('Logistics');
    expect(resolveModuleChrome('/service-tickets/sla').moduleName).toBe('Field Service Management');
    expect(resolveModuleChrome('/finance').moduleName).toBe('Finance & Billing');
    expect(resolveModuleChrome('/unknown-thing').moduleName).toBe('Fleet360');
    expect(resolveModuleChrome(null).moduleName).toBe('Fleet360');
  });

  it('is mounted once by AppShell, so no (app) layout renders its own copy', () => {
    const appShell = fs.readFileSync(path.join(ROOT, 'src/components/nav/AppShell.tsx'), 'utf8');
    expect(appShell).toMatch(/<PlatformHomeBar\b/);

    const doubles = filesUnder(APP_GROUP, 'layout.tsx')
      .concat(filesUnder(APP_GROUP, 'page.tsx'))
      .filter((f) => /<PlatformHomeBar\b/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    expect(doubles).toEqual([]);

    for (const shell of ['leasing/leasing-shell.tsx', 'incidents/incidents-shell.tsx', 'compliance/compliance-shell.tsx']) {
      const src = fs.readFileSync(path.join(ROOT, 'src/app', shell), 'utf8');
      expect(src).toContain('<AppShell>');
      expect(src).not.toMatch(/<PlatformHomeBar\b/);
    }
  });
});
