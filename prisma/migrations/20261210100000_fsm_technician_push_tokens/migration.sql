-- Field Service Management: Technician Push Notification Tokens (FCM & Web Push)
-- Additive only: stores Android/iOS FCM device tokens and browser/PWA Web Push
-- subscriptions for instant technician dispatch and ticket assignment alerts.

CREATE TABLE IF NOT EXISTS fsm_technician_push_tokens (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      TEXT        NOT NULL,
  technician_id  UUID        NOT NULL REFERENCES fsm_technicians(id) ON DELETE CASCADE,
  user_id        TEXT,
  channel        TEXT        NOT NULL CHECK (channel IN ('FCM', 'WEB_PUSH')),
  platform       TEXT        NOT NULL DEFAULT 'ANDROID' CHECK (platform IN ('ANDROID', 'IOS', 'WEB')),
  token          TEXT        NOT NULL,
  p256dh         TEXT,
  auth_secret    TEXT,
  device_label   TEXT,
  is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sent_at   TIMESTAMPTZ,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fsm_tech_push_token UNIQUE (tenant_id, token)
);

CREATE INDEX IF NOT EXISTS idx_fsm_tech_push_tokens_tech
  ON fsm_technician_push_tokens (tenant_id, technician_id)
  WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_fsm_tech_push_tokens_user
  ON fsm_technician_push_tokens (tenant_id, user_id)
  WHERE is_active AND user_id IS NOT NULL;

-- Row-Level Security & Runtime Role Grants
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON public.fsm_technician_push_tokens;
  CREATE POLICY tenant_isolation ON public.fsm_technician_push_tokens FOR ALL
    USING ((current_setting('app.tenant_id', true) = '*') OR (tenant_id = current_setting('app.tenant_id', true)))
    WITH CHECK ((current_setting('app.tenant_id', true) = '*') OR (tenant_id = current_setting('app.tenant_id', true)));

  ALTER TABLE public.fsm_technician_push_tokens ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.fsm_technician_push_tokens FORCE ROW LEVEL SECURITY;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.fsm_technician_push_tokens TO fleet360_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet360_api_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.fsm_technician_push_tokens TO fleet360_api_role;
  END IF;
END $$;
