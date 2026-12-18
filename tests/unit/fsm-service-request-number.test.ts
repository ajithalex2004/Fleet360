import { describe, it, expect, vi } from 'vitest';
import {
  formatServiceRequestNumber,
  requestCounterPeriod,
  nextServiceRequestNumber,
  peekServiceRequestNumber,
  customerCodeOf,
  isRequestChannel,
  isEntitlementType,
} from '@/lib/service-tickets/customer-context';

describe('FSM service request numbers (FSM-SRQ-YYMM-001)', () => {
  it('formats two-digit year, two-digit month, and zero-padded monthly sequence', () => {
    expect(formatServiceRequestNumber(2026, 12, 1)).toBe('FSM-SRQ-2612-001');
    expect(formatServiceRequestNumber(2026, 12, 2)).toBe('FSM-SRQ-2612-002');
    expect(formatServiceRequestNumber(2027, 1, 45)).toBe('FSM-SRQ-2701-045');
    expect(formatServiceRequestNumber(2027, 9, 999)).toBe('FSM-SRQ-2709-999');
  });

  it('keeps counting past 999 instead of truncating', () => {
    expect(formatServiceRequestNumber(2026, 12, 1000)).toBe('FSM-SRQ-2612-1000');
    expect(formatServiceRequestNumber(2026, 12, 12345)).toBe('FSM-SRQ-2612-12345');
  });

  it('derives the UAE (Asia/Dubai) monthly periodKey YYYYMM cleanly across midnight boundaries', () => {
    // 2026-12-31T21:00:00Z is 2027-01-01 01:00 in Asia/Dubai (UTC+4)
    expect(requestCounterPeriod(new Date('2026-12-31T21:00:00Z'))).toEqual({
      year: 2027,
      month: 1,
      periodKey: 202701,
    });
    expect(requestCounterPeriod(new Date('2026-12-08T04:40:00Z'))).toEqual({
      year: 2026,
      month: 12,
      periodKey: 202612,
    });
  });

  it('increments and peeks the monthly counter atomically without colliding with yearly rows', async () => {
    let seq = 0;
    const tx = {
      $queryRawUnsafe: vi.fn(async (sql: string, _tenantId: string, periodKey: number) => {
        expect(periodKey).toBe(202612);
        if (sql.includes('INSERT INTO service_request_counters')) {
          seq += 1;
          return [{ last_seq: seq }];
        }
        return seq > 0 ? [{ last_seq: seq }] : [];
      }),
    };
    const now = new Date('2026-12-08T05:00:00Z');
    expect(await peekServiceRequestNumber(tx as never, 'tenant-1', now)).toBe('FSM-SRQ-2612-001');
    expect(await nextServiceRequestNumber(tx as never, 'tenant-1', now)).toBe('FSM-SRQ-2612-001');
    expect(await peekServiceRequestNumber(tx as never, 'tenant-1', now)).toBe('FSM-SRQ-2612-002');
    expect(await nextServiceRequestNumber(tx as never, 'tenant-1', now)).toBe('FSM-SRQ-2612-002');
  });

  it('preserves hyphen separators in customer_code and falls back to part of the customer id when unset', () => {
    expect(customerCodeOf({ id: 'x', customer_code: ' EXL-CORP-BRJ-27001 ' })).toBe('EXL-CORP-BRJ-27001');
    expect(customerCodeOf({ id: 'x', customer_code: ' c-0012 ' })).toBe('C-0012');
    expect(customerCodeOf({ id: '3f2a9c1e-77aa-4bcd-9e0f-112233445566', customer_code: null })).toBe('C3F2A9C');
  });

  it('accepts only the known channels and entitlement types', () => {
    expect(isRequestChannel('CUSTOMER_PORTAL')).toBe(true);
    expect(isRequestChannel('FAX')).toBe(false);
    expect(isEntitlementType('AMC')).toBe(true);
    expect(isEntitlementType('FREE')).toBe(false);
  });
});
