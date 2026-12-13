/**
 * Port & Drayage — Tenant automation config (read side), dispatcher hours and clamps.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import type { DrayageAutomationConfig, DrayageDbClient } from './types';
import { DEFAULT_COUPLED_ALERT_GRACE_MINUTES, DEFAULT_DRAYAGE_AUTOMATION_CONFIG } from './types';

/** "HH:MM" (24h) or the fallback when missing / invalid. */
export function normalizeClockTime(value: unknown, fallback: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/**
 * Is a dispatcher on duty at `now` (Dubai time, UTC+4)? The window is [start, end); when start > end it
 * crosses midnight. Start = end means dispatchers are on duty around the clock.
 */
export function isWithinDispatcherHours(
  cfg: Pick<DrayageAutomationConfig, 'dispatcherHoursStart' | 'dispatcherHoursEnd'>,
  now: Date = new Date(),
): boolean {
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const start = toMin(normalizeClockTime(cfg.dispatcherHoursStart, '07:00'));
  const end = toMin(normalizeClockTime(cfg.dispatcherHoursEnd, '19:00'));
  if (start === end) return true;
  const dubai = new Date(now.getTime() + 4 * 3_600_000);
  const cur = dubai.getUTCHours() * 60 + dubai.getUTCMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

/** Longest Smart Analysis chain a company may choose. */
export const SMART_ANALYSIS_MAX_LEGS_LIMIT = 6;

/** Smart Analysis chain length: whole number 2–6 (2 = L2 + L1 only). Missing or invalid → 3 (the old default). */
export function clampSmartAnalysisMaxLegs(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || value === null || value === undefined || value === '') return 3;
  return Math.min(SMART_ANALYSIS_MAX_LEGS_LIMIT, Math.max(2, n));
}

/** Coupled-truck alert grace: 5 minutes to 4 hours, whole minutes. */
export function clampCoupledAlertGraceMinutes(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_COUPLED_ALERT_GRACE_MINUTES;
  return Math.min(240, Math.max(5, n));
}

export async function getTenantAutomationConfig(
  db: DrayageDbClient,
  tenantId: string,
): Promise<DrayageAutomationConfig> {
  const cfgId = `cfg-engine-${tenantId.slice(0, 16)}`;
  const [logRows, alertRows] = await Promise.all([
    db
      .$queryRawUnsafe<Array<{ notes: string; actor: string; created_at: Date | string }>>(
        `SELECT notes, actor, created_at FROM logistics_drayage_status_logs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        cfgId,
        tenantId,
      )
      .catch(() => []),
    db
      .$queryRawUnsafe<Array<{ acknowledged: boolean }>>(
        `SELECT acknowledged FROM logistics_drayage_alerts WHERE tenant_id = $1 AND alert_key = 'CONFIG_AUTO_L2_DISPATCH_T30' LIMIT 1`,
        tenantId,
      )
      .catch(() => []),
  ]);

  let parsed: Partial<DrayageAutomationConfig> = {};
  if (logRows[0]?.notes) {
    try {
      parsed = JSON.parse(String(logRows[0].notes)) as Partial<DrayageAutomationConfig>;
    } catch {
      parsed = {};
    }
  }

  const autoL2FromAlert = alertRows.length > 0 ? Boolean(alertRows[0].acknowledged) : undefined;
  const autoL2DispatchEnabled =
    typeof parsed.autoL2DispatchEnabled === 'boolean'
      ? parsed.autoL2DispatchEnabled
      : autoL2FromAlert !== undefined
      ? autoL2FromAlert
      : DEFAULT_DRAYAGE_AUTOMATION_CONFIG.autoL2DispatchEnabled;

  const thresholdMinutes = Math.min(
    180,
    Math.max(5, Number(parsed.thresholdMinutes ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.thresholdMinutes)),
  );
  const weightProximityPct = Math.min(
    100,
    Math.max(0, Number(parsed.weightProximityPct ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.weightProximityPct)),
  );
  const weightIdlenessPct = Math.min(
    100,
    Math.max(0, Number(parsed.weightIdlenessPct ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.weightIdlenessPct)),
  );
  const weightWorkloadPct = Math.min(
    100,
    Math.max(0, Number(parsed.weightWorkloadPct ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.weightWorkloadPct)),
  );
  const weightAvailabilityPct = Math.min(
    100,
    Math.max(0, Number(parsed.weightAvailabilityPct ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.weightAvailabilityPct)),
  );
  const streetTurnRadiusKm = Math.min(
    100,
    Math.max(1, Number(parsed.streetTurnRadiusKm ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.streetTurnRadiusKm)),
  );
  const streetTurnStrictCarrierMatch =
    typeof parsed.streetTurnStrictCarrierMatch === 'boolean'
      ? parsed.streetTurnStrictCarrierMatch
      : DEFAULT_DRAYAGE_AUTOMATION_CONFIG.streetTurnStrictCarrierMatch;
  const bogieWindowHours = Math.min(
    12,
    Math.max(0.5, Number(parsed.bogieWindowHours ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.bogieWindowHours)),
  );
  const bogieMaxPayloadKg = Math.min(
    60000,
    Math.max(15000, Number(parsed.bogieMaxPayloadKg ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.bogieMaxPayloadKg)),
  );
  const criticalRiskWindowHours = Math.min(
    120,
    Math.max(4, Number(parsed.criticalRiskWindowHours ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.criticalRiskWindowHours)),
  );

  return {
    autoL2DispatchEnabled,
    thresholdMinutes,
    weightProximityPct,
    weightIdlenessPct,
    weightWorkloadPct,
    weightAvailabilityPct,
    streetTurnRadiusKm,
    streetTurnStrictCarrierMatch,
    bogieWindowHours,
    bogieMaxPayloadKg,
    criticalRiskWindowHours,
    driverJobRejectEnabled:
      typeof parsed.driverJobRejectEnabled === 'boolean'
        ? parsed.driverJobRejectEnabled
        : DEFAULT_DRAYAGE_AUTOMATION_CONFIG.driverJobRejectEnabled,
    coupledAlertGraceMinutes: clampCoupledAlertGraceMinutes(
      parsed.coupledAlertGraceMinutes ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.coupledAlertGraceMinutes,
    ),
    awaitingTokenAlertMinutes: clampCoupledAlertGraceMinutes(
      parsed.awaitingTokenAlertMinutes ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.awaitingTokenAlertMinutes,
    ),
    smartAnalysisMaxLegs: clampSmartAnalysisMaxLegs(
      parsed.smartAnalysisMaxLegs ?? DEFAULT_DRAYAGE_AUTOMATION_CONFIG.smartAnalysisMaxLegs,
    ),
    dispatcherHoursStart: normalizeClockTime(parsed.dispatcherHoursStart, DEFAULT_DRAYAGE_AUTOMATION_CONFIG.dispatcherHoursStart),
    dispatcherHoursEnd: normalizeClockTime(parsed.dispatcherHoursEnd, DEFAULT_DRAYAGE_AUTOMATION_CONFIG.dispatcherHoursEnd),
    autoChainOffHours:
      typeof parsed.autoChainOffHours === 'boolean'
        ? parsed.autoChainOffHours
        : DEFAULT_DRAYAGE_AUTOMATION_CONFIG.autoChainOffHours,
    updatedAt: logRows[0]?.created_at ? new Date(String(logRows[0].created_at)).toISOString() : undefined,
    updatedBy: logRows[0]?.actor ? String(logRows[0].actor) : undefined,
  };
}
