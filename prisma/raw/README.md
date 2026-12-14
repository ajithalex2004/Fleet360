# `prisma/raw` — Retired (`KNOWN-DRIFT-001` Closed)

All historical out-of-band raw SQL migrations formerly kept in this directory have been promoted into tracked, idempotent Prisma migrations under [`prisma/migrations/`](../migrations/):

- `20261117040000_route_stops_place_id_sync` — route versioning & place refs
- `20261117041500_missing_planning_and_alerts_tables` — `alert_rules`, `bus_ops_schedule_templates`, `transport_calendars`, `transport_calendar_entries`, `planning_constraints`
- `20261117050000_enum_types_sync` — `boarding_event_source`, `trip_passenger_status`
- `20261214100000_raw_catchup_notification_event_enum` — `NotificationEvent` trip lifecycle enum values
- `20261214100100_raw_catchup_alerts_vehicle_positions_and_indexes` — `public.alerts` Alert Engine columns & indexes, `public.bus_ops_vehicle_positions` (+ fail-closed tenant RLS), and remaining `prisma/raw` columns & indexes

## Policy (Enforced by CI)
- Do **not** place `.sql` files in `prisma/raw/`.
- CI runs `node scripts/check-no-raw-sql-drift.mjs` (blocking) and `node scripts/check-fresh-db-schema-coverage.cjs` (blocking after fresh Postgres 16 replay).
- Every schema change MUST be authored as an additive, idempotent migration in `prisma/migrations/<YYYYMMDDHHMMSS>_<slug>/migration.sql`.
