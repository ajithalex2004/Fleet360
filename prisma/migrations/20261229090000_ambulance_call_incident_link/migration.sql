-- The incident an emergency call was created from.
-- A MEDICAL incident or medical SOS opens an ambulance call, but the call only
-- named the incident in its notes, so its progress never reached the incident.
--   incident_id: operations.incidents.id, NULL for calls logged by hand.
-- Calls created before this runs stay unlinked.
-- The application checks for the column before using it, so the code is safe
-- to deploy before this runs. One statement per line, so the Neon SQL Editor
-- runs it as written; additive and idempotent.

ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS incident_id TEXT;
CREATE INDEX IF NOT EXISTS idx_amb_calls_incident ON public.ambulance_calls (tenant_id, incident_id) WHERE incident_id IS NOT NULL;
