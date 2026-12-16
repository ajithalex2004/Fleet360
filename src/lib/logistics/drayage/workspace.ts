/**
 * Port & Drayage — Workspace data: demurrage clock, tenant seeding and getDrayageWorkspaceData.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import {
  getCachedDrayageMasterData,
  setCachedDrayageMasterData,
  invalidateDrayageMasterCache,
  shouldRunEtcAutoActivationCheck,
} from '../drayage-events';
import type {
  DrayageDemurrageInfo,
  DrayageDbClient,
  DrayageTerminal,
  DrayageWarehouse,
  DrayageClient,
  DrayageTrailer,
  DrayageJob,
  DrayageContainer,
  MappedFleetVehicle,
  MappedFleetDriver,
  MappedFleetCustomer,
  DrayageDriverAllowance,
  DrayageGeofence,
  DrayageRoutePoint,
  DrayageStatusLog,
  DrayageRiskRadarInfo,
  DrayagePortSlotPrediction,
} from './types';
import { DRAYAGE_L2_TOKEN_PREBOOKED, DEFAULT_COUPLED_ALERT_GRACE_MINUTES } from './types';
import {
  resolveDirectionalReassignStatus,
  resolveDrayagePodStatus,
  resolveDrayageInspectionStatus,
  getDrayageOperationalStageIndex,
  isDrayageReassignStatus,
  parseReturnTerminalTag,
  isDrayageJobCoupled,
  evaluateDispatcherJobReassignState,
  isDrayageTokenMissing,
  needsNextL1,
} from './status-rules';
import {
  resolveDrayageTrailerLocation,
  extractCoordsFromLocationText,
  resolveUaePlaceNameFromCoords,
  resolveOperationalMilestoneLocation,
  computeHaversineKm,
} from './locations';
import { purgeLegacySampleDrayageRecords, ensureDrayageSchema, detectShippingLine } from './shared';
import { getTenantAutomationConfig, clampCoupledAlertGraceMinutes } from './automation-config';
import { checkAndAutoActivateExpiredEtcJobs } from './l2-automation';
import {
  generateDrayageShortTrackingToken,
  resolveCustomerMilestoneContacts,
  isCustomerOrClientLinkActive,
  isRampLinkActive,
} from './public-tracking';
import { parsePrebookedL2Token } from './internal/rules';
import { logDrayageStatus } from './internal/db';

export interface DrayageDispatchMessage {
  id: string;
  tenantId: string;
  jobId: string;
  jobCode: string;
  senderRole: 'DISPATCHER' | 'DRIVER';
  senderName: string;
  message: string;
  isUrgent: boolean;
  createdAt: string;
}

export interface DrayageAlertItem {
  id: string;
  tenantId: string;
  type:
    | 'DO_EXPIRY'
    | 'DEMURRAGE_CRITICAL'
    | 'DEMURRAGE_WARNING'
    | 'DETENTION_CRITICAL'
    | 'PORT_SLOT_MISS_RISK'
    | 'DETACHED_TRAILER'
    | 'PORT_TOKEN_PENDING'
    | 'REASSIGN_ETC_T15'
    | 'REASSIGN_ETC_EXPIRED'
    | 'COUPLED_TRUCK_OVERDUE'
    | 'NEEDS_NEXT_L1'
    | 'TOKEN_MISSING';
  severity: 'URGENT' | 'CRITICAL' | 'WARNING';
  title: string;
  message: string;
  terminalName: string;
  containerId: string | null;
  containerNumber: string | null;
  jobId: string | null;
  jobCode: string | null;
  driverName: string | null;
  driverPhone: string | null;
  acknowledged: boolean;
  createdAt: string;
}

export function calculateDemurrageClock(args: {
  containerType: string;
  dischargeDate: Date | string;
  emptyReturnDate?: Date | string | null;
  status: string;
  freeDaysDry?: number;
  freeDaysReefer?: number;
}): DrayageDemurrageInfo {
  const isReefer = String(args.containerType).toUpperCase().includes('REEFER');
  const freeDaysAllowed = isReefer ? (args.freeDaysReefer ?? 3) : (args.freeDaysDry ?? 5);
  const discharge = new Date(args.dischargeDate);
  const endRef = args.emptyReturnDate ? new Date(args.emptyReturnDate) : new Date();
  const diffMs = Math.max(0, endRef.getTime() - discharge.getTime());
  const daysInPort = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  const freeDaysRemaining = Math.max(0, freeDaysAllowed - daysInPort);
  const overdueDays = Math.max(0, daysInPort - freeDaysAllowed);

  let accruedPenaltyAed = 0;
  let dailyRateAed = 0;
  let tierLabel = 'Free Period';

  if (overdueDays > 0) {
    const tier1Days = Math.min(overdueDays, 5);
    const tier2Days = Math.max(0, Math.min(overdueDays - 5, 5));
    const tier3Days = Math.max(0, overdueDays - 10);

    const t1Rate = isReefer ? 280 : 180;
    const t2Rate = isReefer ? 480 : 350;
    const t3Rate = isReefer ? 750 : 550;

    accruedPenaltyAed = (tier1Days * t1Rate) + (tier2Days * t2Rate) + (tier3Days * t3Rate);
    if (overdueDays <= 5) {
      dailyRateAed = t1Rate;
      tierLabel = 'Tier 1 (Days 1–5 Overdue)';
    } else if (overdueDays <= 10) {
      dailyRateAed = t2Rate;
      tierLabel = 'Tier 2 (Days 6–10 Overdue)';
    } else {
      dailyRateAed = t3Rate;
      tierLabel = 'Tier 3 (Day 11+ Overdue)';
    }
  }

  const normalizedStatus = String(args.status).toUpperCase();
  const isReturned = normalizedStatus === 'COMPLETED' || normalizedStatus === 'EMPTY_DEPOSITED' || Boolean(args.emptyReturnDate);

  let status: DrayageDemurrageInfo['status'] = 'SAFE';
  if (isReturned) {
    status = 'RETURNED';
  } else if (overdueDays > 0) {
    status = 'CRITICAL_OVERDUE';
  } else if (freeDaysRemaining <= 1) {
    status = 'WARNING';
  }

  return {
    containerType: isReefer ? 'REEFER' : 'DRY',
    freeDaysAllowed,
    daysInPort,
    freeDaysRemaining,
    overdueDays,
    status,
    tierLabel,
    dailyRateAed,
    accruedPenaltyAed,
  };
}

const seededTenants = new Set<string>();

export async function seedTenantDrayageDefaultsIfNeeded(db: DrayageDbClient, tenantId: string) {
  await purgeLegacySampleDrayageRecords(db, tenantId);
  if (seededTenants.has(tenantId)) return;
  await ensureDrayageSchema(db);

  // Automatic port terminal seeding is disabled: terminals are created and managed manually by users.
  // Purge any legacy auto-seeded terminals & perform a one-time reset of pre-existing terminals so the list starts empty.
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_geofences
      WHERE tenant_id = $1
        AND (
          id LIKE 'gf-ja%'
          OR id LIKE 'gf-kp%'
          OR id LIKE 'gf-pr%'
          OR terminal_id LIKE 'term-ja%'
          OR terminal_id LIKE 'term-kp%'
          OR terminal_id LIKE 'term-pr%'
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_terminals
      WHERE tenant_id = $1
        AND (
          id LIKE 'term-ja%'
          OR id LIKE 'term-kp%'
          OR id LIKE 'term-pr%'
        )`,
    tenantId,
  ).catch(() => {});

  const purgeMarkerId = `sys-purge-terminals-v1-${tenantId}`;
  const purgeMarkerRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM logistics_drayage_alerts WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    purgeMarkerId,
    tenantId,
  ).catch(() => []);

  if (purgeMarkerRows.length === 0) {
    await db.$executeRawUnsafe(
      `DELETE FROM logistics_drayage_geofences WHERE tenant_id = $1 AND (terminal_id IS NOT NULL OR id LIKE 'gf-term-%')`,
      tenantId,
    ).catch(() => {});
    await db.$executeRawUnsafe(
      `DELETE FROM logistics_drayage_terminals WHERE tenant_id = $1`,
      tenantId,
    ).catch(() => {});
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_alerts (id, tenant_id, alert_key, acknowledged, updated_at)
       VALUES ($1, $2, 'SYSTEM_TERMINALS_PURGED_V1', true, NOW())
       ON CONFLICT (id) DO NOTHING`,
      purgeMarkerId,
      tenantId,
    ).catch(() => {});
  }

  // Purge the 3 sample allowance rows (DRY-L1-1001, DRY-L1-1002, DRY-L1-1004) and reset hardcoded gate fees/bonuses once
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_allowances
      WHERE tenant_id = $1
        AND (
          id LIKE 'alw-1-%'
          OR id LIKE 'alw-2-%'
          OR job_code IN ('DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1004')
        )`,
    tenantId,
  ).catch(() => {});

  const alwPurgeMarkerId = `sys-purge-allowances-v1-${tenantId}`;
  const alwPurgeRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM logistics_drayage_alerts WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    alwPurgeMarkerId,
    tenantId,
  ).catch(() => []);

  if (alwPurgeRows.length === 0) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_allowances
          SET port_gate_fee_aed = 0,
              bogie_bonus_aed = 0,
              street_turn_bonus_aed = 0,
              inspection_bonus_aed = 0,
              total_amount_aed = allowance_amount_aed + overnight_halt_aed
        WHERE tenant_id = $1 AND status = 'PENDING'`,
      tenantId,
    ).catch(() => {});
    await db.$executeRawUnsafe(
      `INSERT INTO logistics_drayage_alerts (id, tenant_id, alert_key, acknowledged, updated_at)
       VALUES ($1, $2, 'SYSTEM_ALLOWANCES_PURGED_V1', true, NOW())
       ON CONFLICT (id) DO NOTHING`,
      alwPurgeMarkerId,
      tenantId,
    ).catch(() => {});
  }

  const cliCountRows = await db.$queryRawUnsafe<Array<{ cnt: bigint | number }>>(
    `SELECT COUNT(*) AS cnt FROM logistics_drayage_clients WHERE tenant_id = $1`,
    tenantId,
  ).catch(() => [{ cnt: 0 }]);

  if (Number(cliCountRows[0]?.cnt ?? 0) === 0) {
    const defaultClients = [
      {
        id: `cli-al-futtaim-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        name: 'Al-Futtaim Logistics LLC',
        code: 'ALF-LOG',
        contactPerson: 'Tariq Al-Mansoori',
        contactNo: '+971 50 482 9910',
        streetAddress: 'Plot S-204, Road 4, JAFZA South',
        city: 'Dubai',
        trn: '100294820100003',
        tradeLicense: 'CN-1029481',
        defaultTripAmountAed: 1550,
        defaultDriverAllowanceAed: 150,
        notes: 'Priority FCL client. Direct gate delivery to JAFZA South Gate 5 ramp.',
      },
      {
        id: `cli-landmark-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        name: 'Landmark Retail Distribution',
        code: 'LMK-RET',
        contactPerson: 'Saeed Al-Hashemi',
        contactNo: '+971 52 819 3320',
        streetAddress: 'Sector B, Street 14, National Industries Park (NIP)',
        city: 'Dubai',
        trn: '100882194000003',
        tradeLicense: 'CN-2049182',
        defaultTripAmountAed: 1600,
        defaultDriverAllowanceAed: 160,
        notes: 'High volume import accounts. Rapid turn-around required.',
      },
      {
        id: `cli-chalhoub-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        name: 'Chalhoub Luxury Supply Chain',
        code: 'CHB-LUX',
        contactPerson: 'Nadia Haddad',
        contactNo: '+971 55 301 7741',
        streetAddress: 'Logistics District, Corridor 3, Dubai South (DWC)',
        city: 'Dubai',
        trn: '100492817000003',
        tradeLicense: 'CN-3918274',
        defaultTripAmountAed: 1750,
        defaultDriverAllowanceAed: 180,
        notes: 'Bonded transit clearance and temperature-controlled reefer cargo.',
      },
      {
        id: `cli-adnoc-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        name: 'ADNOC Industrial Polymers',
        code: 'ADN-POL',
        contactPerson: 'Rashid Al-Nuaimi',
        contactNo: '+971 50 912 4402',
        streetAddress: 'Zone A12, Khalifa Economic Zones Abu Dhabi (KEZAD)',
        city: 'Abu Dhabi',
        trn: '100381920000003',
        tradeLicense: 'CN-4819201',
        defaultTripAmountAed: 2100,
        defaultDriverAllowanceAed: 220,
        notes: 'Heavy petrochemicals and polymer resins corridor to Khalifa Port.',
      },
    ];

    for (const c of defaultClients) {
      await db.$executeRawUnsafe(
        `INSERT INTO logistics_drayage_clients (
          id, tenant_id, name, code, contact_person, contact_no, street_address, city,
          trn, trade_license, default_trip_amount_aed, default_driver_allowance_aed, notes, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
        ON CONFLICT (id) DO NOTHING`,
        c.id, tenantId, c.name, c.code, c.contactPerson, c.contactNo, c.streetAddress, c.city,
        c.trn, c.tradeLicense, c.defaultTripAmountAed, c.defaultDriverAllowanceAed, c.notes,
      );
    }
  }

  const whCountRows = await db.$queryRawUnsafe<Array<{ cnt: bigint | number }>>(
    `SELECT COUNT(*) AS cnt FROM logistics_drayage_warehouses WHERE tenant_id = $1`,
    tenantId,
  );
  if (Number(whCountRows[0]?.cnt ?? 0) === 0) {
    // Check if tenant has customers in Fleet360 `customers` table to link against
    const existingCustomers = await db.$queryRawUnsafe<Array<{ id: string; name_en: string }>>(
      `SELECT id, name_en FROM customers WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 4`,
      tenantId,
    ).catch(() => []);

    const defaultWarehouses = [
      {
        id: `wh-jafza-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        customerId: existingCustomers[0]?.id ?? null,
        customerName: existingCustomers[0]?.name_en ?? 'Al-Futtaim Logistics LLC',
        name: 'JAFZA South Bonded Fulfillment Hub (Gate 5)',
        zone: 'JAFZA South, Dubai',
        address: 'Plot S-204, Jebel Ali Free Zone South, Dubai',
        lat: 24.9642,
        lng: 55.0915,
        ramps: 12,
        contact: 'Tariq Al-Mansoori',
        phone: '+971 50 482 9910',
      },
      {
        id: `wh-nip-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        customerId: existingCustomers[1]?.id ?? null,
        customerName: existingCustomers[1]?.name_en ?? 'Landmark Retail Distribution',
        name: 'National Industries Park (NIP) Mega Automated DC',
        zone: 'NIP / TechnoPark, Dubai',
        address: 'Sector B, Street 14, National Industries Park, Dubai',
        lat: 24.9310,
        lng: 55.0750,
        ramps: 18,
        contact: 'Saeed Al-Hashemi',
        phone: '+971 52 819 3320',
      },
      {
        id: `wh-dwc-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        customerId: existingCustomers[2]?.id ?? null,
        customerName: existingCustomers[2]?.name_en ?? 'Chalhoub Luxury Supply Chain',
        name: 'Dubai South Aviation & Cold-Chain Hub',
        zone: 'Dubai South (DWC)',
        address: 'Logistics District, Corridor 3, Dubai South',
        lat: 24.8960,
        lng: 55.1580,
        ramps: 8,
        contact: 'Nadia Haddad',
        phone: '+971 55 301 7741',
      },
      {
        id: `wh-kizad-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`,
        customerId: existingCustomers[3]?.id ?? null,
        customerName: existingCustomers[3]?.name_en ?? 'ADNOC Industrial Polymers',
        name: 'KEZAD Integrated Polymer & Cold Depot',
        zone: 'KEZAD, Abu Dhabi',
        address: 'Zone A12, Khalifa Economic Zones Abu Dhabi',
        lat: 24.7690,
        lng: 54.7120,
        ramps: 10,
        contact: 'Rashid Al-Nuaimi',
        phone: '+971 50 912 4402',
      },
    ];

    for (const w of defaultWarehouses) {
      await db.$executeRawUnsafe(
        `INSERT INTO logistics_drayage_warehouses (
          id, tenant_id, customer_id, customer_name, name, zone, address, lat, lng, ramps_count, contact_person, contact_phone,
          geofence_configured, geofence_type, geofence_radius_meters, trip_amount_aed, driver_allowance_aed
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,'CIRCLE',800,1550,150)
        ON CONFLICT (id) DO UPDATE
           SET geofence_configured = true,
               geofence_radius_meters = 800,
               trip_amount_aed = 1550,
               driver_allowance_aed = 150
         WHERE logistics_drayage_warehouses.tenant_id = EXCLUDED.tenant_id`,
        w.id, tenantId, w.customerId, w.customerName, w.name, w.zone, w.address, w.lat, w.lng, w.ramps, w.contact, w.phone,
      );
    }
  }

  const trCountRows = await db.$queryRawUnsafe<Array<{ cnt: bigint | number }>>(
    `SELECT COUNT(*) AS cnt FROM logistics_drayage_trailers WHERE tenant_id = $1`,
    tenantId,
  );
  if (Number(trCountRows[0]?.cnt ?? 0) === 0) {
    const defaultTrailers = [
      { id: `tr-9901-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`, plate: 'DXB-TR-9901', type: '40FT_SKELETAL', tons: 45, mStatus: 'AVAILABLE', opStatus: 'EMPTY', cnt: null, loc: 'Jebel Ali Main Yard', lat: 24.9850, lng: 55.0760 },
      { id: `tr-9902-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`, plate: 'DXB-TR-9902', type: '40FT_FLATBED', tons: 48, mStatus: 'AVAILABLE', opStatus: 'EMPTY', cnt: null, loc: 'JAFZA South Yard', lat: 24.9642, lng: 55.0915 },
      { id: `tr-9903-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`, plate: 'DXB-TR-9903', type: '45FT_REEFER_CHASSIS', tons: 45, mStatus: 'AVAILABLE', opStatus: 'EMPTY', cnt: null, loc: 'Jebel Ali Main Yard', lat: 25.0080, lng: 55.0640 },
      { id: `tr-8801-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`, plate: 'AUH-TR-8801', type: '20FT_SKELETAL', tons: 34, mStatus: 'AVAILABLE', opStatus: 'EMPTY', cnt: null, loc: 'Khalifa Port Marshalling Yard', lat: 24.8055, lng: 54.6462 },
      { id: `tr-7704-${crypto.createHash('sha256').update(tenantId).digest('hex').slice(0, 12)}`, plate: 'SHJ-TR-7704', type: '40FT_LOWBED', tons: 60, mStatus: 'AVAILABLE', opStatus: 'EMPTY', cnt: null, loc: 'National Industries Park Yard', lat: 24.9310, lng: 55.0750 },
    ];
    for (const tr of defaultTrailers) {
      await db.$executeRawUnsafe(
        `INSERT INTO logistics_drayage_trailers (
          id, tenant_id, plate_number, trailer_type, capacity_tons, master_status,
          operational_status, linked_container_number, current_location, lat, lng
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (id) DO NOTHING`,
        tr.id, tenantId, tr.plate, tr.type, tr.tons, tr.mStatus, tr.opStatus, tr.cnt, tr.loc, tr.lat, tr.lng,
      );
    }
  }

  // Automatic seeding of prime mover vehicles into the shared vehicles table on GET is disabled
  // to avoid polluting tenant fleet registries or colliding across tenants.

  // Automatic seeding of sample drivers (Salim Al Harthi, Rashid Al-Marri, etc.) is disabled.

  // Purge sample jobs (DRY-L1-1001..1006, DRY-L2-1001..1006, DRY-EXP-1001), their dependencies, and their containers from Container Master
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_allowances
      WHERE tenant_id = $1
        AND (
          id LIKE 'alw-1-%'
          OR id LIKE 'alw-2-%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_status_logs
      WHERE tenant_id = $1
        AND (
          id LIKE 'log-1-%' OR id LIKE 'log-2-%' OR id LIKE 'log-3-%'
          OR id LIKE 'log-4-%' OR id LIKE 'log-5-%' OR id LIKE 'log-6-%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR job_id IN (
            SELECT id FROM logistics_drayage_jobs
             WHERE tenant_id = $1
               AND (
                 job_code IN (
                   'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
                   'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
                   'DRY-EXP-1001'
                 )
                 OR container_number IN (
                   'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
                   'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
                 )
               )
          )
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_messages
      WHERE tenant_id = $1
        AND (
          id LIKE 'msg-1-%' OR id LIKE 'msg-2-%' OR id LIKE 'msg-3-%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR job_id IN (
            SELECT id FROM logistics_drayage_jobs
             WHERE tenant_id = $1
               AND (
                 job_code IN (
                   'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
                   'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
                   'DRY-EXP-1001'
                 )
                 OR container_number IN (
                   'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
                   'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
                 )
               )
          )
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_trailers
        SET master_status = 'AVAILABLE',
            operational_status = 'EMPTY',
            linked_container_number = NULL,
            updated_at = NOW()
      WHERE tenant_id = $1
        AND linked_container_number IN (
          'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
          'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_jobs
      WHERE tenant_id = $1
        AND (
          id LIKE 'job-1-%' OR id LIKE 'job-2-%' OR id LIKE 'job-3-%'
          OR id LIKE 'job-4-%' OR id LIKE 'job-5-%' OR id LIKE 'job-6-%'
          OR id LIKE 'job-l2-1001-%' OR id LIKE 'job-exp-1001-%'
          OR job_code IN (
            'DRY-L1-1001', 'DRY-L1-1002', 'DRY-L1-1003', 'DRY-L1-1004', 'DRY-L1-1005', 'DRY-L1-1006',
            'DRY-L2-1001', 'DRY-L2-1002', 'DRY-L2-1003', 'DRY-L2-1004', 'DRY-L2-1005', 'DRY-L2-1006',
            'DRY-EXP-1001'
          )
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_containers
      WHERE tenant_id = $1
        AND (
          id LIKE 'cnt-1-%' OR id LIKE 'cnt-2-%' OR id LIKE 'cnt-3-%' OR id LIKE 'cnt-4-%'
          OR container_number IN (
            'MSCU3918204', 'MSCU9248102', 'MSCU-TBD', 'HLXU9041128',
            'CMAU3019482', 'MSCU8492014', 'MSCU2109483', 'MAEU5910283'
          )
        )`,
    tenantId,
  ).catch(() => {});

  // Clean up any legacy cross-mirrored rows between customers (Consignors/Shippers) and logistics_drayage_clients (Clients/End Users)
  await db.$executeRawUnsafe(
    `DELETE FROM customers WHERE tenant_id = $1 AND id LIKE 'cli-%'`,
    tenantId,
  ).catch(() => {});
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_clients WHERE tenant_id = $1 AND id NOT LIKE 'cli-%' AND id IN (SELECT id FROM customers WHERE tenant_id = $1)`,
    tenantId,
  ).catch(() => {});

  seededTenants.add(tenantId);
}

const lastChainLinkHealAt = new Map<string, number>();

/** Statuses after which an L1 can no longer run as the chained next job of an L2. */
const CHAIN_PARTNER_FINISHED_STATUSES = [
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'STREET_TURNED',
  'CONTAINER_DROPPED',
  'EMPTY_DEPOSITED',
  'CONTAINER_DELIVERED',
];

/**
 * Stale chain links: an L2 still on the road whose chained next L1 has already finished (or was cancelled)
 * on its own, e.g. on another truck. The link made the L2 look as if it already had its next job, so it got
 * no Chain L1 button, no Needs-next-L1 entry and no Smart Analysis suggestion. Clears the link on the L2 (and
 * the L1's link back to it) and logs it on the L2. Returns the L2 job codes that were cleared.
 */
export async function clearStaleDrayageChainLinks(db: DrayageDbClient, tenantId: string): Promise<string[]> {
  const rows = await db
    .$queryRawUnsafe<Array<{ l2_id: string; l2_code: string; l1_id: string; l1_code: string; l1_status: string }>>(
      `SELECT l2.id AS l2_id, l2.job_code AS l2_code, l1.id AS l1_id, l1.job_code AS l1_code, l1.status AS l1_status
         FROM logistics_drayage_jobs l2
         JOIN logistics_drayage_jobs l1 ON l1.id = l2.street_turn_job_id AND l1.tenant_id = l2.tenant_id
        WHERE l2.tenant_id = $1
          AND (l2.job_phase = 'L2' OR UPPER(l2.job_code) LIKE '%-L2-%')
          AND UPPER(COALESCE(l2.status, '')) <> ALL($2::text[])
          AND (l1.job_phase = 'L1' OR UPPER(l1.job_code) LIKE '%-L1-%')
          AND UPPER(COALESCE(l1.status, '')) = ANY($2::text[])`,
      tenantId,
      CHAIN_PARTNER_FINISHED_STATUSES,
    )
    .catch(() => []);
  const cleared: string[] = [];
  for (const r of rows) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET street_turn_job_id = NULL, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      r.l2_id,
      tenantId,
    );
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_jobs SET street_turn_job_id = NULL
        WHERE id = $1 AND tenant_id = $2 AND street_turn_job_id = $3`,
      r.l1_id,
      tenantId,
      r.l2_id,
    );
    await logDrayageStatus(db, {
      tenantId,
      jobId: r.l2_id,
      jobCode: r.l2_code,
      status: 'CHAIN_LINK_CLEARED',
      notes: `Chain to ${r.l1_code} cleared: ${r.l1_code} is already ${String(r.l1_status || '').toUpperCase()}. ${r.l2_code} can take a new next L1.`,
      actor: 'System',
    });
    cleared.push(r.l2_code);
  }
  return cleared;
}

export async function getDrayageWorkspaceData(db: DrayageDbClient, tenantId: string) {
  await seedTenantDrayageDefaultsIfNeeded(db, tenantId);

  // Throttle proactive Offload ETC sweep to at most once every 30s per tenant on GET reads
  if (shouldRunEtcAutoActivationCheck(tenantId)) {
    await checkAndAutoActivateExpiredEtcJobs(db, tenantId).catch((err) => {
      console.error('[getDrayageWorkspaceData] checkAndAutoActivateExpiredEtcJobs error:', err);
    });
  }

  // Heal chain links whose next L1 already finished on its own (they hid the L2 from Chain / Smart Analysis).
  // Workspace reads are frequent, so this runs at most once a minute per tenant.
  const lastHeal = lastChainLinkHealAt.get(tenantId) ?? 0;
  if (Date.now() - lastHeal > 60_000) {
    lastChainLinkHealAt.set(tenantId, Date.now());
    await clearStaleDrayageChainLinks(db, tenantId).catch((err) => {
      console.error('[getDrayageWorkspaceData] clearStaleDrayageChainLinks error:', err);
    });
  }

  // Automatically erase any chat/broadcast messages older than 12 hours
  await db.$executeRawUnsafe(
    `DELETE FROM logistics_drayage_messages WHERE tenant_id = $1 AND created_at < NOW() - INTERVAL '12 hours'`,
    tenantId,
  ).catch(() => {});

  const cachedMaster = getCachedDrayageMasterData(tenantId);

  // Parallelize operational SQL queries (and master queries only when master cache misses)
  const [
    terminalRows,
    warehouseRows,
    clientRows,
    trailerRows,
    jobRows,
    containerRows,
    rawVehicles,
    rawDrivers,
    rawCustomers,
    allowanceRows,
    geofenceRows,
    statusLogRows,
    messageRows,
    ackRows,
    automationConfig,
    dispatcherUserRows,
    latestPingRows,
    activeShiftRows,
  ] = await Promise.all([
    cachedMaster
      ? Promise.resolve(cachedMaster.terminalRows)
      : db.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT * FROM logistics_drayage_terminals WHERE tenant_id = $1 ORDER BY name ASC`,
          tenantId,
        ),
    cachedMaster
      ? Promise.resolve(cachedMaster.warehouseRows)
      : db.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT * FROM logistics_drayage_warehouses WHERE tenant_id = $1 ORDER BY name ASC`,
          tenantId,
        ),
    cachedMaster
      ? Promise.resolve(cachedMaster.clientRows)
      : db.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT * FROM logistics_drayage_clients WHERE tenant_id = $1 ORDER BY name ASC`,
          tenantId,
        ).catch(() => []),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_trailers WHERE tenant_id = $1 ORDER BY plate_number ASC`,
      tenantId,
    ),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_jobs WHERE tenant_id = $1 ORDER BY created_at DESC`,
      tenantId,
    ),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_containers WHERE tenant_id = $1 ORDER BY updated_at DESC`,
      tenantId,
    ),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT id,
              COALESCE(plate_number, license_plate, registration_no, 'DXB-TRACTOR') AS plate_number,
              COALESCE(make, 'Mercedes-Benz') AS make,
              COALESCE(model, 'Actros 2645 Prime Mover') AS model,
              year,
              type,
              COALESCE(status, 'AVAILABLE') AS status,
              COALESCE(vehicle_usage, 'LOGISTICS') AS vehicle_usage,
              vehicle_group,
              fuel_type,
              COALESCE(fuel_level_pct, fuel_level::int, 85) AS fuel_level_pct,
              current_lat,
              current_lng,
              COALESCE(current_mileage, 45000) AS current_mileage,
              COALESCE(next_service_km, 55000) AS next_service_km,
              registration_expiry,
              insurance_expiry,
              assigned_driver_id,
              COALESCE(updated_at, NOW() - INTERVAL '3.5 hours') AS updated_at
         FROM vehicles
        WHERE deleted_at IS NULL
          AND tenant_id = $1
          AND (
            vehicle_usage = 'LOGISTICS'
            OR type IN ('PRIME_MOVER', 'HEAVY_TRUCK', 'TRACTOR', 'TRUCK')
            OR vehicle_group IN ('TRUCK', 'HEAVY_VEHICLE', 'PRIME_MOVER')
          )
        ORDER BY CASE WHEN status = 'AVAILABLE' THEN 0 ELSE 1 END, plate_number ASC
        LIMIT 60`,
      tenantId,
    ).catch(() => []),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT d.id,
              COALESCE(
                NULLIF(TRIM(d.employee_id), ''),
                (
                  SELECT NULLIF(TRIM(u."employeeId"), '')
                    FROM "User" u
                   WHERE u.id = d.id::text
                      OR u.id = d.user_id
                      OR (u.email IS NOT NULL AND d.email IS NOT NULL AND LOWER(u.email) = LOWER(d.email))
                      OR LOWER(TRIM(CONCAT(COALESCE(u."firstName", ''), ' ', COALESCE(u."lastName", '')))) =
                         LOWER(TRIM(COALESCE(NULLIF(TRIM(CONCAT(COALESCE(d.first_name, ''), ' ', COALESCE(d.last_name, ''))), ''), d.name, '')))
                   LIMIT 1
                ),
                NULLIF(TRIM(d.dallas_id), ''),
                NULLIF(TRIM(d.license_number), '')
              ) AS employee_id,
              d.first_name,
              d.last_name,
              d.name,
              d.contact_number AS phone,
              d.license_number,
              d.license_expiry,
              COALESCE(d.status, 'ACTIVE') AS status,
              COALESCE(d.driver_type, 'LOGISTICS') AS assignment_type,
              d.assigned_vehicle_id
         FROM drivers d
        WHERE d.deleted_at IS NULL
          AND d.tenant_id = $1
        ORDER BY CASE WHEN d.driver_type = 'LOGISTICS' THEN 0 ELSE 1 END, d.first_name ASC NULLS LAST
        LIMIT 60`,
      tenantId,
    ).catch(() => []),
    cachedMaster
      ? Promise.resolve(cachedMaster.rawCustomers)
      : db.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT id, customer_code, name_en, name_ar, customer_type, email, mobile_number, city, trade_license
             FROM customers
            WHERE tenant_id = $1
              AND deleted_at IS NULL
              AND id NOT LIKE 'cli-%'
            ORDER BY name_en ASC
            LIMIT 60`,
          tenantId,
        ).catch(() => []),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_allowances WHERE tenant_id = $1 ORDER BY created_at DESC`,
      tenantId,
    ),
    cachedMaster
      ? Promise.resolve(cachedMaster.geofenceRows)
      : db.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT * FROM logistics_drayage_geofences WHERE tenant_id = $1 ORDER BY created_at DESC`,
          tenantId,
        ),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_status_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 600`,
      tenantId,
    ),
    db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM logistics_drayage_messages WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '12 hours' ORDER BY created_at ASC LIMIT 200`,
      tenantId,
    ),
    db.$queryRawUnsafe<Array<{ alert_key: string; acknowledged: boolean }>>(
      `SELECT alert_key, acknowledged FROM logistics_drayage_alerts WHERE tenant_id = $1`,
      tenantId,
    ).catch(() => []),
    cachedMaster
      ? Promise.resolve(cachedMaster.automationConfig)
      : getTenantAutomationConfig(db, tenantId),
    db.$queryRawUnsafe<Array<{ username: string | null; email: string | null }>>(
      `SELECT u.username, u.email
         FROM "User" u
         JOIN user_tenants ut ON ut.user_id = u.id AND ut.tenant_id = $1
         LEFT JOIN roles r ON r.id = ut.role_id
        WHERE u.is_active = TRUE
          AND UPPER(COALESCE(u."userType", '')) != 'DRIVER'
          AND UPPER(COALESCE(r.code, '')) != 'DRIVER'
        ORDER BY CASE
          WHEN UPPER(COALESCE(r.code, '')) LIKE '%DISPATCH%' OR LOWER(COALESCE(u.username, '')) LIKE '%dispatch%' THEN 0
          ELSE 1
        END, u.username ASC
        LIMIT 10`,
      tenantId,
    ).catch(() => []),
    db.$queryRawUnsafe<Array<{ vehicle_id: string; latitude: number; longitude: number; speed_kmh: number | null; occurred_at: Date | string | null }>>(
      `SELECT DISTINCT ON (vehicle_id) vehicle_id, latitude, longitude, speed_kmh, occurred_at
         FROM fleet.bus_gps_pings
        WHERE tenant_id = $1
          AND latitude IS NOT NULL
          AND longitude IS NOT NULL
          AND NOT (ABS(latitude - 25.2048) < 0.0005 AND ABS(longitude - 55.2708) < 0.0005)
          AND NOT (
            COALESCE(source, '') = 'DRIVER_APP'
            AND COALESCE(speed_kmh, 0) = 0
            AND COALESCE(heading_deg, 0) = 0
            AND EXTRACT(SECOND FROM occurred_at) = 0
          )
        ORDER BY vehicle_id, occurred_at DESC`,
      tenantId,
    ).catch(() => []),
    db.$queryRawUnsafe<Array<{ driver_id: string | null; vehicle_id: string | null }>>(
      `SELECT driver_id::text AS driver_id, vehicle_id::text AS vehicle_id
         FROM driver_shifts
        WHERE tenant_id = $1
          AND status = 'ACTIVE'`,
      tenantId,
    ).catch(() => []),
  ]);

  if (!cachedMaster) {
    setCachedDrayageMasterData(tenantId, {
      terminalRows,
      warehouseRows,
      clientRows,
      geofenceRows,
      rawCustomers,
      automationConfig,
    });
  }

  const pendingSyncWrites: Array<Promise<unknown>> = [];
  let masterGeofenceInserted = false;

  // 1. Terminals
  const terminals: DrayageTerminal[] = terminalRows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    name: String(r.name),
    code: String(r.code),
    portName: String(r.port_name),
    emirate: String(r.emirate ?? 'Dubai'),
    lat: Number(r.lat ?? 25.0112),
    lng: Number(r.lng ?? 55.0612),
    geofenceRadiusMeters: Number(r.geofence_radius_meters ?? 1500),
    freeDaysDry: Number(r.free_days_dry ?? 5),
    freeDaysReefer: Number(r.free_days_reefer ?? 3),
    operatingHours: String(r.operating_hours ?? '24/7 Gate Operations'),
    status: String(r.status ?? 'ACTIVE'),
  }));

  // 2. Warehouses
  const warehouses: DrayageWarehouse[] = warehouseRows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    customerId: r.customer_id ? String(r.customer_id) : null,
    customerName: String(r.customer_name),
    name: String(r.name),
    code: r.code ? String(r.code) : null,
    zone: String(r.zone),
    address: String(r.address),
    lat: Number(r.lat ?? 24.9642),
    lng: Number(r.lng ?? 55.0915),
    rampsCount: Number(r.ramps_count ?? 6),
    contactPerson: r.contact_person ? String(r.contact_person) : null,
    contactPhone: r.contact_phone ? String(r.contact_phone) : null,
    geofenceConfigured: Boolean(r.geofence_configured),
    geofenceType: (r.geofence_type === 'POLYGON' ? 'POLYGON' : 'CIRCLE') as 'CIRCLE' | 'POLYGON',
    geofenceRadiusMeters: r.geofence_type === 'POLYGON' ? Number(r.geofence_radius_meters ?? 0) : Number(r.geofence_radius_meters ?? 800),
    geofenceCoordinatesJson: r.geofence_coordinates_json ? String(r.geofence_coordinates_json) : '[]',
    tripAmountAed: r.trip_amount_aed != null ? Number(r.trip_amount_aed) : null,
    driverAllowanceAed: r.driver_allowance_aed != null ? Number(r.driver_allowance_aed) : null,
  }));

  // 2b. Clients (Client Master)
  const clients: DrayageClient[] = (clientRows || []).map((r: Record<string, unknown>) => {
    const clientId = String(r.id);
    const clientName = String(r.name);
    const mappedWhs = warehouses.filter(
      (w) => w.customerId === clientId || (w.customerName && w.customerName.toLowerCase() === clientName.toLowerCase())
    );
    return {
      id: clientId,
      tenantId: String(r.tenant_id),
      name: clientName,
      code: String(r.code),
      contactPerson: r.contact_person ? String(r.contact_person) : null,
      contactNo: r.contact_no ? String(r.contact_no) : null,
      streetAddress: r.street_address ? String(r.street_address) : null,
      city: String(r.city ?? 'Dubai'),
      trn: r.trn ? String(r.trn) : null,
      tradeLicense: r.trade_license ? String(r.trade_license) : null,
      defaultTripAmountAed: Number(r.default_trip_amount_aed ?? 1550),
      defaultDriverAllowanceAed: Number(r.default_driver_allowance_aed ?? 150),
      notes: r.notes ? String(r.notes) : null,
      warehouseCount: mappedWhs.length,
      warehouses: mappedWhs,
      createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : new Date().toISOString(),
      updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
    };
  });

  // 3. Trailers
  const trailers: DrayageTrailer[] = trailerRows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    plateNumber: String(r.plate_number),
    trailerType: String(r.trailer_type),
    capacityTons: Number(r.capacity_tons ?? 45),
    masterStatus: String(r.master_status ?? 'AVAILABLE') as DrayageTrailer['masterStatus'],
    operationalStatus: String(r.operational_status ?? 'EMPTY') as DrayageTrailer['operationalStatus'],
    linkedContainerNumber: r.linked_container_number ? String(r.linked_container_number) : null,
    currentLocation: r.current_location ? String(r.current_location) : null,
    lat: r.lat != null ? Number(r.lat) : null,
    lng: r.lng != null ? Number(r.lng) : null,
  }));

  // 4. Jobs
  const mappedJobs: DrayageJob[] = jobRows.map((r: Record<string, unknown>) => {
    const rawStatusStr = String(r.status ?? 'PENDING').trim();
    const rawStatusUpper = rawStatusStr.toUpperCase();
    const rawPlacement = r.placement_location ? (String(r.placement_location) as 'RAMP' | 'YARD') : null;
    const rawShipmentType = String(r.shipment_type) === 'EXPORT' ? 'EXPORT' : 'IMPORT';
    let normalizedJobStatus = ['CONTAINER_DROPPED', 'EMPTY_DEPOSITED', 'CONTAINER_DELIVERED'].includes(rawStatusUpper)
      ? 'COMPLETED'
      : rawStatusStr;
    if (rawStatusUpper === 'FCL_REASSIGN' || rawStatusUpper === 'MT_REASSIGN') {
      normalizedJobStatus = resolveDirectionalReassignStatus({
        originLocation: rawPlacement === 'YARD' ? 'YARD' : 'RAMP',
        shipmentType: rawShipmentType,
      });
    } else if (rawStatusUpper === 'MT_REASSIGN TO YARD' || rawStatusUpper === 'MT_REASSIGN_TO_YARD') {
      normalizedJobStatus = 'MT_Reassign to Yard';
    } else if (rawStatusUpper === 'FCL_REASSIGN TO YARD' || rawStatusUpper === 'FCL_REASSIGN_TO_YARD') {
      normalizedJobStatus = 'FCL_Reassign to Yard';
    } else if (rawStatusUpper === 'FCL_REASSIGN TO RAMP' || rawStatusUpper === 'FCL_REASSIGN_TO_RAMP') {
      normalizedJobStatus = 'FCL_Reassign to Ramp';
    } else if (rawStatusUpper === 'MT_REASSIGN TO RAMP' || rawStatusUpper === 'MT_REASSIGN_TO_RAMP') {
      normalizedJobStatus = 'MT_Reassign to Ramp';
    }
    if (normalizedJobStatus !== rawStatusStr) {
      pendingSyncWrites.push(
        db.$executeRawUnsafe(
          `UPDATE logistics_drayage_jobs SET status = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
          String(r.id),
          String(r.tenant_id),
          normalizedJobStatus,
        ).catch(() => {}),
      );
    }
    return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    jobCode: String(r.job_code),
    jobPhase: (String(r.job_phase) === 'L2' ? 'L2' : 'L1'),
    parentJobId: r.parent_job_id ? String(r.parent_job_id) : null,
    shipmentType: (String(r.shipment_type) === 'EXPORT' ? 'EXPORT' : 'IMPORT'),
    status: normalizedJobStatus,
    priority: (['STANDARD', 'HIGH', 'URGENT'].includes(String(r.priority)) ? String(r.priority) : 'STANDARD') as DrayageJob['priority'],
    customerId: r.customer_id ? String(r.customer_id) : null,
    customerName: String(r.customer_name),
    warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
    warehouseName: String(r.warehouse_name),
    terminalId: r.terminal_id ? String(r.terminal_id) : null,
    terminalName: String(r.terminal_name),
    returnTerminalId: r.return_terminal_id ? String(r.return_terminal_id) : (r.terminal_id ? String(r.terminal_id) : null),
    returnTerminalName: r.return_terminal_name ? String(r.return_terminal_name) : String(r.terminal_name),
    originTerminalId: r.terminal_id ? String(r.terminal_id) : null,
    originTerminalName: String(r.terminal_name),
    containerId: r.container_id ? String(r.container_id) : null,
    containerNumber: String(r.container_number),
    containerSize: String(r.container_size ?? '40HC'),
    containerType: String(r.container_type ?? 'DRY'),
    doExpiryDate: r.do_expiry_date ? new Date(String(r.do_expiry_date)).toISOString() : null,
    tokenNumber: r.token_number ? String(r.token_number) : null,
    assignedVehicleId: r.assigned_vehicle_id ? String(r.assigned_vehicle_id) : null,
    assignedVehiclePlate: r.assigned_vehicle_plate ? String(r.assigned_vehicle_plate) : null,
    assignedDriverId: r.assigned_driver_id ? String(r.assigned_driver_id) : null,
    assignedDriverName: r.assigned_driver_name ? String(r.assigned_driver_name) : null,
    assignedTrailerId: r.assigned_trailer_id ? String(r.assigned_trailer_id) : null,
    assignedTrailerPlate: r.assigned_trailer_plate ? String(r.assigned_trailer_plate) : null,
    placementLocation: r.placement_location ? (String(r.placement_location) as 'RAMP' | 'YARD') : null,
    trailerDetached: Boolean(r.trailer_detached),
    remainCoupled: Boolean(r.remain_coupled),
    coupledAt: r.coupled_at ? new Date(String(r.coupled_at)).toISOString() : null,
    unloadCompleteAt: r.unload_complete_at ? new Date(String(r.unload_complete_at)).toISOString() : null,
    plannedNextL1Id: r.planned_next_l1_id ? String(r.planned_next_l1_id) : null,
    plannedNextSetAt: r.planned_next_set_at ? new Date(String(r.planned_next_set_at)).toISOString() : null,
    plannedNextSetBy: r.planned_next_set_by ? String(r.planned_next_set_by) : null,
    reservedForJobId: r.reserved_for_job_id ? String(r.reserved_for_job_id) : null,
    l2Activated: Boolean(r.l2_activated),
    etcTime: r.etc_time ? new Date(String(r.etc_time)).toISOString() : null,
    etcAlertStatus: r.etc_alert_status ? String(r.etc_alert_status) : 'NEW',
    rateAmountAed: Number(r.rate_amount_aed ?? 1450),
    driverAllowanceAed: Number(r.driver_allowance_aed ?? 150),
    customsInspection: Boolean(r.customs_inspection),
    municipalityInspection: Boolean(r.municipality_inspection),
    cpipInspection: Boolean(r.cpip_inspection),
    mercInspection: Boolean(r.merc_inspection),
    boxcareInspection: Boolean(r.boxcare_inspection),
    podRequired: Boolean(r.pod_required),
    podStatus: resolveDrayagePodStatus({
      podRequired: Boolean(r.pod_required),
      podSignedAt: r.pod_signed_at ? String(r.pod_signed_at) : null,
    }),
    currentLat: r.current_lat != null ? Number(r.current_lat) : null,
    currentLng: r.current_lng != null ? Number(r.current_lng) : null,
    notes: r.notes ? String(r.notes) : null,
    createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
    cargoWeightKg: r.cargo_weight_kg != null ? Number(r.cargo_weight_kg) : (String(r.container_size) === '20FT' ? 14500 : 22000),
    shippingLine: r.shipping_line ? String(r.shipping_line) : detectShippingLine(String(r.container_number)),
    bogieJobId: r.bogie_job_id ? String(r.bogie_job_id) : null,
    streetTurnJobId: r.street_turn_job_id ? String(r.street_turn_job_id) : null,
    podPhotoUrl: r.pod_photo_url ? String(r.pod_photo_url) : null,
    podSignatureName: r.pod_signature_name ? String(r.pod_signature_name) : null,
    podSignedAt: r.pod_signed_at ? new Date(String(r.pod_signed_at)).toISOString() : null,
    pcsTokenNumber: r.pcs_token_number ? String(r.pcs_token_number) : (r.token_number ? String(r.token_number) : null),
    pcsSlotStart: r.pcs_slot_start ? new Date(String(r.pcs_slot_start)).toISOString() : null,
    pcsSlotEnd: r.pcs_slot_end ? new Date(String(r.pcs_slot_end)).toISOString() : null,
    pcsTokenStatus: r.pcs_token_status ? String(r.pcs_token_status) : (r.token_number ? 'BOOKED' : 'PENDING'),
    inspectionStatus: resolveDrayageInspectionStatus({
      inspectionStatus: r.inspection_status ? String(r.inspection_status) : null,
      customsInspection: Boolean(r.customs_inspection),
      municipalityInspection: Boolean(r.municipality_inspection),
      cpipInspection: Boolean(r.cpip_inspection),
      mercInspection: Boolean(r.merc_inspection),
      boxcareInspection: Boolean(r.boxcare_inspection),
      status: String(r.status ?? 'PENDING'),
      jobPhase: String(r.job_phase ?? 'L1'),
      jobCode: String(r.job_code ?? ''),
      trailerDetached: Boolean(r.trailer_detached),
    }),
    doStatus: r.do_status ? String(r.do_status) : (r.do_expiry_date && new Date(String(r.do_expiry_date)).getTime() < Date.now() ? 'EXPIRED' : 'VALID'),
    };
  });

  // Deduplicate any race-condition duplicate jobs sharing the same (jobPhase, jobCode)
  const jobsByPhaseCode = new Map<string, DrayageJob>();
  const duplicateJobIdsToDelete: string[] = [];
  const scoreJobProgress = (j: DrayageJob): number => {
    const stage = getDrayageOperationalStageIndex(j.status, j.trailerDetached);
    const hasDriverOrVehicle = Boolean(j.assignedDriverId || j.assignedVehicleId);
    const nonPending = j.status.toUpperCase() !== 'PENDING';
    return stage * 100 + (nonPending ? 20 : 0) + (hasDriverOrVehicle ? 10 : 0);
  };
  for (const job of mappedJobs) {
    const key = `${job.jobPhase}:${job.jobCode.trim().toUpperCase()}`;
    const existing = jobsByPhaseCode.get(key);
    if (!existing) {
      jobsByPhaseCode.set(key, job);
      continue;
    }
    if (scoreJobProgress(job) > scoreJobProgress(existing)) {
      duplicateJobIdsToDelete.push(existing.id);
      jobsByPhaseCode.set(key, job);
    } else {
      duplicateJobIdsToDelete.push(job.id);
    }
  }
  for (const dupId of duplicateJobIdsToDelete) {
    pendingSyncWrites.push(
      db.$executeRawUnsafe(
        `DELETE FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2`,
        dupId,
        tenantId,
      ).catch(() => {}),
    );
  }
  const jobs: DrayageJob[] = Array.from(jobsByPhaseCode.values());

  // Trailer locations come from the jobs they are used on (the typed location is only a fallback)
  for (const tr of trailers) {
    const loc = resolveDrayageTrailerLocation(tr, jobs);
    tr.liveLocation = loc.text;
    tr.liveLocationSource = loc.source;
  }

  // 5. Containers + Demurrage Calculation
  const terminalMap = new Map(terminals.map(t => [t.id, t]));
  const containers: DrayageContainer[] = containerRows.map((r: Record<string, unknown>) => {
    const term = r.terminal_id ? terminalMap.get(String(r.terminal_id)) : undefined;
    const dischargeIso = r.discharge_date ? new Date(String(r.discharge_date)).toISOString() : new Date().toISOString();
    const emptyReturnIso = r.empty_return_date ? new Date(String(r.empty_return_date)).toISOString() : null;
    const cType = String(r.container_type ?? 'DRY');
    const cStatus = String(r.status ?? 'AT_PORT_DISCHARGED');
    const demurrage = calculateDemurrageClock({
      containerType: cType,
      dischargeDate: dischargeIso,
      emptyReturnDate: emptyReturnIso,
      status: cStatus,
      freeDaysDry: term?.freeDaysDry ?? 5,
      freeDaysReefer: term?.freeDaysReefer ?? 3,
    });
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      containerNumber: String(r.container_number),
      size: String(r.size ?? '40HC'),
      containerType: cType,
      shipmentType: String(r.shipment_type ?? 'IMPORT'),
      status: cStatus,
      customerId: r.customer_id ? String(r.customer_id) : null,
      customerName: String(r.customer_name),
      terminalId: r.terminal_id ? String(r.terminal_id) : null,
      terminalName: String(r.terminal_name),
      returnTerminalId: r.return_terminal_id ? String(r.return_terminal_id) : (r.terminal_id ? String(r.terminal_id) : null),
      returnTerminalName: r.return_terminal_name ? String(r.return_terminal_name) : String(r.terminal_name),
      warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
      warehouseName: String(r.warehouse_name),
      doExpiryDate: r.do_expiry_date ? new Date(String(r.do_expiry_date)).toISOString() : null,
      dischargeDate: dischargeIso,
      emptyReturnDate: emptyReturnIso,
      sealNumber: r.seal_number ? String(r.seal_number) : null,
      weightKg: Number(r.weight_kg ?? 22000),
      customsInspection: Boolean(r.customs_inspection),
      municipalityInspection: Boolean(r.municipality_inspection),
      cpipInspection: Boolean(r.cpip_inspection),
      mercInspection: Boolean(r.merc_inspection),
      boxcareInspection: Boolean(r.boxcare_inspection),
      podRequired: Boolean(r.pod_required),
      linkedTrailerPlate: r.linked_trailer_plate ? String(r.linked_trailer_plate) : null,
      demurrage,
      pcsTokenNumber: r.pcs_token_number ? String(r.pcs_token_number) : null,
      pcsSlotStart: r.pcs_slot_start ? new Date(String(r.pcs_slot_start)).toISOString() : null,
      pcsSlotEnd: r.pcs_slot_end ? new Date(String(r.pcs_slot_end)).toISOString() : null,
      pcsTokenStatus: r.pcs_token_status ? String(r.pcs_token_status) : 'PENDING',
      inspectionStatus: resolveDrayageInspectionStatus({
        inspectionStatus: r.inspection_status ? String(r.inspection_status) : null,
        customsInspection: Boolean(r.customs_inspection),
        municipalityInspection: Boolean(r.municipality_inspection),
        cpipInspection: Boolean(r.cpip_inspection),
        mercInspection: Boolean(r.merc_inspection),
        boxcareInspection: Boolean(r.boxcare_inspection),
        status: cStatus,
        inspectionClearedAt: r.inspection_cleared_at ? String(r.inspection_cleared_at) : null,
      }),
      inspectionSealNumber: r.inspection_seal_number ? String(r.inspection_seal_number) : null,
      inspectionClearedBy: r.inspection_cleared_by ? String(r.inspection_cleared_by) : null,
      inspectionClearedAt: r.inspection_cleared_at ? new Date(String(r.inspection_cleared_at)).toISOString() : null,
      doStatus: r.do_status ? String(r.do_status) : (r.do_expiry_date && new Date(String(r.do_expiry_date)).getTime() < Date.now() ? 'EXPIRED' : 'VALID'),
      doRevalidatedAt: r.do_revalidated_at ? new Date(String(r.do_revalidated_at)).toISOString() : null,
    };
  });

  // 6. Mapped Fleet360 Vehicles (from `vehicles` table, prioritizing LOGISTICS usage)
  const activeJobByVehicle = new Map<string, DrayageJob>();
  const tripsCountByVehicle = new Map<string, number>();
  const activeJobByDriver = new Map<string, DrayageJob>();
  const tripsCountByDriver = new Map<string, number>();

  const finishedDriverLegStatuses = new Set([
    'COMPLETED',
    'EMPTY_DEPOSITED',
    'TRAILER_DETACHED',
    'CONTAINER_DETACHED',
    'REASSIGN_TRAILER_DETACHED',
    'READY_FOR_PICKUP',
    'CONTAINER_OFFLOADED',
    'FCL_REASSIGN',
    'MT_REASSIGN',
    'MT_REASSIGN TO YARD',
    'FCL_REASSIGN TO YARD',
    'FCL_REASSIGN TO RAMP',
    'MT_REASSIGN TO RAMP',
    'CONTAINER_DROPPED',
    'CONTAINER_DELIVERED',
    'PENDING',
    'CANCELLED',
  ]);
  for (const j of jobs) {
    const isDriverLegActive =
      !finishedDriverLegStatuses.has((j.status || '').toUpperCase()) &&
      !isDrayageReassignStatus(j.status) &&
      !j.trailerDetached;
    if (j.assignedVehicleId) {
      tripsCountByVehicle.set(j.assignedVehicleId, (tripsCountByVehicle.get(j.assignedVehicleId) || 0) + 1);
      if (isDriverLegActive) {
        activeJobByVehicle.set(j.assignedVehicleId, j);
      }
    }
    if (j.assignedDriverId) {
      tripsCountByDriver.set(j.assignedDriverId, (tripsCountByDriver.get(j.assignedDriverId) || 0) + 1);
      if (isDriverLegActive) {
        activeJobByDriver.set(j.assignedDriverId, j);
      }
    }
  }

  // Build bidirectional lookup of logged-in driver <-> vehicle from `vehicles.assigned_driver_id` and `drivers.assigned_vehicle_id`
  const driverNameById = new Map<string, string>();
  const vehicleIdByDriverId = new Map<string, string>();
  const driverIdByVehicleId = new Map<string, string>();

  for (const d of rawDrivers) {
    const dId = String(d.id);
    const first = String(d.first_name ?? '').trim();
    const last = String(d.last_name ?? '').trim();
    const fullName = `${first} ${last}`.trim() || String(d.name ?? 'Logistics Driver');
    driverNameById.set(dId, fullName);
    if (d.assigned_vehicle_id) {
      const vId = String(d.assigned_vehicle_id);
      vehicleIdByDriverId.set(dId, vId);
      driverIdByVehicleId.set(vId, dId);
    }
  }
  const isRealGpsCoord = (lat: number | null | undefined, lng: number | null | undefined): lat is number => {
    if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return false;
    if (lat === 0 && lng === 0) return false;
    if (Math.abs(lat - 25.0112) < 0.0004 && (Math.abs(lng - 55.0612) < 0.0004 || Math.abs(lng - 55.0617) < 0.0004)) return false;
    if (Math.abs(lat - 25.2048) < 0.0004 && Math.abs(lng - 55.2708) < 0.0004) return false;
    if (Math.abs(lat - 24.9642) < 0.0004 && Math.abs(lng - 55.0915) < 0.0004) return false;
    if (Math.abs(lat - 24.9850) < 0.0004 && Math.abs(lng - 55.0760) < 0.0004) return false;
    return true;
  };

  const latestPingByVehicleId = new Map<
    string,
    { lat: number; lng: number; speedKmh: number; occurredAt: Date | null; isRecent: boolean }
  >();
  const fifteenMinsAgoMs = Date.now() - 15 * 60 * 1000;
  for (const p of latestPingRows) {
    const vId = String(p.vehicle_id || '');
    const pLat = Number(p.latitude);
    const pLng = Number(p.longitude);
    const occDate = p.occurred_at ? new Date(p.occurred_at) : null;
    const isRecent = Boolean(occDate && !isNaN(occDate.getTime()) && occDate.getTime() >= fifteenMinsAgoMs);
    if (vId && isRealGpsCoord(pLat, pLng)) {
      latestPingByVehicleId.set(vId, {
        lat: pLat,
        lng: pLng,
        speedKmh: p.speed_kmh != null ? Number(p.speed_kmh) : 0,
        occurredAt: occDate,
        isRecent,
      });
    }
  }

  const liveVehicleCoordsById = new Map<string, { lat: number; lng: number }>();
  for (const v of rawVehicles) {
    const vId = String(v.id);
    if (v.assigned_driver_id) {
      const dId = String(v.assigned_driver_id);
      driverIdByVehicleId.set(vId, dId);
      vehicleIdByDriverId.set(dId, vId);
    }
    const vLat = v.current_lat != null ? Number(v.current_lat) : NaN;
    const vLng = v.current_lng != null ? Number(v.current_lng) : NaN;
    if (isRealGpsCoord(vLat, vLng)) {
      liveVehicleCoordsById.set(vId, { lat: vLat, lng: vLng });
    } else {
      const pingCoords = latestPingByVehicleId.get(vId);
      if (pingCoords) {
        liveVehicleCoordsById.set(vId, pingCoords);
      } else {
        const loggedInDrvId = driverIdByVehicleId.get(vId);
        const recentJobWithCoords = jobs.find(
          (j) =>
            (j.assignedVehicleId === vId || (loggedInDrvId && j.assignedDriverId === loggedInDrvId)) &&
            isRealGpsCoord(j.currentLat, j.currentLng),
        );
        if (recentJobWithCoords && recentJobWithCoords.currentLat != null && recentJobWithCoords.currentLng != null) {
          liveVehicleCoordsById.set(vId, {
            lat: recentJobWithCoords.currentLat,
            lng: recentJobWithCoords.currentLng,
          });
        }
      }
    }
  }

  // Ensure any active/assigned job whose vehicle has live login/1-min GPS telemetry inherits the live coordinates
  for (const j of jobs) {
    const isDriverLegActive =
      !finishedDriverLegStatuses.has((j.status || '').toUpperCase()) &&
      !isDrayageReassignStatus(j.status) &&
      !j.trailerDetached;
    if (!isDriverLegActive) continue;
    const vehId = j.assignedVehicleId || (j.assignedDriverId ? vehicleIdByDriverId.get(j.assignedDriverId) : undefined);
    const vehCoords = vehId ? liveVehicleCoordsById.get(vehId) : undefined;
    if (!vehCoords) continue;
    if (!isRealGpsCoord(j.currentLat, j.currentLng)) {
      j.currentLat = vehCoords.lat;
      j.currentLng = vehCoords.lng;
    }
  }

  const activeShiftVehicleIds = new Set(
    activeShiftRows.filter((s) => s.vehicle_id).map((s) => String(s.vehicle_id)),
  );
  const activeShiftDriverIds = new Set(
    activeShiftRows.filter((s) => s.driver_id).map((s) => String(s.driver_id)),
  );

  const vehicles: MappedFleetVehicle[] = rawVehicles.map((v: Record<string, unknown>, idx: number) => {
    const id = String(v.id);
    const activeJob = activeJobByVehicle.get(id);
    const loggedInDriverId = driverIdByVehicleId.get(id) ?? null;
    const resolvedDriverId = loggedInDriverId ?? activeJob?.assignedDriverId ?? null;
    const resolvedDriverName =
      (loggedInDriverId ? driverNameById.get(loggedInDriverId) ?? null : null) ??
      activeJob?.assignedDriverName ??
      null;
    const resolvedCoords =
      liveVehicleCoordsById.get(id) ??
      (activeJob && isRealGpsCoord(activeJob.currentLat, activeJob.currentLng)
        ? { lat: activeJob.currentLat!, lng: activeJob.currentLng! }
        : null);
    const latestVehiclePing = latestPingByVehicleId.get(id);
    const isDriverLoggedIn = Boolean(
      latestVehiclePing?.isRecent ||
        activeShiftVehicleIds.has(id) ||
        (resolvedDriverId && activeShiftDriverIds.has(resolvedDriverId)),
    );
    const gpsStatus: 'MOVING' | 'IDLE' | 'SWITCHED_OFF' = isDriverLoggedIn
      ? (latestVehiclePing?.speedKmh ?? 0) >= 3.5
        ? 'MOVING'
        : 'IDLE'
      : 'SWITCHED_OFF';
    return {
      id,
      plateNumber: String(v.plate_number),
      make: String(v.make),
      model: String(v.model),
      year: v.year != null ? Number(v.year) : 2024,
      type: v.type ? String(v.type) : 'PRIME_MOVER',
      status: activeJob ? 'ON_DRAYAGE_TRIP' : String(v.status),
      vehicleUsage: String(v.vehicle_usage),
      fuelType: v.fuel_type ? String(v.fuel_type) : 'DIESEL',
      fuelLevelPct: v.fuel_level_pct != null ? Number(v.fuel_level_pct) : 85,
      currentMileage: v.current_mileage != null ? Number(v.current_mileage) : 48200 + idx * 3100,
      nextServiceKm: v.next_service_km != null ? Number(v.next_service_km) : 55000,
      registrationExpiry: v.registration_expiry instanceof Date ? v.registration_expiry.toISOString() : null,
      insuranceExpiry: v.insurance_expiry instanceof Date ? v.insurance_expiry.toISOString() : null,
      assignedDriverId: resolvedDriverId,
      assignedDriverName: resolvedDriverName,
      activeJobCode: activeJob?.jobCode ?? null,
      lat: resolvedCoords ? resolvedCoords.lat : null,
      lng: resolvedCoords ? resolvedCoords.lng : null,
      hasLiveGps: Boolean(resolvedCoords && isDriverLoggedIn),
      isDriverLoggedIn,
      gpsStatus,
      updatedAt:
        latestVehiclePing?.occurredAt instanceof Date && !isNaN(latestVehiclePing.occurredAt.getTime())
          ? latestVehiclePing.occurredAt.toISOString()
          : v.updated_at instanceof Date
            ? v.updated_at.toISOString()
            : typeof v.updated_at === 'string'
              ? v.updated_at
              : null,
      assignedTripsCount: tripsCountByVehicle.get(id) || 0,
    };
  });

  // 7. Mapped Fleet360 Drivers (from `drivers` table)
  const drivers: MappedFleetDriver[] = rawDrivers.map((d: Record<string, unknown>) => {
    const id = String(d.id);
    const first = String(d.first_name ?? '').trim();
    const last = String(d.last_name ?? '').trim();
    const fullName = `${first} ${last}`.trim() || String(d.name ?? 'Logistics Driver');
    const licExpiry = d.license_expiry instanceof Date ? d.license_expiry.toISOString() : null;
    const isExpired = licExpiry ? new Date(licExpiry).getTime() < Date.now() : false;
    const activeJob = activeJobByDriver.get(id);
    const loggedInVehicleId = vehicleIdByDriverId.get(id) ?? null;
    return {
      id,
      employeeId: d.employee_id ? String(d.employee_id) : null,
      fullName,
      firstName: first || fullName,
      lastName: last,
      phone: d.phone ? String(d.phone) : (d.contact_number ? String(d.contact_number) : '+971 50 000 0000'),
      licenseNumber: d.license_number ? String(d.license_number) : 'UAE-HVY-88210',
      licenseExpiry: licExpiry,
      status: activeJob ? 'ON_TRIP' : String(d.status ?? 'ACTIVE'),
      assignmentType: d.assignment_type ? String(d.assignment_type) : 'LOGISTICS',
      assignedVehicleId: loggedInVehicleId ?? (activeJob?.assignedVehicleId ?? null),
      activeJobCode: activeJob?.jobCode ?? null,
      complianceOk: !isExpired && String(d.status ?? 'ACTIVE') === 'ACTIVE',
      completedTripsToday: tripsCountByDriver.get(id) || 0,
    };
  });

  // 8. Mapped Fleet360 Customers (strictly from `customers` table — Consignors / Shippers only)
  const customers: MappedFleetCustomer[] = rawCustomers.map((c: Record<string, unknown>) => ({
    id: String(c.id),
    customerCode: c.customer_code ? String(c.customer_code) : null,
    name: String(c.name_en ?? 'Enterprise Shipper'),
    nameAr: c.name_ar ? String(c.name_ar) : null,
    customerType: String(c.customer_type ?? 'CORPORATE'),
    email: c.email ? String(c.email) : null,
    phone: c.mobile_number ? String(c.mobile_number) : null,
    city: c.city ? String(c.city) : 'Dubai',
    tradeLicense: c.trade_license ? String(c.trade_license) : null,
  }));

  // 9. Driver Allowances
  const allowances: DrayageDriverAllowance[] = allowanceRows.map((a: Record<string, unknown>) => ({
    id: String(a.id),
    tenantId: String(a.tenant_id),
    jobId: String(a.job_id),
    jobCode: String(a.job_code),
    driverId: String(a.driver_id),
    driverName: String(a.driver_name),
    vehiclePlate: a.vehicle_plate ? String(a.vehicle_plate) : null,
    containerNumber: String(a.container_number),
    tripPhase: String(a.trip_phase) === 'L2' ? 'L2' : 'L1',
    routeSummary: String(a.route_summary),
    allowanceAmountAed: Number(a.allowance_amount_aed ?? 150),
    portGateFeeAed: Number(a.port_gate_fee_aed ?? 35),
    overnightHaltAed: Number(a.overnight_halt_aed ?? 0),
    bogieBonusAed: Number(a.bogie_bonus_aed ?? 0),
    streetTurnBonusAed: Number(a.street_turn_bonus_aed ?? 0),
    inspectionBonusAed: Number(a.inspection_bonus_aed ?? 0),
    totalAmountAed: Number(a.total_amount_aed ?? 185),
    status: (['PENDING', 'APPROVED', 'PAID', 'REJECTED'].includes(String(a.status)) ? String(a.status) : 'PENDING') as DrayageDriverAllowance['status'],
    approvedBy: a.approved_by ? String(a.approved_by) : null,
    approvedAt: a.approved_at ? new Date(String(a.approved_at)).toISOString() : null,
    paymentRef: a.payment_ref ? String(a.payment_ref) : null,
    paymentMethod: a.payment_method ? String(a.payment_method) : null,
    paidAt: a.paid_at ? new Date(String(a.paid_at)).toISOString() : null,
    paidBy: a.paid_by ? String(a.paid_by) : null,
    adjustmentNotes: a.adjustment_notes ? String(a.adjustment_notes) : null,
    createdAt: a.created_at ? new Date(String(a.created_at)).toISOString() : new Date().toISOString(),
  }));

  // 10. Geofences, Status Logs, Messages & Intelligent Alerts
  const geofences: DrayageGeofence[] = geofenceRows.map((g: Record<string, unknown>) => ({
    id: String(g.id),
    tenantId: String(g.tenant_id),
    terminalId: g.terminal_id ? String(g.terminal_id) : null,
    terminalName: String(g.terminal_name),
    name: String(g.name),
    type: String(g.type) === 'POLYGON' ? 'POLYGON' : 'CIRCLE',
    centerLat: Number(g.center_lat ?? 25.0112),
    centerLng: Number(g.center_lng ?? 55.0612),
    radiusMeters: Number(g.radius_meters ?? 1500),
    coordinatesJson: String(g.coordinates_json ?? '[]'),
    createdAt: g.created_at ? new Date(String(g.created_at)).toISOString() : new Date().toISOString(),
  }));

  // Ensure every configured terminal has an associated geofence (auto-reconciles terminals like DPW-JA-T2)
  for (const term of terminals) {
    const hasGf = geofences.some(
      (g) => g.terminalId === term.id || g.terminalName === term.name || (term.code && g.name.includes(term.code))
    );
    if (!hasGf) {
      const gfId = `gf-${term.id}`;
      const autoGf: DrayageGeofence = {
        id: gfId,
        tenantId,
        terminalId: term.id,
        terminalName: term.name,
        name: `${term.name} Perimeter Geofence`,
        type: 'CIRCLE',
        centerLat: term.lat,
        centerLng: term.lng,
        radiusMeters: term.geofenceRadiusMeters || 1500,
        coordinatesJson: JSON.stringify([{ lat: term.lat, lng: term.lng }]),
        createdAt: new Date().toISOString(),
      };
      geofences.push(autoGf);

      // Persist to database within the active transaction before returning
      masterGeofenceInserted = true;
      pendingSyncWrites.push(
        db.$executeRawUnsafe(
          `INSERT INTO logistics_drayage_geofences (
            id, tenant_id, terminal_id, terminal_name, name, type, center_lat, center_lng, radius_meters, coordinates_json
          ) VALUES ($1,$2,$3,$4,$5,'CIRCLE',$6,$7,$8,$9)
          ON CONFLICT (id) DO UPDATE
             SET terminal_name = EXCLUDED.terminal_name,
                 name = EXCLUDED.name,
                 center_lat = EXCLUDED.center_lat,
                 center_lng = EXCLUDED.center_lng,
                 radius_meters = EXCLUDED.radius_meters`,
          gfId,
          tenantId,
          term.id,
          term.name,
          autoGf.name,
          term.lat,
          term.lng,
          autoGf.radiusMeters,
          autoGf.coordinatesJson,
        ).catch(() => {}),
      );
    }
  }

  const defaultDispatcherUsername =
    dispatcherUserRows.find((u) => u.username && String(u.username).trim())?.username?.trim() ||
    dispatcherUserRows.find((u) => u.email && String(u.email).trim())?.email?.split('@')[0]?.trim() ||
    'dispatcher';

  const jobByIdOrCode = new Map<string, DrayageJob>();
  for (const j of jobs) {
    jobByIdOrCode.set(j.id, j);
    if (j.jobCode) jobByIdOrCode.set(j.jobCode, j);
  }
  const driverById = new Map<string, MappedFleetDriver>();
  const driverByLowerName = new Map<string, MappedFleetDriver>();
  for (const d of drivers) {
    driverById.set(d.id, d);
    if (d.fullName) driverByLowerName.set(d.fullName.trim().toLowerCase(), d);
  }

  const DRIVER_STAGE_STATUSES = new Set([
    'ACCEPTED',
    'AWAITING_CONTAINER',
    'CONTAINER_PICKED',
    'TRAILER_ATTACHED',
    'UNDER_INSPECTION',
    'AWAITING_POD',
    'EN_ROUTE_WAREHOUSE',
    'EN_ROUTE_TERMINAL',
    'IN_TRANSIT',
    'PLACED_AT_RAMP',
    'PLACED_AT_YARD',
    'TRAILER_DETACHED',
    'CONTAINER_DETACHED',
    'CONTAINER_DROPPED',
    'EMPTY_DEPOSITED',
    'COMPLETED',
    'EPOD_SIGNED',
    'POD_SIGNED',
    'EPOD_CAPTURED',
    'POD_SIGNED / EPOD_CAPTURED',
    'DRIVER_EXPENSE_RECEIPT',
  ]);
  const DISPATCHER_STAGE_STATUSES = new Set([
    'ASSIGNED',
    'RE-ASSIGNED',
    'L2_ACTIVATED',
    'ETC_EXTENDED',
    'BOGIE_DISPATCH_CREATED',
    'STREET_TURN_EXECUTED',
    'PCS_TOKEN_BOOKED',
    'PCS_SLOT_AUTO_REBOOKED',
    'TRACTOR_SWAPPED_SLOT_RESCUE',
    'DO_REVALIDATED',
    'JOB_EDITED',
    'RETURN_TERMINAL_CHANGED',
    'ADMIN_COMPLETED_EDIT',
    'ADMIN_REOPENED',
  ]);
  const SYSTEM_DISPATCHER_ACTORS = new Set([
    'customer alert engine (whatsapp + email)',
    'dispatch console',
    'dispatcher console',
    'port operations desk',
    'auto-l2 dispatch engine (t-30m)',
    'pcs integration gateway',
    'port slot risk intelligence',
    'shipping line edo interface',
    'super admin',
  ]);

  const nonMilestoneLogRows = statusLogRows.filter(
    (l: Record<string, unknown>) => String(l.job_id) !== 'SYSTEM_CONFIG',
  );

  // Extract chronological GPS route path points (from 1-minute GPS_BREADCRUMB pings + tagged milestone logs)
  // and track the most recent mobile GPS coordinate per job so any untagged milestone log can inherit it.
  // Also extract any RETURN_TERMINAL_CHANGED overrides so L1 and L2 jobs and Smart Analysis always reflect the redirected return terminal.
  const routePathByJobKey = new Map<string, DrayageRoutePoint[]>();
  const latestDriverCoordByJobKey = new Map<string, { lat: number; lng: number }>();
  const returnTerminalOverrideByJobKey = new Map<
    string,
    { returnTerminalId: string | null; returnTerminalName: string; originTerminalName?: string }
  >();

  const chronologicalRows = [...nonMilestoneLogRows].reverse();
  for (const l of chronologicalRows) {
    const jId = String(l.job_id || '');
    const jCode = String(l.job_code || '');
    const st = String(l.status || '').trim().toUpperCase();
    const notesStr = String(l.notes || '');
    const tsIso = l.created_at ? new Date(String(l.created_at)).toISOString() : new Date().toISOString();

    if (st === 'RETURN_TERMINAL_CHANGED') {
      const parsedReturn = parseReturnTerminalTag(notesStr);
      if (parsedReturn) {
        if (jId) returnTerminalOverrideByJobKey.set(jId, parsedReturn);
        if (jCode) {
          returnTerminalOverrideByJobKey.set(jCode, parsedReturn);
          returnTerminalOverrideByJobKey.set(jCode.toUpperCase(), parsedReturn);
          if (jCode.toUpperCase().includes('-L1-')) {
            returnTerminalOverrideByJobKey.set(jCode.toUpperCase().replace('-L1-', '-L2-'), parsedReturn);
          } else if (jCode.toUpperCase().includes('-L2-')) {
            returnTerminalOverrideByJobKey.set(jCode.toUpperCase().replace('-L2-', '-L1-'), parsedReturn);
          }
        }
      }
    }

    let ptLat: number | null = null;
    let ptLng: number | null = null;
    let ptLoc: string | undefined;
    let ptSpeed: number | undefined;

    const latMatch = notesStr.match(/\[LAT:(-?\d+(?:\.\d+)?)\]/i);
    const lngMatch = notesStr.match(/\[LNG:(-?\d+(?:\.\d+)?)\]/i);
    const spdMatch = notesStr.match(/\[SPD:(-?\d+(?:\.\d+)?)\]/i);
    const locMatch = notesStr.match(/\[LOC:([^\]]+)\]/i);

    if (latMatch && lngMatch) {
      ptLat = Number(latMatch[1]);
      ptLng = Number(lngMatch[1]);
    }
    if (spdMatch) {
      ptSpeed = Number(spdMatch[1]);
    }
    if (locMatch && locMatch[1]?.trim()) {
      ptLoc = locMatch[1].trim();
      if (ptLat == null || ptLng == null) {
        const parsed = extractCoordsFromLocationText(ptLoc);
        if (parsed) {
          ptLat = parsed.lat;
          ptLng = parsed.lng;
        }
      }
    }

    if (ptLat != null && ptLng != null && !isNaN(ptLat) && !isNaN(ptLng) && (ptLat !== 0 || ptLng !== 0)) {
      const isStaticFallback =
        (Math.abs(ptLat - 25.0112) < 0.0002 && Math.abs(ptLng - 55.0612) < 0.0002) ||
        (Math.abs(ptLat - 24.9642) < 0.0002 && Math.abs(ptLng - 55.0915) < 0.0002) ||
        (Math.abs(ptLat - 24.9850) < 0.0002 && Math.abs(ptLng - 55.0760) < 0.0002);
      if (!isStaticFallback) {
        if (jId) latestDriverCoordByJobKey.set(jId, { lat: ptLat, lng: ptLng });
        if (jCode) latestDriverCoordByJobKey.set(jCode, { lat: ptLat, lng: ptLng });
      }

      const routePt: DrayageRoutePoint = {
        lat: ptLat,
        lng: ptLng,
        timestamp: tsIso,
        location: ptLoc,
        status: st === 'GPS_BREADCRUMB' ? 'IN_TRANSIT_PING' : st,
        ...(ptSpeed !== undefined ? { speedKmh: ptSpeed } : {}),
      };
      for (const key of [jId, jCode]) {
        if (!key) continue;
        const arr = routePathByJobKey.get(key) || [];
        const prev = arr[arr.length - 1];
        if (!prev || Math.abs(prev.lat - ptLat) > 0.00002 || Math.abs(prev.lng - ptLng) > 0.00002) {
          arr.push(routePt);
          routePathByJobKey.set(key, arr);
        }
      }
    }
  }

  // L1s whose L2 return token was booked early (latest log wins; logs are newest first)
  const prebookedL2TokenByJobId = new Map<string, string>();
  for (const l of nonMilestoneLogRows) {
    if (String(l.status ?? '').toUpperCase() !== DRAYAGE_L2_TOKEN_PREBOOKED) continue;
    const jid = String(l.job_id);
    if (prebookedL2TokenByJobId.has(jid)) continue;
    const tok = parsePrebookedL2Token(l.notes);
    if (tok) prebookedL2TokenByJobId.set(jid, tok);
  }
  for (const j of jobs) {
    const prebooked = prebookedL2TokenByJobId.get(j.id);
    if (prebooked && j.jobPhase === 'L1' && !j.l2Activated) j.l2PrebookedToken = prebooked;
  }

  for (const j of jobs) {
    const parentL1 =
      j.jobPhase === 'L2'
        ? jobs.find(
            (cand) =>
              cand.jobPhase === 'L1' &&
              (cand.id === j.parentJobId ||
                cand.jobCode.toUpperCase() === j.jobCode.toUpperCase().replace('-L2-', '-L1-')),
          )
        : undefined;

    const rtOverride =
      returnTerminalOverrideByJobKey.get(j.id) ||
      returnTerminalOverrideByJobKey.get(j.jobCode) ||
      returnTerminalOverrideByJobKey.get(j.jobCode.toUpperCase()) ||
      (j.parentJobId ? returnTerminalOverrideByJobKey.get(j.parentJobId) : undefined);

    if (j.jobPhase === 'L1') {
      j.originTerminalId = j.terminalId;
      j.originTerminalName = j.terminalName;
      if (rtOverride) {
        j.returnTerminalId = rtOverride.returnTerminalId ?? j.returnTerminalId ?? j.terminalId;
        j.returnTerminalName = rtOverride.returnTerminalName || j.returnTerminalName || j.terminalName;
      } else {
        j.returnTerminalId = j.returnTerminalId || j.terminalId;
        j.returnTerminalName = j.returnTerminalName || j.terminalName;
      }
    } else {
      j.originTerminalId = parentL1?.terminalId ?? j.originTerminalId ?? j.terminalId;
      j.originTerminalName =
        rtOverride?.originTerminalName || parentL1?.terminalName || j.originTerminalName || j.terminalName;
      const effectiveL2TermId =
        rtOverride?.returnTerminalId ??
        parentL1?.returnTerminalId ??
        j.returnTerminalId ??
        j.terminalId;
      const effectiveL2TermName =
        rtOverride?.returnTerminalName ||
        parentL1?.returnTerminalName ||
        j.returnTerminalName ||
        j.terminalName;
      j.returnTerminalId = effectiveL2TermId;
      j.returnTerminalName = effectiveL2TermName;
      if (effectiveL2TermName && effectiveL2TermName !== j.terminalName) {
        j.terminalId = effectiveL2TermId;
        j.terminalName = effectiveL2TermName;
        pendingSyncWrites.push(
          db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs
                SET terminal_id = $3,
                    terminal_name = $4,
                    updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2`,
            j.id,
            tenantId,
            effectiveL2TermId,
            effectiveL2TermName,
          ).catch(() => {}),
        );
      }
    }

    const path = routePathByJobKey.get(j.id) || routePathByJobKey.get(j.jobCode) || [];
    if (
      j.currentLat != null &&
      j.currentLng != null &&
      (path.length === 0 ||
        Math.abs(path[path.length - 1].lat - j.currentLat) > 0.00005 ||
        Math.abs(path[path.length - 1].lng - j.currentLng) > 0.00005)
    ) {
      path.push({
        lat: j.currentLat,
        lng: j.currentLng,
        timestamp: j.updatedAt,
        location: `${resolveUaePlaceNameFromCoords(j.currentLat, j.currentLng)} (${j.currentLat.toFixed(4)}, ${j.currentLng.toFixed(4)})`,
        status: j.status,
      });
    }
    j.routePath = path;
  }

  const directJobStageKeys = new Set<string>();
  for (const l of nonMilestoneLogRows) {
    const st = String(l.status ?? '').trim();
    if (st.toUpperCase() === 'GPS_BREADCRUMB') continue;
    if (!/^MILESTONE_ALERT_/i.test(st)) {
      directJobStageKeys.add(`${String(l.job_id)}::${st.toUpperCase()}`);
      directJobStageKeys.add(`${String(l.job_code)}::${st.toUpperCase()}`);
    }
  }
  const seenMilestoneFallbackKeys = new Set<string>();

  const statusLogs: DrayageStatusLog[] = nonMilestoneLogRows
    .filter((l: Record<string, unknown>) => {
      const rawStatus = String(l.status ?? '').trim();
      if (rawStatus.toUpperCase() === 'GPS_BREADCRUMB') return false;
      if (!/^MILESTONE_ALERT_/i.test(rawStatus)) return true;
      const cleanSt = rawStatus.replace(/^MILESTONE_ALERT_/i, '').toUpperCase();
      const jobKeyId = `${String(l.job_id)}::${cleanSt}`;
      const jobKeyCode = `${String(l.job_code)}::${cleanSt}`;
      if (directJobStageKeys.has(jobKeyId) || directJobStageKeys.has(jobKeyCode)) {
        return false;
      }
      if (seenMilestoneFallbackKeys.has(jobKeyId)) {
        return false;
      }
      seenMilestoneFallbackKeys.add(jobKeyId);
      return true;
    })
    .map((l: Record<string, unknown>) => {
      const jobId = String(l.job_id);
      const jobCode = String(l.job_code);
      const rawStatus = String(l.status ?? '').trim();
      const normalizedStatus = rawStatus.replace(/^MILESTONE_ALERT_/i, '');
      const rawNotes = String(l.notes ?? '');
      const cleanedNotes = rawNotes
        .replace(/\[(?:CUSTOMER|CLIENT|RAMP)\s+Alert[^\]]*\](\s*\+\s*\[Email[^\]]*\])?/gi, '')
        .replace(/·?\s*Milestone\s+"[^"]*"/gi, '')
        .replace(/·?\s*ETC\s+[^·]+(?=\s*·|$)/gi, '')
        .replace(/·?\s*(?:Customer|Client|Ramp)\s+Link[^·]*/gi, '')
        .replace(/^Execution stage updated to [A-Z0-9_-]+(?:\s*\((?:RAMP|YARD)\))?/i, '')
        .replace(/^\s*[·\-|]+\s*/, '')
        .replace(/\s*[·\-|]+\s*$/, '')
        .trim();

      const rawActor = String(l.actor ?? '').trim();
      const baseActorName = rawActor.replace(/\s*\([^)]*\)\s*$/, '').trim();
      const matchedJob = jobByIdOrCode.get(jobId) || jobByIdOrCode.get(jobCode);
      const matchedTerminal = matchedJob
        ? terminals.find(
            (t) =>
              t.id === matchedJob.terminalId ||
              t.name.trim().toLowerCase() === matchedJob.terminalName.trim().toLowerCase(),
          )
        : undefined;
      const matchedWarehouse = matchedJob
        ? warehouses.find(
            (w) =>
              w.id === matchedJob.warehouseId ||
              w.name.trim().toLowerCase() === matchedJob.warehouseName.trim().toLowerCase(),
          )
        : undefined;

      const knownDriverCoord =
        latestDriverCoordByJobKey.get(jobId) ||
        latestDriverCoordByJobKey.get(jobCode) ||
        (matchedJob?.currentLat != null && matchedJob?.currentLng != null
          ? { lat: matchedJob.currentLat, lng: matchedJob.currentLng }
          : undefined);

      const resolvedLocation = resolveOperationalMilestoneLocation({
        status: normalizedStatus,
        rawNotes,
        lat: knownDriverCoord?.lat,
        lng: knownDriverCoord?.lng,
        jobPhase: matchedJob?.jobPhase,
        jobCode: matchedJob?.jobCode || jobCode,
        terminalName: matchedJob?.terminalName,
        warehouseName: matchedJob?.warehouseName,
        termLat: matchedTerminal?.lat,
        termLng: matchedTerminal?.lng,
        whLat: matchedWarehouse?.lat,
        whLng: matchedWarehouse?.lng,
      });

      const finalCleanedNotes = cleanedNotes
        .replace(/\s*·?\s*\[LOC:[^\]]+\]/gi, '')
        .replace(/\s*·?\s*\[(?:LAT|LNG|SPD):[^\]]+\]/gi, '')
        .replace(/\s*·?\s*\[RETURN_TERM:[^\]]+\]/gi, '')
        .replace(/^\s*[·\-|]+\s*/, '')
        .replace(/\s*[·\-|]+\s*$/, '')
        .trim();

      const matchedDriver =
        driverByLowerName.get(baseActorName.toLowerCase()) ||
        (matchedJob?.assignedDriverId ? driverById.get(matchedJob.assignedDriverId) : undefined) ||
        (matchedJob?.assignedDriverName
          ? driverByLowerName.get(matchedJob.assignedDriverName.trim().toLowerCase())
          : undefined);

      const isDriverAction =
        !DISPATCHER_STAGE_STATUSES.has(normalizedStatus.toUpperCase()) &&
        (DRIVER_STAGE_STATUSES.has(normalizedStatus.toUpperCase()) ||
          driverByLowerName.has(baseActorName.toLowerCase()) ||
          baseActorName.toLowerCase() === 'driver mobile app' ||
          Boolean(
            matchedJob?.assignedDriverName &&
              baseActorName.toLowerCase() === matchedJob.assignedDriverName.trim().toLowerCase(),
          ));

      let formattedActor: string;
      if (isDriverAction) {
        const driverDisplayName =
          driverByLowerName.get(baseActorName.toLowerCase())?.fullName ||
          (baseActorName &&
          baseActorName.toLowerCase() !== 'driver mobile app' &&
          !SYSTEM_DISPATCHER_ACTORS.has(baseActorName.toLowerCase())
            ? baseActorName
            : matchedDriver?.fullName || matchedJob?.assignedDriverName || 'Assigned Driver');
        const existingParenMatch = rawActor.match(/\(([^)]+)\)\s*$/);
        const effectiveEmpId =
          matchedDriver?.employeeId ||
          (existingParenMatch && !/portal|desk|whatsapp|email/i.test(existingParenMatch[1])
            ? existingParenMatch[1].trim()
            : null) ||
          matchedDriver?.licenseNumber ||
          null;
        formattedActor = effectiveEmpId ? `${driverDisplayName} (${effectiveEmpId})` : driverDisplayName;
      } else {
        formattedActor =
          rawActor && !SYSTEM_DISPATCHER_ACTORS.has(rawActor.toLowerCase())
            ? rawActor
            : defaultDispatcherUsername;
      }

      return {
        id: String(l.id),
        tenantId: String(l.tenant_id),
        jobId,
        jobCode,
        status: normalizedStatus,
        notes: finalCleanedNotes,
        actor: formattedActor,
        timestamp: l.created_at ? new Date(String(l.created_at)).toISOString() : new Date().toISOString(),
        ...(resolvedLocation ? { location: resolvedLocation } : {}),
      };
    });

  const messages: DrayageDispatchMessage[] = messageRows.map((m: Record<string, unknown>) => ({
    id: String(m.id),
    tenantId: String(m.tenant_id),
    jobId: String(m.job_id),
    jobCode: String(m.job_code),
    senderRole: String(m.sender_role) === 'DRIVER' ? 'DRIVER' : 'DISPATCHER',
    senderName: String(m.sender_name),
    message: String(m.message),
    isUrgent: Boolean(m.is_urgent),
    createdAt: m.created_at ? new Date(String(m.created_at)).toISOString() : new Date().toISOString(),
  }));

  const ackSet = new Set(ackRows.filter((r: Record<string, unknown>) => r.acknowledged).map((r: Record<string, unknown>) => String(r.alert_key)));

  // Check L1 ETC timers & Yard Placement directional Reassign state:
  // 1) Based on PLACED_AT_YARD (or detached at YARD): immediately eligible for FCL_Reassign to Ramp (Import) / MT_Reassign to Ramp (Export).
  // 2) Based on PLACED_AT_RAMP / REASSIGN_PLACED_AT_RAMP (or detached at RAMP): upon the FIRST alert (<= 15m / T15_WARNING or EXPIRED),
  //    enabled and shown as MT_Reassign to Yard (Import) / FCL_Reassign to Yard (Export).
  // 3) Only jobs that have reached READY_FOR_PICKUP (after Reassign to Yard) or CONTAINER_OFFLOADED auto-activate PENDING L2 Empty Return jobs.
  {
    const nowMs = Date.now();
    for (const j of jobs) {
      if (j.jobPhase !== 'L1' || j.l2Activated) continue;
      const st = (j.status || '').toUpperCase();
      const locUpper = String(j.placementLocation || '').toUpperCase();

      // If detached at initial Yard and not yet in directional status, normalize to FCL_Reassign to Ramp / MT_Reassign to Ramp
      if (
        (st === 'PLACED_AT_YARD' && j.trailerDetached) ||
        ((st === 'TRAILER_DETACHED' || st === 'CONTAINER_DETACHED') && locUpper === 'YARD')
      ) {
        const yardReassignStatus = resolveDirectionalReassignStatus({
          originLocation: 'YARD',
          shipmentType: j.shipmentType,
        });
        j.status = yardReassignStatus;
        j.placementLocation = 'YARD';
        j.assignedVehicleId = null;
        j.assignedVehiclePlate = null;
        j.assignedDriverId = null;
        j.assignedDriverName = null;
        pendingSyncWrites.push(
          db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs
                SET status = $3,
                    placement_location = 'YARD',
                    assigned_vehicle_id = NULL,
                    assigned_vehicle_plate = NULL,
                    assigned_driver_id = NULL,
                    assigned_driver_name = NULL,
                    updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2`,
            j.id,
            tenantId,
            yardReassignStatus,
          ).catch(() => {}),
        );
        continue;
      }

      if (!j.etcTime) continue;
      const etcMs = new Date(j.etcTime).getTime();
      if (isNaN(etcMs)) continue;
      const minsLeft = Math.ceil((etcMs - nowMs) / 60000);

      // A truck that remains coupled stays on the job: the ETC never moves it to Reassign or clears it.
      const isRampStatusEligibleForReassign = [
        'PLACED_AT_RAMP',
        'REASSIGN_PLACED_AT_RAMP',
        'TRAILER_DETACHED',
        'CONTAINER_DETACHED',
        'REASSIGN_TRAILER_DETACHED',
      ].includes(st) && locUpper !== 'YARD' && !isDrayageJobCoupled(j);

      const isDetachedAtRamp =
        isRampStatusEligibleForReassign &&
        (j.trailerDetached || ['TRAILER_DETACHED', 'CONTAINER_DETACHED', 'REASSIGN_TRAILER_DETACHED'].includes(st));

      const rampReassignStatus = resolveDirectionalReassignStatus({
        originLocation: 'RAMP',
        shipmentType: j.shipmentType,
      });

      if (minsLeft <= 0 && isRampStatusEligibleForReassign) {
        j.status = rampReassignStatus;
        j.placementLocation = 'RAMP';
        j.etcAlertStatus = 'EXPIRED';
        j.assignedVehicleId = null;
        j.assignedVehiclePlate = null;
        j.assignedDriverId = null;
        j.assignedDriverName = null;
        pendingSyncWrites.push(
          db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs
                SET status = $3,
                    placement_location = 'RAMP',
                    etc_alert_status = 'EXPIRED',
                    assigned_vehicle_id = NULL,
                    assigned_vehicle_plate = NULL,
                    assigned_driver_id = NULL,
                    assigned_driver_name = NULL,
                    updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2`,
            j.id,
            tenantId,
            rampReassignStatus,
          ).catch(() => {}),
        );
      } else if (minsLeft > 0 && minsLeft <= 15 && isRampStatusEligibleForReassign) {
        j.etcAlertStatus = 'T15_WARNING';
        if (isDetachedAtRamp) {
          j.status = rampReassignStatus;
          j.placementLocation = 'RAMP';
          j.assignedVehicleId = null;
          j.assignedVehiclePlate = null;
          j.assignedDriverId = null;
          j.assignedDriverName = null;
          pendingSyncWrites.push(
            db.$executeRawUnsafe(
              `UPDATE logistics_drayage_jobs
                  SET status = $3,
                      placement_location = 'RAMP',
                      etc_alert_status = 'T15_WARNING',
                      assigned_vehicle_id = NULL,
                      assigned_vehicle_plate = NULL,
                      assigned_driver_id = NULL,
                      assigned_driver_name = NULL,
                      updated_at = NOW()
                WHERE id = $1 AND tenant_id = $2`,
              j.id,
              tenantId,
              rampReassignStatus,
            ).catch(() => {}),
          );
        } else {
          pendingSyncWrites.push(
            db.$executeRawUnsafe(
              `UPDATE logistics_drayage_jobs SET etc_alert_status = 'T15_WARNING', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
              j.id,
              tenantId,
            ).catch(() => {}),
          );
        }
      } else if (minsLeft <= 0 && j.etcAlertStatus !== 'EXPIRED' && j.etcAlertStatus !== 'ACTIVATED') {
        j.etcAlertStatus = 'EXPIRED';
      } else if (minsLeft > 0 && minsLeft <= 15 && j.etcAlertStatus === 'NEW') {
        j.etcAlertStatus = 'T15_WARNING';
        pendingSyncWrites.push(
          db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs SET etc_alert_status = 'T15_WARNING', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
            j.id,
            tenantId,
          ).catch(() => {}),
        );
      }
    }

    const dueL1Jobs = jobs.filter((j) => {
      if (j.jobPhase !== 'L1' || j.l2Activated) return false;
      const st = (j.status || '').toUpperCase();
      return st === 'READY_FOR_PICKUP' || st === 'CONTAINER_OFFLOADED';
    });

    if (dueL1Jobs.length > 0) {
      const actRes = await checkAndAutoActivateExpiredEtcJobs(db, tenantId, {
        thresholdMinutes: 0,
        preAssignTractor: false,
      }).catch((err) => {
        console.error('[getDrayageWorkspaceData] L2 activation trigger error:', err);
        return { checked: 0, activated: [] };
      });
      if (actRes && actRes.activated.length > 0) {
        for (const act of actRes.activated) {
          const l1InMem = jobs.find((j) => j.jobCode === act.l1JobCode);
          if (l1InMem) {
            l1InMem.l2Activated = true;
            l1InMem.status = 'COMPLETED';
            l1InMem.etcAlertStatus = 'ACTIVATED';
            const alreadyInJobs = jobs.some(
              (j) =>
                j.id === act.l2JobId ||
                (j.jobPhase === 'L2' && j.jobCode.toUpperCase() === act.l2JobCode.toUpperCase()),
            );
            if (!alreadyInJobs) {
              const targetReturnTermId = l1InMem.returnTerminalId || l1InMem.terminalId;
              const targetReturnTermName = l1InMem.returnTerminalName || l1InMem.terminalName;
              jobs.unshift({
                ...l1InMem,
                id: act.l2JobId,
                jobCode: act.l2JobCode,
                jobPhase: 'L2',
                parentJobId: l1InMem.id,
                status: 'PENDING',
                priority: 'HIGH',
                terminalId: targetReturnTermId,
                terminalName: targetReturnTermName,
                returnTerminalId: targetReturnTermId,
                returnTerminalName: targetReturnTermName,
                originTerminalId: l1InMem.originTerminalId || l1InMem.terminalId,
                originTerminalName: l1InMem.originTerminalName || l1InMem.terminalName,
                assignedVehicleId: null,
                assignedVehiclePlate: null,
                assignedDriverId: null,
                assignedDriverName: null,
                assignedTrailerId: l1InMem.assignedTrailerId,
                assignedTrailerPlate: l1InMem.assignedTrailerPlate,
                placementLocation: null,
                trailerDetached: false,
                l2Activated: false,
                etcTime: null,
                etcAlertStatus: 'NEW',
                rateAmountAed: 950,
                driverAllowanceAed: 120,
                notes: `Auto-generated L2 Empty Container Return from ${l1InMem.jobCode}`,
                podPhotoUrl: null,
                podSignatureName: null,
                podSignedAt: null,
                podStatus: resolveDrayagePodStatus({ podRequired: l1InMem.podRequired, podSignedAt: null }),
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              });
            }
          }
        }
      }
    }
  }

  const alerts: DrayageAlertItem[] = [];
  const jobByContainerId = new Map(jobs.filter(j => j.containerId).map(j => [j.containerId as string, j]));
  const containerById = new Map(containers.map(c => [c.id, c]));
  const containerByNumber = new Map(containers.map(c => [c.containerNumber.toUpperCase(), c]));
  const vehicleById = new Map(vehicles.map(v => [v.id, v]));

  // =========================================================================
  // 2. DEMURRAGE, DETENTION & PORT SLOT RISK INTELLIGENCE ENGINE
  //   (A) Demurrage & Free-Time Countdown Radar (Port Free Time + Line Detention + DO Expiry)
  //       Automatically escalates job priority to CRITICAL/URGENT and alerts dispatch
  //       when a container is within 24 hours of incurring port storage or line detention penalties.
  //   (B) Port Appointment Window & Gate Queue Predictor
  //       Validates DP World / AD Ports PCS token slot window against live E11/E311 telematics ETA.
  // =========================================================================
  for (let idx = 0; idx < jobs.length; idx++) {
    const j = jobs[idx];
    const linkedCnt =
      (j.containerId ? containerById.get(j.containerId) : undefined) ||
      containerByNumber.get(j.containerNumber.toUpperCase());
    if (linkedCnt) {
      j.sealNumber = linkedCnt.sealNumber ?? null;
      j.dischargeDate = linkedCnt.dischargeDate ?? null;
      if (linkedCnt.weightKg && linkedCnt.weightKg > 0) {
        j.cargoWeightKg = linkedCnt.weightKg;
      }
    }
    const term =
      (j.terminalId ? terminalMap.get(j.terminalId) : undefined) ||
      terminals.find(t => t.name.toLowerCase() === j.terminalName.toLowerCase());
    const isReefer = (j.containerType || '').toUpperCase().includes('REEFER');
    const is20Ft = (j.containerSize || '').trim() === '20FT';
    const isCompleted = ['COMPLETED', 'EMPTY_DEPOSITED', 'CONTAINER_DROPPED', 'STREET_TURNED', 'CANCELLED'].includes(
      (j.status || '').toUpperCase(),
    );

    // 1. Port Free Time (Demurrage) Deadline
    const portFreeDaysAllowed = isReefer ? (term?.freeDaysReefer ?? 3) : (term?.freeDaysDry ?? 5);
    const dischargeMs = linkedCnt?.dischargeDate
      ? new Date(linkedCnt.dischargeDate).getTime()
      : new Date(j.createdAt || Date.now()).getTime();
    const portFreeTimeExpiryMs = dischargeMs + portFreeDaysAllowed * 24 * 60 * 60 * 1000;
    const portFreeTimeExpiry = new Date(portFreeTimeExpiryMs).toISOString();
    const portDemurrageHoursRemaining = Math.round(((portFreeTimeExpiryMs - Date.now()) / (1000 * 60 * 60)) * 10) / 10;
    const portDailyDemurrageAed = isReefer ? 480 : is20Ft ? 220 : 350;

    // 2. Shipping Line Container Free Days (Detention) Deadline
    const carrier = (j.shippingLine || detectShippingLine(j.containerNumber)).toUpperCase();
    const lineFreeDaysAllowed = isReefer ? 4 : carrier.includes('HAPAG') ? 8 : 7;
    const lineDetentionExpiryMs = j.doExpiryDate
      ? Math.max(
          new Date(j.doExpiryDate).getTime(),
          dischargeMs + lineFreeDaysAllowed * 24 * 60 * 60 * 1000,
        )
      : dischargeMs + lineFreeDaysAllowed * 24 * 60 * 60 * 1000;
    const lineDetentionExpiry = new Date(lineDetentionExpiryMs).toISOString();
    const lineDetentionHoursRemaining = Math.round(((lineDetentionExpiryMs - Date.now()) / (1000 * 60 * 60)) * 10) / 10;
    const lineDailyDetentionAed = isReefer ? 650 : is20Ft ? 280 : 420;

    // 3. Delivery Order Expiry (`do_expiry_date`)
    const doExpiryMs = j.doExpiryDate
      ? new Date(j.doExpiryDate).getTime()
      : portFreeTimeExpiryMs + 12 * 60 * 60 * 1000;
    const doExpiryIso = new Date(doExpiryMs).toISOString();
    if (!j.doExpiryDate) {
      j.doExpiryDate = doExpiryIso;
    }
    const doHoursRemaining = Math.round(((doExpiryMs - Date.now()) / (1000 * 60 * 60)) * 10) / 10;

    const minHoursRemaining =
      j.jobPhase === 'L2'
        ? Math.min(lineDetentionHoursRemaining, doHoursRemaining)
        : Math.min(portDemurrageHoursRemaining, lineDetentionHoursRemaining, doHoursRemaining);

    let primaryRiskFactor: DrayageRiskRadarInfo['primaryRiskFactor'] = 'SAFE';
    if (minHoursRemaining <= 48) {
      if (minHoursRemaining === portDemurrageHoursRemaining) primaryRiskFactor = 'PORT_DEMURRAGE';
      else if (minHoursRemaining === lineDetentionHoursRemaining) primaryRiskFactor = 'LINE_DETENTION';
      else primaryRiskFactor = 'DO_EXPIRY';
    }

    const criticalWindowHrs = automationConfig.criticalRiskWindowHours || 24;
    const within24hPenaltyWindow = !isCompleted && minHoursRemaining <= criticalWindowHrs;
    const dailyCombinedPenaltyAed = portDailyDemurrageAed + lineDailyDetentionAed;
    const overdueDaysCount = minHoursRemaining < 0 ? Math.max(1, Math.ceil(Math.abs(minHoursRemaining) / 24)) : 0;
    const accruedExposureAed =
      overdueDaysCount > 0
        ? overdueDaysCount * (primaryRiskFactor === 'LINE_DETENTION' ? lineDailyDetentionAed : portDailyDemurrageAed)
        : within24hPenaltyWindow
        ? primaryRiskFactor === 'LINE_DETENTION'
          ? lineDailyDetentionAed
          : portDailyDemurrageAed
        : 0;

    const radarStatus: DrayageRiskRadarInfo['status'] = isCompleted
      ? 'SAFE'
      : minHoursRemaining <= 0
      ? 'EXPIRED'
      : minHoursRemaining <= criticalWindowHrs
      ? 'CRITICAL_24H'
      : minHoursRemaining <= criticalWindowHrs * 2
      ? 'WARNING_48H'
      : 'SAFE';

    let autoEscalatedCritical = false;
    if (within24hPenaltyWindow) {
      autoEscalatedCritical = true;
      if (j.priority !== 'URGENT') {
        j.priority = 'URGENT';
        pendingSyncWrites.push(
          db.$executeRawUnsafe(
            `UPDATE logistics_drayage_jobs SET priority = 'URGENT', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
            j.id,
            tenantId,
          ).catch(() => {}),
        );
      }

      const alertKey = `radar-24h-${j.id}`;
      const riskLabel =
        primaryRiskFactor === 'PORT_DEMURRAGE'
          ? `Port Free Time (${portDemurrageHoursRemaining}h)`
          : primaryRiskFactor === 'LINE_DETENTION'
          ? `${carrier} Line Detention (${lineDetentionHoursRemaining}h)`
          : `Delivery Order Expiry (${doHoursRemaining}h)`;
      alerts.push({
        id: alertKey,
        tenantId,
        type: primaryRiskFactor === 'LINE_DETENTION' ? 'DETENTION_CRITICAL' : 'DEMURRAGE_CRITICAL',
        severity: minHoursRemaining <= 0 ? 'URGENT' : 'CRITICAL',
        title: `🚨 Auto-Escalated CRITICAL: ${riskLabel} — ${j.containerNumber} (${j.jobCode})`,
        message: `Container ${j.containerNumber} (${j.containerSize} ${j.containerType}) is within 24h of penalty: Port Demurrage ${portDemurrageHoursRemaining}h (AED ${portDailyDemurrageAed}/d) · ${carrier} Line Detention ${lineDetentionHoursRemaining}h (AED ${lineDailyDetentionAed}/d) · DO ${doHoursRemaining}h. Priority auto-escalated to CRITICAL.`,
        terminalName: j.terminalName,
        containerId: j.containerId,
        containerNumber: j.containerNumber,
        jobId: j.id,
        jobCode: j.jobCode,
        driverName: j.assignedDriverName,
        driverPhone: '+971 50 482 9910',
        acknowledged: ackSet.has(alertKey),
        createdAt: j.updatedAt,
      });
    } else if (j.priority === 'URGENT' && minHoursRemaining > criticalWindowHrs) {
      // Restore STANDARD priority if previously auto-escalated when free time / DO expiry still has > 24h remaining
      j.priority = 'STANDARD';
      pendingSyncWrites.push(
        db.$executeRawUnsafe(
          `UPDATE logistics_drayage_jobs SET priority = 'STANDARD', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`,
          j.id,
          tenantId,
        ).catch(() => {}),
      );
    }

    j.riskRadar = {
      portFreeTimeExpiry,
      portDemurrageHoursRemaining,
      portFreeDaysAllowed,
      portDailyDemurrageAed,
      lineDetentionExpiry,
      lineDetentionHoursRemaining,
      lineFreeDaysAllowed,
      lineDailyDetentionAed,
      doExpiryDate: doExpiryIso,
      doHoursRemaining,
      minHoursRemaining,
      primaryRiskFactor,
      within24hPenaltyWindow,
      autoEscalatedCritical,
      dailyCombinedPenaltyAed,
      accruedExposureAed,
      status: radarStatus,
    };

    // (B) Port Appointment Window & Gate Queue Predictor
    const pcsProvider: DrayagePortSlotPrediction['pcsProvider'] =
      j.terminalName.toLowerCase().includes('khalifa') || j.terminalName.toLowerCase().includes('maqta')
        ? 'AD_PORTS_MAQTA'
        : 'DP_WORLD_DUBAI_TRADE';
    const assignedVeh = j.assignedVehicleId ? vehicleById.get(j.assignedVehicleId) : undefined;
    const termLat = term?.lat ?? (pcsProvider === 'AD_PORTS_MAQTA' ? 24.8432 : 25.0112);
    const termLng = term?.lng ?? (pcsProvider === 'AD_PORTS_MAQTA' ? 54.7121 : 55.0612);
    const tractorLat =
      j.currentLat ??
      assignedVeh?.lat ??
      (pcsProvider === 'AD_PORTS_MAQTA' ? 24.715 + (idx % 3) * 0.08 : 25.135 + (idx % 4) * 0.045);
    const tractorLng =
      j.currentLng ??
      assignedVeh?.lng ??
      (pcsProvider === 'AD_PORTS_MAQTA' ? 54.615 + (idx % 3) * 0.06 : 55.195 + (idx % 4) * 0.045);

    const straightKm = computeHaversineKm(tractorLat, tractorLng, termLat, termLng);
    const distanceToPortKm = Math.max(2.4, Math.round(straightKm * 1.24 * 10) / 10);

    const corridorName =
      pcsProvider === 'AD_PORTS_MAQTA'
        ? 'E11 Abu Dhabi – Khalifa Port Freight Corridor'
        : distanceToPortKm > 18
        ? 'E311 Sheikh Mohammed Bin Zayed Freight Corridor'
        : 'E11 Sheikh Zayed Rd / JAFZA Gate Access';

    // Determine traffic condition & corridor speed
    const hasSimulatedCongestion =
      (j.notes || '').includes('E11/E311 Traffic Delay') ||
      (j.pcsSlotEnd && new Date(j.pcsSlotEnd).getTime() - Date.now() < 35 * 60 * 1000);
    const trafficCondition: DrayagePortSlotPrediction['trafficCondition'] =
      hasSimulatedCongestion
        ? 'HEAVY_CONGESTION'
        : distanceToPortKm > 15
        ? 'MODERATE_FLOW'
        : 'FREE_FLOW';

    const avgCorridorSpeedKmh =
      trafficCondition === 'HEAVY_CONGESTION' ? 38 : trafficCondition === 'MODERATE_FLOW' ? 56 : 72;
    const drivingEtaMinutes = Math.max(6, Math.round((distanceToPortKm / avgCorridorSpeedKmh) * 60));
    const gateQueueWaitMinutes =
      pcsProvider === 'AD_PORTS_MAQTA'
        ? trafficCondition === 'HEAVY_CONGESTION'
          ? 19
          : 11
        : trafficCondition === 'HEAVY_CONGESTION'
        ? 26
        : 14;
    const totalEtaMinutes = drivingEtaMinutes + gateQueueWaitMinutes;
    const predictedGateArrivalMs = Date.now() + totalEtaMinutes * 60 * 1000;
    const predictedGateArrivalIso = new Date(predictedGateArrivalMs).toISOString();
    const predictedGateArrivalLabel = new Date(predictedGateArrivalMs).toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Dubai',
    });

    // Resolve Token Appointment Slot Start & End
    let slotStartMs: number;
    let slotEndMs: number;
    if (j.pcsSlotStart && j.pcsSlotEnd) {
      slotStartMs = new Date(j.pcsSlotStart).getTime();
      slotEndMs = new Date(j.pcsSlotEnd).getTime();
    } else if (trafficCondition === 'HEAVY_CONGESTION' && (j.tokenNumber || j.pcsTokenNumber) && !isCompleted) {
      // Slot closes soon while E11/E311 congestion delays the tractor -> triggers realistic slot miss detection
      slotStartMs = Date.now() - 95 * 60 * 1000;
      slotEndMs = Date.now() + Math.max(12, totalEtaMinutes - 14) * 60 * 1000;
    } else {
      slotStartMs = Date.now() - 30 * 60 * 1000;
      slotEndMs = Date.now() + (totalEtaMinutes + 42) * 60 * 1000;
    }

    const slotStartIso = new Date(slotStartMs).toISOString();
    const slotEndIso = new Date(slotEndMs).toISOString();
    const fmtSlot = (ms: number) =>
      new Date(ms).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Dubai',
      });
    const slotWindowLabel = `${fmtSlot(slotStartMs)} – ${fmtSlot(slotEndMs)}`;
    const slotBufferMinutes = Math.round((slotEndMs - predictedGateArrivalMs) / 60000);
    const willMissSlot = !isCompleted && Boolean(j.tokenNumber || j.pcsTokenNumber) && slotBufferMinutes < 0;
    const slotRiskStatus: DrayagePortSlotPrediction['slotRiskStatus'] = isCompleted
      ? 'ON_TIME'
      : slotBufferMinutes < 0
      ? 'SLOT_MISS_RISK'
      : slotBufferMinutes <= 15
      ? 'TIGHT_BUFFER'
      : 'ON_TIME';

    const recommendation =
      slotRiskStatus === 'SLOT_MISS_RISK'
        ? `Traffic on ${corridorName} (${avgCorridorSpeedKmh} km/h) + ${gateQueueWaitMinutes}m gate queue causes ${Math.abs(slotBufferMinutes)}m late arrival past ${fmtSlot(slotEndMs)} cutoff. Auto-rebook PCS token or swap to a closer tractor.`
        : slotRiskStatus === 'TIGHT_BUFFER'
        ? `Tight ${slotBufferMinutes}m buffer before ${fmtSlot(slotEndMs)} gate cutoff (${gateQueueWaitMinutes}m OCR queue). Monitor E11/E311 corridor or pre-extend token.`
        : `Tractor on schedule (+${slotBufferMinutes}m buffer before ${fmtSlot(slotEndMs)} gate slot closing).`;

    j.portSlotPrediction = {
      hasActiveToken: Boolean(j.tokenNumber || j.pcsTokenNumber),
      tokenNumber: j.pcsTokenNumber || j.tokenNumber || null,
      pcsProvider,
      slotStart: slotStartIso,
      slotEnd: slotEndIso,
      slotWindowLabel,
      corridorName,
      trafficCondition,
      avgCorridorSpeedKmh,
      distanceToPortKm,
      drivingEtaMinutes,
      gateQueueWaitMinutes,
      totalEtaMinutes,
      predictedGateArrivalIso,
      predictedGateArrivalLabel,
      slotBufferMinutes,
      willMissSlot,
      slotRiskStatus,
      recommendation,
    };

    if (willMissSlot) {
      const slotKey = `slot-miss-${j.id}`;
      alerts.push({
        id: slotKey,
        tenantId,
        type: 'PORT_SLOT_MISS_RISK',
        severity: 'URGENT',
        title: `⏱️ Port Slot Miss Predicted (${Math.abs(slotBufferMinutes)}m Late) — ${j.jobCode} (${j.tokenNumber || j.pcsTokenNumber})`,
        message: `${j.assignedVehiclePlate || 'Assigned Tractor'} on ${corridorName} (${distanceToPortKm} km · ${avgCorridorSpeedKmh} km/h + ${gateQueueWaitMinutes}m gate queue) has ETA ${predictedGateArrivalLabel}, missing PCS slot ${slotWindowLabel}. Prompting dispatch to Auto-Rebook PCS Token or Swap Tractor.`,
        terminalName: j.terminalName,
        containerId: j.containerId,
        containerNumber: j.containerNumber,
        jobId: j.id,
        jobCode: j.jobCode,
        driverName: j.assignedDriverName,
        driverPhone: '+971 50 482 9910',
        acknowledged: ackSet.has(slotKey),
        createdAt: j.updatedAt,
      });
    }

    // (C) Role-Scoped Tracking Links (Customer, Client, Ramp) & Automated Milestone Alert Config
    const customerToken = generateDrayageShortTrackingToken({
      tenantId,
      jobCode: j.jobCode,
      containerNumber: j.containerNumber,
      role: 'CUSTOMER',
    });
    const clientToken = generateDrayageShortTrackingToken({
      tenantId,
      jobCode: j.jobCode,
      containerNumber: j.containerNumber,
      role: 'CLIENT',
    });
    const rampToken = generateDrayageShortTrackingToken({
      tenantId,
      jobCode: j.jobCode,
      containerNumber: j.containerNumber,
      role: 'RAMP',
    });
    const resolvedContacts = resolveCustomerMilestoneContacts({
      customerName: j.customerName,
      warehouseId: j.warehouseId,
      warehouseName: j.warehouseName,
      notes: j.notes,
      clients,
      warehouses,
      customers,
    });
    const lastAlertLog = statusLogRows.find(
      (l) =>
        (String(l.job_id) === j.id || String(l.job_code) === j.jobCode) &&
        String(l.actor || '').includes('Customer Alert Engine'),
    );
    const custAndClientActive = isCustomerOrClientLinkActive({
      status: j.status,
      assignedVehicleId: j.assignedVehicleId,
      assignedDriverId: j.assignedDriverId,
      assignedVehiclePlate: j.assignedVehiclePlate,
      assignedDriverName: j.assignedDriverName,
    });
    const rampActive = isRampLinkActive({
      status: j.status,
      placementLocation: j.placementLocation,
      trailerDetached: j.trailerDetached,
    });
    j.customerPortal = {
      trackingToken: customerToken,
      shareablePath: `/track/drayage/${customerToken}`,
      customerToken,
      customerShareablePath: `/track/drayage/${customerToken}`,
      clientToken,
      clientShareablePath: `/track/drayage/${clientToken}`,
      rampToken,
      rampShareablePath: `/track/drayage/${rampToken}`,
      customerLinkActive: custAndClientActive,
      clientLinkActive: custAndClientActive,
      rampLinkActive: rampActive,
      jobCode: j.jobCode,
      containerNumber: j.containerNumber,
      customerName: j.customerName,
      customerWhatsApp: resolvedContacts.whatsapp,
      customerEmail: resolvedContacts.email,
      clientName: resolvedContacts.clientName,
      clientWhatsApp: resolvedContacts.clientWhatsApp,
      clientEmail: resolvedContacts.clientEmail,
      rampContactName: resolvedContacts.rampContactName,
      rampWhatsApp: resolvedContacts.rampWhatsApp,
      autoAlertsEnabled: resolvedContacts.autoAlertsEnabled,
      lastAlertSentAt: lastAlertLog?.created_at
        ? new Date(String(lastAlertLog.created_at)).toISOString()
        : null,
      lastAlertSummary: lastAlertLog?.notes ? String(lastAlertLog.notes) : null,
    };
  }

  for (const c of containers) {
    const linkedJob = jobByContainerId.get(c.id);
    if (c.demurrage.status === 'CRITICAL_OVERDUE') {
      const key = `dem-crit-${c.id}`;
      alerts.push({
        id: key,
        tenantId,
        type: 'DEMURRAGE_CRITICAL',
        severity: 'URGENT',
        title: `Demurrage Overdue (${c.demurrage.overdueDays}d) — ${c.containerNumber}`,
        message: `${c.containerType} container at ${c.terminalName} has accrued AED ${c.demurrage.accruedPenaltyAed.toLocaleString()} (${c.demurrage.tierLabel} @ AED ${c.demurrage.dailyRateAed}/day). Immediate gate-out or empty return required.`,
        terminalName: c.terminalName,
        containerId: c.id,
        containerNumber: c.containerNumber,
        jobId: linkedJob?.id ?? null,
        jobCode: linkedJob?.jobCode ?? null,
        driverName: linkedJob?.assignedDriverName ?? null,
        driverPhone: '+971 50 482 9910',
        acknowledged: ackSet.has(key),
        createdAt: c.dischargeDate,
      });
    } else if (c.demurrage.status === 'WARNING') {
      const key = `dem-warn-${c.id}`;
      alerts.push({
        id: key,
        tenantId,
        type: 'DEMURRAGE_WARNING',
        severity: 'WARNING',
        title: `Port Free-Days Expiring (<24h left) — ${c.containerNumber}`,
        message: `${c.containerNumber} (${c.size} ${c.containerType}) has ${c.demurrage.freeDaysRemaining} free day(s) remaining at ${c.terminalName} before Tier 1 demurrage begins.`,
        terminalName: c.terminalName,
        containerId: c.id,
        containerNumber: c.containerNumber,
        jobId: linkedJob?.id ?? null,
        jobCode: linkedJob?.jobCode ?? null,
        driverName: linkedJob?.assignedDriverName ?? null,
        driverPhone: '+971 50 482 9910',
        acknowledged: ackSet.has(key),
        createdAt: c.dischargeDate,
      });
    }

    if (c.doExpiryDate && c.status !== 'COMPLETED' && c.status !== 'EMPTY_DEPOSITED') {
      const diffHours = (new Date(c.doExpiryDate).getTime() - Date.now()) / (1000 * 60 * 60);
      if (diffHours <= 48) {
        const key = `do-exp-${c.id}`;
        const isPast = diffHours < 0;
        alerts.push({
          id: key,
          tenantId,
          type: 'DO_EXPIRY',
          severity: isPast ? 'URGENT' : 'CRITICAL',
          title: isPast
            ? `Delivery Order (DO) Expired — ${c.containerNumber}`
            : `Delivery Order Expiring in ${Math.max(1, Math.round(diffHours))}h — ${c.containerNumber}`,
          message: `Shipping line DO for ${c.containerNumber} (${c.customerName}) at ${c.terminalName} ${isPast ? 'has expired' : 'expires soon'}. Extend DO validity or expedite port gate-in.`,
          terminalName: c.terminalName,
          containerId: c.id,
          containerNumber: c.containerNumber,
          jobId: linkedJob?.id ?? null,
          jobCode: linkedJob?.jobCode ?? null,
          driverName: linkedJob?.assignedDriverName ?? null,
          driverPhone: '+971 52 819 3320',
          acknowledged: ackSet.has(key),
          createdAt: c.doExpiryDate,
        });
      }
    }
  }

  for (const j of jobs) {
    const st = (j.status || '').toUpperCase();
    const reassignEval = evaluateDispatcherJobReassignState(j);
    const hasEtc = Boolean(j.etcTime);
    const etcMs = hasEtc ? new Date(j.etcTime as string).getTime() : null;
    const minsRemaining = etcMs !== null && !isNaN(etcMs) ? Math.ceil((etcMs - Date.now()) / 60000) : null;
    // The ETC itself decides; the stored alert flag only counts when the job has no readable ETC.
    const etcFlag = String(j.etcAlertStatus || '').toUpperCase();
    const isExpired = minsRemaining !== null ? minsRemaining <= 0 : etcFlag === 'EXPIRED';
    const isT15Warning =
      !isExpired && (minsRemaining !== null ? minsRemaining <= 15 : etcFlag === 'T15_WARNING');

    // Driver / system-started job with only a placeholder port token → dispatch must book the real one
    if (isDrayageTokenMissing(j)) {
      const key = `token-missing-${j.id}`;
      alerts.push({
        id: key,
        tenantId,
        type: 'TOKEN_MISSING',
        severity: 'CRITICAL',
        title: `🎫 Port token missing — ${j.jobCode} (${j.containerNumber})`,
        message: `${j.jobCode} on ${j.assignedVehiclePlate ?? 'the truck'} (${j.assignedDriverName ?? 'driver'}) was started without a real port token at ${j.jobPhase === 'L2' ? j.returnTerminalName || j.terminalName : j.terminalName}. Book the token (⋮ → Book Port Token).`,
        terminalName: j.returnTerminalName || j.terminalName,
        containerId: j.containerId,
        containerNumber: j.containerNumber,
        jobId: j.id,
        jobCode: j.jobCode,
        driverName: j.assignedDriverName,
        driverPhone: null,
        acknowledged: ackSet.has(key),
        createdAt: j.updatedAt,
      });
    }

    // Phase 3: an L2 on its way to the port with a truck but no next job → dispatch should chain an L1
    if (needsNextL1(j)) {
      const key = `needs-next-${j.id}`;
      alerts.push({
        id: key,
        tenantId,
        type: 'NEEDS_NEXT_L1',
        severity: 'WARNING',
        title: `🚚 Needs next L1 — ${j.assignedVehiclePlate ?? 'truck'} after ${j.jobCode}`,
        message: `${j.assignedVehiclePlate ?? 'The truck'} (${j.assignedDriverName ?? 'driver'}) drops ${j.containerNumber} at ${j.returnTerminalName || j.terminalName} with no next job. Chain a pending L1 from that terminal.`,
        terminalName: j.returnTerminalName || j.terminalName,
        containerId: j.containerId,
        containerNumber: j.containerNumber,
        jobId: j.id,
        jobCode: j.jobCode,
        driverName: j.assignedDriverName,
        driverPhone: null,
        acknowledged: ackSet.has(key),
        createdAt: j.updatedAt,
      });
      continue;
    }

    if (j.jobPhase === 'L1' && !j.l2Activated && st !== 'COMPLETED' && isDrayageJobCoupled(j)) {
      // Remain Coupled: no Reassign alerts (the truck is still on the job). Dispatch is alerted once a
      // coupled ramp job runs past its ETC + the company's grace minutes.
      const graceMin = clampCoupledAlertGraceMinutes(
        automationConfig.coupledAlertGraceMinutes ?? DEFAULT_COUPLED_ALERT_GRACE_MINUTES,
      );
      const atRamp = st === 'PLACED_AT_RAMP' || st === 'REASSIGN_PLACED_AT_RAMP';
      if (atRamp && minsRemaining !== null && minsRemaining <= -graceMin) {
        const key = `coupled-over-${j.id}`;
        const overBy = Math.abs(minsRemaining);
        alerts.push({
          id: key,
          tenantId,
          type: 'COUPLED_TRUCK_OVERDUE',
          severity: 'CRITICAL',
          title: `🔗 Truck still coupled ${overBy} min past ETC — ${j.jobCode} (${j.containerNumber})`,
          message: `${j.assignedVehiclePlate ?? 'The truck'} (${j.assignedDriverName ?? 'driver'}) remains coupled at ${j.warehouseName} (RAMP), ${overBy} min past the ETC. ${j.shipmentType === 'EXPORT' ? 'Loading' : 'Unloading'} is not marked complete yet: check with the customer or the driver.`,
          terminalName: j.terminalName,
          containerId: j.containerId,
          containerNumber: j.containerNumber,
          jobId: j.id,
          jobCode: j.jobCode,
          driverName: j.assignedDriverName,
          driverPhone: null,
          acknowledged: ackSet.has(key),
          createdAt: j.updatedAt,
        });
      }
      continue;
    }

    if (j.jobPhase === 'L1' && !j.l2Activated && st !== 'COMPLETED') {
      const actionLabel = reassignEval.reassignLabel || resolveDirectionalReassignStatus({
        originLocation: j.placementLocation === 'YARD' ? 'YARD' : 'RAMP',
        shipmentType: j.shipmentType,
      });
      if (isExpired) {
        const expKey = `etc-exp-${j.id}`;
        alerts.push({
          id: expKey,
          tenantId,
          type: 'REASSIGN_ETC_EXPIRED',
          severity: 'URGENT',
          title: `🚨 ETC Expired — ${actionLabel}: ${j.jobCode} (${j.containerNumber})`,
          message: `Offloading timer expired for ${j.containerNumber} at ${j.warehouseName} (${j.placementLocation ?? 'RAMP'}). Dispatcher status enabled as ${actionLabel}.`,
          terminalName: j.terminalName,
          containerId: j.containerId,
          containerNumber: j.containerNumber,
          jobId: j.id,
          jobCode: j.jobCode,
          driverName: j.assignedDriverName,
          driverPhone: '+971 55 301 7741',
          acknowledged: ackSet.has(expKey),
          createdAt: j.updatedAt,
        });
      } else if (isT15Warning) {
        const t15Key = `etc-t15-${j.id}`;
        alerts.push({
          id: t15Key,
          tenantId,
          type: 'REASSIGN_ETC_T15',
          severity: 'CRITICAL',
          title: `⏳ First ETC Alert (${minsRemaining ?? 15}m left) — ${actionLabel}: ${j.jobCode} (${j.containerNumber})`,
          message: `Container ${j.containerNumber} at ${j.warehouseName} (${j.placementLocation ?? 'RAMP'}) reached first alert (${minsRemaining ?? 15}m left). Dispatcher Reassign unlocked as ${actionLabel}.`,
          terminalName: j.terminalName,
          containerId: j.containerId,
          containerNumber: j.containerNumber,
          jobId: j.id,
          jobCode: j.jobCode,
          driverName: j.assignedDriverName,
          driverPhone: '+971 55 301 7741',
          acknowledged: ackSet.has(t15Key),
          createdAt: j.updatedAt,
        });
      } else if (
        reassignEval.originLocation === 'YARD' &&
        reassignEval.canReassign
      ) {
        const key = `det-l2-${j.id}`;
        alerts.push({
          id: key,
          tenantId,
          type: 'DETACHED_TRAILER',
          severity: 'WARNING',
          title: `Yard Staged — ${actionLabel}: ${j.jobCode} (${j.containerNumber})`,
          message: `Container ${j.containerNumber} placed at ${j.warehouseName} (YARD). Ready for Dispatcher ${actionLabel}.`,
          terminalName: j.terminalName,
          containerId: j.containerId,
          containerNumber: j.containerNumber,
          jobId: j.id,
          jobCode: j.jobCode,
          driverName: j.assignedDriverName,
          driverPhone: '+971 55 301 7741',
          acknowledged: ackSet.has(key),
          createdAt: j.updatedAt,
        });
      } else if (j.trailerDetached || st === 'CONTAINER_DETACHED' || st === 'PLACED_AT_RAMP' || st === 'REASSIGN_PLACED_AT_RAMP') {
        const key = `det-l2-${j.id}`;
        alerts.push({
          id: key,
          tenantId,
          type: 'DETACHED_TRAILER',
          severity: 'WARNING',
          title: hasEtc
            ? `Offload In Progress (ETC: ${new Date(j.etcTime as string).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })}) — ${j.containerNumber}`
            : `Detached Chassis at ${j.placementLocation ?? 'RAMP'} — ${j.containerNumber}`,
          message: hasEtc
            ? `Container ${j.containerNumber} placed at ${j.warehouseName} (${j.placementLocation ?? 'RAMP'}). ${actionLabel} will unlock upon first alert (T-15m).`
            : `Chassis ${j.assignedTrailerPlate ?? 'Skeletal'} is detached at ${j.warehouseName} (${j.placementLocation ?? 'RAMP'}). Set ETC timer or Reassign once ready.`,
          terminalName: j.terminalName,
          containerId: j.containerId,
          containerNumber: j.containerNumber,
          jobId: j.id,
          jobCode: j.jobCode,
          driverName: j.assignedDriverName,
          driverPhone: '+971 55 301 7741',
          acknowledged: ackSet.has(key),
          createdAt: j.updatedAt,
        });
      }
    }
  }

  if (pendingSyncWrites.length > 0) {
    await Promise.allSettled(pendingSyncWrites);
  }
  if (masterGeofenceInserted) {
    invalidateDrayageMasterCache(tenantId);
  }

  // 11. Summary Metrics
  const overdueContainers = containers.filter(c => c.demurrage.status === 'CRITICAL_OVERDUE');
  const warningContainers = containers.filter(c => c.demurrage.status === 'WARNING');
  const totalDemurrageExposureAed = containers.reduce((sum, c) => sum + c.demurrage.accruedPenaltyAed, 0);
  const totalRevenueAed = jobs.reduce((sum, j) => sum + j.rateAmountAed, 0);
  const totalAllowancesAed = allowances.reduce((sum, a) => sum + a.totalAmountAed, 0);
  const activeJobsCount = jobs.filter(j => j.status !== 'COMPLETED' && j.status !== 'PENDING').length;
  const pendingDispatchCount = jobs.filter(j => j.status === 'PENDING').length;
  const detachedWaitingL2Count = jobs.filter(j => j.jobPhase === 'L1' && (j.trailerDetached || j.status === 'CONTAINER_DETACHED' || j.status === 'PLACED_AT_RAMP' || j.status === 'PLACED_AT_YARD') && !j.l2Activated).length;

  const rateCards = [
    ...clients.map(c => ({
      id: `rc-client-${c.id}`,
      scope: 'CLIENT' as const,
      name: c.name,
      code: c.code,
      tripAmountAed: c.defaultTripAmountAed,
      driverAllowanceAed: c.defaultDriverAllowanceAed,
    })),
    ...terminals.map(t => ({
      id: `rc-terminal-${t.id}`,
      scope: 'TERMINAL' as const,
      name: t.name,
      code: t.code,
      freeDaysDry: t.freeDaysDry,
      freeDaysReefer: t.freeDaysReefer,
    })),
  ];

  return {
    summary: {
      totalJobs: jobs.length,
      activeJobsCount,
      activeTrips: activeJobsCount,
      pendingDispatchCount,
      detachedWaitingL2Count,
      totalContainers: containers.length,
      overdueContainersCount: overdueContainers.length,
      etcOverdueContainers: overdueContainers.length,
      warningContainersCount: warningContainers.length,
      safeContainersCount: containers.filter(c => c.demurrage.status === 'SAFE').length,
      totalDemurrageExposureAed,
      totalDemurrageAed: totalDemurrageExposureAed,
      totalRevenueAed,
      totalAllowancesAed,
      mappedVehiclesCount: vehicles.length,
      mappedDriversCount: drivers.length,
      availableTrailersCount: trailers.filter(t => t.masterStatus === 'AVAILABLE').length,
      totalTrailersCount: trailers.length,
      unacknowledgedAlertsCount: alerts.filter(a => !a.acknowledged).length,
    },
    automationConfig,
    terminals,
    warehouses,
    rateCards,
    trailers,
    containers,
    jobs,
    vehicles,
    drivers,
    customers,
    clients,
    allowances,
    geofences,
    statusLogs,
    messages,
    alerts,
  };
}
