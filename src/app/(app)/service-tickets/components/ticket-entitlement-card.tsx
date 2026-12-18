'use client';

/**
 * TicketEntitlementCard — Embedded in the right rail of /service-tickets/[id]
 * displaying the AMC / Warranty / Chargeable entitlement resolution snapshot
 * and providing a 1-click "Re-Evaluate & Bind" action.
 */

import React, { useState } from 'react';
import Link from 'next/link';
import { ShieldCheck, RefreshCw, ExternalLink, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ServiceTicket } from '@/types/service-tickets';
import type { EntitlementDecision } from '@/lib/service-tickets/entitlements';

export function TicketEntitlementCard({
  ticket,
  onUpdated,
}: {
  ticket: ServiceTicket;
  onUpdated?: () => void;
}) {
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const res = ticket.entitlementResolution as Partial<EntitlementDecision> | null | undefined;
  const badgeLabel = res?.entitlementType ?? ticket.entitlementType ?? 'UNRESOLVED';
  const isCovered = res?.covered ?? ['AMC', 'WARRANTY', 'SLA_CONTRACT'].includes(badgeLabel);

  const handleRecheck = async () => {
    setResolving(true);
    setError(null);
    try {
      const resp = await fetch('/api/service-tickets/entitlements/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: ticket.id, bindToTicket: true }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error ?? 'Could not resolve entitlement.');
        return;
      }
      onUpdated?.();
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="p-5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-sm text-white flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-emerald-400" /> AMC &amp; Warranty Entitlement
        </h2>
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            isCovered
              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
              : badgeLabel === 'CHARGEABLE'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-slate-800 text-slate-400 border-slate-700'
          }`}
        >
          {badgeLabel}
        </span>
      </div>

      {error && (
        <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {error}
        </div>
      )}

      {res ? (
        <div className="space-y-2">
          {res.contractNumber && (
            <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 border border-slate-800">
              <span className="text-slate-400">Matched Contract</span>
              <span className="font-mono font-bold text-violet-300">{res.contractNumber}</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-500">Labor</div>
              <div className="font-semibold text-slate-200 flex items-center gap-1">
                {res.laborCovered ? (
                  <>
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Covered
                  </>
                ) : (
                  `${res.laborDiscountPct ?? 0}% discount`
                )}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-500">Parts</div>
              <div className="font-semibold text-slate-200 flex items-center gap-1">
                {res.partsCovered ? (
                  <>
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Covered
                  </>
                ) : (
                  `${res.partsDiscountPct ?? 0}% discount`
                )}
              </div>
            </div>
          </div>
          {res.reason && <p className="text-[11px] text-slate-400 leading-relaxed">{res.reason}</p>}
        </div>
      ) : (
        <p className="text-[11px] text-slate-400">
          {ticket.customerId
            ? 'Click Re-Evaluate to check active AMC contracts and OEM equipment warranties for this customer.'
            : 'No customer linked to this request — AMC/Warranty resolution applies to customer-linked FSM requests.'}
        </p>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        {ticket.customerId && (
          <button
            type="button"
            disabled={resolving}
            onClick={() => void handleRecheck()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-semibold"
          >
            <RefreshCw className={`w-3 h-3 ${resolving ? 'animate-spin' : ''}`} />
            {resolving ? 'Checking…' : 'Re-Evaluate'}
          </button>
        )}
        <Link
          href="/service-tickets/contracts"
          className="ml-auto inline-flex items-center gap-1 text-[11px] text-violet-300 hover:underline font-medium"
        >
          Manage Contracts <ExternalLink className="w-3 h-3" />
        </Link>
      </div>
    </div>
  );
}
