-- Phase P1 Core Operational Parity: IMS + CAD Essentials
-- ------------------------------------------------------
-- Strictly additive & idempotent (zero DROP TABLE / DROP COLUMN / TRUNCATE).
-- Adds:
--  1. public.incident_evidence         — Photo / dashcam / video / audio / PDF evidence vault
--  2. public.incident_rca              — 5-Whys, Preventability, Fault & Root Cause Analysis
--  3. public.incident_capa_actions     — Corrective & Preventive Action tracker with verification
--  4. public.emergency_sla_escalations — Server-side SLA breach ladder log (idempotent per tier)
--  5. Additive columns on operations.incidents (grounding, work_order, SLA, cost)
--  6. Additive columns on public.ambulance_calls (non-linear dispositions, hospital place link, traffic ETA, SLA)
--  7. FORCE ROW LEVEL SECURITY + tenant_isolation policies + fleet360_app grants on all new tables

-- ── 1. operations.incidents: grounding, workshop link, SLA, cost ─────────────
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS vehicle_grounded   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS work_order_id      UUID;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS work_order_no      TEXT;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS sla_deadline       TIMESTAMPTZ;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS sla_breached_at    TIMESTAMPTZ;
ALTER TABLE IF EXISTS operations.incidents ADD COLUMN IF NOT EXISTS estimated_cost_aed NUMERIC(12,2);

-- ── 2. public.ambulance_calls: dispositions, spatial.places, traffic ETA, SLA
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS disposition          TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS disposition_notes    TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS refusal_signed_by    TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS destination_place_id TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS eta_minutes          INT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS eta_distance_km      DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS eta_provider         TEXT;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS sla_deadline         TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.ambulance_calls ADD COLUMN IF NOT EXISTS sla_breached_at      TIMESTAMPTZ;

-- ── 3. public.incident_evidence ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.incident_evidence (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     TEXT        NOT NULL,
  incident_id   TEXT        NOT NULL,
  evidence_type TEXT        NOT NULL DEFAULT 'PHOTO',
  file_name     TEXT        NOT NULL,
  file_url      TEXT,
  file_data     TEXT,
  mime_type     TEXT,
  file_size     BIGINT,
  caption       TEXT,
  captured_at   TIMESTAMPTZ,
  uploaded_by   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_evidence_tenant_inc
  ON public.incident_evidence (tenant_id, incident_id, created_at DESC);

-- ── 4. public.incident_rca ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.incident_rca (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            TEXT        NOT NULL,
  incident_id          TEXT        NOT NULL UNIQUE,
  preventability       TEXT        NOT NULL DEFAULT 'PENDING',
  fault_party          TEXT        DEFAULT 'UNKNOWN',
  primary_cause        TEXT,
  contributing_factors JSONB       NOT NULL DEFAULT '[]',
  five_whys            JSONB       NOT NULL DEFAULT '[]',
  root_cause_summary   TEXT,
  lessons_learned      TEXT,
  assessed_by          TEXT,
  assessed_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_rca_tenant_prev
  ON public.incident_rca (tenant_id, preventability);

-- ── 5. public.incident_capa_actions ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.incident_capa_actions (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        TEXT        NOT NULL,
  incident_id      TEXT        NOT NULL,
  action_type      TEXT        NOT NULL DEFAULT 'CORRECTIVE',
  title            TEXT        NOT NULL,
  description      TEXT,
  owner_name       TEXT        NOT NULL,
  owner_email      TEXT,
  due_date         DATE,
  priority         TEXT        NOT NULL DEFAULT 'MEDIUM',
  status           TEXT        NOT NULL DEFAULT 'OPEN',
  completion_notes TEXT,
  verified_by      TEXT,
  verified_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_capa_tenant_inc
  ON public.incident_capa_actions (tenant_id, incident_id, status);
CREATE INDEX IF NOT EXISTS idx_incident_capa_tenant_due
  ON public.incident_capa_actions (tenant_id, status, due_date);

-- ── 6. public.emergency_sla_escalations ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.emergency_sla_escalations (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT        NOT NULL,
  entity_type       TEXT        NOT NULL,
  entity_id         TEXT        NOT NULL,
  entity_ref        TEXT,
  priority          TEXT        NOT NULL,
  sla_target_min    INT         NOT NULL,
  elapsed_min       INT         NOT NULL,
  escalation_tier   INT         NOT NULL DEFAULT 1,
  channels_notified JSONB       NOT NULL DEFAULT '[]',
  status            TEXT        NOT NULL DEFAULT 'OPEN',
  acknowledged_by   TEXT,
  acknowledged_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_emergency_sla_unique_tier
  ON public.emergency_sla_escalations (tenant_id, entity_type, entity_id, escalation_tier);
CREATE INDEX IF NOT EXISTS idx_emergency_sla_tenant_status
  ON public.emergency_sla_escalations (tenant_id, status, created_at DESC);

-- ── 7. Enable FORCE ROW LEVEL SECURITY + tenant_isolation + grants ───────────
DO $$
DECLARE
  tbl TEXT;
  tbls TEXT[] := ARRAY[
    'incident_evidence',
    'incident_rca',
    'incident_capa_actions',
    'emergency_sla_escalations'
  ];
BEGIN
  FOREACH tbl IN ARRAY tbls LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I FOR ALL USING ((current_setting(''app.tenant_id'', true) = ''*'') OR (tenant_id = current_setting(''app.tenant_id'', true))) WITH CHECK ((current_setting(''app.tenant_id'', true) = ''*'') OR (tenant_id = current_setting(''app.tenant_id'', true)))',
      tbl
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO fleet360_app', tbl);
    END IF;
  END LOOP;
END $$;
