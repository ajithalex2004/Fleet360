import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildFsmArInvoicePreview,
  buildMultiStopGoogleMapsUrl,
  normalizeIotAlertPayload,
  parseInboundEmailPayload,
  solveFsmMultiStopRoutes,
  type RouteSolverJob,
  type RouteSolverTechnician,
} from '@/lib/service-tickets/route-optimizer';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRawUnsafe: vi.fn().mockImplementation(async (sql: string, ...args: unknown[]) => {
      if (typeof sql === 'string' && sql.includes('set_config')) {
        return [{ v: args[0] || '*' }];
      }
      return [];
    }),
    $transaction: vi.fn(async (cb: (tx: Record<string, unknown>) => unknown) =>
      cb({
        $executeRawUnsafe: vi.fn().mockResolvedValue(0),
        $queryRawUnsafe: vi.fn().mockImplementation(async (sql: string, ...args: unknown[]) => {
          if (typeof sql === 'string' && sql.includes('set_config')) {
            return [{ v: args[0] || '*' }];
          }
          return [];
        }),
      }),
    ),
  },
}));

import { POST as iotIngestPOST } from '@/app/api/service-tickets/iot-ingest/route';
import { POST as emailIngestPOST } from '@/app/api/service-tickets/email-ingest/route';

function makeLineMatrix(coords: Array<[number, number]>): { distances: number[][]; durations: number[][] } {
  const n = coords.length;
  const distances = Array.from({ length: n }, () => Array(n).fill(0));
  const durations = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const dx = (coords[i][0] - coords[j][0]) * 111;
      const dy = (coords[i][1] - coords[j][1]) * 100;
      const d = Math.round(Math.hypot(dx, dy) * 100) / 100;
      distances[i][j] = d;
      durations[i][j] = Math.round((d / 45) * 60);
    }
  }
  return { distances, durations };
}

describe('FSM Multi-Stop Route Optimization & Enterprise Integrations (Phase 2B — PR 8)', () => {
  it('optimizes multi-stop technician routes across zones, cutting crossing-leg distance & honoring skills/time windows', () => {
    // 0: Tech A north (25.30, 55.30), 1: Tech B south (25.00, 55.10)
    // 2: Job Far North (25.36, 55.35), 3: Job Near North (25.31, 55.31)
    // 4: Job South 1 (25.02, 55.12), 5: Job South 2 (25.05, 55.15)
    // 6: Job Requiring Fiber Skill (only Tech B has FIBER)
    const pts: Array<[number, number]> = [
      [25.30, 55.30],
      [25.00, 55.10],
      [25.36, 55.35],
      [25.31, 55.31],
      [25.02, 55.12],
      [25.05, 55.15],
      [25.04, 55.14],
    ];
    const { distances, durations } = makeLineMatrix(pts);

    const technicians: RouteSolverTechnician[] = [
      {
        technicianId: 'tech-north',
        fullName: 'Ahmed North',
        employeeCode: 'TECH-01',
        startMatrixIndex: 0,
        startLat: 25.30,
        startLng: 55.30,
        shiftStartMin: 480, // 08:00
        shiftEndMin: 1080,  // 18:00
        maxDailyJobs: 6,
        validSkills: ['HVAC', 'ELECTRICAL'],
        territoryIds: ['terr-north'],
        primaryTerritoryId: 'terr-north',
        hourlyCostRate: 120,
      },
      {
        technicianId: 'tech-south',
        fullName: 'Bilal South',
        employeeCode: 'TECH-02',
        startMatrixIndex: 1,
        startLat: 25.00,
        startLng: 55.10,
        shiftStartMin: 480,
        shiftEndMin: 1080,
        maxDailyJobs: 6,
        validSkills: ['HVAC', 'FIBER'],
        territoryIds: ['terr-south'],
        primaryTerritoryId: 'terr-south',
        hourlyCostRate: 120,
      },
    ];

    const jobs: RouteSolverJob[] = [
      {
        ticketId: 't-far-north',
        ticketReadableId: 'TKT-1',
        ticketTitle: 'Chiller Far North',
        priority: 'Medium',
        visitId: null,
        siteName: 'North Mall',
        siteAddress: null,
        matrixIndex: 2,
        latitude: 25.36,
        longitude: 55.35,
        estimatedWorkMins: 60,
        requiredSkills: ['HVAC'],
        territoryId: 'terr-north',
        windowStartMin: null,
        windowEndMin: null,
      },
      {
        ticketId: 't-near-north',
        ticketReadableId: 'TKT-2',
        ticketTitle: 'AC Near North',
        priority: 'High',
        visitId: null,
        siteName: 'North Plaza',
        siteAddress: null,
        matrixIndex: 3,
        latitude: 25.31,
        longitude: 55.31,
        estimatedWorkMins: 45,
        requiredSkills: ['HVAC'],
        territoryId: 'terr-north',
        windowStartMin: null,
        windowEndMin: null,
      },
      {
        ticketId: 't-south-1',
        ticketReadableId: 'TKT-3',
        ticketTitle: 'Split Unit South 1',
        priority: 'High',
        visitId: null,
        siteName: 'Marina Gate',
        siteAddress: null,
        matrixIndex: 4,
        latitude: 25.02,
        longitude: 55.12,
        estimatedWorkMins: 60,
        requiredSkills: ['HVAC'],
        territoryId: 'terr-south',
        windowStartMin: 540, // 09:00
        windowEndMin: 660,   // 11:00
      },
      {
        ticketId: 't-south-2',
        ticketReadableId: 'TKT-4',
        ticketTitle: 'Chiller South 2',
        priority: 'Medium',
        visitId: null,
        siteName: 'JLT Cluster D',
        siteAddress: null,
        matrixIndex: 5,
        latitude: 25.05,
        longitude: 55.15,
        estimatedWorkMins: 60,
        requiredSkills: ['HVAC'],
        territoryId: 'terr-south',
        windowStartMin: null,
        windowEndMin: null,
      },
      {
        ticketId: 't-fiber',
        ticketReadableId: 'TKT-5',
        ticketTitle: 'GPON ONT Fiber Swap',
        priority: 'Critical',
        visitId: null,
        siteName: 'Marina Tower',
        siteAddress: null,
        matrixIndex: 6,
        latitude: 25.04,
        longitude: 55.14,
        estimatedWorkMins: 45,
        requiredSkills: ['FIBER'],
        territoryId: 'terr-south',
        windowStartMin: null,
        windowEndMin: null,
      },
      {
        ticketId: 't-impossible-skill',
        ticketReadableId: 'TKT-6',
        ticketTitle: 'Nuclear Turbine Calibration',
        priority: 'Low',
        visitId: null,
        siteName: 'Plant X',
        siteAddress: null,
        matrixIndex: 2,
        latitude: 25.36,
        longitude: 55.35,
        estimatedWorkMins: 60,
        requiredSkills: ['TURBINE_CERT'],
        territoryId: null,
        windowStartMin: null,
        windowEndMin: null,
      },
    ];

    const res = solveFsmMultiStopRoutes({
      planDate: '2026-12-01',
      distances,
      durations,
      technicians,
      jobs,
      objective: 'balanced',
    });

    expect(res.summary.techniciansUsed).toBe(2);
    expect(res.summary.stopsAssigned).toBe(5);
    expect(res.summary.stopsUnassigned).toBe(1);
    expect(res.unassigned[0]).toMatchObject({ ticketId: 't-impossible-skill', reason: 'NO_SKILL_MATCH' });

    const northRoute = res.routes.find((r) => r.technicianId === 'tech-north')!;
    const southRoute = res.routes.find((r) => r.technicianId === 'tech-south')!;
    // North tech visits Near North before Far North
    expect(northRoute.stops.map((s) => s.ticketId)).toEqual(['t-near-north', 't-far-north']);
    // South tech owns the FIBER job and respects arrival window [540..660] on t-south-1
    expect(southRoute.stops.some((s) => s.ticketId === 't-fiber')).toBe(true);
    const s1 = southRoute.stops.find((s) => s.ticketId === 't-south-1')!;
    expect(s1.arriveMin).toBeGreaterThanOrEqual(540);
    expect(s1.arriveMin).toBeLessThanOrEqual(660);
    expect(s1.onTime).toBe(true);

    // Multi-stop Google Maps navigation URL
    const gmaps = buildMultiStopGoogleMapsUrl(
      { lat: southRoute.startLat, lng: southRoute.startLng },
      southRoute.stops,
    );
    expect(gmaps).toContain('https://www.google.com/maps/dir/?');
    expect(gmaps).toContain('waypoints=');
  });

  it('normalizes IoT/BMS alerts, parses Inbound Emails with reply threading & calculates Finance AR 5% VAT invoices', () => {
    const iot = normalizeIotAlertPayload({
      deviceId: 'CHILLER-04',
      alarmCode: 'high_head_pressure',
      severity: 'CRITICAL',
      metric: 'pressure',
      value: 465,
      unit: 'PSI',
    });
    expect('error' in iot).toBe(false);
    if (!('error' in iot)) {
      expect(iot.priority).toBe('Critical');
      expect(iot.dedupKey).toBe('CHILLER-04::HIGH_HEAD_PRESSURE');
      expect(iot.description).toContain('pressure = 465 PSI');
    }

    const emailThread = parseInboundEmailPayload({
      from: 'Facility Ops <ops@emaar.ae>',
      subject: 'Re: Urgent chiller outage [FSM-SR-EMAAR-260042]',
      html: '<p>Technician arrived — please also check pump #2.</p>',
    });
    expect('error' in emailThread).toBe(false);
    if (!('error' in emailThread)) {
      expect(emailThread.senderEmail).toBe('ops@emaar.ae');
      expect(emailThread.existingTicketRef).toBe('FSM-SR-EMAAR-260042');
      expect(emailThread.inferredPriority).toBe('Critical');
      expect(emailThread.bodyText).toContain('check pump #2');
    }

    const inv = buildFsmArInvoicePreview(
      [
        { id: 'c1', costType: 'PARTS', actualAmount: 390, approvedAmount: 390, estimatedAmount: 390, notes: 'GPON ONT' },
        { id: 'c2', costType: 'LABOUR', actualAmount: 210, approvedAmount: 210, estimatedAmount: 210, notes: '2h Labour' },
      ],
      5,
    );
    expect(inv.subtotal).toBe(600);
    expect(inv.vatAmount).toBe(30);
    expect(inv.totalAmount).toBe(630);
  });

  it('rejects unauthenticated or invalid-key calls to external IoT and Inbound Email webhooks with HTTP 401', async () => {
    // Missing key -> 401
    const noKeyIot = await iotIngestPOST(
      new NextRequest('http://localhost/api/service-tickets/iot-ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tenant-id': 'spoofed-tenant' },
        body: JSON.stringify({ deviceId: 'DEV-1', alarmCode: 'TEMP_HIGH', tenantId: 'spoofed-tenant' }),
      }),
    );
    expect(noKeyIot.status).toBe(401);

    // Invalid key -> 401 (DB lookup returns empty array -> withWebhookTenant returns null)
    const badKeyIot = await iotIngestPOST(
      new NextRequest('http://localhost/api/service-tickets/iot-ingest', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fsm-ingest-key': 'f360_iot_invalid_secret',
          'x-tenant-id': 'spoofed-tenant',
        },
        body: JSON.stringify({ deviceId: 'DEV-1', alarmCode: 'TEMP_HIGH' }),
      }),
    );
    expect(badKeyIot.status).toBe(401);

    // Missing key on email-ingest -> 401
    const noKeyEmail = await emailIngestPOST(
      new NextRequest('http://localhost/api/service-tickets/email-ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'ops@acme.ae', subject: 'AC broken' }),
      }),
    );
    expect(noKeyEmail.status).toBe(401);

    // Invalid key on email-ingest -> 401
    const badKeyEmail = await emailIngestPOST(
      new NextRequest('http://localhost/api/service-tickets/email-ingest', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fsm-ingest-key': 'f360_eml_invalid_secret',
        },
        body: JSON.stringify({ from: 'ops@acme.ae', subject: 'AC broken' }),
      }),
    );
    expect(badKeyEmail.status).toBe(401);
  });
});
