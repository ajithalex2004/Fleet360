-- Vehicle Monitor (IMS Operator User Guide 3): device ignition and driving
-- events on GPS pings, and per-tenant monitor thresholds.
--
-- 1. fleet.bus_gps_pings.ignition / event_code: the telematics gateway already
--    parsed ignition and harsh braking / acceleration flags but dropped them.
--    It now stores them (event_code HARSH_BRAKING, HARSH_ACCELERATION or
--    HARSH_CORNERING; NULL for an ordinary ping). They are written with raw
--    SQL and are not in schema.prisma's BusGpsPing yet: Prisma returns every
--    model column on create, so adding them there before this migration has
--    run would break GPS ingest. Add them to the model once this is applied.
-- 2. operations.incident_monitor_settings: one row per tenant with the
--    overspeed limit and the excess-idle, not-communicating and inactive
--    thresholds. Tenants without a row use the defaults in
--    src/lib/incidents/vehicle-monitor.ts.
--
-- tenant_id defaults to the session's app.tenant_id and the standard
-- tenant_isolation policy is forced. The code checks for these first, so it
-- is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS fleet.bus_gps_pings ADD COLUMN IF NOT EXISTS ignition BOOLEAN;
ALTER TABLE IF EXISTS fleet.bus_gps_pings ADD COLUMN IF NOT EXISTS event_code TEXT;

CREATE TABLE IF NOT EXISTS operations.incident_monitor_settings (tenant_id TEXT PRIMARY KEY DEFAULT NULLIF(current_setting('app.tenant_id', true), ''), overspeed_kmh INT NOT NULL DEFAULT 100, excess_idle_min INT NOT NULL DEFAULT 15, nc_moving_min INT NOT NULL DEFAULT 30, nc_stopped_min INT NOT NULL DEFAULT 120, inactive_hours INT NOT NULL DEFAULT 24, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
GRANT SELECT, INSERT, UPDATE, DELETE ON operations.incident_monitor_settings TO fleet360_app;
ALTER TABLE operations.incident_monitor_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.incident_monitor_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations.incident_monitor_settings;
CREATE POLICY tenant_isolation ON operations.incident_monitor_settings FOR ALL USING ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true))) WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true)));
