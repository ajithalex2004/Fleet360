/**
 * Server-side multi-sheet XLSX & CSV serializer for Fleet360 FSM Executive Reports (PR 5).
 * Kept separate from executive-analytics.ts so the browser bundle never imports `xlsx`.
 */

import * as XLSX from 'xlsx';
import type { ExportTabularSheet } from './executive-analytics';

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function sanitizeXlsxCell(v: string | number | boolean | null): string | number | boolean {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && FORMULA_PREFIX_RE.test(v)) {
    return `'${v}`;
  }
  return v;
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  // Excel sheet names: max 31 chars, no : \ / ? * [ ]
  const base = name.replace(/[:\\/?*\[\]]/g, ' ').trim().slice(0, 28) || 'Sheet';
  let candidate = base;
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 25)} ${i++}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Builds a multi-sheet .xlsx workbook buffer from tabular sheets, with
 * auto-fitted column widths and Excel formula-injection neutralization.
 */
export function buildXlsxWorkbookBuffer(sheets: ExportTabularSheet[]): Buffer {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  for (const sheet of sheets) {
    const aoa: Array<Array<string | number | boolean>> = [
      sheet.headers.map((h) => sanitizeXlsxCell(h)),
      ...sheet.rows.map((row) => row.map((cell) => sanitizeXlsxCell(cell))),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Compute readable column widths (bounded 10..42 chars)
    ws['!cols'] = sheet.headers.map((h, colIdx) => {
      let maxLen = h.length;
      const sampleCount = Math.min(sheet.rows.length, 200);
      for (let r = 0; r < sampleCount; r++) {
        const val = sheet.rows[r]?.[colIdx];
        if (val !== null && val !== undefined) {
          maxLen = Math.max(maxLen, String(val).length);
        }
      }
      return { wch: Math.min(42, Math.max(10, maxLen + 3)) };
    });

    const sheetName = sanitizeSheetName(sheet.name, usedNames);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }

  const arr = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer | Uint8Array;
  return Buffer.isBuffer(arr) ? arr : Buffer.from(arr);
}
