import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderPdf } from '@/lib/pdf/render';
import {
  FieldServiceReportPdf,
  type FieldServiceReportPdfData,
} from '@/lib/pdf/templates/field-service-report';
import {
  buildFsrEmailContent,
  parseRecipientEmails,
  sanitizeChecklistItems,
  sanitizePdfImageSource,
} from '@/lib/service-tickets/fsr-helpers';

// Minimal valid 1x1 transparent PNG data URI (matching signature canvas output)
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('FSM Server-Side FSR PDF, Email Delivery & Checklist Builder (PR 5b)', () => {
  it('renders a valid binary Field Service Report PDF with checklists and dual e-signatures', async () => {
    const data: FieldServiceReportPdfData = {
      id: '11111111-2222-4333-8444-555555555555',
      reportNumber: 'FSR-2026-0042-XYZ',
      createdAt: '2026-11-29T06:00:00.000Z',
      signedAt: '2026-11-29T06:15:00.000Z',
      vendor: {
        name: 'Fleet360 Facilities Management LLC',
        address: 'Dubai Marina, UAE',
        phone: '+971 4 555 0199',
        email: 'ops@fleet360.ae',
      },
      ticket: {
        id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        readableId: 'WO-2026-884',
        title: 'Chiller #2 High Head Pressure Alarm',
        ticketType: 'HVAC',
        priority: 'High',
        status: 'Resolved',
        customerName: 'Marina Towers Owners Assoc.',
        siteName: 'Tower B — Roof Plant Room',
        siteAddress: 'Dubai Marina, Plot 42',
        assetTag: 'CHILLER-02',
        vehicleRef: null,
      },
      visit: {
        visitNumber: 1,
        status: 'COMPLETED',
        arrivedAt: '2026-11-29T04:30:00.000Z',
        completedAt: '2026-11-29T06:10:00.000Z',
        actualTravelMins: 25,
        actualWorkMins: 100,
        crewNames: ['Ali Hassan', 'Saeed Khan'],
      },
      workPerformed:
        'Cleaned condenser coils, verified cooling tower pump pressure, replaced faulty HP transducer, and ran 30-minute load test.',
      rootCauseCode: 'SENSOR_CONTROLS',
      remedyCode: 'COMPONENT_REPLACED',
      recommendations: 'Schedule quarterly condenser descaling before summer peak.',
      checklists: [
        {
          templateName: 'Pre-Work HSE Safety',
          checklistType: 'PRE_WORK_SAFETY',
          status: 'PASSED',
          completedByName: 'Ali Hassan',
          completedAt: '2026-11-29T04:35:00.000Z',
          items: [
            { label: 'LOTO applied & voltage tested', type: 'BOOL', value: true, notes: 'Verified 0V' },
            { label: 'Discharge pressure reading', type: 'NUMBER', value: 215, notes: 'PSI normal' },
          ],
        },
      ],
      beforePhotoUrls: [TINY_PNG_DATA_URI],
      afterPhotoUrls: [TINY_PNG_DATA_URI, 'http://127.0.0.1/ssrf.png'], // SSRF URL must be ignored
      customerSignerName: 'Mohammed Al Suwaidi',
      customerSignerTitle: 'Building FM Manager',
      customerSignatureUrl: TINY_PNG_DATA_URI,
      technicianSignatureUrl: TINY_PNG_DATA_URI,
      leadTechnicianName: 'Ali Hassan',
    };

    const enBuf = await renderPdf(createElement(FieldServiceReportPdf, { data, lang: 'en' }));
    expect(Buffer.isBuffer(enBuf)).toBe(true);
    expect(enBuf.length).toBeGreaterThan(2000);
    expect(enBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const arBuf = await renderPdf(createElement(FieldServiceReportPdf, { data, lang: 'ar' }));
    expect(Buffer.isBuffer(arBuf)).toBe(true);
    expect(arBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('sanitizes PDF image sources to allow PNG/JPEG data URIs & public HTTPS while blocking SSRF and SVG', () => {
    expect(sanitizePdfImageSource(TINY_PNG_DATA_URI)).toBe(TINY_PNG_DATA_URI);
    expect(sanitizePdfImageSource('https://cdn.example.com/photos/after-1.jpg')).toBe(
      'https://cdn.example.com/photos/after-1.jpg'
    );
    expect(sanitizePdfImageSource('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(sanitizePdfImageSource('https://127.0.0.1/secret.png')).toBeNull();
    expect(sanitizePdfImageSource('https://169.254.169.254/latest/meta.png')).toBeNull();
    expect(sanitizePdfImageSource('https://10.0.0.5/internal.jpg')).toBeNull();
    expect(sanitizePdfImageSource('http://insecure.example.com/photo.png')).toBeNull();
    expect(sanitizePdfImageSource('https://cdn.example.com/photo.webp')).toBeNull();
  });

  it('parses, deduplicates, and validates recipient emails cleanly', () => {
    const res = parseRecipientEmails('Alice@Example.AE, bob@site.ae; alice@example.ae, not-an-email');
    expect(res.valid).toEqual(['alice@example.ae', 'bob@site.ae']);
    expect(res.invalid).toEqual(['not-an-email']);

    const capped = parseRecipientEmails(
      Array.from({ length: 15 }, (_, i) => `u${i}@acme.ae`),
      10
    );
    expect(capped.valid).toHaveLength(10);
  });

  it('normalizes checklist builder items, deduplicates IDs, and strips empty labels', () => {
    const items = sanitizeChecklistItems([
      { id: 'chk 1!', label: '  Verify PPE  ', type: 'bool', required: true, failOnFalse: true },
      { id: 'chk1', label: 'Supply Air Temp', type: 'NUMBER', required: true, unit: '°C' },
      { id: '', label: '   ', type: 'TEXT' }, // empty label stripped
      { id: 'x', label: 'Invalid type falls back to BOOL', type: 'UNKNOWN' },
    ]);

    expect(items).toHaveLength(3);
    expect(items[0]).toEqual({
      id: 'chk1',
      label: 'Verify PPE',
      type: 'BOOL',
      required: true,
      failOnFalse: true,
    });
    expect(items[1].id).not.toBe('chk1');
    expect(items[1].unit).toBe('°C');
    expect(items[2].type).toBe('BOOL');
  });

  it('escapes HTML cleanly when generating customer FSR email content', () => {
    const mail = buildFsrEmailContent({
      companyName: 'Fleet360 <Ops>',
      reportNumber: 'FSR-2026-0001',
      ticketCode: 'WO-101',
      ticketTitle: 'Pump <Repair>',
      workPerformed: 'Replaced seal & tested.',
      customMessage: '<script>alert(1)</script>',
    });

    expect(mail.subject).toContain('FSR-2026-0001');
    expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(mail.html).not.toContain('<script>');
    expect(mail.text).toContain('FSR-2026-0001.pdf');
  });
});
