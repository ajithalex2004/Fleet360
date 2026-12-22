-- Incident attachments and per-user Incidents settings (IMS Operator User
-- Guide 1.2 "Incident Attachment Details" and the Setting(s) menu).
--
-- 1. operations.incident_attachments: files on an incident (photos, PDFs,
--    Office documents, text). The file itself is in object storage under
--    incidents/{tenant_id}/{incident_id}/...; url is its /uploads/... path,
--    which src/lib/storage/file-access.ts checks against this table before
--    serving it. Removing an attachment sets deleted_at.
-- 2. operations.incident_user_settings: each user's default Incidents page
--    and time zone (NULL time zone = the browser's).
--
-- tenant_id defaults to the session's app.tenant_id and the standard
-- tenant_isolation policy is forced. The code checks for these first, so it
-- is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

CREATE TABLE IF NOT EXISTS operations.incident_attachments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id TEXT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), ''), incident_id TEXT NOT NULL, file_name TEXT NOT NULL, url TEXT NOT NULL, size_bytes BIGINT NOT NULL, mime_type TEXT NOT NULL, description TEXT, uploaded_by TEXT, uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), deleted_at TIMESTAMPTZ, deleted_by TEXT);
CREATE INDEX IF NOT EXISTS idx_incident_attachments_incident ON operations.incident_attachments (tenant_id, incident_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_incident_attachments_url ON operations.incident_attachments (url);
GRANT SELECT, INSERT, UPDATE, DELETE ON operations.incident_attachments TO fleet360_app;
ALTER TABLE operations.incident_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.incident_attachments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations.incident_attachments;
CREATE POLICY tenant_isolation ON operations.incident_attachments FOR ALL USING ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true))) WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true)));

CREATE TABLE IF NOT EXISTS operations.incident_user_settings (tenant_id TEXT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), ''), user_id TEXT NOT NULL, default_page TEXT, time_zone TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (tenant_id, user_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON operations.incident_user_settings TO fleet360_app;
ALTER TABLE operations.incident_user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.incident_user_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations.incident_user_settings;
CREATE POLICY tenant_isolation ON operations.incident_user_settings FOR ALL USING ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true))) WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR ((tenant_id)::text = current_setting('app.tenant_id', true)));
