#!/usr/bin/env node
/**
 * scripts/check-no-raw-sql-drift.mjs
 *
 * Enforces closure of KNOWN-DRIFT-001:
 * Every database schema change MUST live in `prisma/migrations/<timestamp>_<name>/migration.sql`.
 * Out-of-band raw SQL files under `prisma/raw/` are forbidden so production and
 * fresh-install schemas can never diverge again.
 */

import fs from 'fs';
import path from 'path';

const rawDir = path.join(process.cwd(), 'prisma', 'raw');

if (!fs.existsSync(rawDir)) {
  console.log('✅ Raw-SQL drift guard passed: prisma/raw/ does not exist.');
  process.exit(0);
}

const sqlFiles = fs
  .readdirSync(rawDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.sql'))
  .map((entry) => entry.name)
  .sort();

if (sqlFiles.length > 0) {
  console.error('❌ KNOWN-DRIFT-001 violation: found untracked raw SQL file(s) in prisma/raw/:');
  for (const f of sqlFiles) {
    console.error(`   - prisma/raw/${f}`);
  }
  console.error(
    '\nMove schema changes into an additive, idempotent Prisma migration under prisma/migrations/<timestamp>_<name>/migration.sql.',
  );
  process.exit(1);
}

console.log('✅ Raw-SQL drift guard passed: 0 untracked .sql files in prisma/raw/.');
