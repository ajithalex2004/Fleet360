/**
 * Vehicle Monitor rules (IMS Operator User Guide 3), pure so they can be
 * tested without a database.
 *
 * States, from a vehicle's GPS pings (newest first):
 *   MOVE      the last report had the vehicle moving (>= 3.5 km/h)
 *   IDLE      stationary with the ignition on (or, with no ignition data,
 *             stationary and still reporting within 5 minutes)
 *   STOP      ignition off (or, with no ignition data, stationary and no
 *             longer reporting)
 *   NC        not communicating: no report for nc_moving_min (30) after
 *             moving, or nc_stopped_min (120) after idling or stopping
 *   INACTIVE  no report for inactive_hours (24), or never reported
 *
 * Alerts over the last ALERT_WINDOW_MIN minutes: excess idle (idle for
 * excess_idle_min), overspeed (a report above the tenant's limit), and the
 * device's harsh braking / acceleration / cornering events. Overspeed is
 * grouped into episodes (consecutive reports over the limit) so one burst
 * of speeding is one alert, and one siren.
 */

export const VEHICLE_STATES = ['MOVE', 'IDLE', 'STOP', 'NC', 'INACTIVE'] as const;
export type VehicleState = typeof VEHICLE_STATES[number];

export const ALERT_TYPES = ['EXCESS_IDLE', 'OVERSPEED', 'HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING'] as const;
export type AlertType = typeof ALERT_TYPES[number];

export const ALERT_LABEL: Record<AlertType, string> = {
  EXCESS_IDLE: 'Excess idle',
  OVERSPEED: 'Overspeed',
  HARSH_BRAKING: 'Harsh braking',
  HARSH_ACCELERATION: 'Harsh acceleration',
  HARSH_CORNERING: 'Harsh cornering',
};

export const STATE_LABEL: Record<VehicleState, string> = {
  MOVE: 'Move', IDLE: 'Idle', STOP: 'Stop', NC: 'Not communicating', INACTIVE: 'Inactive',
};

export const MOVING_KMH = 3.5;
/** With no ignition data, a stationary unit still reporting this recently counts as idling. */
export const FRESH_MIN = 5;
export const ALERT_WINDOW_MIN = 60;
/** Pings read per vehicle; enough for an hour of 15 s reporting. */
export const PINGS_PER_VEHICLE = 300;

export interface MonitorSettings {
  overspeedKmh: number; excessIdleMin: number; ncMovingMin: number; ncStoppedMin: number; inactiveHours: number;
}

export const DEFAULT_MONITOR_SETTINGS: MonitorSettings = {
  overspeedKmh: 100, excessIdleMin: 15, ncMovingMin: 30, ncStoppedMin: 120, inactiveHours: 24,
};

const LIMITS: Record<keyof MonitorSettings, [number, number]> = {
  overspeedKmh: [20, 250], excessIdleMin: [1, 240], ncMovingMin: [5, 720], ncStoppedMin: [10, 1440], inactiveHours: [1, 720],
};

/** Validates a settings edit; missing fields keep their current value. Pure. */
export function parseMonitorSettings(body: Record<string, unknown>, current: MonitorSettings = DEFAULT_MONITOR_SETTINGS):
  { ok: true; value: MonitorSettings } | { ok: false; error: string } {
  const out = { ...current };
  for (const key of Object.keys(LIMITS) as Array<keyof MonitorSettings>) {
    if (body[key] === undefined || body[key] === null || body[key] === '') continue;
    const n = Number(body[key]);
    const [lo, hi] = LIMITS[key];
    if (!Number.isInteger(n) || n < lo || n > hi) return { ok: false, error: `${key} must be a whole number from ${lo} to ${hi}` };
    out[key] = n;
  }
  if (out.ncStoppedMin < out.ncMovingMin) return { ok: false, error: 'ncStoppedMin must be at least ncMovingMin' };
  if (out.inactiveHours * 60 <= out.ncStoppedMin) return { ok: false, error: 'inactiveHours must be longer than ncStoppedMin' };
  return { ok: true, value: out };
}

export interface MonitorPing {
  at: number; lat: number; lng: number; speedKmh: number; headingDeg: number | null;
  ignition: boolean | null; eventCode: string | null;
}

export interface VehicleAlert {
  type: AlertType;
  at: string;          // latest occurrence
  since?: string;      // episode / idle start
  count: number;
  maxSpeedKmh?: number;
  detail: string;
}

export interface VehicleStatus {
  state: VehicleState;
  /** Since when the vehicle has been in this state, as far as the pings show. */
  stateSince: string | null;
  lastReportAt: string | null;
  speedKmh: number | null;
  ignition: boolean | null;
  position: { lat: number; lng: number } | null;
  headingDeg: number | null;
  alerts: VehicleAlert[];
  /** Key of the newest overspeed episode, for the client's siren (new key = new siren). */
  overspeedKey: string | null;
  /** True while the latest report is over the limit and fresh. */
  overspeedingNow: boolean;
}

const MIN = 60_000;
const iso = (t: number) => new Date(t).toISOString();
const isMoving = (p: MonitorPing) => p.speedKmh >= MOVING_KMH;

/** State and alerts for one vehicle. `pings` newest first. Pure. */
export function vehicleStatus(pings: readonly MonitorPing[], settings: MonitorSettings, now: number): VehicleStatus {
  const empty: VehicleStatus = {
    state: 'INACTIVE', stateSince: null, lastReportAt: null, speedKmh: null, ignition: null, position: null,
    headingDeg: null, alerts: [], overspeedKey: null, overspeedingNow: false,
  };
  const last = pings[0];
  if (!last) return empty;

  const ageMin = (now - last.at) / MIN;
  const base = {
    ...empty,
    lastReportAt: iso(last.at), speedKmh: last.speedKmh, ignition: last.ignition,
    position: { lat: last.lat, lng: last.lng }, headingDeg: last.headingDeg,
  };

  // What the last report says the vehicle was doing.
  const lastKind: 'MOVE' | 'IDLE' | 'STOP' = isMoving(last)
    ? 'MOVE'
    : last.ignition === false ? 'STOP'
      : last.ignition === true ? 'IDLE'
        : ageMin <= FRESH_MIN ? 'IDLE' : 'STOP';

  let state: VehicleState = lastKind;
  if (ageMin > settings.inactiveHours * 60) state = 'INACTIVE';
  else if (lastKind === 'MOVE' ? ageMin > settings.ncMovingMin : ageMin > settings.ncStoppedMin) state = 'NC';

  // How long it has been in the state: walk back over reports of the same kind.
  let since = last.at;
  if (state === 'NC' || state === 'INACTIVE') {
    since = last.at; // stopped communicating at its last report
  } else {
    const same = (p: MonitorPing) => (lastKind === 'MOVE' ? isMoving(p)
      : !isMoving(p) && (lastKind === 'STOP' ? p.ignition !== true : p.ignition !== false));
    for (const p of pings) { if (!same(p)) break; since = p.at; }
  }

  const alerts: VehicleAlert[] = [];
  const windowStart = now - ALERT_WINDOW_MIN * MIN;
  const recent = pings.filter((p) => p.at >= windowStart);

  if (state === 'IDLE') {
    const idleMin = Math.floor((now - since) / MIN);
    if (idleMin >= settings.excessIdleMin) {
      alerts.push({ type: 'EXCESS_IDLE', at: iso(last.at), since: iso(since), count: 1, detail: `Idle for ${idleMin} min` });
    }
  }

  // Overspeed episodes, oldest first so consecutive over-limit reports merge.
  const chrono = [...recent].reverse();
  const episodes: Array<{ start: number; end: number; max: number; reports: number }> = [];
  let open: (typeof episodes)[number] | null = null;
  for (const p of chrono) {
    if (p.speedKmh > settings.overspeedKmh) {
      if (!open) { open = { start: p.at, end: p.at, max: p.speedKmh, reports: 0 }; episodes.push(open); }
      open.end = p.at; open.max = Math.max(open.max, p.speedKmh); open.reports++;
    } else {
      open = null;
    }
  }
  let overspeedKey: string | null = null;
  if (episodes.length) {
    const latest = episodes[episodes.length - 1];
    const max = Math.max(...episodes.map((e) => e.max));
    overspeedKey = String(latest.start);
    alerts.push({
      type: 'OVERSPEED', at: iso(latest.end), since: iso(latest.start), count: episodes.length, maxSpeedKmh: Math.round(max),
      detail: `${Math.round(latest.max)} km/h (limit ${settings.overspeedKmh})${episodes.length > 1 ? ` · ${episodes.length} times in the last hour` : ''}`,
    });
  }
  const overspeedingNow = last.speedKmh > settings.overspeedKmh && ageMin <= FRESH_MIN;

  for (const type of ['HARSH_BRAKING', 'HARSH_ACCELERATION', 'HARSH_CORNERING'] as const) {
    const hits = recent.filter((p) => p.eventCode === type);
    if (hits.length) {
      alerts.push({ type, at: iso(hits[0].at), count: hits.length, detail: hits.length > 1 ? `${hits.length} times in the last hour` : 'Reported by the device' });
    }
  }

  return { ...base, state, stateSince: iso(since), alerts, overspeedKey, overspeedingNow };
}

export function stateCounts(states: readonly VehicleState[]): Record<VehicleState | 'ALL', number> {
  const c = { ALL: states.length, MOVE: 0, IDLE: 0, STOP: 0, NC: 0, INACTIVE: 0 };
  for (const s of states) c[s]++;
  return c;
}

export function alertCounts(all: ReadonlyArray<readonly VehicleAlert[]>): Record<AlertType, number> {
  const c = Object.fromEntries(ALERT_TYPES.map((t) => [t, 0])) as Record<AlertType, number>;
  for (const list of all) for (const a of list) c[a.type]++;
  return c;
}

// ── Action Centre ───────────────────────────────────────────────────────────

export interface ActionEvent {
  id: string; at: string; kind: AlertType | 'SOS' | 'NC' | 'INACTIVE';
  vehicleId: string; vehicleLabel: string; text: string; severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
}

const ALERT_SEVERITY: Record<AlertType, ActionEvent['severity']> = {
  OVERSPEED: 'HIGH', HARSH_BRAKING: 'MEDIUM', HARSH_ACCELERATION: 'MEDIUM', HARSH_CORNERING: 'MEDIUM', EXCESS_IDLE: 'LOW',
};

/** Feed entries for one vehicle: its alerts, plus going quiet. Pure. */
export function vehicleEvents(vehicleId: string, label: string, s: VehicleStatus): ActionEvent[] {
  const out: ActionEvent[] = s.alerts.map((a) => ({
    id: `${vehicleId}:${a.type}:${a.since ?? a.at}`, at: a.at, kind: a.type, vehicleId, vehicleLabel: label,
    text: `${ALERT_LABEL[a.type]} · ${a.detail}`, severity: ALERT_SEVERITY[a.type],
  }));
  // Inactive units (quiet for a day or more) stay out of the feed; NC ones are news.
  if (s.state === 'NC' && s.lastReportAt) {
    out.push({
      id: `${vehicleId}:NC:${s.lastReportAt}`, at: s.lastReportAt, kind: 'NC', vehicleId, vehicleLabel: label,
      text: 'Not communicating since its last report', severity: 'MEDIUM',
    });
  }
  return out;
}

export function sortEvents(events: ActionEvent[], limit = 50): ActionEvent[] {
  return [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

// ── Export ──────────────────────────────────────────────────────────────────

export interface MonitorRow {
  code: string | null; plate: string | null; vehicleType: string | null; driverName: string | null;
  status: VehicleStatus; busyIncidentNo: string | null;
}

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  // Leading = + - @ would run as a formula in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV for Excel (BOM so Arabic / accented names open correctly). Pure. */
export function monitorCsv(rows: readonly MonitorRow[]): string {
  const head = ['Vehicle', 'Plate', 'Type', 'Driver', 'State', 'In state since', 'Speed km/h', 'Ignition', 'Last report', 'Latitude', 'Longitude', 'Incident', 'Alerts'];
  const lines = rows.map((r) => [
    r.code, r.plate, r.vehicleType, r.driverName, STATE_LABEL[r.status.state], r.status.stateSince,
    r.status.speedKmh != null ? Math.round(r.status.speedKmh) : '', r.status.ignition == null ? '' : r.status.ignition ? 'On' : 'Off',
    r.status.lastReportAt, r.status.position?.lat ?? '', r.status.position?.lng ?? '', r.busyIncidentNo,
    r.status.alerts.map((a) => ALERT_LABEL[a.type]).join('; '),
  ].map(csvCell).join(','));
  return '\uFEFF' + [head.join(','), ...lines].join('\r\n');
}
