-- Odometer readings the Driver App saves with a shift. The code reads and writes them but no migration created
-- them, so starting a shift failed on a database built from migrations. Nullable; only adds what is missing.
-- One statement per line, so the Neon SQL Editor runs it as written; idempotent.

ALTER TABLE IF EXISTS public.shifts ADD COLUMN IF NOT EXISTS start_odometer DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.shifts ADD COLUMN IF NOT EXISTS end_odometer DOUBLE PRECISION;
