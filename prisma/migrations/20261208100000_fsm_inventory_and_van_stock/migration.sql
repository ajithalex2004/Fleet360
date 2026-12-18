-- Field Service Management (Phase 2A — PR 7):
--   1. fsm_warehouses       — central depots, regional stores & technician van stock locations
--   2. fsm_part_catalog     — tenant spare parts, consumables, tools & serialized assemblies
--   3. fsm_stock_balances   — real-time on-hand, reserved & min/max par levels per warehouse/van
--   4. fsm_work_order_parts — ticket/visit part reservations, consumption, AMC coverage & cost-ledger link
--   5. fsm_stock_movements  — immutable stock movement audit ledger (receipt, issue, van transfer, return, RMA)
--   6. fsm_rma_returns      — defective spare part return tracking (vendor RMA lifecycle)
--
-- Additive only: existing rows and Phase 1 FSM tables remain untouched.

-- ── 1. Warehouses & Technician Van Stock Locations ───────────────────────────
CREATE TABLE IF NOT EXISTS fsm_warehouses (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  code            TEXT          NOT NULL,
  name            TEXT          NOT NULL,
  warehouse_type  TEXT          NOT NULL DEFAULT 'CENTRAL'
                    CHECK (warehouse_type IN ('CENTRAL', 'REGIONAL', 'VAN')),
  technician_id   UUID          REFERENCES fsm_technicians(id) ON DELETE SET NULL,
  vehicle_id      TEXT,
  territory_id    UUID          REFERENCES fsm_territories(id) ON DELETE SET NULL,
  address         TEXT,
  latitude        NUMERIC(10,7),
  longitude       NUMERIC(10,7),
  is_active       BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_warehouses_tenant_code
  ON fsm_warehouses (tenant_id, code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_warehouses_tech_van
  ON fsm_warehouses (tenant_id, technician_id)
  WHERE warehouse_type = 'VAN' AND technician_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_warehouses_tenant_type
  ON fsm_warehouses (tenant_id, warehouse_type) WHERE deleted_at IS NULL AND is_active;

-- ── 2. Spare Parts & Consumables Catalog ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_part_catalog (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             TEXT          NOT NULL,
  sku                   TEXT          NOT NULL,
  name                  TEXT          NOT NULL,
  description           TEXT,
  category              TEXT          NOT NULL DEFAULT 'SPARE_PART'
                          CHECK (category IN ('SPARE_PART', 'CONSUMABLE', 'TOOL', 'ASSEMBLY', 'SAFETY')),
  uom                   TEXT          NOT NULL DEFAULT 'EA'
                          CHECK (uom IN ('EA', 'M', 'KG', 'L', 'BOX', 'SET', 'ROLL')),
  is_serialized         BOOLEAN       NOT NULL DEFAULT FALSE,
  unit_cost             NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  unit_sell_price       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_sell_price >= 0),
  currency              TEXT          NOT NULL DEFAULT 'AED',
  default_supplier_name TEXT,
  manufacturer          TEXT,
  manufacturer_part_no  TEXT,
  warranty_months       INTEGER       CHECK (warranty_months IS NULL OR warranty_months >= 0),
  is_active             BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  deleted_at            TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_part_catalog_tenant_sku
  ON fsm_part_catalog (tenant_id, sku) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_part_catalog_tenant_cat
  ON fsm_part_catalog (tenant_id, category) WHERE deleted_at IS NULL AND is_active;

-- ── 3. Per-Warehouse / Van Stock Balances & Par Levels ───────────────────────
CREATE TABLE IF NOT EXISTS fsm_stock_balances (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  warehouse_id    UUID          NOT NULL REFERENCES fsm_warehouses(id) ON DELETE CASCADE,
  part_id         UUID          NOT NULL REFERENCES fsm_part_catalog(id) ON DELETE CASCADE,
  qty_on_hand     NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  qty_reserved    NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  min_par_level   NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (min_par_level >= 0),
  max_par_level   NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (max_par_level >= 0),
  bin_location    TEXT,
  last_counted_at TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_fsm_stock_reserved_le_onhand CHECK (qty_reserved <= qty_on_hand)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_stock_balances_wh_part
  ON fsm_stock_balances (tenant_id, warehouse_id, part_id);
CREATE INDEX IF NOT EXISTS idx_fsm_stock_balances_part
  ON fsm_stock_balances (tenant_id, part_id);

-- ── 4. Work Order Parts (Reservations, Consumption, AMC Coverage & Cost Link) ─
CREATE TABLE IF NOT EXISTS fsm_work_order_parts (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT          NOT NULL,
  ticket_id           UUID          NOT NULL REFERENCES service_tickets(id) ON DELETE CASCADE,
  visit_id            UUID          REFERENCES fsm_work_visits(id) ON DELETE SET NULL,
  part_id             UUID          NOT NULL REFERENCES fsm_part_catalog(id),
  warehouse_id        UUID          NOT NULL REFERENCES fsm_warehouses(id),
  status              TEXT          NOT NULL DEFAULT 'RESERVED'
                        CHECK (status IN ('RESERVED', 'CONSUMED', 'RETURNED', 'CANCELLED')),
  serial_number       TEXT,
  qty_reserved        NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  qty_consumed        NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_consumed >= 0),
  qty_returned        NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_returned >= 0),
  unit_cost           NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_price          NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_pct        NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  billable_amount     NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency            TEXT          NOT NULL DEFAULT 'AED',
  covered_by_contract BOOLEAN       NOT NULL DEFAULT FALSE,
  contract_id         UUID          REFERENCES fsm_service_contracts(id) ON DELETE SET NULL,
  cost_ledger_line_id UUID,
  consumed_by_tech_id UUID          REFERENCES fsm_technicians(id) ON DELETE SET NULL,
  notes               TEXT,
  idempotency_key     UUID,
  consumed_at         TIMESTAMPTZ,
  created_by          TEXT,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_wo_parts_idemp
  ON fsm_work_order_parts (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fsm_wo_parts_ticket
  ON fsm_work_order_parts (tenant_id, ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fsm_wo_parts_visit
  ON fsm_work_order_parts (tenant_id, visit_id) WHERE visit_id IS NOT NULL;

-- ── 5. Immutable Stock Movements Ledger ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_stock_movements (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT          NOT NULL,
  movement_type     TEXT          NOT NULL CHECK (movement_type IN (
                      'RECEIPT', 'ISSUE_TO_WO', 'VAN_TRANSFER',
                      'RETURN_TO_STOCK', 'ADJUSTMENT', 'RMA_OUT'
                    )),
  part_id           UUID          NOT NULL REFERENCES fsm_part_catalog(id),
  from_warehouse_id UUID          REFERENCES fsm_warehouses(id) ON DELETE SET NULL,
  to_warehouse_id   UUID          REFERENCES fsm_warehouses(id) ON DELETE SET NULL,
  ticket_id         UUID          REFERENCES service_tickets(id) ON DELETE SET NULL,
  visit_id          UUID          REFERENCES fsm_work_visits(id) ON DELETE SET NULL,
  work_order_part_id UUID         REFERENCES fsm_work_order_parts(id) ON DELETE SET NULL,
  rma_id            UUID,
  qty               NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  unit_cost         NUMERIC(14,2) NOT NULL DEFAULT 0,
  serial_number     TEXT,
  reference_no      TEXT,
  notes             TEXT,
  performed_by      TEXT,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fsm_stock_movements_recent
  ON fsm_stock_movements (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fsm_stock_movements_part
  ON fsm_stock_movements (tenant_id, part_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fsm_stock_movements_ticket
  ON fsm_stock_movements (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;

-- ── 6. Defective Part RMA Returns ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fsm_rma_returns (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       TEXT          NOT NULL,
  rma_number      TEXT          NOT NULL,
  ticket_id       UUID          REFERENCES service_tickets(id) ON DELETE SET NULL,
  visit_id        UUID          REFERENCES fsm_work_visits(id) ON DELETE SET NULL,
  asset_id        UUID,
  part_id         UUID          NOT NULL REFERENCES fsm_part_catalog(id),
  warehouse_id    UUID          REFERENCES fsm_warehouses(id) ON DELETE SET NULL,
  serial_number   TEXT,
  qty             NUMERIC(14,3) NOT NULL DEFAULT 1 CHECK (qty > 0),
  defect_reason   TEXT          NOT NULL,
  vendor_name     TEXT,
  vendor_rma_no   TEXT,
  status          TEXT          NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'APPROVED', 'SHIPPED', 'CREDITED', 'REPLACED', 'REJECTED')),
  credit_amount   NUMERIC(14,2),
  currency        TEXT          NOT NULL DEFAULT 'AED',
  shipped_at      TIMESTAMPTZ,
  resolved_at     TIMESTAMPTZ,
  notes           TEXT,
  created_by      TEXT,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fsm_rma_returns_number
  ON fsm_rma_returns (tenant_id, rma_number);
CREATE INDEX IF NOT EXISTS idx_fsm_rma_returns_status
  ON fsm_rma_returns (tenant_id, status, created_at DESC);

-- ── 7. Row-Level Security & Runtime Role Grants ──────────────────────────────
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'fsm_warehouses',
    'fsm_part_catalog',
    'fsm_stock_balances',
    'fsm_work_order_parts',
    'fsm_stock_movements',
    'fsm_rma_returns'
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
