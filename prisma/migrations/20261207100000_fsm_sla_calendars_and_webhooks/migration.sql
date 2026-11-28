-- Field Service Management (Phase 1 — PR 4):
--   1. fsm_operating_calendars  — business hours & 24/7 operating schedules per tenant
--   2. fsm_calendar_holidays    — public/site holidays excluded from business-hours SLA clocks
--   3. Additive calendar link on customer_sites + SLA pause & 3-milestone columns on service_tickets
--   4. fsm_sla_pauses           — audited SLA clock pause/resume intervals
--   5. fsm_sla_escalation_logs  — deduplicated 3-milestone (Response / On-Site / Resolution) escalation log
--   6. fsm_webhook_endpoints & fsm_webhook_deliveries — HMAC-signed outbound FSM event webhooks
--
-- Additive only: existing rows and tickets remain untouched.

-- ── 1. Operating Calendars ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_operating_calendars (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  code            TEXT          NOT NULL,
  name            TEXT          NOT NULL,
  timezone        TEXT          NOT NULL DEFAULT 'Asia/Dubai',
  is_24_7         BOOLEAN       NOT NULL DEFAULT FALSE,
  is_default      BOOLEAN       NOT NULL DEFAULT FALSE,
  weekly_hours    JSONB         NOT NULL DEFAULT '{
    "1":[{"start":"08:00","end":"18:00"}],
    "2":[{"start":"08:00","end":"18:00"}],
    "3":[{"start":"08:00","end":"18:00"}],
    "4":[{"start":"08:00","end":"18:00"}],
    "5":[{"start":"08:00","end":"18:00"}]
  }'::jsonb,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_cal_tenant_code
  ON fsm_operating_calendars (tenant_id, code) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_cal_tenant_default
  ON fsm_operating_calendars (tenant_id, is_default) WHERE deleted_at IS NULL;

-- ── 2. Calendar Holidays ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_calendar_holidays (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  calendar_id     UUID          NOT NULL REFERENCES fsm_operating_calendars(id) ON DELETE CASCADE,
  holiday_date    DATE          NOT NULL,
  name            TEXT          NOT NULL,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fsm_cal_holiday UNIQUE (tenant_id, calendar_id, holiday_date)
);
CREATE INDEX IF NOT EXISTS idx_fsm_cal_holidays_lookup
  ON fsm_calendar_holidays (tenant_id, calendar_id, holiday_date);

-- ── 3. Additive Operating Calendar & SLA Pause / Milestone Columns ───────────
ALTER TABLE customer_sites
  ADD COLUMN IF NOT EXISTS operating_calendar_id UUID REFERENCES fsm_operating_calendars(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_fsm_contracts_calendar
  ON fsm_service_contracts (tenant_id, operating_calendar_id)
  WHERE operating_calendar_id IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE service_tickets
  ADD COLUMN IF NOT EXISTS sla_paused_at         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_pause_reason      TEXT,
  ADD COLUMN IF NOT EXISTS sla_total_paused_mins INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sla_response_due_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_onsite_due_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_resolution_due_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_service_tickets_sla_paused
  ON service_tickets (tenant_id, sla_paused_at)
  WHERE sla_paused_at IS NOT NULL AND deleted_at IS NULL;

-- ── 4. SLA Clock Pause / Resume Audit Intervals ──────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_sla_pauses (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  ticket_id       UUID          NOT NULL REFERENCES service_tickets(id) ON DELETE CASCADE,
  reason_code     TEXT          NOT NULL CHECK (reason_code IN (
                    'PENDING_CUSTOMER_APPROVAL', 'PENDING_PARTS', 'SITE_ACCESS_DENIED',
                    'CUSTOMER_RESCHEDULED', 'FORCE_MAJEURE', 'OTHER'
                  )),
  reason_notes    TEXT,
  paused_by       TEXT,
  paused_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  resumed_by      TEXT,
  resumed_at      TIMESTAMPTZ,
  paused_minutes  INTEGER,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_sla_active_pause
  ON fsm_sla_pauses (tenant_id, ticket_id) WHERE resumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_sla_pauses_ticket
  ON fsm_sla_pauses (tenant_id, ticket_id, paused_at DESC);

-- ── 5. Deduplicated 3-Milestone SLA Escalation Logs ──────────────────────────
CREATE TABLE IF NOT EXISTS fsm_sla_escalation_logs (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  ticket_id       UUID          NOT NULL REFERENCES service_tickets(id) ON DELETE CASCADE,
  milestone       TEXT          NOT NULL CHECK (milestone IN ('RESPONSE', 'ON_SITE', 'RESOLUTION')),
  tier            TEXT          NOT NULL CHECK (tier IN ('WARNING_80', 'TIER_2_ESCALATED', 'TIER_3_BREACHED')),
  target_role     TEXT          NOT NULL,
  channel         TEXT          NOT NULL CHECK (channel IN ('IN_APP', 'EMAIL', 'WHATSAPP', 'SMS', 'WEBHOOK')),
  recipient       TEXT,
  sent_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fsm_sla_esc_dedup UNIQUE (tenant_id, ticket_id, milestone, tier, channel)
);
CREATE INDEX IF NOT EXISTS idx_fsm_sla_esc_recent
  ON fsm_sla_escalation_logs (tenant_id, sent_at DESC);

-- ── 6. Outbound FSM Webhook Endpoints & Delivery Audit Log ───────────────────
CREATE TABLE IF NOT EXISTS fsm_webhook_endpoints (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT          NOT NULL,
  name              TEXT          NOT NULL,
  target_url        TEXT          NOT NULL,
  signing_secret    TEXT          NOT NULL,
  events            TEXT[]        NOT NULL DEFAULT ARRAY[
                      'fsm.ticket.created',
                      'fsm.ticket.sla_warning',
                      'fsm.ticket.sla_breached',
                      'fsm.ticket.sla_paused',
                      'fsm.ticket.sla_resumed',
                      'fsm.visit.dispatched',
                      'fsm.visit.completed',
                      'fsm.fsr.signed'
                    ],
  is_active         BOOLEAN       NOT NULL DEFAULT TRUE,
  last_delivered_at TIMESTAMPTZ,
  last_status_code  INTEGER,
  last_error        TEXT,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fsm_webhooks_active
  ON fsm_webhook_endpoints (tenant_id, is_active) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS fsm_webhook_deliveries (
  id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        TEXT          NOT NULL,
  endpoint_id      UUID          NOT NULL REFERENCES fsm_webhook_endpoints(id) ON DELETE CASCADE,
  event_type       TEXT          NOT NULL,
  ticket_id        UUID,
  payload          JSONB         NOT NULL DEFAULT '{}'::jsonb,
  http_status      INTEGER,
  response_excerpt TEXT,
  duration_ms      INTEGER,
  delivered_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fsm_webhook_deliv_recent
  ON fsm_webhook_deliveries (tenant_id, delivered_at DESC);

-- ── 7. Row-Level Security & Runtime Role Grants ──────────────────────────────
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'fsm_operating_calendars',
    'fsm_calendar_holidays',
    'fsm_sla_pauses',
    'fsm_sla_escalation_logs',
    'fsm_webhook_endpoints',
    'fsm_webhook_deliveries'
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
