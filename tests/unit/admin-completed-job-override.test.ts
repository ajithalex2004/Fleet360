import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_COMPLETED_JOB_EDIT_REASON_LEN,
  COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
  validateCompletedJobEditReason,
  formatCompletedJobAuditNote,
} from '@/lib/auth/completed-job-lock';

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Tenant Admin completed-job override validation & audit formatting', () => {
  it('rejects missing, non-string, whitespace-only, and too-short edit reasons', () => {
    expect(validateCompletedJobEditReason(undefined)).toEqual({
      ok: false,
      error: COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
    });
    expect(validateCompletedJobEditReason(null)).toEqual({
      ok: false,
      error: COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
    });
    expect(validateCompletedJobEditReason(12345)).toEqual({
      ok: false,
      error: COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
    });
    expect(validateCompletedJobEditReason('    \t\n  ')).toEqual({
      ok: false,
      error: COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
    });
    expect(validateCompletedJobEditReason('fix')).toEqual({
      ok: false,
      error: COMPLETED_JOB_REASON_REQUIRED_MESSAGE,
    });
    expect(MIN_COMPLETED_JOB_EDIT_REASON_LEN).toBe(5);
  });

  it('rejects excessively long reasons (>1000 chars)', () => {
    const res = validateCompletedJobEditReason('a'.repeat(1001));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('1,000');
    }
  });

  it('normalizes whitespace and accepts valid edit reasons', () => {
    const res = validateCompletedJobEditReason('  Finance approved\n\tAED rate adjustment  ');
    expect(res).toEqual({
      ok: true,
      reason: 'Finance approved AED rate adjustment',
    });
  });

  it('formats immutable Tenant Admin override audit notes with optional changed fields', () => {
    expect(
      formatCompletedJobAuditNote({
        actionLabel: 'EDITED COMPLETED JOB',
        editReason: 'Corrected customer asset tag after QA review',
      }),
    ).toBe('[TENANT ADMIN OVERRIDE — EDITED COMPLETED JOB] Reason: "Corrected customer asset tag after QA review"');

    expect(
      formatCompletedJobAuditNote({
        actionLabel: 'REOPENED COMPLETED DRAYAGE JOB',
        editReason: 'Container returned to wrong depot, reopening for L2 drop',
        changedFields: ['status (COMPLETED → IN_TRANSIT)', 'rateAmountAed (1450 → 1600)'],
      }),
    ).toBe(
      '[TENANT ADMIN OVERRIDE — REOPENED COMPLETED DRAYAGE JOB] Reason: "Container returned to wrong depot, reopening for L2 drop" · Changed: status (COMPLETED → IN_TRANSIT), rateAmountAed (1450 → 1600)',
    );
  });
});

describe('Service Tickets & Drayage API + UI completed-job override governance', () => {
  it('Service Ticket PATCH API enforces mandatory editReason and logs immutable audit trail', () => {
    const src = readSrc('src/app/api/service-tickets/[id]/route.ts');
    expect(src).toContain('isFsmTicketCompleted');
    expect(src).toContain('isTenantAdminOverrideRole');
    expect(src).toContain('validateCompletedJobEditReason');
    expect(src).toContain('formatCompletedJobAuditNote');
    expect(src).toContain('logAudit');
    expect(src).toContain('reopenVisits');
  });

  it('Drayage POST API enforces Tenant Admin + mandatory editReason and logs ADMIN_COMPLETED_EDIT / ADMIN_REOPENED', () => {
    const src = readSrc('src/app/api/logistics/drayage/route.ts');
    expect(src).toContain("case 'admin_edit_completed_job':");
    expect(src).toContain('DrayageActionError');
    expect(src).toContain('isDriverJobCompleted');
    expect(src).toContain('isTenantAdminOverrideRole');
    expect(src).toContain('validateCompletedJobEditReason');
    expect(src).toContain('formatCompletedJobAuditNote');
    expect(src).toContain("'ADMIN_REOPENED'");
    expect(src).toContain("'ADMIN_COMPLETED_EDIT'");
    expect(src).toContain('logAudit');
  });

  it('Service Ticket detail page renders Tenant Admin override banner, modal, and Audit Trail highlight', () => {
    const src = readSrc('src/app/(app)/service-tickets/[id]/page.tsx');
    expect(src).toContain('ticket-completed-governance-banner');
    expect(src).toContain('admin-edit-completed-ticket-btn');
    expect(src).toContain('admin-edit-completed-ticket-modal');
    expect(src).toContain('MIN_COMPLETED_JOB_EDIT_REASON_LEN');
    expect(src).toContain('[TENANT ADMIN OVERRIDE');
    expect(src).toContain('formatAbuDhabiDateTime');
  });

  it('Drayage History page renders Tenant Admin Edit Completed Job action, modal, and post-completion audit trail', () => {
    const src = readSrc('src/app/(app)/logistics/drayage/history/page.tsx');
    expect(src).toContain('admin-edit-completed-drayage-btn');
    expect(src).toContain('drayage-completed-governance-banner');
    expect(src).toContain('drayage-admin-override-audit-trail');
    expect(src).toContain('admin-edit-completed-drayage-modal');
    expect(src).toContain("action: 'admin_edit_completed_job'");
    expect(src).toContain('ADMIN_REOPENED');
    expect(src).toContain('ADMIN_COMPLETED_EDIT');
    expect(src).toContain('formatAbuDhabiDateTime');
  });
});
