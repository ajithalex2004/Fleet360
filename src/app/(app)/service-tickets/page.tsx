'use client';

/**
 * /service-tickets — Service & Support Ticketing module home (Phase 1B).
 *
 * One module, every catalogue ticket type. Same engines as /maintenance/service-requests:
 *   - Status workflow: Pending → Acknowledged → Assigned/Escalated → Resolved
 *   - SLA aging badge on Pending cards (24h / 72h thresholds)
 *   - Bulk actions toolbar (Acknowledge / Assign / Escalate / Resolve)
 *   - History audit appended to every PATCH
 *   - Auto-creates a MaintenanceRequest when a MAINTENANCE-type ticket is
 *     Acknowledged (preserves the existing /maintenance cross-module bridge).
 *
 * Tenant access matrix is enforced server-side on POST; the UI hides any
 * disabled types from the type tabs and the create form.
 */

import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { Headphones, Plus, AlertCircle, Clock, ChevronRight, ChevronDown, Star, Send, Inbox, ExternalLink, ListTree, Users, Calendar, Smartphone, ShieldCheck, BarChart3, FileSpreadsheet, ClipboardCheck, MapPin, LayoutGrid } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-theme';
import SmartDataGrid, { type SmartDataGridColumn, type KpiTile, type BulkAction } from '@/components/ui/SmartDataGrid';
import { TICKET_PRIORITIES } from '@/types/service-tickets';
import type { TicketType, ServiceTicket, TenantTicketTypeAccess, FormFieldDef, TicketDepartment, TicketDepartmentDef, TicketPriority } from '@/types/service-tickets';
import type { ServiceTone } from '@/types/service-config';
import { getServiceIcon } from '@/lib/service-tickets/icons';
import { createMaintenanceRequest } from '@/services/maintenance-api';
import { ContextDrawer360 } from './components/context-drawer-360';
import { ForwardTicketModal } from './components/forward-ticket-modal';
import { AssignTechnicianModal, type AssignSelection } from './components/assign-technician-modal';
import { NewServiceRequestForm } from './components/new-service-request-form';
import { VehicleRef } from '@/components/ui/EntityRef';

/** Map of ticket type → resolved form fields, sourced from
 *  /api/service-tickets/form-fields. Empty array for a type means
 *  "no extra fields". `undefined` for the whole map means "still loading". */
type FormFieldsByType = Partial<Record<TicketType, FormFieldDef[]>>;

/** Per-type config (presentation + behavioural) sourced from the same
 *  endpoint. Single source of truth for everything the UI needs to render
 *  a service-ticket type. */
interface ServiceTypeConfig {
  name: string;
  longLabel: string;
  description: string;
  iconName: string | null;
  tone: ServiceTone;
  sortOrder: number;
  vehicleRequired: boolean;
  autoCreatesMaintenanceRequest: boolean;
  defaultPriority: TicketPriority;
  defaultSlaHours: number;
  categoryKey?: string;
  categoryName?: string;
  slaByPriority?: Record<TicketPriority, number>;
  prefix: string;
  approvalRequired: boolean;
  approvalEmergencyBypass: boolean;
  /** Field Service catalogue types: SLA timers from the Service Catalog & SLA master. */
  catalogSla?: { responseHours: number | null; onSiteHours: number; resolutionHours: number | null } | null;
}
type TypeConfigByType = Partial<Record<TicketType, ServiceTypeConfig>>;

/** Minimal shape used to populate the Vehicle ID dropdown on the create
 *  form — sourced from /api/vehicles (tenant-scoped, Fleet-owned registry). */
interface VehiclePickerOption {
  id: string;
  vehicleCode: string | null;
  licensePlate: string | null;
  make: string | null;
  model: string | null;
}

// ── Shared visuals ───────────────────────────────────────────────────────────
const TONE_BG: Record<string, string> = {
  gold: 'bg-amber-500/10', blue: 'bg-blue-500/10', emerald: 'bg-emerald-500/10',
  amber: 'bg-amber-500/10', rose: 'bg-rose-500/10', slate: 'bg-slate-500/10',
  violet: 'bg-violet-500/10', cyan: 'bg-cyan-500/10',
};
const TONE_FG: Record<string, string> = {
  gold: 'text-yellow-700 dark:text-amber-300', blue: 'text-blue-700 dark:text-blue-300', emerald: 'text-emerald-700 dark:text-emerald-300',
  amber: 'text-amber-700 dark:text-amber-300', rose: 'text-rose-700 dark:text-rose-300', slate: 'text-slate-700 dark:text-slate-300',
  violet: 'text-violet-700 dark:text-violet-300', cyan: 'text-cyan-700 dark:text-cyan-300',
};
const STATUS_BADGE: Record<string, string> = {
  'Awaiting Approval': 'bg-amber-500/20 text-amber-800 dark:text-amber-200 border-amber-500/50 ring-1 ring-amber-500/30',
  Pending:      'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
  Acknowledged: 'bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/40',
  Assigned:     'bg-violet-500/15 text-violet-800 dark:text-violet-300 border-violet-500/40',
  Escalated:    'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/40',
  'In Progress':'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-500/40',
  Resolved:     'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/40',
  Completed:    'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/40',
  Rejected:     'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/40',
  Closed:       'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35',
};
const PRIORITY_FG: Record<string, string> = {
  Low:    'text-emerald-700 dark:text-emerald-400',
  Medium: 'text-amber-700 dark:text-amber-400',
  High:   'text-rose-700 dark:text-rose-400',
  Critical: 'text-rose-700 dark:text-rose-300 font-bold',
};

// ── SLA aging helper ─────────────────────────────────────────────────────────
// Phase 2C.x — thresholds now driven by the ticket's resolved SLA target
// (warn at 50%, breach at 100%). Falls back to the legacy 24h/72h pair when
// the API hasn't supplied a target (e.g. tenants pre-2C.x or ticket created
// before the schema change).
function pendingAge(t: ServiceTicket): { hours: number; tone: 'ok' | 'warn' | 'breach'; targetHours?: number } | null {
  if (t.status !== 'Pending') return null;
  const start = new Date(t.createdAt).getTime();
  if (!isFinite(start)) return null;
  const hours = Math.max(0, (Date.now() - start) / 3_600_000);

  const target = t.slaTargetHours;
  if (typeof target === 'number' && target > 0) {
    const tone: 'ok' | 'warn' | 'breach' =
      hours >= target ? 'breach'
      : hours >= target * 0.5 ? 'warn'
      : 'ok';
    return { hours, tone, targetHours: target };
  }

  // Legacy fallback — fixed thresholds.
  return { hours, tone: hours > 72 ? 'breach' : hours > 24 ? 'warn' : 'ok' };
}
function ageLabel(h: number): string {
  if (h < 1)  return `${Math.round(h * 60)}m`;
  if (h < 24) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}
function withHistory(t: ServiceTicket, status: string, actor: string, note?: string) {
  return [
    ...(t.history ?? []),
    { status, date: new Date().toISOString(), actor, ...(note ? { note } : {}) },
  ];
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function ServiceTicketsHome() {
  const [, setTenantId]               = useState<string | null>(null);
  const [userId, setUserId]           = useState<string | null>(null);
  const [accessMap, setAccessMap]     = useState<Map<TicketType, TenantTicketTypeAccess>>(new Map());
  const [formFieldsByType, setFormFieldsByType] = useState<FormFieldsByType>({});
  const [typeConfigByType, setTypeConfigByType] = useState<TypeConfigByType>({});
  /** Names of deleted types, so older tickets keep a readable label. */
  const [archivedTypeNames, setArchivedTypeNames] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<TicketDepartmentDef[]>([]);
  const [vehicles, setVehicles]       = useState<VehiclePickerOption[]>([]);
  const [tickets, setTickets]         = useState<ServiceTicket[]>([]);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState<string | null>(null);

  const [activeType, setActiveType]             = useState<TicketType | 'ALL'>('ALL');
  const [activeDepartment, setActiveDepartment] = useState<TicketDepartment | 'ALL'>('ALL');
  const [showForm, setShowForm]                 = useState(false);
  const [moreMenuOpen, setMoreMenuOpen]         = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [drawerTicketId, setDrawerTicketId]     = useState<string | null>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreMenuOpen]);
  const [forwardingTicket, setForwardingTicket] = useState<ServiceTicket | null>(null);
  const [assignModal, setAssignModal]           = useState<{
    mode: 'Assigned' | 'Escalated';
    tickets: ServiceTicket[];
    skippedCount?: number;
  } | null>(null);

  /** Enabled types as a sorted list of (type, config) pairs. Sourced from
   *  typeConfigByType (Service Configuration Engine), filtered through
   *  accessMap. Sort order also lives on the type record. */
  const enabledTypes = useMemo(() => {
    const types = (Object.keys(typeConfigByType) as TicketType[])
      .filter(t => accessMap.get(t)?.enabled !== false);
    return types
      .map(t => ({ type: t, cfg: typeConfigByType[t]! }))
      .sort((a, b) => a.cfg.sortOrder - b.cfg.sortOrder);
  }, [accessMap, typeConfigByType]);

  // ── Initial load ──────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const meRes = await fetch('/api/auth/me');
      if (!meRes.ok) throw new Error('Not authenticated');
      const me = await meRes.json();
      setTenantId(me.tenantId);
      setUserId(me.userId);

      // Each response renders as soon as it lands — a slow vehicle list must
      // not hold back the ticket types (and with them the New Request button).
      const loadMatrix = fetch(`/api/admin/tenants/${me.tenantId}/ticket-types`).then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        setAccessMap(new Map<TicketType, TenantTicketTypeAccess>(
          (data.matrix as TenantTicketTypeAccess[]).map(r => [r.ticketType, r])
        ));
      });
      const loadFields = fetch(`/api/service-tickets/form-fields`).then(async (res) => {
        if (!res.ok) {
          // Without the type catalogue the create form has nothing to offer —
          // say so instead of leaving "New ticket" silently disabled.
          setError('Service types could not be loaded, so new requests cannot be raised right now. Try Refresh.');
          return;
        }
        const data = await res.json();
        setFormFieldsByType(data.formFields ?? {});
        setTypeConfigByType(data.typeConfig ?? {});
        setArchivedTypeNames(data.archivedTypeNames ?? {});
        if (Array.isArray(data.departments)) setDepartments(data.departments);
      });
      const loadVehicles = fetch(`/api/vehicles`).then(async (res) => {
        if (!res.ok) return;
        const data: Array<VehiclePickerOption & { status?: string | null }> = await res.json();
        const list = Array.isArray(data) ? data : [];
        const EXCLUDED_STATUSES = new Set(['DECOMMISSIONED', 'SOLD', 'INACTIVE']);
        setVehicles(
          list
            .filter(v => !EXCLUDED_STATUSES.has(v.status ?? ''))
            .map(v => ({
              id: v.id, vehicleCode: v.vehicleCode, licensePlate: v.licensePlate,
              make: v.make, model: v.model,
            }))
        );
      }).catch(() => { /* vehicle picker stays empty */ });
      const loadTickets = fetch(`/api/service-tickets`).then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body?.error ?? 'Failed to load requests');
        }
        const data = await res.json();
        setTickets(data.tickets ?? []);
      });

      await Promise.all([loadMatrix, loadFields, loadVehicles, loadTickets]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // ── Filter ────────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    return tickets.filter(t => {
      const matchesType = activeType === 'ALL' || t.ticketType === activeType;
      const dept = t.assignedDepartment || 'OPERATIONS_TRIAGE';
      const matchesDept = activeDepartment === 'ALL' || dept === activeDepartment;
      return matchesType && matchesDept;
    });
  }, [tickets, activeType, activeDepartment]);

  // ── Counts per type for tabs ─────────────────────────────────────────
  const countByType = useMemo(() => {
    const out: Record<string, number> = { ALL: tickets.length };
    for (const { type } of enabledTypes) out[type] = 0;
    for (const t of tickets) {
      out[t.ticketType] = (out[t.ticketType] ?? 0) + 1;
    }
    return out;
  }, [tickets, enabledTypes]);

  // ── Counts per department for tabs ───────────────────────────────────
  const countByDept = useMemo(() => {
    const out: Record<string, number> = { ALL: tickets.length };
    for (const dept of departments) out[dept.key] = 0;
    for (const t of tickets) {
      const d = t.assignedDepartment || 'OPERATIONS_TRIAGE';
      out[d] = (out[d] ?? 0) + 1;
    }
    return out;
  }, [tickets, departments]);

  // ── Mutations ────────────────────────────────────────────────────────
  const patch = async (id: string, patchBody: Record<string, unknown>): Promise<ServiceTicket | null> => {
    const res = await fetch(`/api/service-tickets/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      alert(e?.error ?? 'Update failed');
      return null;
    }
    const d = await res.json();
    return d.ticket as ServiceTicket;
  };

  const handleStatusChange = async (
    ticket: ServiceTicket,
    newStatus: 'Acknowledged' | 'Resolved' | 'Assigned' | 'Escalated' | 'Pending' | 'Rejected',
  ) => {
    if (newStatus === 'Assigned' || newStatus === 'Escalated') {
      setAssignModal({ mode: newStatus, tickets: [ticket] });
      return;
    }

    // Approval gate — confirm and capture an optional reason for Reject.
    let rejectReason: string | null = null;
    if (ticket.status === 'Awaiting Approval' && newStatus === 'Pending') {
      if (!window.confirm(`Approve ${ticket.readableId ?? 'this request'}? It will move to Pending.`)) return;
    }
    if (ticket.status === 'Awaiting Approval' && newStatus === 'Rejected') {
      const r = window.prompt(`Reject ${ticket.readableId ?? 'this request'} — reason (optional):`, '');
      if (r === null) return; // user cancelled
      rejectReason = r.trim() || null;
    }

    let extraNote: string | undefined =
      newStatus === 'Pending' && ticket.status === 'Awaiting Approval'
        ? 'Approved — moved to Pending'
        : newStatus === 'Rejected'
          ? rejectReason ? `Rejected: ${rejectReason}` : 'Rejected'
          : undefined;

    let mrId: string | null = null;

    // Special case — MAINTENANCE Acknowledge auto-creates a back-office MR.
    // Flag resolved through the Service Configuration Engine (typeConfig is
    // loaded by the parent from /api/service-tickets/form-fields).
    const autoCreatesMR = !!typeConfigByType[ticket.ticketType]?.autoCreatesMaintenanceRequest;
    if (autoCreatesMR && newStatus === 'Acknowledged') {
      try {
        if (!ticket.vehicleId) { alert('Cannot Acknowledge — no vehicle on this request.'); return; }
        const mr = await createMaintenanceRequest({
          vehicleId: ticket.vehicleId,
          driverId:  ticket.relatedDriverId ?? ticket.requestorId,
          requestDate: new Date(ticket.createdAt).toISOString(),
          description: ticket.description ?? ticket.title,
          estimatedCost: 0,
        });
        mrId = mr?.id ?? null;
        if (mrId) extraNote = `Linked to Maintenance Request ${mrId}`;
      } catch (err) {
        console.error('Auto-MR creation failed', err);
        alert('Could not auto-create the linked Maintenance Request — Acknowledge aborted.');
        return;
      }
    }

    const updated = await patch(ticket.id, {
      status: newStatus,
      ...(mrId    ? { maintenanceRequestId: mrId } : {}),
      history: withHistory(ticket, newStatus, userId ?? 'user', extraNote),
    });
    if (updated) {
      setTickets(prev => prev.map(t => t.id === ticket.id ? updated : t));
    }
  };

  // ── Bulk ─────────────────────────────────────────────────────────────
  const handleBulk = async (
    newStatus: 'Acknowledged' | 'Resolved' | 'Assigned' | 'Escalated',
    selection: ServiceTicket[],
  ) => {
    // Triage tickets must be forwarded to a department before they can be actioned.
    const targets = selection.filter(t => (t.assignedDepartment || 'OPERATIONS_TRIAGE') !== 'OPERATIONS_TRIAGE');
    const skipped = selection.length - targets.length;
    if (targets.length === 0) {
      alert('The selected requests are still in Operations Triage — forward them to a department first.');
      return;
    }

    if (newStatus === 'Assigned' || newStatus === 'Escalated') {
      setAssignModal({ mode: newStatus, tickets: targets, skippedCount: skipped });
      return;
    }
    if (!window.confirm(`Apply "${newStatus}" to ${targets.length} requests?${skipped ? ` ${skipped} triage request(s) will be skipped.` : ''}`)) return;

    const updates = await Promise.all(targets.map(async t => {
      let mrId: string | null = null;
      let note: string | undefined = `Bulk ${newStatus.toLowerCase()}`;

      const autoCreatesMR = !!typeConfigByType[t.ticketType]?.autoCreatesMaintenanceRequest;
      if (autoCreatesMR && newStatus === 'Acknowledged' && t.vehicleId) {
        try {
          const mr = await createMaintenanceRequest({
            vehicleId: t.vehicleId,
            driverId: t.relatedDriverId ?? t.requestorId,
            requestDate: new Date(t.createdAt).toISOString(),
            description: t.description ?? t.title,
            estimatedCost: 0,
          });
          mrId = mr?.id ?? null;
          if (mrId) note = `${note} · linked MR ${mrId}`;
        } catch { /* swallow per-row failure; continue with PATCH */ }
      }

      return patch(t.id, {
        status: newStatus,
        ...(mrId ? { maintenanceRequestId: mrId } : {}),
        history: withHistory(t, newStatus, userId ?? 'user', note),
      });
    }));
    const ok = updates.filter(Boolean) as ServiceTicket[];
    const byId = new Map(ok.map(u => [u.id, u]));
    setTickets(prev => prev.map(t => byId.get(t.id) ?? t));
    alert(`${ok.length}/${targets.length} requests updated.`);
  };
  const handleBulkRef = useRef(handleBulk);
  handleBulkRef.current = handleBulk;

  const handleConfirmAssign = async (selection: AssignSelection) => {
    if (!assignModal) return;
    const { mode, tickets: targets } = assignModal;
    const isBulk = targets.length > 1;
    const updates = await Promise.all(
      targets.map((t) => {
        const prefix = isBulk ? `Bulk ${mode.toLowerCase()}` : mode;
        const note = `${prefix} to ${selection.displayLabel}${t.assignedTo ? ` (was ${t.assignedTo})` : ''}`;
        const payload: Record<string, unknown> = {
          status: mode,
          assignedTo: selection.assignedTo,
          history: withHistory(t, mode, userId ?? 'user', note),
        };
        if (selection.primaryTechnicianId || t.primaryTechnicianId) {
          payload.primaryTechnicianId = selection.primaryTechnicianId;
        }
        if (selection.assignedTeamId || t.assignedTeamId) {
          payload.assignedTeamId = selection.assignedTeamId;
        }
        if (selection.territoryId || t.territoryId) {
          payload.territoryId = selection.territoryId;
        }
        return patch(t.id, payload);
      }),
    );
    const ok = updates.filter(Boolean) as ServiceTicket[];
    const byId = new Map(ok.map((u) => [u.id, u]));
    setTickets((prev) => prev.map((t) => byId.get(t.id) ?? t));
    setAssignModal(null);
    if (isBulk) {
      alert(`${ok.length}/${targets.length} requests updated.`);
    }
  };

  const drawerTicket = useMemo(
    () => (drawerTicketId ? tickets.find(t => t.id === drawerTicketId) ?? null : null),
    [tickets, drawerTicketId],
  );

  // ── Smart data grid: columns, KPIs, bulk actions ─────────────────────
  // Row-action handlers change every render; the memoised columns call them
  // through a ref so the grid's column state isn't reset on each render.
  const rowActions = useRef({ handleStatusChange, openForward: setForwardingTicket, open360: setDrawerTicketId });
  rowActions.current = { handleStatusChange, openForward: setForwardingTicket, open360: setDrawerTicketId };

  const columns = useMemo<SmartDataGridColumn<ServiceTicket>[]>(() => {
    const deptOf = (t: ServiceTicket) => departments.find(d => d.key === (t.assignedDepartment || 'OPERATIONS_TRIAGE'));
    return [
      {
        key: 'id', header: 'Request',
        accessor: (t) => t.readableId ?? t.id.slice(0, 12),
        render: (t) => (
          <span className="text-[11px] font-mono font-semibold text-[var(--text-main)] bg-[var(--bg-main)] border border-[var(--border-subtle)] px-2 py-0.5 rounded whitespace-nowrap" title={t.id}>
            {t.readableId ?? t.id.slice(0, 12)}
          </span>
        ),
      },
      {
        key: 'type', header: 'Type', filter: 'select',
        accessor: (t) => typeConfigByType[t.ticketType]?.name ?? archivedTypeNames[t.ticketType] ?? t.ticketType,
        render: (t) => {
          const cfg = typeConfigByType[t.ticketType];
          const Icon = getServiceIcon(cfg?.iconName);
          const tone = cfg?.tone ?? 'violet';
          return (
            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${TONE_FG[tone]}`}>
              <span className={`w-6 h-6 rounded-md ${TONE_BG[tone]} inline-flex items-center justify-center shrink-0`}>
                <Icon className="w-3.5 h-3.5" />
              </span>
              {cfg?.name ?? archivedTypeNames[t.ticketType] ?? t.ticketType}
            </span>
          );
        },
      },
      {
        key: 'title', header: 'Title',
        accessor: (t) => t.title,
        render: (t) => (
          <div className="min-w-[180px] max-w-[280px]">
            <div className="text-sm font-semibold text-[var(--text-main)] truncate" title={t.title}>{t.title}</div>
            {t.description && <div className="text-[11px] text-[var(--text-muted)] truncate" title={t.description}>{t.description}</div>}
          </div>
        ),
      },
      {
        key: 'department', header: 'Department', filter: 'select',
        accessor: (t) => deptOf(t)?.label ?? (t.assignedDepartment || 'OPERATIONS_TRIAGE'),
        render: (t) => {
          const b = departmentBadge(t.assignedDepartment || 'OPERATIONS_TRIAGE', deptOf(t));
          return <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border whitespace-nowrap ${b.bg} ${b.text} ${b.border}`}>{b.label}</span>;
        },
      },
      {
        key: 'status', header: 'Status', filter: 'select',
        accessor: (t) => t.status,
        render: (t) => (
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${STATUS_BADGE[t.status] ?? STATUS_BADGE.Pending}`}>{t.status}</span>
        ),
      },
      {
        key: 'priority', header: 'Priority', filter: 'select', selectOptions: [...TICKET_PRIORITIES],
        accessor: (t) => t.priority,
        render: (t) => <span className={`text-xs font-medium ${PRIORITY_FG[t.priority] ?? ''}`}>{t.priority}</span>,
      },
      {
        key: 'sla', header: 'SLA age', filter: false, align: 'center',
        accessor: (t) => pendingAge(t)?.hours ?? null,
        render: (t) => {
          const age = pendingAge(t);
          if (!age) return <span className="text-[var(--text-faint)] text-xs">—</span>;
          return (
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold border tabular-nums inline-flex items-center gap-1 ${
              age.tone === 'breach' ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40'
              : age.tone === 'warn' ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40'
              : 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35'
            }`} title={age.targetHours ? `SLA target ${age.targetHours}h` : 'Pending'}>
              <Clock className="w-2.5 h-2.5" /> {ageLabel(age.hours)}
            </span>
          );
        },
      },
      {
        key: 'source', header: 'Source', filter: 'select',
        accessor: (t) => (SOURCE_BADGES[t.source || 'WEB'] ?? SOURCE_BADGES.WEB).label,
        render: (t) => {
          const s = SOURCE_BADGES[t.source || 'WEB'] ?? SOURCE_BADGES.WEB;
          return <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap ${s.cls}`}>{s.label}</span>;
        },
      },
      {
        key: 'vehicle', header: 'Vehicle',
        accessor: (t) => t.vehicleId ?? '',
        render: (t) => t.vehicleId
          ? <span className="text-[var(--text-main)] font-mono text-[11px]"><VehicleRef id={t.vehicleId} /></span>
          : <span className="text-[var(--text-faint)] text-xs">—</span>,
      },
      {
        key: 'assignee', header: 'Assignee',
        accessor: (t) => t.assignedTo ?? '',
        render: (t) => <span className="text-xs text-[var(--text-main)] truncate max-w-[160px] inline-block" title={t.assignedTo ?? ''}>{t.assignedTo || '—'}</span>,
      },
      {
        key: 'created', header: 'Created', filter: false,
        accessor: (t) => t.createdAt,
        render: (t) => <span className="text-xs text-[var(--text-muted)] whitespace-nowrap tabular-nums">{String(t.createdAt).replace('T', ' ').slice(0, 16)}</span>,
      },
      {
        key: 'actions', header: 'Actions', sortable: false, filter: false,
        render: (t) => <RowActions ticket={t} actions={rowActions.current} />,
      },
    ];
  }, [typeConfigByType, archivedTypeNames, departments]);

  const kpis = useMemo<KpiTile[]>(() => {
    const open = tickets.filter(t => !['Resolved', 'Completed', 'Closed', 'Rejected'].includes(t.status));
    return [
      { label: 'Open Requests', value: open.length, sub: `${tickets.length} total`, accent: 'violet', icon: Headphones },
      { label: 'Triage hopper', value: countByDept.OPERATIONS_TRIAGE ?? 0, sub: 'awaiting routing', accent: 'amber', icon: Inbox },
      { label: 'Awaiting approval', value: tickets.filter(t => t.status === 'Awaiting Approval').length, accent: 'sky', icon: Clock },
      { label: 'SLA breached', value: tickets.filter(t => pendingAge(t)?.tone === 'breach').length, sub: 'pending past target', accent: 'rose', icon: AlertCircle },
      { label: 'Critical / High open', value: open.filter(t => t.priority === 'Critical' || t.priority === 'High').length, accent: 'rose', icon: AlertCircle },
    ];
  }, [tickets, countByDept]);

  // Bulk actions only apply to tickets a department owns — triage tickets
  // must be forwarded first (same rule as the per-row actions).
  const bulkActions = useMemo<BulkAction<ServiceTicket>[]>(() => (
    (['Acknowledged', 'Assigned', 'Escalated', 'Resolved'] as const).map((status) => ({
      key: status,
      label: { Acknowledged: 'Acknowledge', Assigned: 'Assign', Escalated: 'Escalate', Resolved: 'Resolve' }[status],
      run: (rows: ServiceTicket[]) => handleBulkRef.current(status, rows),
    }))
  ), []);

  // ── Render ───────────────────────────────────────────────────────────
  return (
    <div className="space-y-6 max-w-7xl">
      <PageHeader
        title="Field Service Management"
        subtitle={`Central operations triage hopper · ${enabledTypes.length ? `${enabledTypes.length} service types` : 'loading service types'} · 1-click recovery · replacement fleet swaps`}
        icon={Headphones}
        accent="violet"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/service-tickets/dispatch"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] hover:border-violet-500/40 transition-all shadow-sm"
            >
              <Calendar className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" /> Dispatch &amp; Map
            </Link>

            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                aria-expanded={moreMenuOpen}
                aria-haspopup="menu"
                onClick={() => setMoreMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-all shadow-sm"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span>FSM Modules</span>
                <ChevronDown className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform ${moreMenuOpen ? 'rotate-180' : ''}`} />
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-1.5 z-40 space-y-0.5"
                >
                  {[
                    { href: '/service-tickets/dashboard', label: 'Executive Dashboard', icon: BarChart3, color: 'text-indigo-600 dark:text-indigo-400' },
                    { href: '/service-tickets/technicians', label: 'Technicians & Teams', icon: Users, color: 'text-cyan-600 dark:text-cyan-400' },
                    { href: '/service-tickets/sites', label: 'Entities / Sites Master', icon: MapPin, color: 'text-emerald-600 dark:text-emerald-400' },
                    { href: '/service-tickets/catalog', label: 'Service Catalog & SLA', icon: ListTree, color: 'text-violet-600 dark:text-violet-400' },
                    { href: '/service-tickets/contracts', label: 'AMC & Warranties', icon: ShieldCheck, color: 'text-indigo-600 dark:text-indigo-400' },
                    { href: '/service-tickets/sla', label: 'SLA Control Tower', icon: AlertCircle, color: 'text-rose-600 dark:text-rose-400' },
                    { href: '/service-tickets/field-app', label: 'Technician Field App', icon: Smartphone, color: 'text-emerald-600 dark:text-emerald-400' },
                    { href: '/service-tickets/checklists', label: 'Checklist Templates', icon: ClipboardCheck, color: 'text-lime-600 dark:text-lime-400' },
                    { href: '/service-tickets/csat', label: 'CSAT & Feedback', icon: Star, color: 'text-amber-600 dark:text-amber-400' },
                    { href: '/service-tickets/reports', label: 'Reports & Exports', icon: FileSpreadsheet, color: 'text-teal-600 dark:text-teal-400' },
                  ].map((item) => {
                    const ItemIcon = item.icon;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        role="menuitem"
                        onClick={() => setMoreMenuOpen(false)}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-colors"
                      >
                        <ItemIcon className={`w-3.5 h-3.5 shrink-0 ${item.color}`} />
                        <span>{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              onClick={() => setShowForm((s) => !s)}
              disabled={enabledTypes.length === 0}
              title={enabledTypes.length === 0 ? (loading ? 'Loading service types…' : 'No service types are enabled for this tenant') : undefined}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 transition-all shadow-md shadow-violet-500/25"
            >
              <Plus className="w-4 h-4" /> {showForm ? 'Hide form' : loading && enabledTypes.length === 0 ? 'Loading…' : 'New Request'}
            </button>
          </div>
        }
      />

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3 text-rose-700 dark:text-rose-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Filters — department + type dropdowns */}
      <div className="flex flex-wrap items-end gap-3 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl px-4 py-3 shadow-sm">
        <FilterSelect
          label="Department"
          icon={Inbox}
          value={activeDepartment}
          onChange={(v) => setActiveDepartment(v as TicketDepartment | 'ALL')}
          options={[
            { value: 'ALL', label: `All departments (${countByDept.ALL ?? 0})` },
            ...(((countByDept.OPERATIONS_TRIAGE ?? 0) > 0 || activeDepartment === 'OPERATIONS_TRIAGE') &&
            !departments.some((d) => d.key === 'OPERATIONS_TRIAGE')
              ? [{ value: 'OPERATIONS_TRIAGE', label: `Pending triage (${countByDept.OPERATIONS_TRIAGE ?? 0})` }]
              : []),
            ...departments.map((d) => ({ value: d.key, label: `${d.label} (${countByDept[d.key] ?? 0})` })),
          ]}
        />
        <FilterSelect
          label="Request type"
          value={activeType}
          onChange={(v) => setActiveType(v as TicketType | 'ALL')}
          options={[
            { value: 'ALL', label: `All types (${countByType.ALL ?? 0})` },
            ...enabledTypes.map(({ type, cfg }) => ({ value: type, label: `${cfg.name} (${countByType[type] ?? 0})` })),
          ]}
        />
        {(activeDepartment !== 'ALL' || activeType !== 'ALL') && (
          <button
            onClick={() => { setActiveDepartment('ALL'); setActiveType('ALL'); }}
            className="text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] underline underline-offset-2 pb-2"
          >
            Reset filters
          </button>
        )}
        {countByDept.OPERATIONS_TRIAGE > 0 && (
          <button
            onClick={() => setActiveDepartment('OPERATIONS_TRIAGE')}
            className="ml-auto text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 px-2.5 py-1 rounded-full flex items-center gap-2 transition-colors cursor-pointer"
          >
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
            <span>{countByDept.OPERATIONS_TRIAGE} requests pending triage</span>
          </button>
        )}
      </div>

      {/* Create form */}
      {showForm && (
        <NewServiceRequestForm
          enabledTypes={enabledTypes.map(c => c.type)}
          formFieldsByType={formFieldsByType}
          typeConfigByType={typeConfigByType}
          vehicles={vehicles}
          onCreated={(t) => {
            setTickets(prev => [t, ...prev]);
            setShowForm(false);
          }}
          onCancel={() => setShowForm(false)}
        />
      )}

      {/* Smart data grid */}
      <SmartDataGrid<ServiceTicket>
        rows={filtered}
        columns={columns}
        getRowId={(t) => t.id}
        onRowClick={(t) => setDrawerTicketId(t.id)}
        selectedId={drawerTicketId}
        loading={loading}
        emptyMessage={
          activeType !== 'ALL' || activeDepartment !== 'ALL'
            ? 'No requests match these filters.'
            : 'No requests yet — use “New Request” to raise the first one.'
        }
        initialSort={{ key: 'created', dir: 'desc' }}
        kpis={kpis}
        bulkActions={bulkActions}
        toolbar={{
          title: 'Field Service Requests',
          exportName: 'field-service-requests',
          actions: (
            <button onClick={() => void load()}
              className="text-xs px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-main)] border border-[var(--border-subtle)] font-medium transition-colors">
              Refresh
            </button>
          ),
        }}
      />

      {/* Slide-Over Context 360 Drawer */}
      <ContextDrawer360
        ticketId={drawerTicketId}
        ticket={drawerTicket}
        headerMeta={drawerTicket ? (() => {
          const dept = drawerTicket.assignedDepartment || 'OPERATIONS_TRIAGE';
          const b = departmentBadge(dept, departments.find(d => d.key === dept));
          return (
            <>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${STATUS_BADGE[drawerTicket.status] ?? STATUS_BADGE.Pending}`}>{drawerTicket.status}</span>
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border whitespace-nowrap ${b.bg} ${b.text} ${b.border}`}>{b.label}</span>
            </>
          );
        })() : null}
        isVehicleTicket={!!drawerTicket && (!!typeConfigByType[drawerTicket.ticketType]?.vehicleRequired || !!drawerTicket.vehicleId)}
        onClose={() => setDrawerTicketId(null)}
        onForward={() => {
          if (drawerTicket) {
            setForwardingTicket(drawerTicket);
            setDrawerTicketId(null);
          }
        }}
        onStatusChange={(newStatus) => {
          if (drawerTicket) {
            handleStatusChange(drawerTicket, newStatus);
            setDrawerTicketId(null);
          }
        }}
      />

      {/* Forward Request to Department Modal */}
      <ForwardTicketModal
        key={forwardingTicket?.id ?? 'none'}
        departments={departments}
        ticket={forwardingTicket}
        isOpen={!!forwardingTicket}
        onClose={() => setForwardingTicket(null)}
        onSuccess={(updated, createdMr) => {
          setTickets(prev => prev.map(t => t.id === updated.id ? updated : t));
          if (createdMr) {
            alert(`Request forwarded to Workshop & Maintenance. Created Work Order #${createdMr.workOrderNo || createdMr.id}`);
          }
        }}
      />

      {/* Assign Technician / Squad / Escalation Modal */}
      <AssignTechnicianModal
        isOpen={!!assignModal}
        mode={assignModal?.mode ?? 'Assigned'}
        ticketLabel={
          assignModal
            ? assignModal.tickets.length === 1
              ? (assignModal.tickets[0].readableId ?? assignModal.tickets[0].title)
              : `${assignModal.tickets.length} requests${assignModal.skippedCount ? ` (${assignModal.skippedCount} triage skipped)` : ''}`
            : ''
        }
        department={assignModal?.tickets.length === 1 ? assignModal.tickets[0].assignedDepartment : null}
        currentAssignee={assignModal?.tickets.length === 1 ? assignModal.tickets[0].assignedTo : null}
        onClose={() => setAssignModal(null)}
        onConfirm={handleConfirmAssign}
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Components
// ─────────────────────────────────────────────────────────────────────────────

function FilterSelect({ label, value, onChange, options, icon: Icon }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <label className="flex flex-col gap-1 min-w-[220px]">
      <span className="text-[11px] font-semibold text-[var(--text-muted)] uppercase tracking-wider inline-flex items-center gap-1.5">
        {Icon && <Icon className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />} {label}
      </span>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] focus:outline-none focus:ring-2 focus:ring-violet-500">
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

type StatusTarget = 'Acknowledged' | 'Resolved' | 'Assigned' | 'Escalated' | 'Pending' | 'Rejected';

/** Compact per-row actions for the grid. Clicks never bubble to the row
 *  (a row click opens the 360 drawer). */
function RowActions({ ticket, actions }: {
  ticket: ServiceTicket;
  actions: {
    handleStatusChange: (t: ServiceTicket, s: StatusTarget) => void;
    openForward: (t: ServiceTicket) => void;
    open360: (id: string) => void;
  };
}) {
  const dept = ticket.assignedDepartment || 'OPERATIONS_TRIAGE';
  // Operations Triage may route (Forward) but not action a ticket.
  const canProgress = dept !== 'OPERATIONS_TRIAGE';
  const awaitingApproval = ticket.status === 'Awaiting Approval';
  const go = (s: StatusTarget) => (e: React.MouseEvent) => { e.stopPropagation(); actions.handleStatusChange(ticket, s); };
  const btn = 'text-[11px] px-2 py-1 rounded-md font-semibold whitespace-nowrap';
  return (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <Link href={`/service-tickets/${ticket.id}`} title="Request details & cost ledger"
        className={`${btn} bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-main)] border border-[var(--border-subtle)] inline-flex items-center gap-1`}>
        <ExternalLink className="w-3 h-3" /> Details
      </Link>
      <button onClick={(e) => { e.stopPropagation(); actions.openForward(ticket); }} title="Forward to a department"
        className={`${btn} bg-violet-500/15 hover:bg-violet-500/25 text-violet-700 dark:text-violet-200 border border-violet-500/35 inline-flex items-center gap-1`}>
        <Send className="w-3 h-3" /> Forward
      </button>
      {awaitingApproval && (
        <>
          <button onClick={go('Pending')} className={`${btn} bg-emerald-600 hover:bg-emerald-500 text-white`}>Approve</button>
          <button onClick={go('Rejected')} className={`${btn} bg-rose-600 hover:bg-rose-500 text-white`}>Reject</button>
        </>
      )}
      {canProgress && ticket.status === 'Pending' && (
        <button onClick={go('Acknowledged')} className={`${btn} bg-blue-600 hover:bg-blue-500 text-white`}>Acknowledge</button>
      )}
      {canProgress && (ticket.status === 'Pending' || ticket.status === 'Acknowledged') && (
        <>
          <button onClick={go('Assigned')} className={`${btn} bg-violet-600 hover:bg-violet-500 text-white`}>Assign</button>
          <button onClick={go('Escalated')} className={`${btn} bg-rose-600 hover:bg-rose-500 text-white`}>Escalate</button>
        </>
      )}
      {canProgress && ['Acknowledged', 'Assigned', 'Escalated', 'In Progress'].includes(ticket.status) && (
        <button onClick={go('Resolved')} className={`${btn} bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-0.5`}>
          Resolve <ChevronRight className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}

const DEPT_BADGE_STYLE: Record<
  'OPERATIONS_TRIAGE' | 'WORKSHOP_MAINTENANCE' | 'RECOVERY_DISPATCH' | 'SAFETY_COMPLIANCE' | 'CUSTOMER_SERVICE' | 'FACILITIES_CLEANING',
  { label: string; bg: string; text: string; border: string }
> = {
  OPERATIONS_TRIAGE: { label: 'Triage Hopper', bg: 'bg-slate-500/15', text: 'text-slate-700 dark:text-slate-300', border: 'border-slate-500/35' },
  WORKSHOP_MAINTENANCE: { label: 'Workshop', bg: 'bg-amber-500/15', text: 'text-amber-800 dark:text-amber-300', border: 'border-amber-500/40' },
  RECOVERY_DISPATCH: { label: 'Recovery', bg: 'bg-rose-500/15', text: 'text-rose-700 dark:text-rose-300', border: 'border-rose-500/40' },
  SAFETY_COMPLIANCE: { label: 'Compliance', bg: 'bg-violet-500/15', text: 'text-violet-700 dark:text-violet-300', border: 'border-violet-500/40' },
  CUSTOMER_SERVICE: { label: 'Customer Care', bg: 'bg-blue-500/15', text: 'text-blue-700 dark:text-blue-300', border: 'border-blue-500/40' },
  FACILITIES_CLEANING: { label: 'Cleaning', bg: 'bg-emerald-500/15', text: 'text-emerald-700 dark:text-emerald-300', border: 'border-emerald-500/40' },
};

const SOURCE_BADGES: Record<string, { label: string; cls: string }> = {
  DRIVER_APP: { label: 'Driver App', cls: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35' },
  WHATSAPP: { label: 'WhatsApp', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35' },
  DVIR: { label: 'DVIR Defect', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35' },
  TELEMATICS: { label: 'Telematics', cls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/35' },
  WEB: { label: 'Web Portal', cls: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35' },
  BOOKING_PORTAL: { label: 'Booking Portal', cls: 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-500/35' },
};

/** Badge colours for tenant-defined departments, by tone. */
const DEPT_TONE_STYLE: Record<string, { bg: string; text: string; border: string }> = {
  slate:   { bg: 'bg-slate-500/15',   text: 'text-slate-700 dark:text-slate-300',     border: 'border-slate-500/35' },
  amber:   { bg: 'bg-amber-500/15',   text: 'text-amber-800 dark:text-amber-300',     border: 'border-amber-500/40' },
  rose:    { bg: 'bg-rose-500/15',    text: 'text-rose-700 dark:text-rose-300',       border: 'border-rose-500/40' },
  emerald: { bg: 'bg-emerald-500/15', text: 'text-emerald-700 dark:text-emerald-300', border: 'border-emerald-500/40' },
  blue:    { bg: 'bg-blue-500/15',    text: 'text-blue-700 dark:text-blue-300',       border: 'border-blue-500/40' },
  violet:  { bg: 'bg-violet-500/15',  text: 'text-violet-700 dark:text-violet-300',   border: 'border-violet-500/40' },
  cyan:    { bg: 'bg-cyan-500/15',    text: 'text-cyan-800 dark:text-cyan-300',       border: 'border-cyan-500/40' },
  gold:    { bg: 'bg-yellow-500/15',  text: 'text-yellow-800 dark:text-yellow-300',   border: 'border-yellow-500/40' },
};

/** Department badge — built-in departments keep their colours; renamed or
 *  tenant-defined ones use the configured label and tone. */
function departmentBadge(dept: string, def?: TicketDepartmentDef) {
  const builtIn = DEPT_BADGE_STYLE[dept as keyof typeof DEPT_BADGE_STYLE];
  if (def && (!builtIn || !def.isSystem || def.shortLabel !== builtIn.label)) {
    return { ...(builtIn ?? DEPT_TONE_STYLE[def.tone] ?? DEPT_TONE_STYLE.slate), label: def.shortLabel || def.label };
  }
  return builtIn || { ...DEPT_TONE_STYLE.slate, label: dept };
}
