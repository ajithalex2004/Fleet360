import { describe, it, expect, vi } from 'vitest';
import { resolveCanonicalUserForSession } from '@/lib/auth/biometric';
import type { TxClient } from '@/lib/rls';

const TENANT = '11111111-1111-4111-8111-111111111111';
const DRIVER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const session = { userId: DRIVER, tenantId: TENANT, role: 'DRIVER', plan: 'DRIVER' };
const linkedUser = { id: USER, email: 'driver@example.test', isActive: true };

function fakeTx(driverRows: unknown[]) {
  const queryRaw = vi.fn<[TemplateStringsArray, ...unknown[]], Promise<unknown[]>>(async () => driverRows);
  const findUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
    where.id === USER ? linkedUser : null,
  );
  const findFirst = vi.fn(async () => linkedUser);
  const tx = { $queryRaw: queryRaw, user: { findUnique, findFirst } } as unknown as TxClient;
  return { tx, queryRaw, findFirst };
}

describe('resolveCanonicalUserForSession with a driver session', () => {
  it('compares the text drivers columns as text, never with a uuid cast', async () => {
    const { tx, queryRaw } = fakeTx([]);
    expect(await resolveCanonicalUserForSession(tx, session)).toBeNull();

    const [sql, ...values] = queryRaw.mock.calls[0];
    const text = sql.join('?').replace(/\s+/g, ' ');
    expect(text).not.toMatch(/::uuid/i);
    expect(text).toContain('WHERE id::text = ? AND tenant_id::text = ?');
    expect(text).toContain('deleted_at IS NULL');
    expect(values).toEqual([DRIVER, TENANT]);
  });

  it('returns the user linked to the driver profile', async () => {
    const { tx, findFirst } = fakeTx([{ user_id: USER, email: null, employee_id: null }]);
    expect(await resolveCanonicalUserForSession(tx, session)).toEqual(linkedUser);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('falls back to the driver email, only among active members of the tenant', async () => {
    const { tx, findFirst } = fakeTx([
      { user_id: null, email: ' Driver@Example.test ', employee_id: null },
    ]);
    expect(await resolveCanonicalUserForSession(tx, session)).toEqual(linkedUser);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ email: { equals: 'driver@example.test', mode: 'insensitive' } }],
          userTenants: { some: { tenantId: TENANT, isActive: true } },
        },
      }),
    );
  });
});
