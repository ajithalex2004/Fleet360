import { describe, it, expect } from 'vitest';
import {
  buildDeterministicAssignmentRationale,
  inferRequiredSkillsForRequest,
  matchTerritoryForSite,
  scoreTechnicianForAssignment,
  type FsmTechnician,
  type FsmTechnicianSkill,
  type FsmTerritory,
} from '@/lib/service-tickets/workforce';

const NOW = new Date('2026-12-15T06:00:00Z');

function makeSkill(overrides: Partial<FsmTechnicianSkill> = {}): FsmTechnicianSkill {
  return {
    id: 'sk-1',
    technicianId: 'tech-1',
    skillCode: 'HVAC',
    skillName: 'HVAC / Chiller Systems',
    proficiencyLevel: 3,
    isCertification: true,
    certificateNumber: 'CERT-100',
    issuingAuthority: 'Trakhees',
    issuedAt: '2025-01-01',
    expiresAt: '2028-01-01',
    documentUrl: null,
    ...overrides,
  };
}

function makeTech(overrides: Partial<FsmTechnician> = {}): FsmTechnician {
  return {
    id: 'tech-1',
    tenantId: 't-1',
    userId: null,
    employeeCode: 'TECH-01',
    fullName: 'Midhun Nair',
    email: 'midhun@exlsolutions.ae',
    mobile: '+971501112222',
    photoUrl: null,
    primaryDepartment: 'FM_HARD_SERVICES',
    employmentType: 'INTERNAL',
    contractorPartnerId: null,
    availabilityStatus: 'AVAILABLE',
    homeBaseAddress: null,
    homeBaseLat: 25.0805,
    homeBaseLng: 55.1403,
    assignedVehicleId: null,
    hourlyCostRate: 45,
    hourlyBillableRate: 120,
    currency: 'AED',
    maxDailyJobs: 8,
    isActive: true,
    skills: [makeSkill()],
    territories: [
      {
        territoryId: 'terr-marina',
        territoryCode: 'DXB_MARINA',
        territoryName: 'Dubai Marina',
        isPrimary: true,
      },
    ],
    location: {
      latitude: 25.081,
      longitude: 55.141,
      accuracyM: 12,
      batteryPct: 88,
      recordedAt: NOW.toISOString(),
    },
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function makeTerritory(overrides: Partial<FsmTerritory> = {}): FsmTerritory {
  return {
    id: 'terr-marina',
    tenantId: 't-1',
    code: 'DXB_MARINA',
    name: 'Dubai Marina',
    city: 'Dubai',
    centerLat: 25.0805,
    centerLng: 55.1403,
    radiusKm: 10,
    isActive: true,
    technicianCount: 2,
    teamCount: 1,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe('Smart AI Assignment — Auto-Skill Inference', () => {
  it('detects HVAC, Electrical, Plumbing, Fire Safety, Lift, and Towing skills from request text', () => {
    const hvac = inferRequiredSkillsForRequest({
      title: 'Chiller FCU not cooling in Ward B',
      description: 'AC unit leaking condensation and thermostat unresponsive',
    });
    expect(hvac.map((s) => s.code)).toContain('HVAC');

    const elec = inferRequiredSkillsForRequest({
      categoryName: 'Hard Services',
      serviceTypeName: 'Electrical Breakdown',
      title: 'DB panel breaker tripping on floor 3',
    });
    expect(elec.map((s) => s.code)).toContain('ELECTRICAL_LV');

    const multi = inferRequiredSkillsForRequest({
      title: 'Water leak near fire alarm panel & elevator shaft',
      description: 'Pipe burst affecting smoke detector and lift lobby',
    });
    const codes = multi.map((s) => s.code);
    expect(codes).toContain('PLUMBING');
    expect(codes).toContain('FIRE_SAFETY');
    expect(codes).toContain('LIFT_MECH');

    const tow = inferRequiredSkillsForRequest({
      ticketType: 'TOWING',
      title: 'Vehicle stalled on Sheikh Zayed Road',
    });
    expect(tow.map((s) => s.code)).toContain('RECOVERY_TOW');
  });

  it('does not attach generic AUTO_MECH when a specific FM trade matches a MAINTENANCE ticket', () => {
    const res = inferRequiredSkillsForRequest({
      ticketType: 'MAINTENANCE',
      title: 'Plumbing pump pressure drop',
    });
    expect(res.map((s) => s.code)).toEqual(['PLUMBING']);
  });
});

describe('Smart AI Assignment — Auto-Territory GPS Matching', () => {
  const territories = [
    makeTerritory({ id: 'terr-marina', name: 'Dubai Marina', centerLat: 25.0805, centerLng: 55.1403, radiusKm: 10 }),
    makeTerritory({ id: 'terr-deira', name: 'Dubai North & Deira', centerLat: 25.2697, centerLng: 55.3095, radiusKm: 12 }),
    makeTerritory({ id: 'terr-abudhabi', name: 'Abu Dhabi Central', centerLat: 24.4539, centerLng: 54.3773, radiusKm: 20 }),
  ];

  it('matches a site pin inside an enclosing territory radius and picks closest center on overlap', () => {
    const hit = matchTerritoryForSite(25.09, 55.15, territories);
    expect(hit).not.toBeNull();
    expect(hit?.territory.id).toBe('terr-marina');
    expect(hit?.withinRadius).toBe(true);
    expect(hit?.distanceKm).toBeLessThan(3);
  });

  it('falls back to nearest territory within 50 km if outside all circles, and null beyond 50 km', () => {
    // ~22 km south of Dubai Marina (outside 10 km radius, within 50 km)
    const nearby = matchTerritoryForSite(24.92, 55.02, territories);
    expect(nearby).not.toBeNull();
    expect(nearby?.territory.id).toBe('terr-marina');
    expect(nearby?.withinRadius).toBe(false);

    // Far away (> 100 km)
    expect(matchTerritoryForSite(25.8, 56.3, territories)).toBeNull();
    expect(matchTerritoryForSite(null, null, territories)).toBeNull();
  });
});

describe('Smart AI Assignment — Daily Workload Balancing & Rationale', () => {
  it('ranks a lightly loaded technician above an overloaded technician at daily capacity', () => {
    const lightTech = makeTech({ id: 't-light', fullName: 'Midhun Light', maxDailyJobs: 8 });
    const fullTech = makeTech({ id: 't-full', fullName: 'Ali Full', maxDailyJobs: 8 });

    const rLight = scoreTechnicianForAssignment({
      tech: lightTech,
      department: 'FM_HARD_SERVICES',
      territoryId: 'terr-marina',
      requiredSkills: ['HVAC'],
      siteLat: 25.085,
      siteLng: 55.142,
      todayJobCount: 2,
      now: NOW,
    });
    const rFull = scoreTechnicianForAssignment({
      tech: fullTech,
      department: 'FM_HARD_SERVICES',
      territoryId: 'terr-marina',
      requiredSkills: ['HVAC'],
      siteLat: 25.085,
      siteLng: 55.142,
      todayJobCount: 8,
      now: NOW,
    });

    expect(rLight.score).toBeGreaterThan(rFull.score);
    expect(rLight.todayJobCount).toBe(2);
    expect(rLight.utilizationPct).toBe(25);
    expect(rFull.warnings.some((w) => w.includes('At daily capacity (8/8 jobs)'))).toBe(true);
    expect(rFull.breakdown?.workloadAdjustment).toBe(-15);

    const rationale = buildDeterministicAssignmentRationale(lightTech, rLight, {
      siteName: 'Burjeel Hospital',
      territoryName: 'Dubai Marina',
      requiredSkillNames: ['HVAC / Chiller Systems'],
    });
    expect(rationale).toContain('Midhun Light');
    expect(rationale).toContain('Burjeel Hospital');
    expect(rationale).toContain('Dubai Marina');
    expect(rationale).toContain('2/8 jobs today');
  });
});
