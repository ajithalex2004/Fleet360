'use client';

/**
 * /admin/tenants/[id]/ticket-types
 *
 * Per-tenant access matrix for the 7 Service & Support ticket types.
 * Platform admin (or tenant admin) can enable / disable each type and
 * override the default first-response SLA hours per tenant.
 */

import { useEffect, useState, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { usePermissions } from '@/contexts/PermissionContext';
import { Headphones, ArrowLeft, Save, AlertCircle } from 'lucide-react';
import { getServiceIcon } from '@/lib/service-tickets/icons';
import type { TicketType, TenantTicketTypeAccess } from '@/types/service-tickets';
import type { ServiceTone } from '@/types/service-config';
import { BACK_BUTTON } from '@/lib/ui/toggle';

/** Each matrix row now arrives enriched with presentation metadata
 *  resolved through the Service Configuration Engine. The endpoint
 *  attaches it via a join with the tenant's service_types catalogue,
 *  so this page no longer depends on the legacy TICKET_TYPE_CONFIG. */
interface RowMeta {
  label: string;
  description: string;
  iconName: string | null;
  tone: ServiceTone;
  prefix: string;
  defaultSlaHours: number;
}
interface Row extends TenantTicketTypeAccess {
  meta: RowMeta | null;
}

export default function TicketTypesAccessPage() {
  const { user } = usePermissions();
  const isSuperAdmin = user?.roleCode === 'SUPER_ADMIN';
  const params   = useParams<{ id: string }>();
  const tenantId = params?.id ?? '';

  const [tenantName, setTenantName] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [saved, setSaved]     = useState(false);

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true); setError(null);
    try {
      const [matrixRes, tenantRes] = await Promise.all([
        fetch(`/api/admin/tenants/${tenantId}/ticket-types`),
        fetch(`/api/admin/tenants/${tenantId}`),
      ]);
      // Name the tenant even when the matrix fails, so the error has context.
      if (tenantRes.ok) {
        const t = await tenantRes.json().catch(() => null);
        setTenantName(t?.name ?? t?.tenant?.name ?? '');
      }
      if (!matrixRes.ok) {
        const d = await matrixRes.json().catch(() => ({}));
        throw new Error(d?.error ?? `Failed to load service request types (HTTP ${matrixRes.status})`);
      }
      const data = await matrixRes.json();
      setRows(data.matrix ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const updateRow = (type: TicketType, patch: Partial<Row>) => {
    setRows(prev => prev.map(r => (r.ticketType === type ? { ...r, ...patch } : r)));
  };

  const save = async () => {
    setSaving(true); setError(null); setSaved(false);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/ticket-types`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: rows.map(r => ({
            ticketType: r.ticketType,
            enabled: r.enabled,
            slaOverrideHours: r.slaOverrideHours ?? null,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data?.error ?? 'Save failed'); return; }
      setRows(data.matrix ?? rows);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center h-full"><div className="text-[var(--text-muted)] animate-pulse">Loading access matrix…</div></div>;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text-main)] inline-flex items-center gap-2">
            <Headphones className="w-5 h-5 text-violet-400" /> Service Request types
          </h1>
          <p className="text-[var(--text-muted)] text-sm mt-1">
            {tenantName ? <>For <strong className="text-[var(--text-main)]">{tenantName}</strong></> : null}
            <span className="ml-2 text-[var(--text-faint)]">· toggle which request types this tenant can use, and override the default SLA</span>
          </p>
        </div>
        <Link href={isSuperAdmin ? '/admin/tenants' : '/admin/company-profile'}
          className={`${BACK_BUTTON} shrink-0`}>
          <ArrowLeft className="w-3.5 h-3.5" /> {isSuperAdmin ? 'Back to Tenants' : 'Back to Company Profile'}
        </Link>
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3 text-rose-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4" /> {error}
        </div>
      )}
      {saved && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-4 py-3 text-emerald-300 text-sm">Saved.</div>
      )}

      <div className="rounded-2xl bg-[var(--bg-surface)]/60 border border-[var(--border-subtle)] overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] text-[var(--text-faint)] text-[11px] uppercase tracking-wider bg-[var(--bg-surface)]/40">
              <th className="text-left px-5 py-3 font-medium">Type</th>
              <th className="text-left px-3 py-3 font-medium">Prefix</th>
              <th className="text-left px-3 py-3 font-medium">Default SLA</th>
              <th className="text-left px-3 py-3 font-medium">SLA override (hours)</th>
              <th className="text-center px-5 py-3 font-medium">Enabled</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {rows.map(row => {
              const meta = row.meta;
              const Icon = getServiceIcon(meta?.iconName);
              const tone: ServiceTone = meta?.tone ?? 'violet';
              const label  = meta?.label ?? row.ticketType;
              const description = meta?.description ?? '';
              const prefix = meta?.prefix ?? '';
              const defaultSla = meta?.defaultSlaHours ?? 24;
              return (
                <tr key={row.ticketType} className="hover:bg-[var(--bg-surface-hover)]">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${TONE_BG[tone]}`}>
                        <Icon className={`w-4 h-4 ${TONE_FG[tone]}`} strokeWidth={2} />
                      </div>
                      <div>
                        <div className="text-[var(--text-main)] font-medium">{label}</div>
                        <div className="text-[11px] text-[var(--text-faint)] max-w-md leading-tight">{description}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <code className="text-[11px] font-mono text-[var(--text-muted)] bg-[var(--bg-surface-hover)]/40 px-2 py-0.5 rounded">{prefix}</code>
                  </td>
                  <td className="px-3 py-3 text-[var(--text-muted)] text-xs whitespace-nowrap">
                    {fmtHours(defaultSla)}
                  </td>
                  <td className="px-3 py-3">
                    <input type="number" min="0" max="8760"
                      placeholder={String(defaultSla)}
                      value={row.slaOverrideHours ?? ''}
                      onChange={e => updateRow(row.ticketType, {
                        slaOverrideHours: e.target.value === '' ? null : Number(e.target.value),
                      })}
                      disabled={!row.enabled}
                      className="w-24 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-[var(--text-main)] text-sm disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-violet-500" />
                  </td>
                  <td className="px-5 py-3 text-center">
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input type="checkbox" className="sr-only peer"
                        checked={row.enabled}
                        onChange={e => updateRow(row.ticketType, { enabled: e.target.checked })} />
                      <div className="w-11 h-6 bg-[var(--bg-surface-hover)] peer-focus:ring-2 peer-focus:ring-violet-500 rounded-full peer-checked:bg-emerald-600 transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-transform peer-checked:after:translate-x-5" />
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-[var(--text-faint)]">
          Defaults: every request type is <strong className="text-emerald-400">enabled</strong> for any tenant without explicit configuration.
          Disabling a type here hides it from the tenant&rsquo;s Service &amp; Support module.
        </p>
        <button onClick={save} disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50 transition-all shadow-lg shadow-violet-500/30">
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save matrix'}
        </button>
      </div>
    </div>
  );
}

function fmtHours(h: number): string {
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

const TONE_BG: Record<string, string> = {
  gold: 'bg-amber-500/10', blue: 'bg-blue-500/10', emerald: 'bg-emerald-500/10',
  amber: 'bg-amber-500/10', rose: 'bg-rose-500/10', slate: 'bg-slate-500/10',
  violet: 'bg-violet-500/10',
};
const TONE_FG: Record<string, string> = {
  gold: 'text-yellow-700 dark:text-amber-300', blue: 'text-blue-700 dark:text-blue-300', emerald: 'text-emerald-700 dark:text-emerald-300',
  amber: 'text-amber-700 dark:text-amber-300', rose: 'text-rose-700 dark:text-rose-300', slate: 'text-[var(--text-muted)]',
  violet: 'text-violet-700 dark:text-violet-300',
};
