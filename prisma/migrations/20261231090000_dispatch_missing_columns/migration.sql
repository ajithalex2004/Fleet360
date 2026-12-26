-- Columns the dispatch module reads and writes (src/lib/dispatch/schema.ts) that no migration created: the
-- tables came from earlier migrations with fewer columns, so driver check-in, vehicle location and dispatch
-- job creation failed on a database built from migrations. Only adds what is missing and changes no existing
-- values, so it does nothing where the columns already exist. One statement per line, so the Neon SQL Editor
-- runs it as written; idempotent.

ALTER TABLE IF EXISTS public.driver_availability ADD COLUMN IF NOT EXISTS shift_start TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.driver_availability ADD COLUMN IF NOT EXISTS shift_end TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.driver_availability ADD COLUMN IF NOT EXISTS current_job_id UUID;
ALTER TABLE IF EXISTS public.driver_availability ADD COLUMN IF NOT EXISTS last_ping TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.driver_availability ADD COLUMN IF NOT EXISTS hours_worked_today DECIMAL(5,2) DEFAULT 0;

ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS booking_id TEXT;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS pickup_lat DECIMAL(10,8);
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS pickup_lng DECIMAL(11,8);
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS dropoff_lat DECIMAL(10,8);
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS dropoff_lng DECIMAL(11,8);
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS zone_id TEXT;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS sla_deadline TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS preempted_from_job UUID;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS dispatch_score DECIMAL(6,4);
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS metadata JSONB;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS public.drivers ADD COLUMN IF NOT EXISTS rating DECIMAL(3,2) DEFAULT 4.5;
ALTER TABLE IF EXISTS public.drivers ADD COLUMN IF NOT EXISTS skill_tags JSONB DEFAULT '[]';
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS capacity INT;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS payload_kg DECIMAL(10,2) DEFAULT 0;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS volume_cbm DECIMAL(10,2) DEFAULT 0;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS has_wheelchair_ramp BOOLEAN DEFAULT FALSE;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS has_child_seat BOOLEAN DEFAULT FALSE;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS has_reefer BOOLEAN DEFAULT FALSE;
ALTER TABLE IF EXISTS public.vehicles ADD COLUMN IF NOT EXISTS hazmat_certified BOOLEAN DEFAULT FALSE;

-- vehicle_locations: the app keeps one row per vehicle (its last position) in lat/lng. The table from
-- 20260623150000 was a history keyed by id, with required latitude/longitude the app never fills in.
ALTER TABLE IF EXISTS public.vehicle_locations ADD COLUMN IF NOT EXISTS lat DECIMAL(10,8);
ALTER TABLE IF EXISTS public.vehicle_locations ADD COLUMN IF NOT EXISTS lng DECIMAL(11,8);
ALTER TABLE IF EXISTS public.vehicle_locations ADD COLUMN IF NOT EXISTS heading DECIMAL(5,2);
ALTER TABLE IF EXISTS public.vehicle_locations ADD COLUMN IF NOT EXISTS speed_kmh DECIMAL(6,2);
ALTER TABLE IF EXISTS public.vehicle_locations ADD COLUMN IF NOT EXISTS accuracy_m DECIMAL(6,2);
DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicle_locations' AND column_name = 'id' AND data_type = 'text') THEN ALTER TABLE public.vehicle_locations ALTER COLUMN id SET DEFAULT gen_random_uuid()::text; END IF; END $$;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicle_locations' AND column_name = 'latitude') THEN ALTER TABLE public.vehicle_locations ALTER COLUMN latitude DROP NOT NULL, ALTER COLUMN longitude DROP NOT NULL; END IF; END $$;
-- ON CONFLICT (vehicle_id) needs a unique vehicle_id. Skipped with a warning if a vehicle has several rows: none are deleted here.
DO $$ BEGIN IF to_regclass('public.vehicle_locations') IS NULL THEN RETURN; END IF; IF EXISTS (SELECT 1 FROM public.vehicle_locations GROUP BY vehicle_id HAVING COUNT(*) > 1) THEN RAISE WARNING 'vehicle_locations has several rows for one vehicle; unique index uq_vehicle_locations_vehicle not created'; ELSE CREATE UNIQUE INDEX IF NOT EXISTS uq_vehicle_locations_vehicle ON public.vehicle_locations (vehicle_id); END IF; END $$;
