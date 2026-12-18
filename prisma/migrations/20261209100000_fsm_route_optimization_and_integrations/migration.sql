-- Field Service Management (Phase 2B — PR 8):
--   1. fsm_route_plans      — multi-stop field service route optimization runs (DRAFT -> COMMITTED)
--   2. fsm_route_plan_stops — sequenced technician route legs, arrival windows, ETAs & map polylines
--   3. fsm_ingestion_keys   — per-tenant SHA-256 hashed API keys for IoT/BMS & Inbound Email-to-Ticket
--   4. fsm_ingestion_events — deduplication & audit trail for IoT/BMS alarms, Inbound Emails & Finance AR pushes
--
-- Additive only: existing rows and Phase 1 / Phase 2A tables remain untouched.

-- ── 1. Multi-Stop Route Optimization Plans ───────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_route_plans (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT          NOT NULL,
  plan_date           DATE          NOT NULL,
  name                TEXT          NOT NULL,
  status              TEXT          NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT', 'COMMITTED', 'SUPERSEDED', 'CANCELLED')),
  objective           TEXT          NOT NULL DEFAULT 'balanced'
                        CHECK (objective IN ('distance', 'duration', 'balanced')),
  matrix_provider     TEXT          NOT NULL DEFAULT 'haversine',
  territory_id        UUID          REFERENCES fsm_territories(id) ON DELETE SET NULL,
  technicians_used    INTEGER       NOT NULL DEFAULT 0,
  stops_assigned      INTEGER       NOT NULL DEFAULT 0,
  stops_unassigned    INTEGER       NOT NULL DEFAULT 0,
  total_distance_km   NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_drive_mins    INTEGER       NOT NULL DEFAULT 0,
  total_work_mins     INTEGER       NOT NULL DEFAULT 0,
  distance_saved_km   NUMERIC(10,2) NOT NULL DEFAULT 0,
  distance_saved_pct  NUMERIC(5,2)  NOT NULL DEFAULT 0,
  unassigned_json     JSONB         NOT NULL DEFAULT '[]'::jsonb,
  committed_at        TIMESTAMPTZ,
  committed_by        TEXT,
  created_by          TEXT,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fsm_route_plans_date
  ON fsm_route_plans (tenant_id, plan_date DESC, created_at DESC);

-- ── 2. Route Plan Sequenced Stops & Polylines ────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_route_plan_stops (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             TEXT          NOT NULL,
  route_plan_id         UUID          NOT NULL REFERENCES fsm_route_plans(id) ON DELETE CASCADE,
  technician_id         UUID          NOT NULL REFERENCES fsm_technicians(id) ON DELETE CASCADE,
  ticket_id             UUID          NOT NULL REFERENCES service_tickets(id) ON DELETE CASCADE,
  visit_id              UUID          REFERENCES fsm_work_visits(id) ON DELETE SET NULL,
  stop_sequence         SMALLINT      NOT NULL CHECK (stop_sequence >= 1),
  site_name             TEXT,
  site_address          TEXT,
  latitude              NUMERIC(10,7) NOT NULL,
  longitude             NUMERIC(10,7) NOT NULL,
  leg_distance_km       NUMERIC(10,2) NOT NULL DEFAULT 0,
  leg_drive_mins        INTEGER       NOT NULL DEFAULT 0,
  estimated_work_mins   INTEGER       NOT NULL DEFAULT 60,
  planned_arrival_at    TIMESTAMPTZ   NOT NULL,
  planned_departure_at  TIMESTAMPTZ   NOT NULL,
  window_start_at       TIMESTAMPTZ,
  window_end_at         TIMESTAMPTZ,
  on_time               BOOLEAN       NOT NULL DEFAULT TRUE,
  late_mins             INTEGER       NOT NULL DEFAULT 0,
  route_polyline        JSONB,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fsm_route_stop_seq UNIQUE (tenant_id, route_plan_id, technician_id, stop_sequence)
);

CREATE INDEX IF NOT EXISTS idx_fsm_route_plan_stops_plan
  ON fsm_route_plan_stops (tenant_id, route_plan_id, technician_id, stop_sequence);

-- ── 3. Per-Tenant IoT/BMS & Inbound Email Ingestion Keys ─────────────────────
CREATE TABLE IF NOT EXISTS fsm_ingestion_keys (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT          NOT NULL,
  source_type         TEXT          NOT NULL CHECK (source_type IN ('IOT_BMS', 'INBOUND_EMAIL')),
  name                TEXT          NOT NULL,
  key_prefix          TEXT          NOT NULL,
  key_hash            TEXT          NOT NULL,
  default_ticket_type TEXT          NOT NULL DEFAULT 'MAINTENANCE',
  default_priority    TEXT          NOT NULL DEFAULT 'High',
  dedup_window_mins   INTEGER       NOT NULL DEFAULT 60 CHECK (dedup_window_mins BETWEEN 0 AND 1440),
  is_active           BOOLEAN       NOT NULL DEFAULT TRUE,
  last_used_at        TIMESTAMPTZ,
  created_by          TEXT,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at          TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_ingestion_keys_hash
  ON fsm_ingestion_keys (key_hash);
CREATE INDEX IF NOT EXISTS idx_fsm_ingestion_keys_tenant
  ON fsm_ingestion_keys (tenant_id, source_type) WHERE deleted_at IS NULL AND is_active;

-- ── 4. Enterprise Ingestion & AR Sync Audit Events ───────────────────────────
CREATE TABLE IF NOT EXISTS fsm_ingestion_events (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT          NOT NULL,
  source_type         TEXT          NOT NULL CHECK (source_type IN ('IOT_BMS', 'INBOUND_EMAIL', 'FINANCE_AR_PUSH')),
  dedup_key           TEXT,
  external_ref        TEXT,
  sender_or_device    TEXT,
  subject_or_alarm    TEXT,
  severity            TEXT,
  matched_asset_id    UUID,
  matched_customer_id TEXT,
  ticket_id           UUID          REFERENCES service_tickets(id) ON DELETE SET NULL,
  finance_invoice_id  TEXT,
  outcome             TEXT          NOT NULL CHECK (outcome IN (
                        'CREATED', 'DEDUPLICATED', 'THREADED', 'INVOICED', 'IGNORED', 'ERROR'
                      )),
  error_message       TEXT,
  payload_summary     JSONB         NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fsm_ingestion_events_dedup
  ON fsm_ingestion_events (tenant_id, source_type, dedup_key, created_at DESC)
  WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_ingestion_events_recent
  ON fsm_ingestion_events (tenant_id, created_at DESC);

-- ── 5. Row-Level Security & Runtime Role Grants ──────────────────────────────
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'fsm_route_plans',
    'fsm_route_plan_stops',
    'fsm_ingestion_keys',
    'fsm_ingestion_events'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I FOR ALL '
      'USING ((current_setting(''app.tenant_id'', true) = ''*'') OR (tenant_id = current_setting(''app.tenant_id'', true))) '
      'WITH CHECK ((current_setting(''app.tenant_id'', true) = ''*'') OR (tenant_id = current_setting(''app.tenant_id'', true)))',
      tbl
    );
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO fleet360_app', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_api_role') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO fleet360_api_role', tbl);
    END IF;
  END LOOP;
END $$;
