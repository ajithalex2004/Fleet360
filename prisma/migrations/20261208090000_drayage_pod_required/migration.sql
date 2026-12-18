-- Optional L2 "Awaiting POD" stage.
-- When a container is flagged pod_required, its L2 empty-return job must capture a
-- Proof of Delivery at the warehouse ramp (status AWAITING_POD) before it can depart
-- for the terminal. Default FALSE: POD is not required unless explicitly flagged.

ALTER TABLE logistics_drayage_containers
  ADD COLUMN IF NOT EXISTS pod_required BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE logistics_drayage_jobs
  ADD COLUMN IF NOT EXISTS pod_required BOOLEAN NOT NULL DEFAULT FALSE;
