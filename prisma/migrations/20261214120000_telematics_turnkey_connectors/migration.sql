-- GA Blocker #6: Turnkey Telematics Connectors (Teltonika, Ruptela, Wialon, Geotab, Samsara)
-- Strictly additive & idempotent migration with fail-closed multi-tenant RLS.

CREATE TABLE IF NOT EXISTS public.telematics_connectors (
  id                        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 TEXT        NOT NULL,
  provider                  TEXT        NOT NULL,
  display_name              TEXT        NOT NULL,
  key_hash                  TEXT        NOT NULL,
  key_prefix                TEXT        NOT NULL,
  ingestion_mode            TEXT        NOT NULL DEFAULT 'WEBHOOK',
  api_base_url              TEXT,
  api_credentials_encrypted TEXT,
  is_active                 BOOLEAN     NOT NULL DEFAULT TRUE,
  last_ingested_at          TIMESTAMPTZ(6),
  last_synced_at            TIMESTAMPTZ(6),
  last_error                TEXT,
  total_pings_ingested      BIGINT      NOT NULL DEFAULT 0,
  created_by                TEXT,
  created_at                TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  deleted_at                TIMESTAMPTZ(6)
);

CREATE INDEX IF NOT EXISTS idx_telematics_connectors_tenant_id
  ON public.telematics_connectors (tenant_id);

CREATE INDEX IF NOT EXISTS idx_telematics_connectors_tenant_provider
  ON public.telematics_connectors (tenant_id, provider)
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_telematics_connectors_key_hash
  ON public.telematics_connectors (key_hash)
  WHERE deleted_at IS NULL;

ALTER TABLE public.telematics_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telematics_connectors FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.telematics_connectors;
CREATE POLICY tenant_isolation ON public.telematics_connectors FOR ALL
  USING (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.tenant_id', true) = '*'
    OR tenant_id::text = current_setting('app.tenant_id', true)
  );

CREATE TABLE IF NOT EXISTS public.telematics_device_mappings (
  id                 UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          TEXT             NOT NULL,
  connector_id       UUID             REFERENCES public.telematics_connectors(id) ON DELETE SET NULL,
  provider           TEXT             NOT NULL,
  external_device_id TEXT             NOT NULL,
  external_label     TEXT,
  vehicle_id         TEXT,
  mapping_status     TEXT             NOT NULL DEFAULT 'UNMAPPED',
  last_lat           DOUBLE PRECISION,
  last_lng           DOUBLE PRECISION,
  last_speed_kmh     DOUBLE PRECISION,
  last_odometer_km   DOUBLE PRECISION,
  last_fuel_pct      DOUBLE PRECISION,
  last_ignition      BOOLEAN,
  last_seen_at       TIMESTAMPTZ(6),
  ping_count         BIGINT           NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ(6)   NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ(6)   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_telematics_device_mappings_tenant_provider_ext
  ON public.telematics_device_mappings (tenant_id, provider, external_device_id);

CREATE INDEX IF NOT EXISTS idx_telematics_device_mappings_tenant_vehicle
  ON public.telematics_device_mappings (tenant_id, vehicle_id)
  WHERE vehicle_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_telematics_device_mappings_tenant_status
  ON public.telematics_device_mappings (tenant_id, mapping_status);

ALTER TABLE public.telematics_device_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telematics_device_mappings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.telematics_device_mappings;
CREATE POLICY tenant_isolation ON public.telematics_device_mappings FOR ALL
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.telematics_connectors TO fleet360_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.telematics_device_mappings TO fleet360_app;
  END IF;
END $$;
