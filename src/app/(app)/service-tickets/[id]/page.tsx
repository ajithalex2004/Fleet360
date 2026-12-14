'use client';

import React, { useEffect, useState, useCallback, use } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Clock,
  Calendar,
  Car,
  AlertCircle,
  RefreshCw,
  ShieldAlert,
  Lock,
  Edit3,
  RotateCcw,
  X,
  CheckCircle2,
} from 'lucide-react';
import { CostLedgerCard } from '../components/cost-ledger-card';
import { ContextDrawer360 } from '../components/context-drawer-360';
import { TicketFieldExecutionPanel } from '../components/ticket-field-execution-panel';
import { TicketEntitlementCard } from '../components/ticket-entitlement-card';
import { TicketSlaClockCard } from '../components/ticket-sla-clock-card';
import type { ServiceTicket, TicketHistoryEntry } from '@/types/service-tickets';
import { BACK_BUTTON } from '@/lib/ui/toggle';
import { VehicleRef } from '@/components/ui/EntityRef';
import {
  MIN_COMPLETED_JOB_EDIT_REASON_LEN,
  isFsmTicketCompleted,
  isTenantAdminOverrideRole,
  validateCompletedJobEditReason,
} from '@/lib/auth/completed-job-lock';
import { formatAbuDhabiDate, formatAbuDhabiDateTime } from '@/lib/time/abu-dhabi';

interface PageProps {
  params: Promise<{ id: string }>;
}

const STATUS_BADGE: Record<string, string> = {
  'Awaiting Approval': 'bg-amber-500/30 text-amber-200 border-amber-500/60 ring-1 ring-amber-500/30',
  Pending: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  Acknowledged: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
  Assigned: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
  Escalated: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  'In Progress': 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  Resolved: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  Completed: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  Rejected: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  Closed: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
};

const PRIORITY_BADGE: Record<string, string> = {
  Low: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30',
  Medium: 'text-amber-400 bg-amber-500/10 border-amber-500/30',
  High: 'text-rose-400 bg-rose-500/10 border-rose-500/30',
  Critical: 'text-rose-300 bg-rose-950 border-rose-500 animate-pulse font-bold',
};

export default function ServiceTicketDetailsPage({ params }: PageProps) {
  const { id: ticketId } = use(params);

  const [ticket, setTicket] = useState<ServiceTicket | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDrawer360, setShowDrawer360] = useState(false);

  // Tenant Admin Completed-Job Edit / Reopen Modal state
  const [userRole, setUserRole] = useState<string>('');
  const [showAdminEditModal, setShowAdminEditModal] = useState(false);
  const [editMode, setEditMode] = useState<'amend' | 'reopen'>('amend');
  const [editTitle, setEditTitle] = useState('');
  const [editPriority, setEditPriority] = useState('Medium');
  const [editDescription, setEditDescription] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [reopenTargetStatus, setReopenTargetStatus] = useState<'In Progress' | 'Assigned'>('In Progress');
  const [reopenVisits, setReopenVisits] = useState(true);
  const [editReason, setEditReason] = useState('');
  const [savingAdminEdit, setSavingAdminEdit] = useState(false);
  const [adminEditError, setAdminEditError] = useState<string | null>(null);
  const [adminEditNotice, setAdminEditNotice] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/auth/me', { cache: 'no-store', credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const resolved = String(
          data?.user?.roleCode || data?.user?.role || data?.roleCode || data?.role || '',
        )
          .trim()
          .toUpperCase();
        if (resolved) setUserRole(resolved);
      })
      .catch(() => {});
  }, []);

  const openAdminEditModal = (mode: 'amend' | 'reopen') => {
    if (!ticket) return;
    setEditMode(mode);
    setEditTitle(ticket.title || '');
    setEditPriority(ticket.priority || 'Medium');
    setEditDescription(ticket.description || '');
    setEditDueDate(ticket.dueDate ? ticket.dueDate.slice(0, 10) : '');
    setReopenTargetStatus('In Progress');
    setReopenVisits(true);
    setEditReason('');
    setAdminEditError(null);
    setShowAdminEditModal(true);
  };

  const handleSubmitAdminOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket) return;
    const reasonCheck = validateCompletedJobEditReason(editReason);
    if (!reasonCheck.ok) {
      setAdminEditError(reasonCheck.error);
      return;
    }
    setSavingAdminEdit(true);
    setAdminEditError(null);
    try {
      const payload: Record<string, unknown> = {
        title: editTitle.trim() || ticket.title,
        priority: editPriority,
        description: editDescription,
        dueDate: editDueDate || null,
        editReason: reasonCheck.reason,
      };
      if (editMode === 'reopen') {
        payload.status = reopenTargetStatus;
        payload.reopenVisits = reopenVisits;
      }

      const res = await fetch(`/api/service-tickets/${ticket.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminEditError(String(json?.error || `Failed to save override (HTTP ${res.status})`));
        return;
      }
      setShowAdminEditModal(false);
      setAdminEditNotice(
        editMode === 'reopen'
          ? `Job reopened to "${reopenTargetStatus}" and logged to the Audit Trail.`
          : 'Completed job amended and mandatory edit reason recorded in the Audit Trail.',
      );
      await fetchTicket();
    } catch {
      setAdminEditError('Network error while saving Tenant Admin override.');
    } finally {
      setSavingAdminEdit(false);
    }
  };

  const fetchTicket = useCallback(async () => {
    if (!ticketId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/service-tickets/${ticketId}`);
      if (!res.ok) {
        if (res.status === 404) throw new Error('Service request not found');
        throw new Error('Failed to load request details');
      }
      const data = await res.json();
      setTicket(data.ticket || data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Error loading request');
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => {
    fetchTicket();
  }, [fetchTicket]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white p-6 flex flex-col items-center justify-center space-y-4">
        <RefreshCw className="w-8 h-8 animate-spin text-violet-400" />
        <p className="text-slate-400 text-sm">Loading service request details & financial ledger...</p>
      </div>
    );
  }

  if (error || !ticket) {
    return (
      <div className="min-h-screen bg-slate-950 text-white p-6 max-w-4xl mx-auto space-y-6">
        <Link
          href="/service-tickets"
          className={BACK_BUTTON}
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Requests</span>
        </Link>
        <div className="p-6 rounded-2xl bg-rose-950/30 border border-rose-500/40 text-rose-300 space-y-2">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="w-5 h-5" />
            <span>Unable to load request</span>
          </div>
          <p className="text-sm">{error || 'Request not found'}</p>
        </div>
      </div>
    );
  }

  const statusStyle = STATUS_BADGE[ticket.status] || STATUS_BADGE.Pending;
  const priorityStyle = PRIORITY_BADGE[ticket.priority] || PRIORITY_BADGE.Medium;
  const isCompletedJob = isFsmTicketCompleted(ticket.status);
  const isTenantAdmin = isTenantAdminOverrideRole(userRole);

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-16">
      {/* Top Header & Breadcrumbs */}
      <div className="border-b border-slate-800/80 bg-slate-900/40 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link
              href="/service-tickets"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              title="Back to Requests"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Link href="/service-tickets" className="hover:text-slate-200">
                Service & Support
              </Link>
              <span>/</span>
              <span className="font-mono text-slate-300">{ticket.readableId || ticket.id.slice(0, 8)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {isCompletedJob && isTenantAdmin && (
              <button
                type="button"
                data-testid="admin-edit-completed-ticket-btn"
                onClick={() => openAdminEditModal('amend')}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-lg shadow-amber-900/20"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Completed Job</span>
              </button>
            )}
            <button
              onClick={() => setShowDrawer360(true)}
              className="px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-lg shadow-violet-900/20"
            >
              <Car className="w-3.5 h-3.5" />
              <span>Open 360 Context Drawer</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Container */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Ticket Header Banner */}
        <div className="p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-slate-900 to-slate-900/80 border border-slate-800 shadow-xl space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  {ticket.readableId || ticket.id.slice(0, 8)}
                </span>
                <span className={`text-xs px-2.5 py-0.5 rounded-full font-semibold border ${statusStyle}`}>
                  {ticket.status}
                </span>
                <span className={`text-xs px-2 py-0.5 rounded border font-medium ${priorityStyle}`}>
                  {ticket.priority} Priority
                </span>
                <span className="text-xs px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700/80 text-slate-300">
                  {ticket.ticketType}
                </span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">{ticket.title}</h1>
            </div>

            <div className="text-right text-xs text-slate-400 space-y-1">
              <div className="flex items-center justify-end gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>Created {formatAbuDhabiDateTime(ticket.createdAt)}</span>
              </div>
              {ticket.dueDate && (
                <div className="flex items-center justify-end gap-1.5 text-amber-400">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Target SLA: {formatAbuDhabiDate(ticket.dueDate)}</span>
                </div>
              )}
            </div>
          </div>

          {ticket.description && (
            <div className="p-3.5 rounded-xl bg-slate-950/60 border border-slate-800/80 text-sm text-slate-300 leading-relaxed">
              {ticket.description}
            </div>
          )}

          {adminEditNotice && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{adminEditNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setAdminEditNotice(null)}
                className="p-1 text-emerald-300 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {isCompletedJob && (
            <div
              data-testid="ticket-completed-governance-banner"
              className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-start gap-2.5 text-amber-200">
                <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-amber-100">
                    Completed Job — Locked for Field Staff &amp; Drivers
                  </div>
                  <p className="text-[11px] text-amber-200/85 mt-0.5">
                    {isTenantAdmin
                      ? 'As a Tenant Admin, you may amend or reopen this completed job. Every post-completion change requires a mandatory edit reason recorded permanently in the Audit Trail.'
                      : 'All fields, visits, photos, and signatures are locked after completion. Only a Tenant Admin can edit or reopen completed jobs.'}
                  </p>
                </div>
              </div>
              {isTenantAdmin && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openAdminEditModal('amend')}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Completed Job</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAdminEditModal('reopen')}
                    className="px-3 py-1.5 rounded-lg border border-amber-400/50 bg-amber-950/60 hover:bg-amber-900/60 text-amber-200 font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reopen Job</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2-Column Responsive Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Field Execution + Financial Control & Itemized Ledger (2 Spans) */}
          <div className="lg:col-span-2 space-y-6">
            {/* Multi-Visit Schedule, Sub-Tasks, Digital Checklists & Signed FSRs */}
            <TicketFieldExecutionPanel ticketId={ticket.id} ticketType={ticket.ticketType} onUpdated={fetchTicket} />

            {/* Multi-Line Cost Ledger Breakdown Card */}
            <CostLedgerCard ticketId={ticket.id} onCostUpdated={fetchTicket} />

            {/* Ticket Activity / History Log */}
            <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h2 className="font-semibold text-sm text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-violet-400" />
                  <span>Audit Trail & Activity Log</span>
                </h2>
                <span className="text-xs text-slate-500">
                  {Array.isArray(ticket.history) ? ticket.history.length : 0} event(s)
                </span>
              </div>

              {Array.isArray(ticket.history) && ticket.history.length > 0 ? (
                <div className="space-y-3 max-h-96 overflow-y-auto pr-1 text-xs">
                  {[...ticket.history].reverse().map((entry: TicketHistoryEntry, i: number) => {
                    const isAdminOverride =
                      typeof entry.note === 'string' &&
                      entry.note.startsWith('[TENANT ADMIN OVERRIDE');
                    return (
                      <div
                        key={i}
                        className={`p-3 rounded-xl border space-y-1 ${
                          isAdminOverride
                            ? 'bg-amber-500/10 border-amber-500/40'
                            : 'bg-slate-950/70 border-slate-800/80'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-200">{entry.actor || 'System'}</span>
                            {isAdminOverride && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                                <ShieldAlert className="w-3 h-3" /> Admin Override
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[11px]">
                            {entry.date ? formatAbuDhabiDateTime(entry.date) : 'Recent'}
                          </span>
                        </div>
                        <div className={isAdminOverride ? 'text-amber-100 font-medium' : 'text-slate-300'}>
                          {entry.note || `Status transitioned to ${entry.status}`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 text-center text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-dashed border-slate-800">
                  No previous audit notes logged for this request.
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Key Context & Metadata (1 Span) */}
          <div className="space-y-6">
            {/* Dynamic 3-Milestone SLA Clock & Pause/Resume Controls */}
            <TicketSlaClockCard ticketId={ticket.id} onUpdated={fetchTicket} />

            {/* AMC & Warranty Entitlement Resolution Card */}
            <TicketEntitlementCard ticket={ticket} onUpdated={fetchTicket} />

            {/* Quick Metadata Box */}
            <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-4 text-xs">
              <h2 className="font-semibold text-sm text-white">Request Properties</h2>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 border border-slate-800">
                  <span className="text-slate-400">Requester</span>
                  <span className="font-medium text-slate-200">{ticket.requestorId || 'Self-service'}</span>
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 border border-slate-800">
                  <span className="text-slate-400">Assigned Technician</span>
                  <span className="font-medium text-slate-200">{ticket.assignedTo || 'Unassigned'}</span>
                </div>

                {ticket.assignedDepartment && ticket.assignedDepartment !== 'OPERATIONS_TRIAGE' && (
                  <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 border border-slate-800">
                    <span className="text-slate-400">Assigned Department</span>
                    <span className="font-medium text-violet-300">{ticket.assignedDepartment}</span>
                  </div>
                )}

                {ticket.vehicleId && (
                  <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 border border-slate-800">
                    <span className="text-slate-400">Linked vehicle</span>
                    <span className="font-mono text-emerald-400"><VehicleRef id={ticket.vehicleId} /></span>
                  </div>
                )}
              </div>

              <button
                onClick={() => setShowDrawer360(true)}
                className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs flex items-center justify-center gap-1.5 transition-colors"
              >
                <Car className="w-3.5 h-3.5 text-cyan-400" />
                <span>View Full 360 Asset & Driver Context</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Embedded 360 Context Drawer */}
      <ContextDrawer360
        ticketId={showDrawer360 ? ticket.id : null}
        ticket={ticket}
        isVehicleTicket={!!ticket.vehicleId}
        onClose={() => setShowDrawer360(false)}
      />

      {/* Tenant Admin Completed-Job Edit / Reopen Modal with Mandatory Audit Reason */}
      {showAdminEditModal && isTenantAdmin && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitAdminOverride}
            data-testid="admin-edit-completed-ticket-modal"
            className="w-full max-w-lg rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl p-6 space-y-4 text-xs"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Tenant Admin Override — Completed Job
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {ticket.readableId || ticket.id.slice(0, 8)} · Current status: {ticket.status}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAdminEditModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Action Mode Switch */}
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-950 border border-slate-800">
              <button
                type="button"
                onClick={() => setEditMode('amend')}
                className={`py-2 px-3 rounded-lg font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  editMode === 'amend'
                    ? 'bg-amber-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Completed Fields</span>
              </button>
              <button
                type="button"
                onClick={() => setEditMode('reopen')}
                className={`py-2 px-3 rounded-lg font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  editMode === 'reopen'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reopen Completed Job</span>
              </button>
            </div>

            {editMode === 'reopen' && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5 items-center">
                  <label className="font-semibold text-emerald-200">Reopen Target Status</label>
                  <select
                    value={reopenTargetStatus}
                    onChange={(e) => setReopenTargetStatus(e.target.value as 'In Progress' | 'Assigned')}
                    className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white font-semibold"
                  >
                    <option value="In Progress">In Progress</option>
                    <option value="Assigned">Assigned</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 text-[11px] text-emerald-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reopenVisits}
                    onChange={(e) => setReopenVisits(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-emerald-500"
                  />
                  <span>Also reopen latest completed field visit to IN_PROGRESS for technician execution</span>
                </label>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-300 mb-1">Request Title</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  required
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Priority</label>
                  <select
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value)}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white focus:border-amber-500 focus:outline-none"
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Critical">Critical</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-300 mb-1">Target SLA Due Date</label>
                  <input
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1">Description / Resolution Notes</label>
                <textarea
                  rows={3}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-amber-200">
                    Mandatory Edit Reason *
                  </label>
                  <span className="text-[10px] font-mono text-amber-300">
                    {editReason.trim().length}/{MIN_COMPLETED_JOB_EDIT_REASON_LEN}+ chars
                  </span>
                </div>
                <textarea
                  rows={2}
                  required
                  minLength={MIN_COMPLETED_JOB_EDIT_REASON_LEN}
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Explain why this completed job is being edited or reopened (e.g. customer requested billing correction or follow-up part replacement)..."
                  className="w-full rounded-lg bg-slate-950 border border-amber-500/40 px-3 py-2 text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
                <p className="text-[10px] text-amber-200/80">
                  Permanently logged with your user ID, role, changed fields, and UTC+4:00 timestamp in both the Request Audit Trail and System Audit Log.
                </p>
              </div>
            </div>

            {adminEditError && (
              <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 font-medium">
                {adminEditError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowAdminEditModal(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAdminEdit || editReason.trim().length < MIN_COMPLETED_JOB_EDIT_REASON_LEN}
                className={`px-4 py-2 rounded-xl text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors ${
                  editMode === 'reopen'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                {savingAdminEdit ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : editMode === 'reopen' ? (
                  <RotateCcw className="w-3.5 h-3.5" />
                ) : (
                  <Edit3 className="w-3.5 h-3.5" />
                )}
                <span>
                  {savingAdminEdit
                    ? 'Saving Audit Override…'
                    : editMode === 'reopen'
                    ? 'Reopen Job & Log Reason'
                    : 'Save Override & Log Reason'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
