-- Remain Coupled (L1 -> L2 workflow).
-- At a Ramp / Yard placement the driver can keep the truck and chassis coupled to the container
-- (live unload / load) instead of detaching. While coupled, the truck, driver and chassis stay on
-- the job and the ETC timer never moves it to Reassign or clears the truck.
--   remain_coupled     TRUE while the truck stays coupled at the placement
--   coupled_at         when the driver chose Remain Coupled (waiting time at the customer)
--   unload_complete_at when the driver confirmed Unloading / Loading Complete
-- New statuses (text column, no enum change): UNLOAD_LOAD_COMPLETE, SHUNTING_TO_YARD, SHUNTING_TO_RAMP.

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS remain_coupled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS coupled_at TIMESTAMPTZ;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS unload_complete_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_drayage_jobs_remain_coupled
  ON logistics_drayage_jobs (tenant_id)
  WHERE remain_coupled = TRUE;
