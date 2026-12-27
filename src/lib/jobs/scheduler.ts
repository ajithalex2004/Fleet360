/**
 * In-process cron scheduler for the jobs in JOB_REGISTRY.
 *
 * Lightweight, zero-dependency cron runner compatible with Next.js 15
 * Node & Edge compiler passes.
 */

import { scheduledOccurrence } from '@/lib/jobs/occurrence';
import { claimRun, finishRun, leaseSecondsFor } from '@/lib/jobs/job-runs';
import { JOB_MAP, type JobContext } from '@/lib/jobs/registry';

const TIMEZONE = 'Asia/Dubai';

const DEFAULT_SCHEDULES: Record<string, string> = {
  // Frequent — near-real-time operational sweeps.
  'health-watchdog': '*/5 * * * *',
  'bus-rider-notifications': '* * * * *',
  'outbox-publisher': '* * * * *',
  'auto-close-trips': '*/15 * * * *',
  'alert-trip-overdue': '*/15 * * * *',
  'push-scheduler': '*/5 * * * *',
  'workflow-escalation': '*/15 * * * *',
  'service-tickets-sla-sweep': '*/5 * * * *',
  'service-tickets-dynamic-sla-sweep': '*/10 * * * *',
  'service-tickets-automation-sweep': '*/15 * * * *',
  // Recovers stale dispatch claims and re-queues due retries; its retry
  // backoff is 15 minutes.
  'dunning-reconciliation': '*/15 * * * *',
  // Daily batch sweeps
  'document-expiry-sweep': '0 1 * * *',
  'document-lifecycle-sweep': '45 1 * * *',
  'insurance-expiry-sweep': '15 1 * * *',
  'bookings-sweep-penalties': '30 1 * * *',
  'dunning-sweep': '0 2 * * *',
  'bus-ops-generate-schedule-templates': '30 2 * * *',
  // Refreshes fleet_risk_scores; scores older than 7 days are ignored
  // (AI_RISK_MAX_AGE_DAYS in src/lib/maintenance/risk-score.ts).
  'predictive-maintenance-nightly': '15 3 * * *',
  // Auto-grounds vehicles with expired documents. 07:00 Dubai = 03:00 UTC,
  // the time the GitHub Actions workflow used to run it.
  'fleet-documents-sweep': '0 7 * * *',
  'inquiries-sweep-followups': '0 9 * * *',
  // Every 5 minutes from 06:00 to 10:00: guardians hear soon after a morning
  // trip is completed. matchCronField has no ranges, so the hours are listed.
  'attendance-sweep-no-show': '*/5 6,7,8,9 * * *',
  // Weekly / monthly.
  'mileage-sweep-stale': '0 4 * * 0',
  'fuel-sweep-bill': '0 3 1 * *',
  'traffic-fines-sweep-bill': '30 3 1 * *',
};

const JOB_NAMES = Object.keys(DEFAULT_SCHEDULES);

function envKeyFor(jobName: string): string {
  return `JOB_CRON_${jobName.toUpperCase().replace(/-/g, '_')}`;
}

function scheduleFor(jobName: string): string | null {
  const override = process.env[envKeyFor(jobName)];
  if (override === 'off' || override === 'disabled') return null;
  return override || DEFAULT_SCHEDULES[jobName] || null;
}

/**
 * Match a cron field (e.g. "*", "5", "star/15", "1,2") against a numeric value
 */
function matchCronField(field: string, value: number): boolean {
  if (field === '*') return true;
  if (field.startsWith('*/')) {
    const step = parseInt(field.slice(2), 10);
    return !isNaN(step) && step > 0 && value % step === 0;
  }
  if (field.includes(',')) {
    return field.split(',').some((sub) => matchCronField(sub.trim(), value));
  }
  const exact = parseInt(field, 10);
  return exact === value;
}

/**
 * Check if a 5-part cron expression matches the current date/time in Asia/Dubai
 */
function isCronDue(cronExpr: string, date: Date): boolean {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return false;

  const [minField, hourField, domField, monField, dowField] = parts;

  // Convert to Dubai wall-clock time, then read the numeric fields off the
  // resulting Date directly (getDay() already gives the 0-6 weekday the
  // cron dow field needs, unlike Intl.DateTimeFormat's narrow weekday name,
  // which would need an extra name->number mapping for no benefit here).
  const dubaiDate = new Date(date.toLocaleString('en-US', { timeZone: TIMEZONE }));

  const minute = dubaiDate.getMinutes();
  const hour = dubaiDate.getHours();
  const dayOfMonth = dubaiDate.getDate();
  const month = dubaiDate.getMonth() + 1; // 1-12
  const dayOfWeek = dubaiDate.getDay(); // 0-6 (Sun-Sat)

  return (
    matchCronField(minField, minute) &&
    matchCronField(hourField, hour) &&
    matchCronField(domField, dayOfMonth) &&
    matchCronField(monField, month) &&
    matchCronField(dowField, dayOfWeek)
  );
}

let started = false;
let startedAt: Date | null = null;
let lastTickAt: Date | null = null;
let tickCount = 0;

export interface SchedulerState {
  active: boolean;
  started: boolean;
  disabled: boolean;
  startedAt: string | null;
  lastTickAt: string | null;
  secondsSinceLastTick: number | null;
  isTicking: boolean;
  tickCount: number;
  jobCount: number;
  timezone: string;
  configuredJobs: Array<{ name: string; schedule: string }>;
}

export function getSchedulerState(): SchedulerState {
  const now = Date.now();
  const secondsSince = lastTickAt ? Math.round((now - lastTickAt.getTime()) / 1000) : null;
  const disabled = process.env.DISABLE_JOB_SCHEDULER === 'true';
  return {
    active: started && !disabled,
    started,
    disabled,
    startedAt: startedAt ? startedAt.toISOString() : null,
    lastTickAt: lastTickAt ? lastTickAt.toISOString() : null,
    secondsSinceLastTick: secondsSince,
    // Consider ticking if checked within the last 60 seconds (loop runs every 15s)
    isTicking: started && !disabled && secondsSince !== null && secondsSince <= 60,
    tickCount,
    jobCount: JOB_NAMES.length,
    timezone: TIMEZONE,
    configuredJobs: JOB_NAMES.map((name) => ({
      name,
      schedule: scheduleFor(name) ?? DEFAULT_SCHEDULES[name] ?? '* * * * *',
    })),
  };
}

/** Idempotent — starts an interval-based cron checker once on boot */
export function startJobScheduler(): void {
  if (started) return;
  if (process.env.DISABLE_JOB_SCHEDULER === 'true') {
    console.log('[job-scheduler] disabled via DISABLE_JOB_SCHEDULER=true');
    return;
  }
  started = true;
  startedAt = new Date();
  lastTickAt = new Date();

  console.log(`[job-scheduler] started — ${JOB_NAMES.length} jobs scheduled (tz ${TIMEZONE})`);

  let lastCheckedMinute = -1;

  setInterval(() => {
    const now = new Date();
    lastTickAt = now;
    tickCount++;
    const currentMinute = now.getMinutes();

    // Only evaluate once per minute
    if (currentMinute === lastCheckedMinute) return;
    lastCheckedMinute = currentMinute;

    for (const name of JOB_NAMES) {
      const expr = scheduleFor(name);
      if (!expr) continue;

      if (isCronDue(expr, now)) {
        void runScheduled(name, now);
      }
    }
  }, 15000); // Check every 15s to never miss a minute boundary
}

async function runScheduled(jobName: string, firedAt: Date): Promise<void> {
  const jobDef = JOB_MAP.get(jobName);
  if (!jobDef) {
    console.error(`[job-scheduler] ${jobName} is not registered`);
    return;
  }

  const occurrence = scheduledOccurrence(firedAt);
  const start = Date.now();

  let claim: Awaited<ReturnType<typeof claimRun>>;
  try {
    claim = await claimRun({
      jobName,
      scope: '*',
      occurrence,
      trigger: 'scheduler',
      leaseSeconds: leaseSecondsFor(jobDef.maxDurationSec),
    });
  } catch (err) {
    console.error(`[job-scheduler] ${jobName} not run: could not claim the run:`, err);
    return;
  }

  if (!claim.claimed) {
    const summary = claim.reason === 'running'
      ? `skipped: a run of ${jobName} is still in progress${claim.runId ? ` (run ${claim.runId})` : ''}`
      : `skipped: occurrence ${occurrence} already ran`;
    console.info(`[job-scheduler] ${jobName} ${summary}`);
    return;
  }

  const ctx: JobContext = {
    tenantId: null,
    userId: 'system:cron',
    searchParams: new URLSearchParams({ job: jobName, occurrence }),
  };

  try {
    const result = await jobDef.handler(ctx);
    const durationMs = Date.now() - start;
    console.info(`[job-scheduler] ${jobName} -> ${result.status} in ${durationMs}ms - ${result.summary ?? ''}`);
    await finishRun(claim.runId, {
      status: result.status === 'error' ? 'FAILED' : 'SUCCEEDED',
      durationMs,
      summary: result.summary,
    });
  } catch (err) {
    const durationMs = Date.now() - start;
    console.error(`[job-scheduler] ${jobName} threw after ${durationMs}ms:`, err);
    await finishRun(claim.runId, {
      status: 'FAILED',
      durationMs,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
  }
}
