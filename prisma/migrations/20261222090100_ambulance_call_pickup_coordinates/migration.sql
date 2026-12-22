-- Emergency Response call pickup coordinates.
-- Calls only stored a free-text pickup location. The New Emergency Call form
-- now captures a point from the dispatcher's GPS or a map pin; these columns
-- store it. All nullable: typed-only pickups stay as they are.
--   pickup_location_source: GPS (device location) or MAP (pin dropped on a map).
--   pickup_accuracy_m: GPS accuracy radius in metres, when the device gave one.
-- The application checks for these columns before using them, so the code
-- is safe to deploy before this runs. One statement per line, so the Neon
-- SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_accuracy_m DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_location_source TEXT;
