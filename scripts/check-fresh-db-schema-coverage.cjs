#!/usr/bin/env node
/**
 * scripts/check-fresh-db-schema-coverage.cjs
 *
 * Blocking post-replay schema verification guard (closes KNOWN-DRIFT-001).
 *
 * Runs inside `Fresh DB Bootstrap & Replay Verification` right after
 * `scripts/fresh-install-migrate.cjs --fresh-install` completes on a fresh
 * Postgres 16 database. Verifies with ZERO tolerance that every table, column,
 * index, RLS policy, and enum value historically applied out-of-band via
 * `prisma/raw/*.sql` is now cleanly recreated by `prisma/migrations/`.
 */

const { PrismaClient } = require('@prisma/client');

const REQUIRED_TABLES = [
  'public.alerts',
  'public.alert_rules',
  'public.bus_ops_schedule_templates',
  'public.bus_ops_vehicle_positions',
  'public.bus_route_variants',
  'public.bus_route_variant_versions',
  'public.planning_constraints',
  'public.route_passengers',
  'public.transport_calendars',
  'public.transport_calendar_entries',
  'public.transport_enrollments',
  'public.trip_stop_visits',
  'spatial.places',
  'fleet.bus_gps_pings',
  'workforce.driver_performance',
  'operations.incidents',
];

const REQUIRED_COLUMNS = {
  'public.alerts': [
    'code',
    'source_module',
    'source_event_id',
    'subject_type',
    'subject_id',
    'dedupe_key',
    'channels',
    'recipients',
    'context',
    'acknowledged_at',
    'acknowledged_by',
    'resolved_at',
    'resolved_by',
    'resolution_note',
    'sla_ack_due_at',
    'sla_resolve_due_at',
    'escalation_level',
    'last_escalated_at',
  ],
  'public.bus_ops_vehicle_positions': [
    'id',
    'tenant_id',
    'vehicle_id',
    'lat',
    'lng',
    'status',
    'passengers_onboard',
    'last_ping_at',
  ],
  'public.bus_routes': ['code', 'required_vehicle_group'],
  'public.trip_schedules': [
    'template_id',
    'latest_arrival_time',
    'merged_into_trip_id',
    'route_variant_version_id',
  ],
  'public.route_stops': ['place_id', 'variant_version_id', 'geofence_radius_m'],
  'public.garages': ['place_id'],
  'public.vehicles': ['home_depot_id'],
  'public.ble_gateways': ['secret', 'secret_rotated_at'],
};

const REQUIRED_INDEXES = [
  'uq_alerts_open_dedupe',
  'idx_alerts_code',
  'idx_alerts_source',
  'idx_alerts_subject',
  'idx_alerts_sla_ack_due',
  'idx_alerts_sla_resolve_due',
  'idx_bovp_vehicle',
  'idx_bovp_tenant',
  'idx_bovp_route',
  'uniq_bus_routes_tenant_code',
  'idx_trip_schedules_template',
  'idx_garages_place_id',
  'idx_vehicles_home_depot',
  'uq_bus_route_variant_versions_one_published',
  'idx_trip_schedules_variant_version',
  'idx_trip_schedules_merged_into',
];

const REQUIRED_RLS_TABLES = [
  'public.alert_rules',
  'public.bus_ops_schedule_templates',
  'public.bus_ops_vehicle_positions',
  'public.bus_route_variants',
  'public.bus_route_variant_versions',
  'public.planning_constraints',
  'public.transport_calendars',
  'spatial.places',
];

const REQUIRED_ENUM_VALUES = {
  'public.NotificationEvent': [
    'TRIP_SCHEDULED',
    'TRIP_CANCELLED',
    'TRIP_DEPARTED',
    'TRIP_ARRIVING',
    'TRIP_DELAYED',
    'TRIP_COMPLETED',
    'VEHICLE_CHANGED',
    'DRIVER_CHANGED',
    'BOARDING_MISSED',
  ],
  'public.boarding_event_source': ['BLE', 'QR', 'NFC', 'MANUAL', 'DRIVER_APP', 'GEOFENCE'],
  'public.trip_passenger_status': [
    'CONFIRMED',
    'ABSENT',
    'BOARDED',
    'ALIGHTED',
    'NO_SHOW',
    'CANCELLED',
    'WAITLISTED',
  ],
};

async function main() {
  const prisma = new PrismaClient();
  const failures = [];

  try {
    const colRows = await prisma.$queryRawUnsafe(`
      SELECT table_schema, table_name, column_name
      FROM information_schema.columns
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    `);
    const tableCols = new Map();
    for (const r of colRows) {
      const key = `${r.table_schema}.${r.table_name}`;
      if (!tableCols.has(key)) tableCols.set(key, new Set());
      tableCols.get(key).add(r.column_name);
    }

    for (const tbl of REQUIRED_TABLES) {
      if (!tableCols.has(tbl)) {
        failures.push(`Missing table: ${tbl}`);
      }
    }

    for (const [tbl, cols] of Object.entries(REQUIRED_COLUMNS)) {
      const existing = tableCols.get(tbl);
      if (!existing) {
        failures.push(`Missing table for column check: ${tbl}`);
        continue;
      }
      for (const c of cols) {
        if (!existing.has(c)) {
          failures.push(`Missing column: ${tbl}.${c}`);
        }
      }
    }

    const idxRows = await prisma.$queryRawUnsafe(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
    `);
    const idxSet = new Set(idxRows.map((r) => r.indexname));
    for (const idx of REQUIRED_INDEXES) {
      if (!idxSet.has(idx)) {
        failures.push(`Missing index: ${idx}`);
      }
    }

    const rlsRows = await prisma.$queryRawUnsafe(`
      SELECT n.nspname AS schema_name, c.relname AS table_name, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r'
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    `);
    const rlsMap = new Map(rlsRows.map((r) => [`${r.schema_name}.${r.table_name}`, r]));
    for (const tbl of REQUIRED_RLS_TABLES) {
      const info = rlsMap.get(tbl);
      if (!info || !info.relrowsecurity) {
        failures.push(`RLS not enabled on promoted table: ${tbl}`);
      }
    }

    const enumRows = await prisma.$queryRawUnsafe(`
      SELECT n.nspname AS schema_name, t.typname AS enum_name, e.enumlabel AS enum_value
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    `);
    const enumMap = new Map();
    for (const r of enumRows) {
      const key = `${r.schema_name}.${r.enum_name}`;
      if (!enumMap.has(key)) enumMap.set(key, new Set());
      enumMap.get(key).add(r.enum_value);
    }
    for (const [enumKey, values] of Object.entries(REQUIRED_ENUM_VALUES)) {
      const present = enumMap.get(enumKey);
      if (!present) {
        failures.push(`Missing enum type: ${enumKey}`);
        continue;
      }
      for (const v of values) {
        if (!present.has(v)) {
          failures.push(`Missing enum value: ${enumKey}.${v}`);
        }
      }
    }

    if (failures.length > 0) {
      console.error(`❌ KNOWN-DRIFT-001 schema coverage check failed (${failures.length} gaps):`);
      for (const f of failures) console.error(`   - ${f}`);
      process.exit(1);
    }

    console.log(
      `✅ KNOWN-DRIFT-001 verified: ${REQUIRED_TABLES.length} tables, ` +
        `${Object.values(REQUIRED_COLUMNS).reduce((a, b) => a + b.length, 0)} columns, ` +
        `${REQUIRED_INDEXES.length} indexes, ${REQUIRED_RLS_TABLES.length} RLS policies, ` +
        `and ${Object.keys(REQUIRED_ENUM_VALUES).length} enums verified on database.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Schema coverage verification error:', err);
  process.exit(1);
});
