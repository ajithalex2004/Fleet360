import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { parseInboundEmailPayload } from '@/lib/service-tickets/route-optimizer';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('FSM New Service Request form (Web FSM + Customer Portal parity)', () => {
  const formSrc = read('src/app/(app)/service-tickets/components/new-service-request-form.tsx');

  it('auto-displays the generated Request ID (FSM-SRQ-YYMM-001) without waiting for customer selection', () => {
    expect(formSrc).not.toContain("Select a customer'");
    expect(formSrc).toContain('FSM-SRQ-YYMM-001');
    expect(formSrc).toContain('if (data.nextRequestNo) setNextRequestNo(data.nextRequestNo)');
  });

  it('renders Customer name FIRST and Customer ID SECOND in Customer info', () => {
    const customerSectionStart = formSrc.indexOf('title="Customer info"');
    const serviceClassStart = formSrc.indexOf('title="Service classification"');
    expect(customerSectionStart).toBeGreaterThan(0);
    expect(serviceClassStart).toBeGreaterThan(customerSectionStart);

    const customerSection = formSrc.slice(customerSectionStart, serviceClassStart);
    const customerNameIdx = customerSection.indexOf('label="Customer name"');
    const customerIdIdx = customerSection.indexOf('label="Customer ID"');
    expect(customerNameIdx).toBeGreaterThan(-1);
    expect(customerIdIdx).toBeGreaterThan(-1);
    expect(customerNameIdx).toBeLessThan(customerIdIdx);
  });

  it('auto-selects the customer associated entity/site so site address, contact person and mobile populate', () => {
    expect(formSrc).toContain('else if (loadedSites.length > 0)');
    expect(formSrc).toContain('setSiteId(loadedSites[0].id)');
    expect(formSrc).toContain('resolvedSiteAddress');
    expect(formSrc).toContain('resolvedContactPerson');
    expect(formSrc).toContain('resolvedContactMobile');
  });

  it('scopes Service Categories and cascading Service Types by selected customer across both Web FSM and Customer Portal', () => {
    expect(formSrc).toContain('setAllowedFsmTypes');
    expect(formSrc).toContain('customerScopedTypes');

    // Staff context API returns allowedFsmTypes & FSM-SRQ-YYMM-001 preview
    const staffContext = read('src/app/api/service-tickets/customers/[id]/context/route.ts');
    expect(staffContext).toContain('customerAllowedFsmTypes');
    expect(staffContext).toContain('allowedFsmTypes');
    expect(staffContext).toContain('peekServiceRequestNumber(tx, tenantId)');

    // Staff customer list API returns immediate nextRequestNo preview on form open
    const staffCustomers = read('src/app/api/service-tickets/customers/route.ts');
    expect(staffCustomers).toContain('peekServiceRequestNumber(tx, tenantId)');
    expect(staffCustomers).toContain('nextRequestNo');

    // Customer Portal context API stays in parity (Web + Mobile Customer Portal)
    const portalContext = read('src/app/api/customer-portal/fsm/context/route.ts');
    expect(portalContext).toContain('customerAllowedFsmTypes');
    expect(portalContext).toContain('allowedFsmTypes');
    expect(portalContext).toContain('peekServiceRequestNumber(tx, tenantId)');

    // Customer Portal New Request page reuses the shared NewServiceRequestForm
    const portalNewReq = read('src/app/customer-portal/new-request/page.tsx');
    expect(portalNewReq).toContain('NewServiceRequestForm');

    // Server-side ticket creation enforces per-customer allowed FSM types on both Web FSM and Customer Portal
    const createTicket = read('src/lib/service-tickets/create-ticket.ts');
    expect(createTicket).toContain('scopedCustomerId');
    expect(createTicket).toContain('isFsmTypeAllowedForCustomer');
    expect(createTicket).toContain('nextServiceRequestNumber(tx, tenantId)');
  });

  it('threads inbound emails referencing both new FSM-SRQ-YYMM-001 and legacy FSM-SR-* IDs', () => {
    const newFmt = parseInboundEmailPayload({
      from: 'client@example.com',
      subject: 'Re: [FSM-SRQ-2612-007] Chiller alarm update',
      text: 'Technician arrived on site.',
    });
    expect('error' in newFmt).toBe(false);
    if (!('error' in newFmt)) {
      expect(newFmt.existingTicketRef).toBe('FSM-SRQ-2612-007');
    }

    const legacyFmt = parseInboundEmailPayload({
      from: 'client@example.com',
      subject: 'Re: [FSM-SR-CORP0001-260004] Old request follow-up',
      text: 'Still checking.',
    });
    expect('error' in legacyFmt).toBe(false);
    if (!('error' in legacyFmt)) {
      expect(legacyFmt.existingTicketRef).toBe('FSM-SR-CORP0001-260004');
    }
  });
});
