-- bus_pretrip_checks: the Prisma model BusPreTripCheck selects updated_at and deleted_at, which no migration
-- created, so every pre-trip check read and write failed on a database built from migrations: the school bus and
-- staff transport checklists, trip departure, the automatic trip start and disruption recovery. Departure reads
-- deleted_at to skip withdrawn checks, so the columns are added here, not removed from the model.
-- Adds nullable columns only; does nothing where they already exist.

ALTER TABLE IF EXISTS public.bus_pretrip_checks ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ(6);
ALTER TABLE IF EXISTS public.bus_pretrip_checks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ(6);
