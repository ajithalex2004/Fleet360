-- P0 Architectural Stabilization: Incident & Ambulance Management
-- ---------------------------------------------------------------
-- 1. Unifies ambulance_calls <-> dispatch_jobs <-> operations.incidents via
--    bidirectional foreign references (dispatch_job_id, ambulance_call_id, incident_id).
-- 2. Adds geospatial coordinates (lat/lng) to operations.incidents and ambulance_calls.
-- 3. Adds required_level, cancellation metadata, and audit-safe sequences for
--    collision-free incident_no and call_no generation.
-- 4. Strictly additive & idempotent (zero DROP TABLE / DROP COLUMN / TRUNCATE).

-- ── 1. operations.incidents: geospatial + ambulance link + query indexes ─────
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS ambulance_call_id UUID;

CREATE INDEX IF NOT EXISTS idx_operations_incidents_tenant_status
  ON operations.incidents (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_operations_incidents_tenant_date
  ON operations.incidents (tenant_id, incident_date DESC);

-- ── 2. public.ambulance_calls: dispatch bridge, coordinates, level, cancel ───
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS dispatch_job_id UUID;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS incident_id TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS required_level TEXT NOT NULL DEFAULT 'BLS';
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS dropoff_lat DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS dropoff_lng DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_amb_calls_tenant_status
  ON public.ambulance_calls (tenant_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_amb_calls_dispatch_job_id
  ON public.ambulance_calls (dispatch_job_id) WHERE dispatch_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_amb_calls_incident_id
  ON public.ambulance_calls (incident_id) WHERE incident_id IS NOT NULL;

-- ── 3. public.dispatch_jobs: reverse link to ambulance_calls & incidents ─────
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS ambulance_call_id UUID;
ALTER TABLE IF EXISTS public.dispatch_jobs ADD COLUMN IF NOT EXISTS incident_id TEXT;

CREATE INDEX IF NOT EXISTS idx_dj_ambulance_call_id
  ON public.dispatch_jobs (ambulance_call_id) WHERE ambulance_call_id IS NOT NULL;

-- ── 4. public.ambulance_capabilities: operational metadata ───────────────────
ALTER TABLE IF EXISTS public.ambulance_capabilities ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE IF EXISTS public.ambulance_capabilities ADD COLUMN IF NOT EXISTS notes TEXT;

-- ── 5. public.ambulance_unit_assignments: 1-to-many multi-unit dispatch ──────
CREATE TABLE IF NOT EXISTS public.ambulance_unit_assignments (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT        NOT NULL,
  call_id         UUID        NOT NULL REFERENCES public.ambulance_calls(id) ON DELETE CASCADE,
  dispatch_job_id UUID,
  vehicle_id      TEXT        NOT NULL,
  driver_id       TEXT,
  paramedic_name  TEXT,
  unit_role       TEXT        NOT NULL DEFAULT 'PRIMARY',
  status          TEXT        NOT NULL DEFAULT 'ASSIGNED',
  assigned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  on_scene_at     TIMESTAMPTZ,
  released_at     TIMESTAMPTZ,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_amb_unit_assign_tenant_call
  ON public.ambulance_unit_assignments (tenant_id, call_id);
CREATE INDEX IF NOT EXISTS idx_amb_unit_assign_tenant_veh
  ON public.ambulance_unit_assignments (tenant_id, vehicle_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_amb_unit_assign_active_pair
  ON public.ambulance_unit_assignments (call_id, vehicle_id)
  WHERE status NOT IN ('RELEASED', 'STOOD_DOWN');

ALTER TABLE public.ambulance_unit_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ambulance_unit_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.ambulance_unit_assignments;
CREATE POLICY tenant_isolation ON public.ambulance_unit_assignments
  FOR ALL
  USING (
    (current_setting('app.tenant_id', true) = '*')
    OR (tenant_id = current_setting('app.tenant_id', true))
  )
  WITH CHECK (
    (current_setting('app.tenant_id', true) = '*')
    OR (tenant_id = current_setting('app.tenant_id', true))
  );

-- ── 6. Collision-free sequences for incident & ambulance call numbers ────────
CREATE SEQUENCE IF NOT EXISTS public.incident_no_seq START 1;
CREATE SEQUENCE IF NOT EXISTS public.ambulance_call_no_seq START 1;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.ambulance_unit_assignments TO fleet360_app;
    GRANT USAGE, SELECT ON SEQUENCE public.incident_no_seq TO fleet360_app;
    GRANT USAGE, SELECT ON SEQUENCE public.ambulance_call_no_seq TO fleet360_app;
  END IF;
END $$;
