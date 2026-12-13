'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { VehicleRef } from '@/components/ui/EntityRef';
import {
  X,
  Send,
  Wrench,
  Truck,
  ShieldCheck,
  MessageSquare,
  Sparkles,
  Inbox,
  AlertCircle,
  CheckCircle2,
  Building2,
} from 'lucide-react';
import type {
  TicketDepartment,
  TicketDepartmentDef,
  TicketPriority,
  ServiceTicket,
} from '@/types/service-tickets';

interface ForwardTicketModalProps {
  /** The tenant's active departments (from /api/service-tickets/form-fields). */
  departments?: TicketDepartmentDef[];
  ticket: ServiceTicket | null;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (updatedTicket: ServiceTicket, createdMr?: { id?: string; workOrderNo?: string | null } | null) => void;
}

const DEPT_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  OPERATIONS_TRIAGE: Inbox,
  WORKSHOP_MAINTENANCE: Wrench,
  RECOVERY_DISPATCH: Truck,
  SAFETY_COMPLIANCE: ShieldCheck,
  CUSTOMER_SERVICE: MessageSquare,
  FACILITIES_CLEANING: Sparkles,
};

const DEPT_BADGES: Record<
  string,
  { bg: string; text: string; border: string }
> = {
  OPERATIONS_TRIAGE: {
    bg: 'bg-slate-500/15',
    text: 'text-slate-700 dark:text-slate-300',
    border: 'border-slate-500/30',
  },
  WORKSHOP_MAINTENANCE: {
    bg: 'bg-amber-500/15',
    text: 'text-amber-800 dark:text-amber-300',
    border: 'border-amber-500/30',
  },
  RECOVERY_DISPATCH: {
    bg: 'bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-500/30',
  },
  SAFETY_COMPLIANCE: {
    bg: 'bg-violet-500/15',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-500/30',
  },
  CUSTOMER_SERVICE: {
    bg: 'bg-blue-500/15',
    text: 'text-blue-700 dark:text-blue-300',
    border: 'border-blue-500/30',
  },
  FACILITIES_CLEANING: {
    bg: 'bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-500/30',
  },
};

/** Colours for tenant-defined departments, keyed by tone. */
const TONE_BADGES: Record<string, { bg: string; text: string; border: string }> = {
  slate: DEPT_BADGES.OPERATIONS_TRIAGE, amber: DEPT_BADGES.WORKSHOP_MAINTENANCE,
  rose: DEPT_BADGES.RECOVERY_DISPATCH, violet: DEPT_BADGES.SAFETY_COMPLIANCE,
  blue: DEPT_BADGES.CUSTOMER_SERVICE, emerald: DEPT_BADGES.FACILITIES_CLEANING,
  cyan: { bg: 'bg-cyan-500/15', text: 'text-cyan-800 dark:text-cyan-300', border: 'border-cyan-500/30' },
  gold: { bg: 'bg-yellow-500/15', text: 'text-yellow-800 dark:text-yellow-300', border: 'border-yellow-500/30' },
};

/** Sensible default target: first configured tenant department. */
function defaultTarget(ticket: ServiceTicket | null, departments: TicketDepartmentDef[]): TicketDepartment {
  const current = ticket?.assignedDepartment || 'OPERATIONS_TRIAGE';
  if (current !== 'OPERATIONS_TRIAGE' && departments.some((d) => d.key === current)) return current;
  const keys = departments.map((d) => d.key);
  return keys.find((k) => k !== 'OPERATIONS_TRIAGE') ?? keys[0] ?? '';
}

export function ForwardTicketModal({
  departments = [],
  ticket,
  isOpen,
  onClose,
  onSuccess,
}: ForwardTicketModalProps) {
  const currentDept = ticket?.assignedDepartment || 'OPERATIONS_TRIAGE';

  const [selectedDept, setSelectedDept] = useState<TicketDepartment>(() => defaultTarget(ticket, departments));
  const [assignee, setAssignee] = useState<string>(ticket?.assignedTo || '');
  const [priority, setPriority] = useState<TicketPriority>(ticket?.priority || 'Medium');
  const [forwardNotes, setForwardNotes] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const badgeFor = (key: string) =>
    DEPT_BADGES[key] ?? TONE_BADGES[departments.find((d) => d.key === key)?.tone ?? 'slate'] ?? DEPT_BADGES.OPERATIONS_TRIAGE;

  if (!isOpen || !ticket) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/service-tickets/${ticket.id}/forward`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          department: selectedDept,
          forwardNotes: forwardNotes.trim() || undefined,
          assignee: assignee.trim() || undefined,
          priority,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to forward request');
      }

      onSuccess(data.ticket, data.maintenanceRequest);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An error occurred while forwarding the request');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-600 dark:text-violet-400">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[var(--text-main)] flex items-center gap-2">
                Forward Request to Department
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                Operations Triage · Re-route request to the concerned operating unit
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)] p-1 rounded-lg hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Ticket Context Summary */}
        <div className="px-5 py-3 bg-[var(--bg-main)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono font-semibold text-[var(--text-main)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 rounded">
                {ticket.readableId || ticket.id.slice(0, 8)}
              </span>
              <span className="text-xs font-semibold text-[var(--text-main)] truncate max-w-[260px]">
                {ticket.title}
              </span>
            </div>
            {ticket.vehicleId && (
              <span className="text-[11px] text-[var(--text-muted)] mt-0.5 block">
                Vehicle: <span className="font-mono text-[var(--text-main)]"><VehicleRef id={ticket.vehicleId} /></span>
              </span>
            )}
          </div>
          <div className="text-right shrink-0">
            <span className="text-[10px] text-[var(--text-muted)] block mb-0.5">Current Dept:</span>
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${
                badgeFor(currentDept).bg
              } ${badgeFor(currentDept).text} ${
                badgeFor(currentDept).border
              }`}
            >
              {departments.find((d) => d.key === currentDept)?.label ||
                (currentDept === 'OPERATIONS_TRIAGE' ? 'Pending Triage' : currentDept)}
            </span>
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Department Selection */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-semibold text-[var(--text-main)]">
                Target Department <span className="text-rose-500">*</span>
              </label>
              <Link
                href="/admin/departments"
                className="text-[11px] font-medium text-violet-600 dark:text-violet-400 hover:underline"
              >
                Manage departments
              </Link>
            </div>
            {departments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-main)] p-4 text-xs text-[var(--text-muted)]">
                No departments configured for this tenant yet. Add your company departments under{' '}
                <Link href="/admin/departments" className="text-violet-600 dark:text-violet-400 underline font-semibold">
                  Admin › Departments
                </Link>{' '}
                or{' '}
                <Link href="/admin/hierarchy" className="text-violet-600 dark:text-violet-400 underline font-semibold">
                  Admin › Region, Department &amp; Section
                </Link>
                .
              </div>
            ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {departments.map((dept) => {
                const Icon = DEPT_ICONS[dept.key] ?? Building2;
                const isSelected = selectedDept === dept.key;
                const isCurrent = currentDept === dept.key;
                const tone = badgeFor(dept.key);

                return (
                  <button
                    key={dept.key}
                    type="button"
                    onClick={() => setSelectedDept(dept.key)}
                    className={`text-left p-3 rounded-xl border transition-all flex flex-col justify-between ${
                      isSelected
                        ? 'bg-violet-500/10 border-violet-500/60 ring-1 ring-violet-500/40'
                        : 'bg-[var(--bg-main)] border-[var(--border-subtle)] hover:border-violet-400/50 hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-6 h-6 rounded-lg ${tone.bg} flex items-center justify-center ${tone.text}`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                        </div>
                        <span className="text-xs font-bold text-[var(--text-main)] leading-tight">
                          {dept.label}
                        </span>
                      </div>
                      {isCurrent && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                          Current
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-[var(--text-muted)] line-clamp-2 leading-relaxed">
                      {dept.description}
                    </p>
                    {dept.key === 'WORKSHOP_MAINTENANCE' && (
                      <span className="mt-2 text-[9px] font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1">
                        <CheckCircle2 className="w-2.5 h-2.5" /> Auto-creates Work Order
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            )}
          </div>

          {/* Priority & Assignee Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-[var(--text-main)] mb-1.5">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TicketPriority)}
                className="w-full bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] focus:outline-none focus:border-violet-500"
              >
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High (Immediate)</option>
                <option value="Critical">Critical (Emergency)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--text-main)] mb-1.5">
                Assignee Email / Officer (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. workshop.supervisor@fleet360.io"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
                className="w-full bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-xl px-3 py-2 text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-violet-500"
              />
            </div>
          </div>

          {/* Forward Notes */}
          <div>
            <label className="block text-xs font-semibold text-[var(--text-main)] mb-1.5">
              Forwarding Notes & Handover Instructions
            </label>
            <textarea
              rows={3}
              placeholder="Add operational notes, urgency rationale, or specific instructions for the target department..."
              value={forwardNotes}
              onChange={(e) => setForwardNotes(e.target.value)}
              className="w-full bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-xl p-3 text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-violet-500"
            />
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || departments.length === 0 || !selectedDept}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-xs font-bold text-white shadow-lg shadow-violet-500/20 disabled:opacity-50 transition-all"
            >
              <Send className="w-3.5 h-3.5" />
              {loading ? 'Forwarding...' : 'Forward to Department'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
