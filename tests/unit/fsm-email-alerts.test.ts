import { describe, expect, it, vi } from 'vitest';
import {
  collectValidEmails,
  escapeHtml,
  formatDubaiWindow,
  sendRequestConfirmationEmail,
  sendTicketAssignmentAlertEmail,
  sendVisitAssignmentAlertEmail,
} from '@/lib/service-tickets/email-alerts';
import type { FsmWorkVisit } from '@/lib/service-tickets/dispatch';

function makeVisit(overrides: Partial<FsmWorkVisit> = {}): FsmWorkVisit {
  const visitId = '06d03cf8-e902-4b38-8028-ce7c793901c4';
  return {
    id: visitId,
    tenantId: '35ad69c6-0451-4210-8ec3-01472c902e15',
    ticketId: '0c51f0f2-bca2-4ce2-a69d-4c193d0f7663',
    ticketReadableId: 'FSM-2026-0001',
    ticketTitle: 'Chiller Unit #2 Preventive Maintenance',
    ticketType: 'FM_HVAC',
    ticketPriority: 'High',
    ticketStatus: 'In Progress',
    ticketDepartment: 'HVAC',
    siteId: null,
    siteName: 'Al Quoz Plant #2',
    siteAddress: 'Al Quoz Industrial Area 3, Dubai',
    siteLat: null,
    siteLng: null,
    visitNumber: 1,
    teamId: null,
    teamName: null,
    status: 'DISPATCHED',
    scheduledStartAt: '2026-12-02T05:00:00.000Z',
    scheduledEndAt: '2026-12-02T07:00:00.000Z',
    arrivalWindowStart: null,
    arrivalWindowEnd: null,
    estimatedDurationMins: 120,
    actualTravelMins: 0,
    actualWorkMins: 0,
    enRouteAt: null,
    arrivedAt: null,
    startedAt: null,
    completedAt: null,
    checkinLat: null,
    checkinLng: null,
    checkinDistanceM: null,
    geofenceOverrideReason: null,
    scannedAssetTag: null,
    resolutionSummary: null,
    incompleteReason: null,
    dispatchNotes: 'Bring spare temperature probe & HEPA intake filter.',
    crew: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        visitId,
        technicianId: '65716900-d695-4893-9323-343aa4f82fcd',
        employeeCode: 'TECH-001',
        fullName: 'Alex',
        email: 'alex@exlsolutions.ae',
        availabilityStatus: 'AVAILABLE',
        role: 'LEAD',
        acknowledgedAt: null,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        visitId,
        technicianId: '77777777-1111-4222-8333-444444444444',
        employeeCode: 'TECH-002',
        fullName: 'Tariq Al Mansoori',
        email: 'tariq.tech@exlsolutions.ae',
        availabilityStatus: 'AVAILABLE',
        role: 'HELPER',
        acknowledgedAt: null,
      },
    ],
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('FSM email alerts helpers', () => {
  it('collectValidEmails deduplicates case-insensitively, skips malformed/no-reply, and respects exclude', () => {
    const out = collectValidEmails(
      [
        ' Alex@ExlSolutions.ae ',
        'alex@exlsolutions.ae',
        'noreply@vendor.com',
        'no-reply@example.com',
        'mailer-daemon@mail.local',
        'not-an-email',
        '',
        null,
        undefined,
        'info@stsae.com',
        'ops@exlsolutions.ae',
      ],
      ['OPS@exlsolutions.ae'],
    );
    expect(out).toEqual(['Alex@ExlSolutions.ae', 'info@stsae.com']);
  });

  it('escapeHtml neutralizes HTML special characters', () => {
    expect(escapeHtml(`<script>alert("x&'y")</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;',
    );
  });

  it('formatDubaiWindow renders same-day and multi-day windows in UAE time', () => {
    // 05:00Z -> 09:00 UAE (UTC+4), 07:00Z -> 11:00 UAE
    const sameDay = formatDubaiWindow('2026-12-02T05:00:00.000Z', '2026-12-02T07:00:00.000Z');
    expect(sameDay).toContain('09:00');
    expect(sameDay).toContain('11:00');
    expect(sameDay).toContain('(UAE)');

    // 22:00Z Dec 2 -> 02:00 UAE Dec 3; 02:00Z Dec 4 -> 06:00 UAE Dec 4
    const multiDay = formatDubaiWindow('2026-12-02T22:00:00.000Z', '2026-12-04T02:00:00.000Z');
    expect(multiDay).toContain('03 Dec 2026');
    expect(multiDay).toContain('04 Dec 2026');
  });
});

describe('sendRequestConfirmationEmail', () => {
  it('sends branded HTML + text confirmation and escapes untrusted fields', async () => {
    const sendEmailFn = vi.fn().mockResolvedValue({ sent: true, messageId: 'msg-1' });

    const res = await sendRequestConfirmationEmail(
      {
        readableId: 'FSM-SR-EXL-260004',
        title: 'Chiller <Alarm> & Leak',
        serviceTypeName: 'HVAC Preventive Maintenance',
        priority: 'High',
        status: 'Pending',
        requestChannel: 'EMAIL',
        assignedDepartment: 'FACILITIES_HVAC',
        requestorName: 'Alex <Ops>',
        slaTargetHours: 4,
        recipientEmails: ['alex@exlsolutions.ae', 'ALEX@exlsolutions.ae'],
      },
      { sendEmailFn, appUrl: 'https://fleet360.ae' },
    );

    expect(res).toEqual({
      attempted: true,
      sent: true,
      recipients: ['alex@exlsolutions.ae'],
      reason: undefined,
    });
    expect(sendEmailFn).toHaveBeenCalledTimes(1);
    const payload = sendEmailFn.mock.calls[0][0];
    expect(payload.to).toEqual(['alex@exlsolutions.ae']);
    expect(payload.subject).toContain('Request Confirmed');
    expect(payload.subject).toContain('FSM-SR-EXL-260004');
    expect(payload.html).toContain('Chiller &lt;Alarm&gt; &amp; Leak');
    expect(payload.html).toContain('Inbound Email');
    expect(payload.html).toContain('4 hour(s)');
    expect(payload.html).toContain('https://fleet360.ae/service-tickets');
    expect(payload.text).toContain('FSM-SR-EXL-260004');
  });

  it('displays Customer Portal cleanly for CUSTOMER_PORTAL channel and handles empty recipients safely', async () => {
    const sendEmailFn = vi.fn().mockResolvedValue({ sent: true });

    const skipped = await sendRequestConfirmationEmail(
      {
        readableId: 'TKT-1',
        title: 'No email test',
        serviceTypeName: 'Maintenance',
        priority: 'Low',
        status: 'Pending',
        recipientEmails: ['noreply@foo.com', null],
      },
      { sendEmailFn },
    );
    expect(skipped).toEqual({ attempted: false, sent: false, recipients: [], reason: 'no_recipient' });
    expect(sendEmailFn).not.toHaveBeenCalled();

    await sendRequestConfirmationEmail(
      {
        readableId: 'TKT-2',
        title: 'Portal request',
        serviceTypeName: 'HVAC',
        priority: 'Medium',
        status: 'Pending',
        requestChannel: 'CUSTOMER_PORTAL',
        recipientEmails: ['info@stsae.com'],
      },
      { sendEmailFn },
    );
    expect(sendEmailFn.mock.calls[0][0].html).toContain('Customer Portal');
  });

  it('swallows transport exceptions and reports send_error cleanly', async () => {
    const sendEmailFn = vi.fn().mockRejectedValue(new Error('SMTP timeout'));
    const res = await sendRequestConfirmationEmail(
      {
        readableId: 'TKT-ERR',
        title: 'Timeout check',
        serviceTypeName: 'HVAC',
        priority: 'High',
        status: 'Pending',
        recipientEmails: ['alex@exlsolutions.ae'],
      },
      { sendEmailFn },
    );
    expect(res).toEqual({
      attempted: true,
      sent: false,
      recipients: ['alex@exlsolutions.ae'],
      reason: 'SMTP timeout',
    });
  });
});

describe('sendTicketAssignmentAlertEmail', () => {
  it('alerts technician with Technician App CTA and sends separate notice to customer without duplicating technician', async () => {
    const sendEmailFn = vi.fn().mockResolvedValue({ sent: true });

    const res = await sendTicketAssignmentAlertEmail(
      {
        readableId: 'FSM-2026-0009',
        title: 'Electrical Panel Thermal Fault',
        serviceTypeName: 'Electrical Repair',
        priority: 'Critical',
        status: 'In Progress',
        assignedDepartment: 'ELECTRICAL',
        assigneeEmail: 'tariq.tech@exlsolutions.ae',
        assigneeName: 'Tariq Al Mansoori',
        customerEmails: ['info@stsae.com', 'tariq.tech@exlsolutions.ae'],
      },
      { sendEmailFn, appUrl: 'https://fleet360.ae' },
    );

    expect(res.technician.sent).toBe(true);
    expect(res.technician.recipients).toEqual(['tariq.tech@exlsolutions.ae']);
    expect(res.customer.sent).toBe(true);
    expect(res.customer.recipients).toEqual(['info@stsae.com']);
    expect(sendEmailFn).toHaveBeenCalledTimes(2);

    const techMail = sendEmailFn.mock.calls[0][0];
    expect(techMail.subject).toContain('Request Assigned');
    expect(techMail.html).toContain('https://fleet360.ae/technician-app');
    expect(techMail.html).toContain('Hi Tariq Al Mansoori');

    const custMail = sendEmailFn.mock.calls[1][0];
    expect(custMail.subject).toContain('Technician Assigned');
    expect(custMail.html).toContain('Tariq Al Mansoori');
  });
});

describe('sendVisitAssignmentAlertEmail', () => {
  it('notifies all assigned crew members and sends a deduplicated visit notice to customer', async () => {
    const sendEmailFn = vi.fn().mockResolvedValue({ sent: true });
    const visit = makeVisit();

    const res = await sendVisitAssignmentAlertEmail(
      {
        visit,
        isReschedule: false,
        customerEmails: ['info@stsae.com', 'alex@exlsolutions.ae'],
      },
      { sendEmailFn, appUrl: 'https://fleet360.ae' },
    );

    expect(res.crew.sent).toBe(true);
    expect(res.crew.recipients).toEqual(['alex@exlsolutions.ae', 'tariq.tech@exlsolutions.ae']);
    expect(res.customer.sent).toBe(true);
    expect(res.customer.recipients).toEqual(['info@stsae.com']);

    const crewMail = sendEmailFn.mock.calls[0][0];
    expect(crewMail.subject).toContain('Visit Assigned');
    expect(crewMail.subject).toContain('FSM-2026-0001 Visit #1');
    expect(crewMail.html).toContain('Open Job Details in Technician App');
    expect(crewMail.html).toContain('Alex (LEAD), Tariq Al Mansoori (HELPER)');

    const custMail = sendEmailFn.mock.calls[1][0];
    expect(custMail.subject).toContain('Field Visit Scheduled');
    expect(custMail.html).toContain('Alex (TECH-001)');
  });

  it('uses Updated Dispatch / Rescheduled framing when isReschedule is true', async () => {
    const sendEmailFn = vi.fn().mockResolvedValue({ sent: true });
    const visit = makeVisit({ visitNumber: 2 });

    await sendVisitAssignmentAlertEmail(
      {
        visit,
        isReschedule: true,
        customerEmails: ['info@stsae.com'],
      },
      { sendEmailFn },
    );

    expect(sendEmailFn.mock.calls[0][0].subject).toContain('Updated Dispatch');
    expect(sendEmailFn.mock.calls[1][0].subject).toContain('Field Visit Rescheduled');
  });
});
