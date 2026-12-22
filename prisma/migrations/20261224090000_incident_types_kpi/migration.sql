-- Incident types with KPI targets, and the zone an incident falls in
-- (IMS Operator User Guide 6.1 Clearing KPI and 6.6 Response KPI).
--
-- 1. operations.incident_types: the tenant's incident types (code, English
--    and Arabic name) with a response-time target inside the zone, one
--    outside it, and a clearance-time target, in minutes. Tenants without
--    rows use the built-in types and targets in src/lib/incidents/types.ts.
-- 2. operations.incidents.in_zone: whether the incident's GPS / map point
--    fell inside one of the tenant's Operational Zone places when it was
--    reported (NULL = no point, counted as outside); zone_place_id names it.
--
-- tenant_id defaults to the session's app.tenant_id and the standard
-- tenant_isolation policy is forced. The code checks for these first, so it
-- is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

CREATE TABLE IF NOT EXISTS operations.incident_types (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id TEXT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), ''), code TEXT NOT NULL, name TEXT NOT NULL, name_ar TEXT, response_kpi_inside_min INT, response_kpi_outside_min INT, clearance_kpi_min INT, active BOOLEAN NOT NULL DEFAULT TRUE, sort_order INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE UNIQUE INDEX IF NOT EXISTS uq_incident_types_tenant_code ON operations.incident_types (tenant_id, code);
GRANT SELECT, INSERT, UPDATE, DELETE ON operations.incident_types TO fleet360_app;
ALTER TABLE operations.incident_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.incident_types FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations.incident_types;
CREATE POLICY tenant_isolation ON operations.incident_types FOR ALL USING ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true))) WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true)));

ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS in_zone BOOLEAN;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS zone_place_id TEXT;
