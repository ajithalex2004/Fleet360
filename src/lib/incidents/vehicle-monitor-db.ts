/**
 * Database side of the Incidents Vehicle Monitor: the tenant's thresholds
 * (operations.incident_monitor_settings) and each response vehicle's recent
 * GPS pings, turned into states, alerts and the Action Centre feed by the
 * pure rules in vehicle-monitor.ts. Ignition and device events are read only
 * once migration 20261226090000_vehicle_monitor has run; before that the
 * rules fall back to speed and reporting gaps.
 */
import { hasColumns } from '@/lib/incidents/coordinates';
import { listResponseVehicles, type ResponseVehicle } from '@/lib/incidents/dispatch-db';
import {
  ALERT_WINDOW_MIN, DEFAULT_MONITOR_SETTINGS, PINGS_PER_VEHICLE, sortEvents, vehicleEvents, vehicleStatus,
  type ActionEvent, type MonitorPing, type MonitorSettings, type VehicleStatus,
} from '@/lib/incidents/vehicle-monitor';

type Tx = {
  $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<number>;
};

export const PING_MONITOR_COLUMNS = { schema: 'fleet', table: 'bus_gps_pings', columns: ['ignition', 'event_code'] } as const;
export const MONITOR_SETTINGS_COLUMNS = {
  schema: 'operations', table: 'incident_monitor_settings',
  columns: ['tenant_id', 'overspeed_kmh', 'excess_idle_min', 'nc_moving_min', 'nc_stopped_min', 'inactive_hours'],
} as const;
/** How far back pings are read for state durations and alerts. */
export const HISTORY_HOURS = 6;

export async function getMonitorSettings(tx: Tx, tenantId: string): Promise<{ settings: MonitorSettings; editable: boolean }> {
  if (!(await hasColumns(tx, MONITOR_SETTINGS_COLUMNS))) return { settings: DEFAULT_MONITOR_SETTINGS, editable: false };
  const rows = await tx.$queryRawUnsafe<Array<Record<string, number>>>(
    `SELECT overspeed_kmh, excess_idle_min, nc_moving_min, nc_stopped_min, inactive_hours
       FROM operations.incident_monitor_settings WHERE tenant_id = $1`,
    tenantId,
  );
  const r = rows[0];
  return {
    editable: true,
    settings: r ? {
      overspeedKmh: Number(r.overspeed_kmh), excessIdleMin: Number(r.excess_idle_min), ncMovingMin: Number(r.nc_moving_min),
      ncStoppedMin: Number(r.nc_stopped_min), inactiveHours: Number(r.inactive_hours),
    } : DEFAULT_MONITOR_SETTINGS,
  };
}

export async function saveMonitorSettings(tx: Tx, tenantId: string, s: MonitorSettings, by: string | null): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO operations.incident_monitor_settings
       (tenant_id, overspeed_kmh, excess_idle_min, nc_moving_min, nc_stopped_min, inactive_hours, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (tenant_id) DO UPDATE SET
       overspeed_kmh = EXCLUDED.overspeed_kmh, excess_idle_min = EXCLUDED.excess_idle_min,
       nc_moving_min = EXCLUDED.nc_moving_min, nc_stopped_min = EXCLUDED.nc_stopped_min,
       inactive_hours = EXCLUDED.inactive_hours, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    tenantId, s.overspeedKmh, s.excessIdleMin, s.ncMovingMin, s.ncStoppedMin, s.inactiveHours, by,
  );
}

interface PingRow {
  vehicle_id: string; latitude: number; longitude: number; speed_kmh: number | null; heading_deg: number | null;
  occurred_at: Date; ignition?: boolean | null; event_code?: string | null;
}

const toPing = (r: PingRow): MonitorPing => ({
  at: new Date(r.occurred_at).getTime(), lat: Number(r.latitude), lng: Number(r.longitude),
  speedKmh: Number(r.speed_kmh ?? 0), headingDeg: r.heading_deg != null ? Number(r.heading_deg) : null,
  ignition: r.ignition ?? null, eventCode: r.event_code ?? null,
});

/** Newest-first pings per vehicle: recent history, or just the last report for quiet units. */
export async function loadPings(tx: Tx, tenantId: string, vehicleIds: string[], now: number): Promise<Map<string, MonitorPing[]>> {
  const out = new Map<string, MonitorPing[]>();
  if (vehicleIds.length === 0) return out;
  const extra = (await hasColumns(tx, PING_MONITOR_COLUMNS)) ? ', ignition, event_code' : '';
  // Reports stamped in the future (device clock skew) would pin a unit as "just reported".
  const until = new Date(now + 5 * 60_000);
  const recent = await tx.$queryRawUnsafe<PingRow[]>(
    `SELECT vehicle_id, latitude, longitude, speed_kmh, heading_deg, occurred_at${extra}
       FROM (
         SELECT g.*, ROW_NUMBER() OVER (PARTITION BY g.vehicle_id ORDER BY g.occurred_at DESC) AS rn
           FROM fleet.bus_gps_pings g
          WHERE g.tenant_id = $1 AND g.vehicle_id = ANY($2::text[]) AND g.occurred_at >= $3 AND g.occurred_at <= $4
       ) x
      WHERE rn <= ${PINGS_PER_VEHICLE}
      ORDER BY vehicle_id, occurred_at DESC`,
    tenantId, vehicleIds, new Date(now - HISTORY_HOURS * 3600_000), until,
  );
  for (const r of recent) {
    const list = out.get(r.vehicle_id) ?? [];
    list.push(toPing(r));
    out.set(r.vehicle_id, list);
  }
  const quiet = vehicleIds.filter((id) => !out.has(id));
  if (quiet.length) {
    const last = await tx.$queryRawUnsafe<PingRow[]>(
      `SELECT v.id AS vehicle_id, p.latitude, p.longitude, p.speed_kmh, p.heading_deg, p.occurred_at${extra ? ', p.ignition, p.event_code' : ''}
         FROM unnest($2::text[]) AS v(id)
         JOIN LATERAL (
           SELECT * FROM fleet.bus_gps_pings g
            WHERE g.tenant_id = $1 AND g.vehicle_id = v.id AND g.occurred_at <= $3
            ORDER BY g.occurred_at DESC LIMIT 1
         ) p ON TRUE`,
      tenantId, quiet, until,
    );
    for (const r of last) out.set(r.vehicle_id, [toPing(r)]);
  }
  return out;
}

/** SOS button presses from the telematics gateway, for the Action Centre. */
async function sosEvents(tx: Tx, tenantId: string, labels: Map<string, string>, now: number): Promise<ActionEvent[]> {
  if (labels.size === 0) return [];
  const rows = await tx.$queryRawUnsafe<Array<{ id: string; subject_id: string; title: string | null; created_at: Date }>>(
    `SELECT id::text AS id, subject_id, title, created_at
       FROM alerts
      WHERE tenant_id = $1 AND code = 'SOS_PANIC_TRIGGERED' AND subject_type = 'Vehicle'
        AND subject_id = ANY($2::text[]) AND created_at >= $3 AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 20`,
    tenantId, [...labels.keys()], new Date(now - ALERT_WINDOW_MIN * 60_000),
  );
  return rows.map((r) => ({
    id: `sos:${r.id}`, at: new Date(r.created_at).toISOString(), kind: 'SOS' as const, vehicleId: r.subject_id,
    vehicleLabel: labels.get(r.subject_id) ?? 'Vehicle', text: 'SOS button pressed', severity: 'CRITICAL' as const,
  }));
}

export interface MonitorVehicle {
  id: string; code: string | null; plate: string | null; vehicleType: string | null; driverName: string | null;
  vehicleStatus: string | null; busyIncidentId: string | null; busyIncidentNo: string | null;
  status: VehicleStatus;
}

export const vehicleLabel = (v: Pick<ResponseVehicle, 'vehicle_code' | 'plate_number'>) => v.vehicle_code || v.plate_number || 'Vehicle';

export async function loadMonitor(tx: Tx, tenantId: string, settings: MonitorSettings, now = Date.now()): Promise<{ vehicles: MonitorVehicle[]; events: ActionEvent[] }> {
  const fleet = await listResponseVehicles(tx, tenantId);
  const pings = await loadPings(tx, tenantId, fleet.map((v) => v.id), now);
  const vehicles = fleet.map((v) => ({
    id: v.id, code: v.vehicle_code, plate: v.plate_number, vehicleType: v.vehicle_type, driverName: v.driver_name,
    vehicleStatus: v.status, busyIncidentId: v.busy_incident_id, busyIncidentNo: v.busy_incident_no,
    status: vehicleStatus(pings.get(v.id) ?? [], settings, now),
  }));
  const labels = new Map(fleet.map((v) => [v.id, vehicleLabel(v)]));
  const events = sortEvents([
    ...vehicles.flatMap((v) => vehicleEvents(v.id, labels.get(v.id)!, v.status)),
    ...(await sosEvents(tx, tenantId, labels, now)),
  ]);
  return { vehicles, events };
}
