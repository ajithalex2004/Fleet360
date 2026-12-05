import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPLETED_JOB_LOCK_MESSAGE,
  isDriverJobCompleted,
  isDriverJobLockedForRole,
  isFsmTicketCompleted,
  isFsmVisitCompleted,
  isFsmVisitLockedForRole,
  isTenantAdminOverrideRole,
} from '@/lib/auth/completed-job-lock';
import { assertFsmJobEditable } from '@/lib/service-tickets/completed-job-guard';
import { WorkforceError } from '@/lib/service-tickets/workforce-db';
import {
  ABU_DHABI_TIMEZONE,
  ABU_DHABI_TZ_LABEL,
  formatAbuDhabiDateTime,
  formatAbuDhabiTime,
  formatAbuDhabiTimeRange,
  parseAbuDhabiDateTimeToIso,
} from '@/lib/time/abu-dhabi';
import { buildFsrEmailContent } from '@/lib/service-tickets/fsr-helpers';

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Completed-Job Edit Lock predicates & Tenant Admin override', () => {
  it('allows ONLY TENANT_ADMIN and SUPER_ADMIN to edit completed jobs', () => {
    expect(isTenantAdminOverrideRole('TENANT_ADMIN')).toBe(true);
    expect(isTenantAdminOverrideRole('tenant_admin')).toBe(true);
    expect(isTenantAdminOverrideRole('SUPER_ADMIN')).toBe(true);

    expect(isTenantAdminOverrideRole('FIELD_TECHNICIAN')).toBe(false);
    expect(isTenantAdminOverrideRole('DRIVER')).toBe(false);
    expect(isTenantAdminOverrideRole('FLEET_MANAGER')).toBe(false);
    expect(isTenantAdminOverrideRole('OPERATIONS_MANAGER')).toBe(false);
    expect(isTenantAdminOverrideRole('DISPATCHER')).toBe(false);
    expect(isTenantAdminOverrideRole('')).toBe(false);
    expect(isTenantAdminOverrideRole(null)).toBe(false);
    expect(isTenantAdminOverrideRole(undefined)).toBe(false);
  });

  it('locks completed FSM visits/tickets for technicians and non-admins, while keeping active visits editable', () => {
    expect(isFsmVisitCompleted('COMPLETED')).toBe(true);
    expect(isFsmVisitCompleted('CANCELLED')).toBe(true);
    expect(isFsmVisitCompleted('IN_PROGRESS')).toBe(false);

    expect(isFsmTicketCompleted('Completed')).toBe(true);
    expect(isFsmTicketCompleted('Closed')).toBe(true);
    expect(isFsmTicketCompleted('Resolved')).toBe(true);
    expect(isFsmTicketCompleted('In Progress')).toBe(false);

    // Technician blocked on completed visit or closed ticket
    expect(isFsmVisitLockedForRole('COMPLETED', 'In Progress', 'FIELD_TECHNICIAN')).toBe(true);
    expect(isFsmVisitLockedForRole('IN_PROGRESS', 'Closed', 'FIELD_TECHNICIAN')).toBe(true);
    expect(isFsmVisitLockedForRole('COMPLETED', 'Completed', 'DRIVER')).toBe(true);
    expect(isFsmVisitLockedForRole('COMPLETED', 'Completed', 'FLEET_MANAGER')).toBe(true);

    // Technician CAN edit active IN_PROGRESS visit
    expect(isFsmVisitLockedForRole('IN_PROGRESS', 'In Progress', 'FIELD_TECHNICIAN')).toBe(false);

    // ONLY Tenant Admin / Super Admin can edit completed jobs
    expect(isFsmVisitLockedForRole('COMPLETED', 'Completed', 'TENANT_ADMIN')).toBe(false);
    expect(isFsmVisitLockedForRole('COMPLETED', 'Closed', 'SUPER_ADMIN')).toBe(false);
  });

  it('locks completed Driver jobs for drivers and non-admins, while allowing TENANT_ADMIN override', () => {
    expect(isDriverJobCompleted('COMPLETED')).toBe(true);
    expect(isDriverJobCompleted('EMPTY_DEPOSITED')).toBe(true);
    expect(isDriverJobCompleted('FCL_DELIVERED')).toBe(true);
    expect(isDriverJobCompleted('MT_DELIVERED')).toBe(true);
    expect(isDriverJobCompleted('PLACED_AT_RAMP')).toBe(false);

    expect(isDriverJobLockedForRole('COMPLETED', 'DRIVER')).toBe(true);
    expect(isDriverJobLockedForRole('EMPTY_DEPOSITED', 'DRIVER')).toBe(true);
    expect(isDriverJobLockedForRole('COMPLETED', 'FIELD_TECHNICIAN')).toBe(true);
    expect(isDriverJobLockedForRole('PLACED_AT_RAMP', 'DRIVER')).toBe(false);

    expect(isDriverJobLockedForRole('COMPLETED', 'TENANT_ADMIN')).toBe(false);
    expect(isDriverJobLockedForRole('EMPTY_DEPOSITED', 'SUPER_ADMIN')).toBe(false);
  });

  it('assertFsmJobEditable rejects FIELD_TECHNICIAN with 403 on COMPLETED visit and allows TENANT_ADMIN', async () => {
    const visitId = '11111111-1111-4111-8111-111111111111';
    const ticketId = '22222222-2222-4222-8222-222222222222';
    const taskId = '33333333-3333-4333-8333-333333333333';

    const completedTx = {
      $queryRawUnsafe: async <T = unknown>(query: string): Promise<T> => {
        if (query.includes('FROM fsm_work_tasks')) {
          return [{ visit_id: visitId, ticket_id: ticketId }] as T;
        }
        if (query.includes('FROM fsm_work_visits')) {
          return [{ status: 'COMPLETED', ticket_id: ticketId }] as T;
        }
        if (query.includes('FROM service_tickets')) {
          return [{ status: 'Completed' }] as T;
        }
        return [] as T;
      },
    };

    await expect(
      assertFsmJobEditable(completedTx, 'tenant-1', {
        visitId,
        platformRole: 'FIELD_TECHNICIAN',
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: COMPLETED_JOB_LOCK_MESSAGE,
    });

    await expect(
      assertFsmJobEditable(completedTx, 'tenant-1', {
        taskId,
        platformRole: 'FIELD_TECHNICIAN',
      }),
    ).rejects.toBeInstanceOf(WorkforceError);

    // Tenant Admin & Super Admin can still edit completed jobs
    await expect(
      assertFsmJobEditable(completedTx, 'tenant-1', {
        visitId,
        platformRole: 'TENANT_ADMIN',
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertFsmJobEditable(completedTx, 'tenant-1', {
        visitId,
        platformRole: 'SUPER_ADMIN',
      }),
    ).resolves.toBeUndefined();
  });

  it('assertFsmJobEditable allows FIELD_TECHNICIAN on active IN_PROGRESS visits', async () => {
    const visitId = '44444444-4444-4444-8444-444444444444';
    const ticketId = '55555555-5555-4555-8555-555555555555';

    const activeTx = {
      $queryRawUnsafe: async <T = unknown>(query: string): Promise<T> => {
        if (query.includes('FROM fsm_work_visits')) {
          return [{ status: 'IN_PROGRESS', ticket_id: ticketId }] as T;
        }
        if (query.includes('FROM service_tickets')) {
          return [{ status: 'In Progress' }] as T;
        }
        return [] as T;
      },
    };

    await expect(
      assertFsmJobEditable(activeTx, 'tenant-1', {
        visitId,
        platformRole: 'FIELD_TECHNICIAN',
      }),
    ).resolves.toBeUndefined();
  });
});

describe('Abu Dhabi Time Zone (UTC+4:00 Only) formatting', () => {
  it('converts UTC timestamps accurately to UTC+4:00 including midnight date rollover', () => {
    expect(ABU_DHABI_TIMEZONE).toBe('Asia/Dubai');
    expect(ABU_DHABI_TZ_LABEL).toBe('UTC+4:00');

    expect(formatAbuDhabiTime('2026-12-05T10:15:30.000Z')).toBe('14:15 UTC+4:00');
    expect(formatAbuDhabiTime('2026-12-05T10:15:30.000Z', { includeSeconds: true })).toBe(
      '14:15:30 UTC+4:00',
    );
    expect(formatAbuDhabiTime('2026-12-05T10:15:30.000Z', { hour12: true })).toBe(
      '02:15 PM UTC+4:00',
    );

    // Midnight rollover: 22:30 UTC on Dec 5 = 02:30 UTC+4:00 on Dec 6
    expect(formatAbuDhabiTime('2026-12-05T22:30:00.000Z')).toBe('02:30 UTC+4:00');
    expect(formatAbuDhabiDateTime('2026-12-05T22:30:00.000Z')).toBe('2026-12-06 02:30 UTC+4:00');

    // Time range on same Abu Dhabi day
    expect(
      formatAbuDhabiTimeRange('2026-12-05T05:00:00.000Z', '2026-12-05T07:30:00.000Z'),
    ).toBe('2026-12-05 09:00 → 11:30 UTC+4:00');

    // Parsing Abu Dhabi input back to UTC ISO
    expect(parseAbuDhabiDateTimeToIso('2026-12-05', '14:00')).toBe('2026-12-05T10:00:00.000Z');
  });

  it('formats FSR email sign-off timestamps in UTC+4:00 and never bare UTC', () => {
    const email = buildFsrEmailContent({
      companyName: 'Fleet360 Facilities',
      reportNumber: 'FSR-2026-0001-ABC',
      ticketCode: 'WO-1001',
      ticketTitle: 'Chiller Repair',
      workPerformed: 'Replaced compressor relay and tested load.',
      customerSignerName: 'Omar',
      signedAt: '2026-12-05T08:45:00.000Z',
    });

    expect(email.text).toContain('2026-12-05 12:45 UTC+4:00');
    expect(email.html).toContain('2026-12-05 12:45 UTC+4:00');
    expect(email.text).not.toMatch(/\bUTC(?!\+4:00)/);
    expect(email.html).not.toMatch(/\bUTC(?!\+4:00)/);
  });
});

describe('Source regression guards: completed-job lock, Abu Dhabi UTC+4:00, and Driver Online on login', () => {
  it('enforces server-side completed-job lock on every FSM & Driver mutation route', () => {
    const fsmRoutes = [
      'src/app/api/service-tickets/visits/[id]/route.ts',
      'src/app/api/service-tickets/visits/[id]/transition/route.ts',
      'src/app/api/service-tickets/service-reports/route.ts',
      'src/app/api/service-tickets/tasks/route.ts',
      'src/app/api/service-tickets/checklists/runs/route.ts',
      'src/app/api/service-tickets/inventory/work-order-parts/route.ts',
      'src/app/api/service-tickets/[id]/attachments/route.ts',
    ];
    for (const rel of fsmRoutes) {
      expect(readSource(rel)).toContain('assertFsmJobEditable');
    }

    expect(readSource('src/app/api/service-tickets/[id]/route.ts')).toContain('isFsmTicketCompleted');
    expect(readSource('src/app/api/driver/jobs/[id]/status/route.ts')).toContain(
      'isDriverJobLockedForRole',
    );
  });

  it('renders completed-job lock banners and displays zero bare UTC labels in Technician & Driver apps', () => {
    const techSrc = readSource('src/app/technician-app/page.tsx');
    expect(techSrc).toContain('completed-job-lock-banner');
    expect(techSrc).toContain('formatAbuDhabiTime');
    expect(techSrc).not.toMatch(/\} UTC\b/);

    const driverTodaySrc = readSource('src/app/(driver)/driver-app/today/page.tsx');
    expect(driverTodaySrc).toContain('driver-completed-job-lock-banner');
    expect(driverTodaySrc).toContain('formatAbuDhabiTime');
    expect(driverTodaySrc).not.toContain(' GST`');
  });

  it('marks Driver Online immediately at login (password + biometric + client boot) with live GPS heartbeat', () => {
    expect(readSource('src/app/api/auth/login/route.ts')).toContain('recordDrayageDriverLogin');
    expect(readSource('src/lib/auth/biometric.ts')).toContain('recordDrayageDriverLogin');
    expect(readSource('src/app/api/driver-app/auth/vehicle-login/route.ts')).toContain(
      'recordDrayageDriverLogin',
    );
    expect(readSource('src/app/api/driver/jobs/[id]/status/route.ts')).toContain(
      "action === 'DRIVER_LOGIN'",
    );
    expect(readSource('src/contexts/DriverTrackingContext.tsx')).toContain(
      "action: 'DRIVER_LOGIN'",
    );
  });
});
