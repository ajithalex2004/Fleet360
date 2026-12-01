-- Field Service Management (Phase 1 — PR 3):
--   1. fsm_service_contracts       — AMC, OEM/Extended Warranty & SLA Retainer contracts
--   2. fsm_contract_coverages      — hierarchical inclusion/exclusion scopes (Customer, Site, Asset, Service Type)
--   3. fsm_contract_usage_ledger   — per-ticket PM / Reactive / Emergency visit quota & cap ledger
--   4. Additive columns on service_tickets (contract_id, entitlement_resolution)
--   5. Guarded additive warranty columns on asset_registry (warranty_provider, start/end, installed_at)
--
-- Additive only: existing rows and tickets remain untouched.

-- ── 1. Service Contracts (AMC / Warranty / SLA Retainer) ─────────────────────
CREATE TABLE IF NOT EXISTS fsm_service_contracts (
  id                        UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 TEXT          NOT NULL,
  contract_number           TEXT          NOT NULL,
  customer_id               TEXT          NOT NULL,
  title                     TEXT          NOT NULL,
  contract_type             TEXT          NOT NULL CHECK (contract_type IN (
                              'AMC_COMPREHENSIVE', 'AMC_NON_COMPREHENSIVE', 'AMC_LABOR_ONLY',
                              'OEM_WARRANTY', 'EXTENDED_WARRANTY', 'SLA_RETAINER'
                            )),
  status                    TEXT          NOT NULL DEFAULT 'DRAFT'
                              CHECK (status IN ('DRAFT', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED', 'RENEWED')),
  start_date                DATE          NOT NULL,
  end_date                  DATE          NOT NULL,
  auto_renew                BOOLEAN       NOT NULL DEFAULT FALSE,
  renewal_notice_days       INTEGER       NOT NULL DEFAULT 60 CHECK (renewal_notice_days BETWEEN 0 AND 365),
  renewal_alert_sent_at     TIMESTAMPTZ,
  contract_value            NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency                  TEXT          NOT NULL DEFAULT 'AED',
  billing_frequency         TEXT          NOT NULL DEFAULT 'ANNUAL'
                              CHECK (billing_frequency IN ('ONE_TIME', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL')),
  labor_covered             BOOLEAN       NOT NULL DEFAULT TRUE,
  parts_covered             BOOLEAN       NOT NULL DEFAULT FALSE,
  consumables_covered       BOOLEAN       NOT NULL DEFAULT FALSE,
  after_hours_covered       BOOLEAN       NOT NULL DEFAULT FALSE,
  parts_discount_pct        NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (parts_discount_pct BETWEEN 0 AND 100),
  labor_discount_pct        NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (labor_discount_pct BETWEEN 0 AND 100),
  per_incident_cap_amount   NUMERIC(14,2),
  annual_cap_amount         NUMERIC(14,2),
  included_pm_visits        INTEGER,
  included_reactive_visits  INTEGER,
  included_emergency_visits INTEGER,
  operating_calendar_id     UUID,
  sla_overrides             JSONB         NOT NULL DEFAULT '{}'::jsonb,
  sla_penalty_rules         JSONB         NOT NULL DEFAULT '{}'::jsonb,
  exclusions_notes          TEXT,
  document_url              TEXT,
  renewed_from_contract_id  UUID          REFERENCES fsm_service_contracts(id) ON DELETE SET NULL,
  created_by                TEXT,
  created_at                TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at                TIMESTAMPTZ,
  CONSTRAINT chk_fsm_contract_dates CHECK (end_date >= start_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_contract_number
  ON fsm_service_contracts (tenant_id, contract_number) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_contracts_customer_active
  ON fsm_service_contracts (tenant_id, customer_id, status, start_date, end_date) WHERE deleted_at IS NULL;

-- ── 2. Contract Coverage Scopes (Inclusions & Exclusions) ────────────────────
CREATE TABLE IF NOT EXISTS fsm_contract_coverages (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT          NOT NULL,
  contract_id       UUID          NOT NULL REFERENCES fsm_service_contracts(id) ON DELETE CASCADE,
  scope_level       TEXT          NOT NULL CHECK (scope_level IN ('CUSTOMER_ALL', 'SITE', 'ASSET', 'SERVICE_TYPE')),
  customer_site_id  UUID          REFERENCES customer_sites(id) ON DELETE CASCADE,
  asset_id          UUID,
  service_type_key  TEXT,
  is_excluded       BOOLEAN       NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fsm_contract_cov_lookup
  ON fsm_contract_coverages (tenant_id, contract_id, scope_level, customer_site_id, asset_id, service_type_key);

-- ── 3. Contract Visit Quota & Financial Usage Ledger ─────────────────────────
CREATE TABLE IF NOT EXISTS fsm_contract_usage_ledger (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT          NOT NULL,
  contract_id       UUID          NOT NULL REFERENCES fsm_service_contracts(id) ON DELETE CASCADE,
  ticket_id         UUID          NOT NULL REFERENCES service_tickets(id) ON DELETE CASCADE,
  usage_category    TEXT          NOT NULL CHECK (usage_category IN ('PM', 'REACTIVE', 'EMERGENCY')),
  visits_consumed   INTEGER       NOT NULL DEFAULT 1 CHECK (visits_consumed >= 0),
  covered_amount    NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes             TEXT,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_contract_usage_ticket
  ON fsm_contract_usage_ledger (tenant_id, contract_id, ticket_id);
CREATE INDEX IF NOT EXISTS idx_fsm_contract_usage_agg
  ON fsm_contract_usage_ledger (tenant_id, contract_id, usage_category);

-- ── 4. Additive Entitlement Columns on service_tickets ───────────────────────
ALTER TABLE service_tickets
  ADD COLUMN IF NOT EXISTS contract_id            UUID REFERENCES fsm_service_contracts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS entitlement_resolution JSONB;

CREATE INDEX IF NOT EXISTS idx_service_tickets_contract
  ON service_tickets (tenant_id, contract_id)
  WHERE contract_id IS NOT NULL AND deleted_at IS NULL;

-- ── 5. Guarded Additive Warranty Columns on asset_registry ───────────────────
DO $$
BEGIN
  IF to_regclass('public.asset_registry') IS NOT NULL THEN
    ALTER TABLE asset_registry
      ADD COLUMN IF NOT EXISTS warranty_provider   TEXT,
      ADD COLUMN IF NOT EXISTS warranty_start_date DATE,
      ADD COLUMN IF NOT EXISTS warranty_end_date   DATE,
      ADD COLUMN IF NOT EXISTS installed_at        DATE;
  END IF;
END $$;

-- ── 6. Row-Level Security & Runtime Role Grants ──────────────────────────────
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'fsm_service_contracts',
    'fsm_contract_coverages',
    'fsm_contract_usage_ledger'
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
