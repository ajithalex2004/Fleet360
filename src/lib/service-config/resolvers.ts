/**
 * Module-facing resolvers for the Service Configuration Engine.
 *
 * Each resolver answers ONE question a downstream module would otherwise
 * answer with hardcoded config. The resolver consults the database via
 * loadServiceConfig — which auto-seeds missing tenant data — so the
 * resolver itself has no fallback path. Defaults come from the
 * RULE_DEFAULTS map and the seed bootstrap data, never from a runtime
 * legacy file.
 */

import { loadServiceConfig, loadServiceConfigsBatch } from './load';
import type { TicketType, TicketPriority, FormFieldDef } from '@/types/service-tickets';

/**
 * Resolve the initial status for a new service-ticket.
 *
 *   - approval.approvalRequired = true   → 'Awaiting Approval'
 *   - approval.emergencyBypassEnabled    → High / Critical priority skips the gate
 *   - else                               → 'Pending'
 */
export async function resolveTicketInitialStatus(
  tenantId: string,
  ticketType: TicketType,
  priority: TicketPriority,
): Promise<{ status: 'Awaiting Approval' | 'Pending'; source: 'service_rules' | 'defaults' }> {
  const cfg = await loadServiceConfig(tenantId, ticketType);

  // No service type at all (e.g. unknown ticket-type key) — defaults.
  if (!cfg) return { status: 'Pending', source: 'defaults' };

  const a = cfg.rules.approval;
  const source = cfg.configured.approval ? 'service_rules' : 'defaults';

  if (a.emergencyBypassEnabled && (priority === 'High' || priority === 'Critical')) {
    return { status: 'Pending', source };
  }
  if (a.approvalRequired) {
    return { status: 'Awaiting Approval', source };
  }
  return { status: 'Pending', source };
}

/**
 * Resolve the SLA target hours for a ticket given its priority. Reads
 * service_rules.ticketing.priorityMatrix; returns the priority-matched
 * value or Medium as a fallback when the priority key is unexpected.
 */
export async function resolveTicketSlaHours(
  tenantId: string,
  ticketType: TicketType,
  priority: TicketPriority,
): Promise<{ hours: number; source: 'service_rules' | 'defaults' }> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  if (!cfg) return { hours: 24, source: 'defaults' };
  const matrix = cfg.rules.ticketing.priorityMatrix;
  return {
    hours: pickSlaHours(matrix, priority),
    source: cfg.configured.ticketing ? 'service_rules' : 'defaults',
  };
}

/**
 * Resolve the ticket prefix used in the readable ID. Falls back to
 * 'GEN' when the type doesn't exist or no prefix is set.
 */
export async function resolveTicketPrefix(
  tenantId: string,
  ticketType: TicketType,
): Promise<string> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  const fromRules = cfg?.rules.ticketing.ticketPrefix?.trim();
  return fromRules || 'GEN';
}

export type SlaMatrix = { Low: number; Medium: number; High: number; Critical?: number };

/**
 * Batch resolve the SLA priority matrix for a set of ticket types in one
 * pass. Used by API routes that return many tickets — keeps the per-ticket
 * SLA computation O(distinct_types) rather than O(tickets).
 */
export async function resolveTicketSlaMatrixBatch(
  tenantId: string,
  ticketTypes: TicketType[],
): Promise<Map<TicketType, SlaMatrix>> {
  const out = new Map<TicketType, SlaMatrix>();
  const distinct = Array.from(new Set(ticketTypes));
  if (distinct.length === 0) return out;

  const configs = await loadServiceConfigsBatch(tenantId, distinct);
  for (const type of distinct) {
    const cfg = configs.get(type);
    if (cfg) {
      const m = cfg.rules.ticketing.priorityMatrix;
      out.set(type, { Low: m.Low, Medium: m.Medium, High: m.High, ...(m.Critical ? { Critical: m.Critical } : {}) });
    } else {
      out.set(type, { Low: 72, Medium: 24, High: 4 });
    }
  }

  return out;
}

/**
 * Pick the SLA hours for a single ticket given its priority. Critical uses
 * the matrix's Critical tier when the service type defines one, otherwise
 * the High tier — so a critical defect never gets a looser SLA than High.
 */
export function pickSlaHours(matrix: SlaMatrix, priority: TicketPriority | string): number {
  const p = normalizeTicketPriority(priority);
  if (p === 'Critical') return matrix.Critical ?? matrix.High ?? matrix.Medium;
  return matrix[p] ?? matrix.Medium;
}

/**
 * Map a stored priority string onto the Low / Medium / High / Critical keys.
 * Some writers use upper case, and older rows say 'Urgent'; both used to miss
 * the matrix and fall through to Medium — a critical safety defect got the
 * most relaxed SLA. Critical / urgent now map to the Critical tier.
 */
export function normalizeTicketPriority(priority: string | null | undefined): TicketPriority {
  switch ((priority ?? '').trim().toUpperCase()) {
    case 'LOW': return 'Low';
    case 'HIGH': return 'High';
    case 'CRITICAL':
    case 'URGENT': return 'Critical';
    default: return 'Medium';
  }
}

/**
 * Resolve the per-service form-field schema. Used by:
 *   - /api/service-tickets POST → required-field validation
 *   - /service-tickets NewTicketForm → dynamic field rendering
 *
 * Returns an array (possibly empty) — never null.
 */
export async function resolveTicketFormFields(
  tenantId: string,
  ticketType: TicketType,
): Promise<{ fields: FormFieldDef[]; source: 'service_rules' | 'defaults' }> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  if (!cfg) return { fields: [], source: 'defaults' };
  return {
    fields: cfg.rules.formFields.fields ?? [],
    source: cfg.configured.formFields ? 'service_rules' : 'defaults',
  };
}

/**
 * Batch resolve form-fields for many ticket types in one pass — used by the
 * /api/service-tickets/form-fields endpoint that the user-facing page hits
 * once on mount to render the create form.
 */
export async function resolveTicketFormFieldsBatch(
  tenantId: string,
  ticketTypes: TicketType[],
): Promise<Map<TicketType, FormFieldDef[]>> {
  const out = new Map<TicketType, FormFieldDef[]>();
  const distinct = Array.from(new Set(ticketTypes));
  if (distinct.length === 0) return out;

  const configs = await loadServiceConfigsBatch(tenantId, distinct);
  for (const t of distinct) {
    const cfg = configs.get(t);
    out.set(t, cfg?.rules.formFields.fields ?? []);
  }
  return out;
}

/** Resolve whether this service requires a vehicle reference. */
export async function resolveTicketVehicleRequired(
  tenantId: string,
  ticketType: TicketType,
): Promise<boolean> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  return !!cfg?.rules.vehicle.vehicleRequired;
}

/**
 * Resolve whether Acknowledging a ticket of this service should auto-create
 * a MaintenanceRequest in the maintenance module (the MAINTENANCE-only
 * cross-module bridge).
 */
export async function resolveTicketAutoCreatesMaintenanceRequest(
  tenantId: string,
  ticketType: TicketType,
): Promise<boolean> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  return !!cfg?.rules.ticketing.autoCreatesMaintenanceRequest;
}

/**
 * Resolve the default priority for a service. Lives on the service_types
 * row directly (not in service_rules) — Phase 2A stored it on the row.
 */
export async function resolveTicketDefaultPriority(
  tenantId: string,
  ticketType: TicketType,
): Promise<TicketPriority> {
  const cfg = await loadServiceConfig(tenantId, ticketType);
  return cfg?.type.defaultPriority ?? 'Medium';
}
