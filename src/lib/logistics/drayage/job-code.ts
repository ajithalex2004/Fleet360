/**
 * Port & Drayage — Job Reference format. Pure: no database, no Node modules.
 *
 *   jobs created before 1 Jan 2027 (Dubai time):  DRY-L1-4939           L2: DRY-L2-4939
 *   jobs created from then on:                    CNT-MRSK-27-10001     L2: CNT-MRSK-27-10001-L2
 *
 * CNT, the customer's Account Code, the year, and one running number per tenant and year.
 * Existing jobs are never renamed, so every reader has to accept both.
 */
import { DRAYAGE_CNT_CODE_PREFIX, isDrayageL2Code } from '../drayage-driver-status';

export { isDrayageL2Code };

/** Jobs created at or after this moment get a CNT reference: midnight, 1 Jan 2027, in Dubai. */
export const DRAYAGE_CNT_CODE_CUTOVER = new Date('2027-01-01T00:00:00+04:00');
/** The counter's first number each year is one above this. */
export const DRAYAGE_CNT_SEQUENCE_BASE = 10000;
/** `doc_type` of the counter in logistics_document_sequences. */
export const DRAYAGE_JOB_DOC_TYPE = 'DRAYAGE_JOB';

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;

export function usesCntJobCode(createdAt: Date): boolean {
  return createdAt.getTime() >= DRAYAGE_CNT_CODE_CUTOVER.getTime();
}

/** Two-digit year in Dubai: 27 from 2026-12-31T20:00Z. */
export function drayageJobCodeYear(createdAt: Date): string {
  return String(new Date(createdAt.getTime() + DUBAI_OFFSET_MS).getUTCFullYear() % 100).padStart(2, '0');
}

const alphanumeric = (value: string | null | undefined) =>
  String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The Account Code (ACC-001 → ACC001), else the first 4 letters or digits of the name, else GEN. */
export function drayageJobCodePrefix(accountCode?: string | null, customerName?: string | null): string {
  return alphanumeric(accountCode) || alphanumeric(customerName).slice(0, 4) || 'GEN';
}

export function formatCntJobCode(prefix: string, year: string, sequence: number): string {
  return `${DRAYAGE_CNT_CODE_PREFIX}${prefix}-${year}-${sequence}`;
}

const isCntCode = (code: string) => code.toUpperCase().startsWith(DRAYAGE_CNT_CODE_PREFIX);

/** The code of the L2 created from this L1. */
export function drayageL2CodeFor(l1Code: string): string {
  if (isCntCode(l1Code)) return isDrayageL2Code(l1Code) ? l1Code : `${l1Code}-L2`;
  return l1Code.replace('L1', 'L2');
}

/** The code of the L1 this L2 was created from. */
export function drayageL1CodeFor(l2Code: string): string {
  if (isCntCode(l2Code)) return l2Code.replace(/-L2$/i, '');
  return l2Code.replace('L2', 'L1');
}
