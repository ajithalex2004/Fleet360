-- Incident dispatch lifecycle (IMS Operator User Guide, section 1).
--
-- 1. operations.incident_dispatches: one row per response vehicle sent to an
--    incident, with a timestamp for every stage (dispatched, job received,
--    accepted, moving, reached location, external service requested /
--    reached, completed) and for the ways it can end (rejected, reassigned,
--    cancelled). Response time = moving -> reached, clearance time =
--    reached -> completed (src/lib/incidents/dispatch-lifecycle.ts).
-- 2. operations.incidents: when it completed or was cancelled, and why.
--
-- tenant_id defaults to the session's app.tenant_id and the standard
-- tenant_isolation policy is forced, as for every tenant table.
-- The application checks the table exists before using it, so the code is
-- safe to deploy before this runs (dispatch is then unavailable).
-- One statement per line, so the Neon SQL Editor runs it as written;
-- idempotent.

CREATE TABLE IF NOT EXISTS operations.incident_dispatches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id TEXT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), ''), incident_id TEXT NOT NULL, vehicle_id TEXT NOT NULL, driver_id TEXT, status TEXT NOT NULL DEFAULT 'DISPATCHED', is_additional BOOLEAN NOT NULL DEFAULT FALSE, reassigned_from UUID, dispatched_by TEXT, dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), job_received_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ, moving_at TIMESTAMPTZ, reached_at TIMESTAMPTZ, external_requested_at TIMESTAMPTZ, external_reached_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, rejected_at TIMESTAMPTZ, reassigned_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, reject_reason TEXT, external_resource TEXT, delay_reason TEXT, last_update_reason TEXT, last_updated_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_incident_dispatches_incident ON operations.incident_dispatches (tenant_id, incident_id);
CREATE INDEX IF NOT EXISTS idx_incident_dispatches_vehicle_status ON operations.incident_dispatches (vehicle_id, status);
CREATE INDEX IF NOT EXISTS idx_incident_dispatches_driver_status ON operations.incident_dispatches (driver_id, status);
GRANT SELECT, INSERT, UPDATE, DELETE ON operations.incident_dispatches TO fleet360_app;
ALTER TABLE operations.incident_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.incident_dispatches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations.incident_dispatches;
CREATE POLICY tenant_isolation ON operations.incident_dispatches FOR ALL USING ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true))) WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true)));

ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
