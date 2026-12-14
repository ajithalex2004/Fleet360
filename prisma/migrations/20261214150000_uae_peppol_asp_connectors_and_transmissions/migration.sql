-- UAE Peppol PINT-AE E-Invoicing: Accredited Service Provider (ASP) Connectors & FTA Status Tracking
-- Strictly additive & idempotent migration with fail-closed multi-tenant RLS.

CREATE TABLE IF NOT EXISTS public.peppol_asp_connectors (
  id                     UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              TEXT         NOT NULL,
  provider               TEXT         NOT NULL DEFAULT 'UAE_MOF_SANDBOX',
  environment            TEXT         NOT NULL DEFAULT 'SANDBOX',
  display_name           TEXT         NOT NULL,
  api_base_url           TEXT         NOT NULL,
  auth_url               TEXT,
  client_id              TEXT,
  client_secret_enc      TEXT,
  api_key_enc            TEXT,
  peppol_participant_id  TEXT,
  webhook_secret_hash    TEXT         NOT NULL,
  webhook_secret_prefix  TEXT         NOT NULL,
  auto_transmit_on_issue BOOLEAN      NOT NULL DEFAULT FALSE,
  is_active              BOOLEAN      NOT NULL DEFAULT TRUE,
  last_health_check_at   TIMESTAMPTZ(6),
  last_health_status     TEXT         NOT NULL DEFAULT 'UNVERIFIED',
  last_health_message    TEXT,
  created_by             TEXT,
  created_at             TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  deleted_at             TIMESTAMPTZ(6)
);

CREATE INDEX IF NOT EXISTS idx_peppol_asp_connectors_tenant_id
  ON public.peppol_asp_connectors (tenant_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_peppol_asp_connectors_tenant_active
  ON public.peppol_asp_connectors (tenant_id)
  WHERE deleted_at IS NULL AND is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_peppol_asp_connectors_webhook_hash
  ON public.peppol_asp_connectors (webhook_secret_hash)
  WHERE deleted_at IS NULL;

ALTER TABLE public.peppol_asp_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.peppol_asp_connectors FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.peppol_asp_connectors;
CREATE POLICY tenant_isolation ON public.peppol_asp_connectors FOR ALL
  USING (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  );

CREATE TABLE IF NOT EXISTS public.peppol_transmissions (
  id                       UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                TEXT           NOT NULL,
  connector_id             UUID           REFERENCES public.peppol_asp_connectors(id) ON DELETE SET NULL,
  source_table             TEXT           NOT NULL,
  source_id                TEXT           NOT NULL,
  document_number          TEXT           NOT NULL,
  document_type_code       TEXT           NOT NULL DEFAULT '380',
  preceding_invoice_number TEXT,
  submission_id            TEXT           NOT NULL,
  asp_provider             TEXT           NOT NULL,
  asp_environment          TEXT           NOT NULL DEFAULT 'SANDBOX',
  asp_document_id          TEXT,
  fta_clearance_id         TEXT,
  peppol_status            TEXT           NOT NULL DEFAULT 'QUEUED',
  fta_status               TEXT           NOT NULL DEFAULT 'PENDING',
  seller_trn               TEXT           NOT NULL,
  buyer_name               TEXT           NOT NULL,
  buyer_trn                TEXT,
  currency                 TEXT           NOT NULL DEFAULT 'AED',
  taxable_amount           NUMERIC(14,2)  NOT NULL DEFAULT 0,
  vat_amount               NUMERIC(14,2)  NOT NULL DEFAULT 0,
  total_amount             NUMERIC(14,2)  NOT NULL DEFAULT 0,
  xml_sha256               TEXT           NOT NULL,
  qr_code_base64           TEXT,
  validation_warnings      JSONB          NOT NULL DEFAULT '[]'::jsonb,
  status_history           JSONB          NOT NULL DEFAULT '[]'::jsonb,
  gateway_response_note    TEXT,
  error_details            TEXT,
  transmitted_at           TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  fta_cleared_at           TIMESTAMPTZ(6),
  last_polled_at           TIMESTAMPTZ(6),
  created_by               TEXT,
  created_at               TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_peppol_transmissions_tenant_submission
  ON public.peppol_transmissions (tenant_id, submission_id);

CREATE INDEX IF NOT EXISTS idx_peppol_transmissions_tenant_transmitted
  ON public.peppol_transmissions (tenant_id, transmitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_peppol_transmissions_tenant_source
  ON public.peppol_transmissions (tenant_id, source_table, source_id);

CREATE INDEX IF NOT EXISTS idx_peppol_transmissions_tenant_fta_status
  ON public.peppol_transmissions (tenant_id, fta_status);

CREATE INDEX IF NOT EXISTS idx_peppol_transmissions_tenant_doc_type
  ON public.peppol_transmissions (tenant_id, document_type_code);

ALTER TABLE public.peppol_transmissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.peppol_transmissions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.peppol_transmissions;
CREATE POLICY tenant_isolation ON public.peppol_transmissions FOR ALL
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.peppol_asp_connectors TO fleet360_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.peppol_transmissions TO fleet360_app;
  END IF;
END $$;
