-- Job cards belong to the maintenance request the work order screen shows.
-- They hung off "WorkOrder", which the app never fills, so none could be saved.
-- Additive: existing rows keep their work_order_id. Safe to run twice.

ALTER TABLE "public"."job_cards" ADD COLUMN IF NOT EXISTS "request_id" TEXT;
ALTER TABLE "public"."job_cards" ALTER COLUMN "work_order_id" DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'fk_jc_request' AND conrelid = 'public.job_cards'::regclass
  ) THEN
    ALTER TABLE "public"."job_cards"
      ADD CONSTRAINT "fk_jc_request" FOREIGN KEY ("request_id")
      REFERENCES "public"."maintenance_requests"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_job_cards_request_id" ON "public"."job_cards"("request_id");
