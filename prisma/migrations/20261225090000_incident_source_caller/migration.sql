-- Incident source and caller mobile (IMS Operator User Guide 1.1, and the
-- Incident Source Report, 6.5).
--   incident_source: who reported it — CONTROL_ROOM, POLICE, PATROL, DRIVER,
--                    PUBLIC or OTHER (src/lib/incidents/source.ts).
--   caller_mobile:   the service requester's mobile number.
-- Both nullable; older incidents have neither. The code checks for the
-- columns first, so it is safe to deploy before this runs. One statement
-- per line, so the Neon SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS incident_source TEXT;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS caller_mobile TEXT;
