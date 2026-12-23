/**
 * Maintenance risk score — F10 "Predictive risk (AI)" bridge.
 *
 * The 10th factor takes the Predictive Maintenance agent's 0–1 risk from
 * fleet_risk_scores (aiRiskMapFromRows) and adds up to 5 points. Pure tests:
 * no database.
 */
import { describe, expect, it } from 'vitest';
import { aiRiskMapFromRows, computeRiskScore } from '@/lib/maintenance/risk-score';

const f10 = (ai?: number) =>
    computeRiskScore({ vehicleId: 'v1', aiRiskScore01: ai }).factors.find((f) => f.key === 'predictive_risk')!;

describe('aiRiskMapFromRows', () => {
    it('maps vehicle ids to 0–1 scores from number, string and Decimal-like values', () => {
        const map = aiRiskMapFromRows([
            { vehicle_id: 'a', risk_score: 0.42 },
            { vehicle_id: 'b', risk_score: '0.880' },
            { vehicle_id: 'c', risk_score: { toString: () => '0.1', valueOf: () => 0.1 } },
        ]);
        expect(map.get('a')).toBe(0.42);
        expect(map.get('b')).toBe(0.88);
        expect(map.get('c')).toBe(0.1);
    });

    it('clamps out-of-range values to [0, 1]', () => {
        const map = aiRiskMapFromRows([
            { vehicle_id: 'hi', risk_score: 1.7 },
            { vehicle_id: 'lo', risk_score: -0.3 },
        ]);
        expect(map.get('hi')).toBe(1);
        expect(map.get('lo')).toBe(0);
    });

    it('drops rows without a vehicle id or a numeric score', () => {
        const map = aiRiskMapFromRows([
            { vehicle_id: null, risk_score: 0.5 },
            { vehicle_id: 'nan', risk_score: 'not-a-number' },
            { vehicle_id: 'nul', risk_score: null },
        ]);
        expect(map.has('nan')).toBe(false);
        expect(map.size).toBe(1); // null risk_score → Number(null) = 0, kept as 0
        expect(map.get('nul')).toBe(0);
    });

    it('returns an empty map when the read failed (undefined) or found nothing', () => {
        expect(aiRiskMapFromRows(undefined).size).toBe(0);
        expect(aiRiskMapFromRows(null).size).toBe(0);
        expect(aiRiskMapFromRows([]).size).toBe(0);
    });
});

describe('F10 predictive risk factor', () => {
    it('scores 0 with no AI signal', () => {
        expect(f10(undefined).score).toBe(0);
        expect(f10(undefined).description).toBe('No AI prediction available');
    });

    it('scales the 0–1 AI risk to 0–5 points', () => {
        expect(f10(0.2).score).toBe(1);
        expect(f10(0.5).score).toBe(3);
        expect(f10(0.88).score).toBe(4);
        expect(f10(1).score).toBe(5);
        expect(f10(1).maxScore).toBe(5);
    });

    it('treats a non-finite AI value as no signal', () => {
        expect(f10(Number.NaN).score).toBe(0);
    });

    it('adds to the total score', () => {
        const base = computeRiskScore({ vehicleId: 'v1', ageYears: 4 });
        const withAi = computeRiskScore({ vehicleId: 'v1', ageYears: 4, aiRiskScore01: 1 });
        expect(withAi.score - base.score).toBe(5);
    });

    it('lets a vehicle reach the full 100 when every factor is maxed', () => {
        const max = computeRiskScore({
            vehicleId: 'v1',
            pmIntervalDays: 90,
            daysSinceLastPM: 200,
            failuresLast90d: 5,
            odometerKm: 300_000,
            expectedLifetimeKm: 300_000,
            ageYears: 8,
            failedInspections: 2,
            repeatJobsLast180d: 2,
            openDefects: 4,
            downtimeDaysLast90d: 7,
            warrantyActive: false,
            aiRiskScore01: 1,
        });
        expect(max.score).toBe(100);
        expect(max.band).toBe('CRITICAL');
        expect(max.factors).toHaveLength(10);
    });
});
