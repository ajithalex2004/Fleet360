-- Remaining "Create Incident" fields (IMS Operator User Guide 1.1).
--   contact_name / contact_number: who to reach at the scene; the number is
--                    separate from the requester's own (caller_mobile).
--   remarks:         operator's remarks, apart from the description.
--   requested_vehicle_type_id: the type of vehicle the incident needs
--                    (vehicle_types.id as text).
-- All nullable; older incidents have none. The code checks for the columns
-- first and keeps the values in the incident's timeline until they exist, so
-- it is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS contact_name TEXT;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS contact_number TEXT;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS remarks TEXT;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS requested_vehicle_type_id TEXT;
