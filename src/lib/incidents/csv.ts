/** One CSV cell for Excel. Pure. */
export function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  // Leading = + - @ would run as a formula in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows as CSV, with a BOM so Arabic / accented names open correctly in Excel. Pure. */
export function toCsv(rows: ReadonlyArray<readonly unknown[]>): string {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}
