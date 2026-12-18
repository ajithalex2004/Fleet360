-- Platform-Wide Unified User Push Notification Devices (Web Push VAPID & Mobile FCM)
-- Additive only: covers every authenticated Fleet360 user & role across all modules
-- (Fleet, Maintenance, Dispatch, Logistics, Leasing, Rental, Finance, Approvals,
--  FSM, Bus Ops, School Bus, Driver APK, Technician APK, and Desktop/Mobile Web).

CREATE TABLE IF NOT EXISTS user_push_devices (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      TEXT        NOT NULL,
  user_id        TEXT        NOT NULL,
  channel        TEXT        NOT NULL CHECK (channel IN ('FCM', 'WEB_PUSH')),
  platform       TEXT        NOT NULL DEFAULT 'WEB' CHECK (platform IN ('ANDROID', 'IOS', 'WEB')),
  app_surface    TEXT        NOT NULL DEFAULT 'WEB' CHECK (app_surface IN ('WEB', 'DRIVER_APK', 'TECHNICIAN_APK', 'MOBILE_PWA')),
  token          TEXT        NOT NULL,
  p256dh         TEXT,
  auth_secret    TEXT,
  device_label   TEXT,
  preferences    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sent_at   TIMESTAMPTZ,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_push_device_token UNIQUE (tenant_id, token)
);

CREATE INDEX IF NOT EXISTS idx_user_push_devices_user
  ON user_push_devices (tenant_id, user_id)
  WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_user_push_devices_surface
  ON user_push_devices (tenant_id, app_surface)
  WHERE is_active;

-- Row-Level Security & Runtime Role Grants
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON public.user_push_devices;
  CREATE POLICY tenant_isolation ON public.user_push_devices FOR ALL
    USING ((current_setting('app.tenant_id', true) = '*') OR (tenant_id = current_setting('app.tenant_id', true)))
    WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR (tenant_id = current_setting('app.tenant_id', true)));

  ALTER TABLE public.user_push_devices ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_push_devices FORCE ROW LEVEL SECURITY;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_push_devices TO fleet360_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_api_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_push_devices TO fleet360_api_role;
  END IF;
END $$;
