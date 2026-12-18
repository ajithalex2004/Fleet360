/**
 * Lazy-creates the Service Configuration Engine tables (Phase 2A).
 *
 * Three tables, all tenant-scoped:
 *   service_categories       — L1 hierarchy (5 seeded defaults per tenant)
 *   service_types            — L2 hierarchy (7 seeded under Operation Support)
 *   service_module_mapping   — module dependency mapping per type
 *
 * On first access for a tenant we seed the platform defaults so every tenant
 * starts with a working catalogue. Existing modules (Service & Support
 * Ticketing) keep working unchanged — the seed is informational metadata,
 * not an authority swap. The authority swap happens in Phase 2C.
 */

import { prisma } from '@/lib/prisma';
import type { LinkedModule } from '@/types/service-config';
import { seedRulesIfAbsent, backfillRulesToScope } from './rules-schema';
import { ensureRootScope } from './scopes-schema';
import { SYSTEM_TICKET_TYPES } from './system-types-seed';
import {
  DEFAULT_APPROVAL_RULES, DEFAULT_TICKETING_RULES, DEFAULT_FORM_FIELDS_RULES,
  DEFAULT_VEHICLE_RULES,
  type ApprovalRules, type TicketingRules, type FormFieldsRules,
  type VehicleRules,
} from '@/types/service-rules';
import type { TicketType } from '@/types/service-tickets';

/**
 * service_categories / service_types / service_module_mapping schema now
 * lives in prisma/migrations/20260910000033_service_config_engine_tables.
 * ensureServiceConfigTables() used to lazily CREATE them here; callers
 * no longer call it.
 */

/**
 * Platform-default catalogue. The 7 ticket types from Phase 1A appear under
 * "Operation Support Services" so the existing module shows up in the new
 * hierarchy with no behaviour change. Other categories ship empty — the
 * tenant adds their own service types as those modules come online.
 */
interface SeedCategory {
  key: string;
  name: string;
  description: string;
  icon: string;
  tone: 'gold' | 'blue' | 'emerald' | 'amber' | 'rose' | 'slate' | 'violet' | 'cyan';
  sortOrder: number;
  types: SeedType[];
}
interface SeedType {
  key: string;
  name: string;
  description: string;
  icon: string;
  tone: 'gold' | 'blue' | 'emerald' | 'amber' | 'rose' | 'slate' | 'violet' | 'cyan';
  defaultPriority: 'Low' | 'Medium' | 'High';
  sortOrder: number;
  module: {
    linkedModule: LinkedModule;
    subModule: string | null;
    workflow: boolean;
    notification: boolean;
    approval: boolean;
    finance: boolean;
    dispatch: boolean;
  };
}

const SEED: SeedCategory[] = [
  {
    key: 'TRANSPORTATION',
    name: 'Transportation Services',
    description: 'Passenger movement — airport transfers, limousine, staff transport, school bus, rentals.',
    icon: 'Bus', tone: 'blue', sortOrder: 10, types: [],
  },
  {
    key: 'OPERATION_SUPPORT',
    name: 'Operation Support Services',
    description: 'Tickets, incidents, complaints and ad-hoc operational requests.',
    icon: 'Headphones', tone: 'violet', sortOrder: 20,
    types: [
      {
        key: 'MAINTENANCE', name: 'Maintenance Request',
        description: 'Vehicle breakdown, scheduled servicing, repairs.',
        icon: 'Wrench', tone: 'blue', defaultPriority: 'Medium', sortOrder: 10,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Maintenance Requests',
          workflow: true, notification: true, approval: true, finance: false, dispatch: false },
      },
      {
        key: 'RENEWAL', name: 'Renewal Request',
        description: 'Mulkiya, RTA permit, salik, licence and document renewals.',
        icon: 'Calendar', tone: 'gold', defaultPriority: 'Low', sortOrder: 20,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Renewal Requests',
          workflow: true, notification: true, approval: true, finance: false, dispatch: false },
      },
      {
        key: 'CLEANING', name: 'Vehicle Cleaning',
        description: 'Interior / exterior detailing, sanitisation, deep cleaning.',
        icon: 'Sparkles', tone: 'emerald', defaultPriority: 'Low', sortOrder: 30,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Cleaning Requests',
          workflow: false, notification: true, approval: false, finance: false, dispatch: false },
      },
      {
        key: 'SUPPORT', name: 'Support Request',
        description: 'Platform support — login, data correction, configuration help.',
        icon: 'LifeBuoy', tone: 'blue', defaultPriority: 'Medium', sortOrder: 40,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Support Requests',
          workflow: false, notification: true, approval: false, finance: false, dispatch: false },
      },
      {
        key: 'INCIDENT', name: 'Incident Report',
        description: 'Accidents, safety incidents, on-road events.',
        icon: 'Siren', tone: 'rose', defaultPriority: 'High', sortOrder: 50,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Incident Requests',
          workflow: true, notification: true, approval: true, finance: false, dispatch: true },
      },
      {
        key: 'TOWING', name: 'Towing & Recovery',
        description: 'Roadside breakdown recovery and vehicle relocation.',
        icon: 'Truck', tone: 'amber', defaultPriority: 'High', sortOrder: 60,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Towing Requests',
          workflow: false, notification: true, approval: false, finance: true, dispatch: true },
      },
      {
        key: 'COMPLAINT', name: 'Complaint or Suggestion',
        description: 'Customer feedback, service complaints, improvement suggestions.',
        icon: 'MessageSquareWarning', tone: 'violet', defaultPriority: 'Medium', sortOrder: 70,
        module: { linkedModule: 'SERVICE_TICKETING', subModule: 'Complaint Requests',
          workflow: false, notification: true, approval: false, finance: false, dispatch: false },
      },
    ],
  },
  {
    key: 'FLEET_MANAGEMENT',
    name: 'Fleet Management Services',
    description: 'Lifecycle — leasing, rental, ownership, registration, telematics.',
    icon: 'Car', tone: 'emerald', sortOrder: 30, types: [],
  },
  {
    key: 'VEHICLE_MAINTENANCE',
    name: 'Vehicle Maintenance Services',
    description: 'Workshop operations — work orders, vendor management, parts.',
    icon: 'Wrench', tone: 'amber', sortOrder: 40, types: [],
  },
  {
    key: 'CUSTOMER_SUPPORT',
    name: 'Customer Support Services',
    description: 'Customer-facing channels — call centre, WhatsApp, chat.',
    icon: 'MessageCircle', tone: 'cyan', sortOrder: 50, types: [],
  },
];

/**
 * Idempotent seed — runs on first read for a tenant. Inserts only the rows
 * that don't already exist (matched by tenant_id + key). Safe to call
 * repeatedly; tenant edits to seeded rows are NOT overwritten.
 */
export async function seedServiceConfigForTenant(tenantId: string): Promise<void> {
  // Phase 2E — make sure the tenant has its root scope before any
  // service_rules are seeded. Backfill any existing pre-2E rules onto it.
  const rootScopeId = await ensureRootScope(tenantId);
  await backfillRulesToScope(tenantId, rootScopeId);

  // Categories — INSERT ... ON CONFLICT DO NOTHING.
  for (const cat of SEED) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO service_categories
        (tenant_id, key, name, description, icon, tone, sort_order, is_system)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      tenantId, cat.key, cat.name, cat.description, cat.icon, cat.tone, cat.sortOrder,
    );
  }

  // Types — need the parent category id, fetch in one shot.
  const cats = await prisma.$queryRawUnsafe<Array<{ id: string; key: string }>>(
    `SELECT id::text, key FROM service_categories WHERE tenant_id = $1 AND deleted_at IS NULL`,
    tenantId,
  );
  const catByKey = new Map(cats.map(c => [c.key, c.id]));

  for (const cat of SEED) {
    const categoryId = catByKey.get(cat.key);
    if (!categoryId) continue;
    for (const t of cat.types) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO service_types
          (tenant_id, category_id, key, name, description, icon, tone, default_priority, sort_order, is_system)
         VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, TRUE)
         ON CONFLICT (tenant_id, key) DO NOTHING`,
        tenantId, categoryId, t.key, t.name, t.description, t.icon, t.tone, t.defaultPriority, t.sortOrder,
      );

      // Mapping row, only seeded if absent.
      const newType = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text FROM service_types WHERE tenant_id = $1 AND key = $2 LIMIT 1`,
        tenantId, t.key,
      );
      const typeId = newType[0]?.id;
      if (!typeId) continue;
      await prisma.$executeRawUnsafe(
        `INSERT INTO service_module_mapping
           (service_type_id, linked_module, sub_module,
            workflow_engine_enabled, notification_engine_enabled, approval_engine_enabled,
            finance_engine_enabled, dispatch_engine_enabled)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (service_type_id) DO NOTHING`,
        typeId, t.module.linkedModule, t.module.subModule,
        t.module.workflow, t.module.notification, t.module.approval,
        t.module.finance, t.module.dispatch,
      );

      // Phase 2C — for the 7 system ticket types, seed approval + ticketing
      // rules from TICKET_TYPE_CONFIG so day-one behaviour matches the
      // hardcoded config exactly. Modules read from service_rules and get
      // identical results until an admin overrides via the UI.
      // Phase 2E — seeded rules attach to the tenant root scope.
      if (t.module.linkedModule === 'SERVICE_TICKETING') {
        await seedRulesFromTicketingConfig(typeId, t.key as TicketType, rootScopeId);
      }
    }
  }
}

/**
 * Seed approval + ticketing rules for one ticket-type-backed service type
 * from TICKET_TYPE_CONFIG. Idempotent — does not overwrite admin edits.
 */
async function seedRulesFromTicketingConfig(
  serviceTypeId: string,
  ticketType: TicketType,
  scopeId: string,
): Promise<void> {
  const cfg = SYSTEM_TICKET_TYPES[ticketType];
  if (!cfg) return;

  // Approval — preserve the highPriorityOnly / always semantics by mapping
  // to the new approval rule shape.
  const approval: ApprovalRules = {
    ...DEFAULT_APPROVAL_RULES,
    approvalRequired: !!cfg.requiresApproval?.always,
    // highPriorityOnly is conveyed by emergencyBypass=false + approvalRequired
    // staying false here (the helper handles the High-priority path explicitly).
    emergencyBypassEnabled: false,
  };

  // Ticketing — prefix, priority matrix from defaultSlaHours, and the
  // MAINTENANCE-only auto-create-MR bridge flag (only true for the
  // MAINTENANCE service type).
  const sla = cfg.defaultSlaHours;
  const ticketing: TicketingRules = {
    ...DEFAULT_TICKETING_RULES,
    ticketPrefix: cfg.prefix,
    priorityMatrix: {
      Low:    Math.max(sla * 3, sla),
      Medium: sla,
      High:   Math.max(Math.round(sla / 4), 1),
    },
    autoCreatesMaintenanceRequest: !!cfg.autoCreatesMaintenanceRequest,
  };

  // Form fields — bring the per-type formFields schema into rules so
  // admins can edit without code changes (Phase 2B.formFields).
  const formFields: FormFieldsRules = {
    ...DEFAULT_FORM_FIELDS_RULES,
    fields: cfg.formFields ?? [],
  };

  // Vehicle — vehicleRequired migrates from TICKET_TYPE_CONFIG into the
  // central VehicleRules.vehicleRequired flag (Phase 2D finish-migration).
  const vehicle: VehicleRules = {
    ...DEFAULT_VEHICLE_RULES,
    vehicleRequired: !!cfg.vehicleRequired,
  };

  await seedRulesIfAbsent(serviceTypeId, 'approval',   approval,   scopeId);
  await seedRulesIfAbsent(serviceTypeId, 'ticketing',  ticketing,  scopeId);
  await seedRulesIfAbsent(serviceTypeId, 'formFields', formFields, scopeId);
  await seedRulesIfAbsent(serviceTypeId, 'vehicle',    vehicle,    scopeId);
}

/** Process-level cache so we don't re-run the COUNT(*) check on every
 *  hot-path resolver call. Tenants seeded earlier in the lifetime of
 *  this Node process skip the check entirely. */
const _seededTenants = new Set<string>();
const _seedingTenants = new Map<string, Promise<void>>();

/**
 * Used by every entry point that reads from the engine — admin GETs,
 * the public form-fields endpoint, and (transparently) every resolver
 * via loadServiceConfig. After this returns, the tenant is guaranteed
 * to have its baseline catalogue and the 7 system service-rule rows.
 */
export async function ensureSeededForTenant(tenantId: string): Promise<void> {
  if (_seededTenants.has(tenantId)) return;
  // Concurrent first calls (e.g. the ticket-types matrix loads every type
  // in parallel) share one seeding run instead of racing each other.
  let pending = _seedingTenants.get(tenantId);
  if (!pending) {
    pending = (async () => {
      const rows = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
        `SELECT COUNT(*)::bigint AS count FROM service_categories WHERE tenant_id = $1`,
        tenantId,
      ).catch(() => [{ count: BigInt(0) }]);
      const count = Number(rows[0]?.count ?? BigInt(0));
      if (count === 0) await seedServiceConfigForTenant(tenantId);
      _seededTenants.add(tenantId);
    })().finally(() => _seedingTenants.delete(tenantId));
    _seedingTenants.set(tenantId, pending);
  }
  return pending;
}
