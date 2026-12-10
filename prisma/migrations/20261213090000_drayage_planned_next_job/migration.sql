-- Remain Coupled, phase 2: planned next job.
-- The evening before, dispatch can plan the truck's next L1 for after a coupled job returns to the port.
-- The planned L1 is reserved so nobody else assigns it overnight. When the driver taps Return to Port the
-- plan is re-checked and the L1 is chained on the same truck; Move to Yard or a detach releases it.
--   planned_next_l1_id   on the coupled (source) L1: the planned next L1
--   planned_next_set_at  when the plan was set
--   planned_next_set_by  who set it
--   reserved_for_job_id  on the planned L1: the source job it is reserved for

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS planned_next_l1_id TEXT;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS planned_next_set_at TIMESTAMPTZ;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS planned_next_set_by TEXT;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS reserved_for_job_id TEXT;

CREATE INDEX IF NOT EXISTS idx_drayage_jobs_reserved_for
  ON logistics_drayage_jobs (tenant_id, reserved_for_job_id)
  WHERE reserved_for_job_id IS NOT NULL;
