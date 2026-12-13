/**
 * Port & Drayage — Internal (not re-exported by the barrel): pure helpers shared across drayage modules.
 * Only for other ./drayage modules; callers import from @/lib/logistics/drayage-domain.
 */

export const COUPLED_PLACEMENT_STATUSES = new Set([
  'PLACED_AT_RAMP',
  'PLACED_AT_YARD',
  'REASSIGN_PLACED_AT_RAMP',
  'REASSIGN_PLACED_AT_YARD',
]);

export function parsePrebookedL2Token(notes: unknown): string | null {
  const m = /pre-booked:\s*([A-Z0-9][A-Z0-9_\-/]*)/i.exec(String(notes || ''));
  return m ? m[1].toUpperCase() : null;
}
