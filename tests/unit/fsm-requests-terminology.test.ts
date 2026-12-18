import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * Guard against regressions reintroducing user-facing "Ticket" / "Tickets"
 * terminology inside the Field Service Management (FSM) module.
 *
 * Internal routes (`/service-tickets`, `/api/service-tickets/...`), DB tables,
 * and module/permission keys remain unchanged for backward compatibility.
 */
describe('Field Service Management "Requests" terminology guard', () => {
  const FSM_UI_FILES = [
    'src/app/(app)/service-tickets/page.tsx',
    'src/app/(app)/service-tickets/[id]/page.tsx',
    'src/app/(app)/service-tickets/catalog/page.tsx',
    'src/app/(app)/service-tickets/checklists/page.tsx',
    'src/app/(app)/service-tickets/contracts/page.tsx',
    'src/app/(app)/service-tickets/csat/page.tsx',
    'src/app/(app)/service-tickets/dashboard/page.tsx',
    'src/app/(app)/service-tickets/dispatch/page.tsx',
    'src/app/(app)/service-tickets/inventory/page.tsx',
    'src/app/(app)/service-tickets/reports/page.tsx',
    'src/app/(app)/service-tickets/routes/page.tsx',
    'src/app/(app)/service-tickets/sla/page.tsx',
    'src/app/(app)/service-tickets/sla/config/page.tsx',
    'src/app/(app)/service-tickets/technicians/page.tsx',
    'src/app/(app)/service-tickets/components/assign-technician-modal.tsx',
    'src/app/(app)/service-tickets/components/context-drawer-360.tsx',
    'src/app/(app)/service-tickets/components/forward-ticket-modal.tsx',
    'src/app/(app)/service-tickets/components/fsm-executive-charts.tsx',
    'src/app/(app)/service-tickets/components/ticket-entitlement-card.tsx',
    'src/app/track-ticket/[token]/page.tsx',
  ];

  const FORBIDDEN_UI_PHRASES = [
    /Service Tickets/i,
    /Open Tickets/i,
    /Field Service Tickets/i,
    /Unscheduled Tickets/i,
    /Back to Tickets/i,
    /Tickets Desk/i,
    /Ticket Properties/i,
    /Forward Ticket/i,
    /Assign Ticket/i,
    /Escalate Ticket/i,
    /Open Ticket/i,
    /Ticket Filed/i,
  ];

  it('uses "Service Requests", "Open Requests", and "Field Service Requests" in FSM navigation and hub', () => {
    const navSrc = readSrc('src/lib/nav/modules.ts');
    expect(navSrc).toContain("label: 'Service Requests'");
    expect(navSrc).not.toContain("label: 'Service Tickets'");

    const dirSrc = readSrc('src/app/platform/modules-directory.ts');
    expect(dirSrc).toContain("label: 'Open Service Requests'");
    expect(dirSrc).not.toContain("label: 'Open Service Tickets'");

    const hubSrc = readSrc('src/app/(app)/service-tickets/page.tsx');
    expect(hubSrc).toContain("label: 'Open Requests'");
    expect(hubSrc).toContain("title: 'Field Service Requests'");
    expect(hubSrc).toContain("header: 'Request'");
    expect(hubSrc).toContain('label="Request type"');
  });

  it('contains none of the legacy user-facing Ticket labels across FSM UI pages & modals', () => {
    const violations: string[] = [];
    for (const rel of FSM_UI_FILES) {
      const content = readSrc(rel);
      for (const re of FORBIDDEN_UI_PHRASES) {
        if (re.test(content)) {
          violations.push(`${rel} matched ${re}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('uses "Request" labels in RBAC permissions, executive report sheets, and email alerts', () => {
    const perms = readSrc('src/lib/permissions.ts');
    expect(perms).toContain("label: 'View Service Requests'");
    expect(perms).not.toContain("label: 'View Service Tickets'");

    const exec = readSrc('src/lib/service-tickets/executive-analytics.ts');
    expect(exec).toContain("'Request ID'");
    expect(exec).toContain("'Total Requests'");
    expect(exec).toContain("'Requests Covered'");
    expect(exec).toContain("'Avg Cost / Request'");

    const mail = readSrc('src/lib/service-tickets/email-alerts.ts');
    expect(mail).toContain('Request Assigned');
    expect(mail).toContain("label: 'Request #'");
  });
});
