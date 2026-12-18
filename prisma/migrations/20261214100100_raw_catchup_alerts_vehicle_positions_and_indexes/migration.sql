-- KNOWN-DRIFT-001 catch-up (2/2): promote all remaining out-of-band DDL from
-- prisma/raw/*.sql into tracked, idempotent Prisma migrations so fresh database
-- replays match prisma/schema.prisma and production Neon.
--
-- Covers:
--   1. public.alerts Alert Engine columns + partial dedup & SLA indexes
--   2. public.bus_ops_vehicle_positions table + indexes + fail-closed tenant RLS
--   3. Remaining bus_routes, trip_schedules, garages, vehicles, and
--      bus_route_variant_versions columns & indexes from prisma/raw/*.sql
--
-- Strictly additive & idempotent (IF NOT EXISTS / DO guards) — safe no-op on
-- environments where prisma/raw/*.sql was previously applied out-of-band.

-- ── 1. Alert Engine columns & indexes on public.alerts ───────────────────────
ALTER TABLE public.alerts
  ADD COLUMN IF NOT EXISTS code               TEXT,
  ADD COLUMN IF NOT EXISTS source_module      TEXT,
  ADD COLUMN IF NOT EXISTS source_event_id    UUID,
  ADD COLUMN IF NOT EXISTS subject_type       TEXT,
  ADD COLUMN IF NOT EXISTS subject_id         TEXT,
  ADD COLUMN IF NOT EXISTS dedupe_key         TEXT,
  ADD COLUMN IF NOT EXISTS channels           TEXT[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS recipients         TEXT[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS context            JSONB,
  ADD COLUMN IF NOT EXISTS acknowledged_at    TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS acknowledged_by    TEXT,
  ADD COLUMN IF NOT EXISTS resolved_at        TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS resolved_by        TEXT,
  ADD COLUMN IF NOT EXISTS resolution_note    TEXT,
  ADD COLUMN IF NOT EXISTS sla_ack_due_at     TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS sla_resolve_due_at TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS escalation_level   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_escalated_at  TIMESTAMPTZ(6);

CREATE UNIQUE INDEX IF NOT EXISTS uq_alerts_open_dedupe
  ON public.alerts (tenant_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL
    AND resolved_at IS NULL
    AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_alerts_code            ON public.alerts (code);
CREATE INDEX IF NOT EXISTS idx_alerts_source          ON public.alerts (source_module, source_event_id);
CREATE INDEX IF NOT EXISTS idx_alerts_subject         ON public.alerts (subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_alerts_sla_ack_due     ON public.alerts (sla_ack_due_at) WHERE acknowledged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_sla_resolve_due ON public.alerts (sla_resolve_due_at) WHERE resolved_at IS NULL;

-- ── 2. public.bus_ops_vehicle_positions (live staff-transport positions) ─────
CREATE TABLE IF NOT EXISTS public.bus_ops_vehicle_positions (
  id                 UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          TEXT             NOT NULL,
  vehicle_id         TEXT             NOT NULL,
  vehicle_plate      TEXT,
  route_id           UUID,
  route_name         TEXT,
  trip_id            UUID,
  driver_id          TEXT,
  driver_name        TEXT,
  lat                DOUBLE PRECISION NOT NULL,
  lng                DOUBLE PRECISION NOT NULL,
  speed_kmh          DOUBLE PRECISION NOT NULL DEFAULT 0,
  heading_deg        INT              NOT NULL DEFAULT 0,
  status             TEXT             NOT NULL DEFAULT 'EN_ROUTE',
  next_stop_name     TEXT,
  next_stop_eta      TIMESTAMPTZ(6),
  passengers_onboard INT              NOT NULL DEFAULT 0,
  last_ping_at       TIMESTAMPTZ(6)   NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ(6)   NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ(6)   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bovp_vehicle ON public.bus_ops_vehicle_positions (vehicle_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_bovp_tenant         ON public.bus_ops_vehicle_positions (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_bovp_route          ON public.bus_ops_vehicle_positions (route_id);

ALTER TABLE public.bus_ops_vehicle_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bus_ops_vehicle_positions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.bus_ops_vehicle_positions;
CREATE POLICY tenant_isolation ON public.bus_ops_vehicle_positions FOR ALL
  USING (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.bus_ops_vehicle_positions TO fleet360_app;
  END IF;
END $$;

-- ── 3. Remaining columns & indexes from prisma/raw/*.sql ─────────────────────
ALTER TABLE public.bus_routes
  ADD COLUMN IF NOT EXISTS code TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_bus_routes_tenant_code
  ON public.bus_routes (tenant_id, code)
  WHERE code IS NOT NULL;

ALTER TABLE public.trip_schedules
  ADD COLUMN IF NOT EXISTS template_id TEXT,
  ADD COLUMN IF NOT EXISTS merged_into_trip_id TEXT,
  ADD COLUMN IF NOT EXISTS route_variant_version_id TEXT;

CREATE INDEX IF NOT EXISTS idx_trip_schedules_template
  ON public.trip_schedules (template_id);

CREATE INDEX IF NOT EXISTS idx_trip_schedules_variant_version
  ON public.trip_schedules (route_variant_version_id);

CREATE INDEX IF NOT EXISTS idx_trip_schedules_merged_into
  ON public.trip_schedules (merged_into_trip_id)
  WHERE merged_into_trip_id IS NOT NULL;

ALTER TABLE public.garages
  ADD COLUMN IF NOT EXISTS place_id TEXT;

CREATE INDEX IF NOT EXISTS idx_garages_place_id
  ON public.garages (place_id);

ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS home_depot_id TEXT;

CREATE INDEX IF NOT EXISTS idx_vehicles_home_depot
  ON public.vehicles (home_depot_id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'bus_route_variant_versions'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_bus_route_variant_versions_one_published
      ON public.bus_route_variant_versions (variant_id)
      WHERE status = 'PUBLISHED' AND deleted_at IS NULL;
  END IF;
END $$;
