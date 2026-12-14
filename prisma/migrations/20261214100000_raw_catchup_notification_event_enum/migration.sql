-- KNOWN-DRIFT-001 catch-up (1/2): promote prisma/raw/add_trip_notification_events.sql
-- into the tracked Prisma migration history.
--
-- Idempotently appends the Staff Transport / bus-ops trip lifecycle values to
-- the public."NotificationEvent" enum so fresh database replays match
-- prisma/schema.prisma and production Neon.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'NotificationEvent'
      AND n.nspname = 'public'
  ) THEN
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_SCHEDULED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_CANCELLED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_DEPARTED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_ARRIVING';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_DELAYED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'TRIP_COMPLETED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'VEHICLE_CHANGED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'DRIVER_CHANGED';
    ALTER TYPE public."NotificationEvent" ADD VALUE IF NOT EXISTS 'BOARDING_MISSED';
  END IF;
END $$;
