/**
 * The CNT job reference counter on a real database: jobs created at the same
 * time get different numbers, and a failed creation leaves no gap.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withPlatformAdmin, withTenantRls } from '@/lib/rls';
import { allocateDrayageJobCodes } from '@/lib/logistics/drayage/job-codes';

const hasDb = Boolean(process.env.TEST_DATABASE_URL);
const tenant = crypto.randomUUID();
const customer = crypto.randomUUID();
const createdAt = new Date('2027-01-01T00:00:00+04:00');

describe.skipIf(!hasDb)('drayage CNT job references', () => {
  beforeAll(async () => {
    await withPlatformAdmin(prisma, (tx) => tx.tenant.create({ data: { id: tenant, name: `DJR ${tenant}`, code: `DJR${tenant.slice(0, 8)}`, domain: `${tenant}.example.com`, isActive: true } }));
    await withTenantRls(prisma, tenant, (tx) => tx.$executeRawUnsafe(
      `INSERT INTO customers (id, tenant_id, customer_type, name_en, account_code, updated_at) VALUES ($1,$2,'CORPORATE','Maersk','mrsk-1',NOW())`, customer, tenant));
  }, 60_000);

  afterAll(async () => {
    await withPlatformAdmin(prisma, async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM logistics_document_sequences WHERE tenant_id = $1`, tenant);
      await tx.$executeRawUnsafe(`DELETE FROM customers WHERE tenant_id = $1`, tenant);
      await tx.tenant.deleteMany({ where: { id: tenant } });
    });
  });

  const allocate = (customerId: string | null, count: number, fail = false) =>
    withTenantRls(prisma, tenant, async (tx) => {
      const codes = await allocateDrayageJobCodes(tx as never, { tenantId: tenant, customerId, customerName: 'Gulf Agency', count, createdAt });
      if (fail) throw new Error('insert failed');
      return codes;
    });

  it('starts at 10001 and never gives a number twice', async () => {
    expect(await allocate(customer, 2)).toEqual(['CNT-MRSK1-27-10001', 'CNT-MRSK1-27-10002']);
    await expect(allocate(customer, 5, true)).rejects.toThrow('insert failed');
    expect(await allocate(null, 1)).toEqual(['CNT-GULF-27-10003']);

    const batches = await Promise.all([1, 2, 3, 4].map((n) => allocate(n % 2 ? customer : null, n)));
    const numbers = batches.flat().map((c) => Number(c.split('-')[3])).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 10 }, (_, i) => 10004 + i));
  });
});
