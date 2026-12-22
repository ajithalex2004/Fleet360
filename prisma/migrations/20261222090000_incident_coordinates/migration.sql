-- Incident coordinates.
-- Incidents only stored a free-text location, so nothing could put them on a
-- map and the triage agent had to guess where they were. The Report Incident
-- form now captures a point from the reporter's GPS or a map pin; these
-- columns store it. All nullable: typed-only locations stay as they are.
--   location_source: GPS (device location) or MAP (pin dropped on a map).
--   location_accuracy_m: GPS accuracy radius in metres, when the device gave one.
-- The application checks for these columns before using them, so the code
-- is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS location_accuracy_m DOUBLE PRECISION;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS location_source TEXT;
