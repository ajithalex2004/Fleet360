import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.next', 'out'].includes(entry.name)) continue;
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Deterministic self-hosted fonts (no next/font/google build flakes)', () => {
  it('has zero next/font/google imports anywhere in src/', () => {
    const srcDir = path.join(process.cwd(), 'src');
    const offenders: string[] = [];
    for (const file of walkTsFiles(srcDir)) {
      const text = fs.readFileSync(file, 'utf8');
      if (/from\s+['"]next\/font\/google['"]/.test(text)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('ships valid self-hosted .woff2 binaries in src/app/fonts/', () => {
    const fontsDir = path.join(process.cwd(), 'src', 'app', 'fonts');
    const required = [
      'archivo-latin-variable.woff2',
      'plus-jakarta-sans-latin-variable.woff2',
      'red-hat-mono-latin-500.woff2',
      'carlito-latin-400.woff2',
      'carlito-latin-700.woff2',
      'carlito-latin-400-italic.woff2',
      'carlito-latin-700-italic.woff2',
    ];
    for (const name of required) {
      const full = path.join(fontsDir, name);
      expect(fs.existsSync(full), `Missing font binary: ${name}`).toBe(true);
      const buf = fs.readFileSync(full);
      expect(buf.length).toBeGreaterThan(5_000);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
    }
  });
});
