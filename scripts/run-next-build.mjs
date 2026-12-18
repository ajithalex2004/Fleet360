/**
 * Cross-platform Next.js production build runner.
 *
 * Ensures V8 has enough heap (`--max-old-space-size=6144`) when `NODE_OPTIONS`
 * does not already configure a heap cap (e.g. Railway Railpack V3 builds, where
 * Node defaults to ~4096 MB and OOMs during Next.js TypeScript verification across
 * 1,000+ routes). Callers that explicitly pass `--max-old-space-size` (such as
 * 7 GB GitHub Actions runners configured at 5632 MB) keep their configured limit.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const DEFAULT_HEAP_MB = 6144;
const existingNodeOptions = (process.env.NODE_OPTIONS ?? '').trim();
const hasHeapFlag = /--max-old-space-size(?:=|\s+)\d+/.test(existingNodeOptions);
const nextNodeOptions = hasHeapFlag
  ? existingNodeOptions
  : [existingNodeOptions, `--max-old-space-size=${DEFAULT_HEAP_MB}`].filter(Boolean).join(' ');

const require = createRequire(import.meta.url);
const nextBin = require.resolve('next/dist/bin/next');
const extraArgs = process.argv.slice(2);

const child = spawn(process.execPath, [nextBin, 'build', ...extraArgs], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_OPTIONS: nextNodeOptions,
  },
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on('error', (err) => {
  console.error('[run-next-build] Failed to launch Next.js build:', err);
  process.exit(1);
});
