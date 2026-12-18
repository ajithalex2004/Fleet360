import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));

import { nextJournalNumber } from '@/lib/finance/journal-service';

const fakeDb = (count: number) => {
  const calls: unknown[][] = [];
  return {
    calls,
    $queryRawUnsafe: async <T,>(...args: unknown[]) => {
      calls.push(args);
      return [{ count: BigInt(count) }] as T;
    },
  };
};

describe('nextJournalNumber', () => {
  const at = new Date(2026, 8, 15); // September 2026

  it('numbers from the tenant’s own count for the month, with a random suffix', async () => {
    const db = fakeDb(11);
    const n = await nextJournalNumber(db, 'tenant-a', at);
    expect(n).toMatch(/^JE-202609-00012-[A-Z2-9]{4}$/);
    expect(db.calls[0].slice(1)).toEqual(['tenant-a', 'JE-202609-%']);
  });

  it('keeps two tenants at the same sequence from colliding', async () => {
    // Under RLS each tenant sees only its own rows, so both compute seq 1; the random suffix tells them apart.
    const numbers: string[] = [];
    for (let i = 0; i < 200; i++) numbers.push(await nextJournalNumber(fakeDb(0), `t${i}`, at));
    // Everyone gets the same sequence part...
    expect(new Set(numbers.map((n) => n.slice(0, 'JE-202609-00001'.length))).size).toBe(1);
    // ...and the suffix (32^4 ≈ 1M values) separates them. Among 200 draws one repeat is possible by chance
    // (~2%), which made the old "all 200 distinct" check flaky; several repeats would mean a broken suffix.
    expect(new Set(numbers).size).toBeGreaterThanOrEqual(198);
  });
});
