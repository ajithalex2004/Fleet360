'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { KpiCard, StatGrid } from '@/components/ui/page-theme';

interface ReadinessCheck {
  key: string;
  label: string;
  ok: boolean;
  value: string;
}

interface TenantReadiness {
  ready: boolean;
  companyName: string;
  trn: string;
  peppolEndpointId: string;
  peppolSchemeId: string;
  streetName: string;
  emirate: string;
  emirateCode: string;
  tradeLicenseNo: string;
  checks: ReadinessCheck[];
}

interface AspProviderSpec {
  id: string;
  name: string;
  vendor: string;
  accreditationBadge: string;
  description: string;
  authMode: string;
  sandboxApiBaseUrl: string;
  productionApiBaseUrl: string;
  sandboxAuthUrl?: string;
  productionAuthUrl?: string;
  requiresCredentials: boolean;
  docsHint: string;
}

interface AspConnectorSummary {
  id: string | null;
  provider: string;
  environment: 'SANDBOX' | 'PRODUCTION';
  displayName: string;
  apiBaseUrl: string;
  authUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  hasApiKey: boolean;
  peppolParticipantId: string | null;
  webhookSecretPrefix: string | null;
  webhookPath: string;
  autoTransmitOnIssue: boolean;
  configuredInDb: boolean;
  lastHealthCheckAt: string | null;
  lastHealthStatus: string;
  lastHealthMessage: string | null;
}

interface StatusHistoryEntry {
  at: string;
  peppolStatus: string;
  ftaStatus: string;
  actor: string;
  note: string;
}

interface TransmissionRow {
  id: string;
  source_table: string;
  source_id: string;
  document_number: string;
  document_type_code: string;
  preceding_invoice_number: string | null;
  submission_id: string;
  asp_provider: string;
  asp_environment: string;
  asp_document_id: string | null;
  fta_clearance_id: string | null;
  peppol_status: string;
  fta_status: string;
  seller_trn: string;
  buyer_name: string;
  buyer_trn: string | null;
  currency: string;
  taxable_amount: string | number;
  vat_amount: string | number;
  total_amount: string | number;
  xml_sha256: string;
  qr_code_base64: string | null;
  validation_warnings: string[];
  status_history: StatusHistoryEntry[];
  gateway_response_note: string | null;
  error_details: string | null;
  transmitted_at: string;
  fta_cleared_at: string | null;
  last_polled_at: string | null;
}

interface QueueItem {
  id: string;
  document_number: string;
  document_type_code: string;
  source_table: string;
  buyer_name: string;
  buyer_trn: string | null;
  issue_date: string | null;
  currency: string;
  vat_amount: string | number;
  total_amount: string | number;
  preceding_invoice_no: string | null;
  latest_fta_status: string | null;
}

interface SummaryCounts {
  total: number;
  cleared: number;
  reported: number;
  pending: number;
  rejected: number;
  invoices380: number;
  creditNotes381: number;
  debitNotes383: number;
  totalVatAed: number;
}

const FTA_BADGE: Record<string, string> = {
  CLEARED: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
  REPORTED: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  PENDING: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
  REJECTED: 'bg-rose-500/15 text-rose-500 border-rose-500/30',
  ERROR: 'bg-rose-500/15 text-rose-500 border-rose-500/30',
};

const DOC_TYPE_LABEL: Record<string, string> = {
  '380': '380 Tax Invoice',
  '381': '381 Credit Note',
  '383': '383 Debit Note',
};

function fmtMoney(n: string | number, currency = 'AED'): string {
  const num = Number(n ?? 0);
  return `${currency} ${num.toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDateTime(s: string | null | undefined): string {
  if (!s) return '—';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-AE', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function UaeEinvoicingPage() {
  const [activeTab, setActiveTab] = useState<'tracker' | 'queue' | 'connector'>('tracker');
  const [loading, setLoading] = useState(true);
  const [connector, setConnector] = useState<AspConnectorSummary | null>(null);
  const [readiness, setReadiness] = useState<TenantReadiness | null>(null);
  const [catalog, setCatalog] = useState<AspProviderSpec[]>([]);
  const [transmissions, setTransmissions] = useState<TransmissionRow[]>([]);
  const [dispatchQueue, setDispatchQueue] = useState<QueueItem[]>([]);
  const [summary, setSummary] = useState<SummaryCounts>({
    total: 0,
    cleared: 0,
    reported: 0,
    pending: 0,
    rejected: 0,
    invoices380: 0,
    creditNotes381: 0,
    debitNotes383: 0,
    totalVatAed: 0,
  });

  // Filters
  const [docTypeFilter, setDocTypeFilter] = useState('ALL');
  const [ftaStatusFilter, setFtaStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Action states
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [transmittingId, setTransmittingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string; details?: string[]; fixUrl?: string } | null>(null);

  // Connector form state
  const [formProvider, setFormProvider] = useState('UAE_MOF_SANDBOX');
  const [formEnv, setFormEnv] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [formApiUrl, setFormApiUrl] = useState('');
  const [formAuthUrl, setFormAuthUrl] = useState('');
  const [formClientId, setFormClientId] = useState('');
  const [formClientSecret, setFormClientSecret] = useState('');
  const [formApiKey, setFormApiKey] = useState('');
  const [formParticipantId, setFormParticipantId] = useState('');
  const [formAutoTransmit, setFormAutoTransmit] = useState(false);
  const [savingConnector, setSavingConnector] = useState(false);
  const [testingConnector, setTestingConnector] = useState(false);
  const [rotatingSecret, setRotatingSecret] = useState(false);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (docTypeFilter !== 'ALL') qs.set('documentType', docTypeFilter);
      if (ftaStatusFilter !== 'ALL') qs.set('ftaStatus', ftaStatusFilter);
      if (search.trim()) qs.set('search', search.trim());

      const [connRes, txRes] = await Promise.all([
        fetch('/api/finance/peppol/connector', { cache: 'no-store' }),
        fetch(`/api/finance/peppol/transmissions?${qs.toString()}`, { cache: 'no-store' }),
      ]);

      if (connRes.ok) {
        const c = await connRes.json();
        setConnector(c.connector ?? null);
        setReadiness(c.readiness ?? null);
        setCatalog(c.catalog ?? []);
        if (c.connector) {
          setFormProvider(c.connector.provider);
          setFormEnv(c.connector.environment);
          setFormApiUrl(c.connector.apiBaseUrl ?? '');
          setFormAuthUrl(c.connector.authUrl ?? '');
          setFormClientId(c.connector.clientId ?? '');
          setFormParticipantId(c.connector.peppolParticipantId ?? c.readiness?.peppolEndpointId ?? '');
          setFormAutoTransmit(Boolean(c.connector.autoTransmitOnIssue));
        }
      }

      if (txRes.ok) {
        const t = await txRes.json();
        setTransmissions(t.transmissions ?? []);
        setDispatchQueue(t.dispatchQueue ?? []);
        if (t.summary) setSummary(t.summary);
      }
    } finally {
      setLoading(false);
    }
  }, [docTypeFilter, ftaStatusFilter, search]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSelectProvider = (providerId: string, env: 'SANDBOX' | 'PRODUCTION') => {
    setFormProvider(providerId);
    setFormEnv(env);
    const spec = catalog.find((p) => p.id === providerId);
    if (spec) {
      setFormApiUrl(env === 'PRODUCTION' ? spec.productionApiBaseUrl : spec.sandboxApiBaseUrl);
      setFormAuthUrl((env === 'PRODUCTION' ? spec.productionAuthUrl : spec.sandboxAuthUrl) ?? '');
    }
  };

  const handleSaveConnector = async () => {
    setSavingConnector(true);
    setBanner(null);
    try {
      const res = await fetch('/api/finance/peppol/connector', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: formProvider,
          environment: formEnv,
          apiBaseUrl: formApiUrl.trim() || undefined,
          authUrl: formAuthUrl.trim() || null,
          clientId: formClientId.trim() || null,
          clientSecret: formClientSecret.trim() || undefined,
          apiKey: formApiKey.trim() || undefined,
          peppolParticipantId: formParticipantId.trim() || null,
          autoTransmitOnIssue: formAutoTransmit,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: 'error', text: data.error || 'Failed to save ASP connector configuration.' });
      } else {
        setFormClientSecret('');
        setFormApiKey('');
        if (data.oneTimeWebhookSecret) {
          setRevealedWebhookSecret(data.oneTimeWebhookSecret);
        }
        setBanner({
          kind: 'success',
          text: `Saved ${formProvider} (${formEnv}) UAE MoF ASP connector.`,
        });
        await loadAll();
      }
    } finally {
      setSavingConnector(false);
    }
  };

  const handleTestConnector = async () => {
    setTestingConnector(true);
    setBanner(null);
    try {
      const res = await fetch('/api/finance/peppol/connector', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test' }),
      });
      const data = await res.json();
      if (data.health?.ok) {
        setBanner({
          kind: 'success',
          text: `ASP Health Check PASSED (${data.health.latencyMs}ms): ${data.health.message}`,
        });
      } else {
        setBanner({
          kind: 'error',
          text: data.health?.message || data.error || 'ASP connectivity test failed.',
        });
      }
      await loadAll();
    } finally {
      setTestingConnector(false);
    }
  };

  const handleRotateWebhookSecret = async () => {
    setRotatingSecret(true);
    setBanner(null);
    try {
      const res = await fetch('/api/finance/peppol/connector', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rotate-webhook-secret' }),
      });
      const data = await res.json();
      if (res.ok && data.oneTimeWebhookSecret) {
        setRevealedWebhookSecret(data.oneTimeWebhookSecret);
        setBanner({ kind: 'success', text: 'Rotated inbound ASP status webhook secret. Copy it now — it will not be shown again.' });
        await loadAll();
      } else {
        setBanner({ kind: 'error', text: data.error || 'Failed to rotate webhook secret.' });
      }
    } finally {
      setRotatingSecret(false);
    }
  };

  const handleSyncStatus = async (transmissionId: string) => {
    setSyncingId(transmissionId);
    setBanner(null);
    try {
      const res = await fetch(`/api/finance/peppol/transmissions/${encodeURIComponent(transmissionId)}/sync`, {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok) {
        setBanner({
          kind: data.ok ? 'success' : 'error',
          text: data.poll?.note || 'Synced FTA status from ASP.',
        });
        await loadAll();
      } else {
        setBanner({ kind: 'error', text: data.error || 'Failed to sync FTA status.' });
      }
    } finally {
      setSyncingId(null);
    }
  };

  const handleTransmitDoc = async (docId: string, docNumber: string) => {
    setTransmittingId(docId);
    setBanner(null);
    try {
      const res = await fetch(`/api/finance/invoices/${encodeURIComponent(docId)}/peppol-xml`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({
          kind: 'error',
          text: `${docNumber}: ${data.error || 'Peppol PINT-AE validation failed.'}`,
          details: Array.isArray(data.details) ? data.details : undefined,
          fixUrl: data.fixUrl,
        });
      } else {
        setBanner({
          kind: data.ok ? 'success' : 'error',
          text: `${docNumber} → ${data.ftaStatus} (${data.aspProvider}/${data.aspEnvironment})${data.ftaClearanceId ? ` · Clearance ${data.ftaClearanceId}` : ''}`,
        });
        setActiveTab('tracker');
        await loadAll();
      }
    } finally {
      setTransmittingId(null);
    }
  };

  const copyValue = (val: string, label: string) => {
    void navigator.clipboard.writeText(val);
    setCopiedText(label);
    setTimeout(() => setCopiedText(null), 2000);
  };

  const selectedSpec = catalog.find((p) => p.id === formProvider);
  const webhookFullUrl =
    typeof window !== 'undefined' && connector
      ? `${window.location.origin}${connector.webhookPath}`
      : connector?.webhookPath ?? '/api/finance/peppol/webhook/pagero';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-[var(--text-main)]">UAE Peppol PINT-AE E-Invoicing</h1>
            <span className="px-2.5 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">
              UBL 2.1 · urn:peppol:pint:billing-1@ae-1
            </span>
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-1">
            UAE MoF 5-Corner DCTCE clearance, certified ASP connectors (Pagero, Avalara, ClearTax, Sovos), Credit Notes (381), and live FTA TDDS status tracking.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="/api/finance/invoices/sample/peppol-xml?format=xml"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
          >
            <FileCode2 className="w-3.5 h-3.5 text-blue-400" /> Sample PINT-AE XML
          </a>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`rounded-xl border p-4 text-sm space-y-2 ${
            banner.kind === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-500'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              {banner.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <span className="font-medium">{banner.text}</span>
            </div>
            <button type="button" onClick={() => setBanner(null)} className="text-xs opacity-70 hover:opacity-100">
              Dismiss
            </button>
          </div>
          {banner.details && banner.details.length > 0 && (
            <ul className="list-disc pl-6 text-xs space-y-0.5">
              {banner.details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
          {banner.fixUrl && (
            <div>
              <Link
                href={banner.fixUrl}
                className="inline-flex items-center gap-1 text-xs font-semibold underline"
              >
                Open Company Profile to fix seller TRN / address <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
          )}
        </div>
      )}

      {/* UAE Seller Compliance Readiness + Active ASP Summary */}
      {readiness && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {readiness.ready ? (
                <ShieldCheck className="w-5 h-5 text-emerald-500" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-500" />
              )}
              <div>
                <div className="text-sm font-semibold text-[var(--text-main)]">
                  UAE Seller PINT-AE Readiness — {readiness.companyName}
                </div>
                <div className="text-xs text-[var(--text-muted)]">
                  Active ASP:{' '}
                  <span className="font-semibold text-[var(--text-main)]">
                    {connector?.displayName ?? 'UAE MoF Sandbox Simulator'}
                  </span>{' '}
                  · Environment:{' '}
                  <span
                    className={`font-semibold ${
                      connector?.environment === 'PRODUCTION' ? 'text-emerald-500' : 'text-amber-500'
                    }`}
                  >
                    {connector?.environment ?? 'SANDBOX'}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href="/admin/company-profile"
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
              >
                Edit TRN &amp; UAE Address
              </Link>
              <button
                type="button"
                onClick={() => setActiveTab('connector')}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                Configure MoF ASP
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {readiness.checks.map((chk) => (
              <div
                key={chk.key}
                className={`rounded-xl border px-3 py-2 text-xs ${
                  chk.ok
                    ? 'border-emerald-500/25 bg-emerald-500/5'
                    : 'border-amber-500/30 bg-amber-500/10'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-main)]">
                  {chk.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  )}
                  <span className="truncate">{chk.label}</span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)] truncate">{chk.value}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <StatGrid cols={5}>
        <KpiCard
          label="Transmitted Docs"
          value={summary.total}
          sub={`${summary.invoices380} Inv · ${summary.creditNotes381} CN · ${summary.debitNotes383} DN`}
          accent="slate"
        />
        <KpiCard
          label="FTA Cleared"
          value={summary.cleared}
          sub={fmtMoney(summary.totalVatAed) + ' VAT cleared'}
          accent="emerald"
        />
        <KpiCard
          label="Reported / Pending"
          value={summary.reported + summary.pending}
          sub={`${summary.reported} reported · ${summary.pending} pending`}
          accent="cyan"
        />
        <KpiCard
          label="Rejected / Errors"
          value={summary.rejected}
          sub="Requires correction & retry"
          accent="rose"
        />
        <KpiCard
          label="Ready to Dispatch"
          value={dispatchQueue.length}
          sub="Invoices & Credit Notes queued"
          accent="amber"
        />
      </StatGrid>

      {/* Main Tabs */}
      <div className="flex items-center gap-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-1 w-fit">
        {[
          { id: 'tracker' as const, label: `FTA Status Tracker (${summary.total})` },
          { id: 'queue' as const, label: `Ready to Dispatch (${dispatchQueue.length})` },
          { id: 'connector' as const, label: 'MoF ASP Connector Setup' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              activeTab === t.id
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: FTA STATUS TRACKER */}
      {activeTab === 'tracker' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice #, buyer, submission ID, FTA clearance ID..."
              className="w-full sm:w-80 px-3.5 py-2 text-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-main)]"
            />
            <select
              value={docTypeFilter}
              onChange={(e) => setDocTypeFilter(e.target.value)}
              className="px-3 py-2 text-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-main)]"
            >
              <option value="ALL">All Document Types</option>
              <option value="380">380 — Tax Invoices</option>
              <option value="381">381 — Credit Notes</option>
              <option value="383">383 — Debit Notes</option>
            </select>
            <select
              value={ftaStatusFilter}
              onChange={(e) => setFtaStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-main)]"
            >
              <option value="ALL">All FTA Statuses</option>
              <option value="CLEARED">CLEARED</option>
              <option value="REPORTED">REPORTED</option>
              <option value="PENDING">PENDING</option>
              <option value="REJECTED">REJECTED</option>
              <option value="ERROR">ERROR</option>
            </select>
          </div>

          {transmissions.length === 0 ? (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-12 text-center space-y-2">
              <p className="text-sm font-semibold text-[var(--text-main)]">No Peppol PINT-AE transmissions yet</p>
              <p className="text-xs text-[var(--text-muted)]">
                Switch to &ldquo;Ready to Dispatch&rdquo; to validate and transmit Tax Invoices (380) or Credit Notes (381) via your configured UAE MoF ASP.
              </p>
            </div>
          ) : (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] uppercase text-[10px] tracking-wider">
                    <th className="text-left px-4 py-3">Document</th>
                    <th className="text-left px-4 py-3">Buyer &amp; TRN</th>
                    <th className="text-right px-4 py-3">Total / VAT</th>
                    <th className="text-left px-4 py-3">ASP / Env</th>
                    <th className="text-left px-4 py-3">FTA Status &amp; Clearance ID</th>
                    <th className="text-left px-4 py-3">Transmitted</th>
                    <th className="text-right px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {transmissions.map((tx) => {
                    const isExpanded = expandedId === tx.id;
                    const history = Array.isArray(tx.status_history) ? tx.status_history : [];
                    return (
                      <React.Fragment key={tx.id}>
                        <tr className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]/40">
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => setExpandedId(isExpanded ? null : tx.id)}
                              className="text-left font-mono font-semibold text-[var(--text-main)] hover:text-emerald-500"
                            >
                              {tx.document_number}
                            </button>
                            <div className="flex items-center gap-1.5 mt-1">
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-500/15 text-blue-400">
                                {DOC_TYPE_LABEL[tx.document_type_code] ?? tx.document_type_code}
                              </span>
                              {tx.preceding_invoice_number && (
                                <span className="text-[10px] text-[var(--text-muted)]">
                                  Ref: {tx.preceding_invoice_number}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-[var(--text-main)]">{tx.buyer_name}</div>
                            <div className="font-mono text-[10px] text-[var(--text-muted)]">
                              {tx.buyer_trn ? `TRN ${tx.buyer_trn}` : 'B2C / Simplified'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="font-semibold text-[var(--text-main)]">
                              {fmtMoney(tx.total_amount, tx.currency)}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              VAT {fmtMoney(tx.vat_amount, tx.currency)}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-[var(--text-main)]">{tx.asp_provider}</div>
                            <div className="text-[10px] text-[var(--text-muted)]">{tx.asp_environment}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                FTA_BADGE[tx.fta_status] ?? FTA_BADGE.PENDING
                              }`}
                            >
                              {tx.fta_status}
                            </span>
                            {tx.fta_clearance_id && (
                              <div className="font-mono text-[10px] text-emerald-500 mt-1 truncate max-w-[200px]">
                                {tx.fta_clearance_id}
                              </div>
                            )}
                            {tx.error_details && (
                              <div className="text-[10px] text-rose-500 mt-1 max-w-[220px] truncate">
                                {tx.error_details}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[var(--text-muted)]">{fmtDateTime(tx.transmitted_at)}</td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={syncingId === tx.id}
                                onClick={() => void handleSyncStatus(tx.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25 disabled:opacity-50"
                                title="Sync live status from UAE MoF ASP"
                              >
                                <RefreshCw className={`w-3 h-3 ${syncingId === tx.id ? 'animate-spin' : ''}`} />
                                Sync
                              </button>
                              <a
                                href={`/api/finance/invoices/${encodeURIComponent(tx.source_id)}/peppol-xml?format=xml`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
                                title="Download UBL 2.1 PINT-AE XML"
                              >
                                <Download className="w-3 h-3" /> XML
                              </a>
                              <a
                                href={`/api/finance/invoices/${encodeURIComponent(tx.source_id)}/peppol-xml?format=xlsx`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
                                title="Download Audit Workbook XLSX"
                              >
                                <FileSpreadsheet className="w-3 h-3" /> XLSX
                              </a>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-[var(--bg-base)]/40 border-b border-[var(--border-subtle)]">
                            <td colSpan={7} className="px-5 py-4 space-y-3">
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
                                <div>
                                  <div className="text-[var(--text-muted)]">Submission ID / ASP Doc ID</div>
                                  <div className="font-mono text-[var(--text-main)]">{tx.submission_id}</div>
                                  <div className="font-mono text-[var(--text-muted)]">{tx.asp_document_id || '—'}</div>
                                </div>
                                <div>
                                  <div className="text-[var(--text-muted)]">UBL 2.1 XML SHA-256 Digest</div>
                                  <div className="font-mono text-[var(--text-main)] break-all">{tx.xml_sha256}</div>
                                </div>
                                <div>
                                  <div className="text-[var(--text-muted)]">FTA TLV Base64 QR (Tags 1–6)</div>
                                  <div className="font-mono text-[var(--text-main)] truncate">{tx.qr_code_base64 || '—'}</div>
                                </div>
                              </div>
                              {history.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    FTA / Peppol Status Timeline
                                  </div>
                                  <div className="space-y-1">
                                    {history.map((h, idx) => (
                                      <div
                                        key={idx}
                                        className="flex flex-wrap items-center gap-2 text-[11px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5"
                                      >
                                        <span className="font-mono text-[var(--text-muted)]">{fmtDateTime(h.at)}</span>
                                        <span className="font-semibold text-emerald-500">{h.ftaStatus}</span>
                                        <span className="text-[var(--text-muted)]">({h.peppolStatus})</span>
                                        <span className="text-[var(--text-main)]">{h.note}</span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: READY TO DISPATCH QUEUE */}
      {activeTab === 'queue' && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl overflow-x-auto">
          {dispatchQueue.length === 0 ? (
            <div className="p-12 text-center text-sm text-[var(--text-muted)]">
              All recent Finance Invoices and Credit Notes are cleared on Peppol PINT-AE.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] uppercase text-[10px] tracking-wider">
                  <th className="text-left px-4 py-3">Document #</th>
                  <th className="text-left px-4 py-3">Type</th>
                  <th className="text-left px-4 py-3">Buyer &amp; TRN</th>
                  <th className="text-right px-4 py-3">Total / VAT</th>
                  <th className="text-left px-4 py-3">Current Status</th>
                  <th className="text-right px-4 py-3">Dispatch</th>
                </tr>
              </thead>
              <tbody>
                {dispatchQueue.map((item) => (
                  <tr key={`${item.source_table}-${item.id}`} className="border-b border-[var(--border-subtle)] last:border-0">
                    <td className="px-4 py-3 font-mono font-semibold text-[var(--text-main)]">
                      {item.document_number}
                      {item.preceding_invoice_no && (
                        <div className="text-[10px] font-sans font-normal text-[var(--text-muted)]">
                          Preceding: {item.preceding_invoice_no}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-400 font-semibold text-[10px]">
                        {DOC_TYPE_LABEL[item.document_type_code] ?? item.document_type_code}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[var(--text-main)]">{item.buyer_name}</div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {item.buyer_trn || 'No TRN (B2C)'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="font-semibold text-[var(--text-main)]">
                        {fmtMoney(item.total_amount, item.currency)}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        VAT {fmtMoney(item.vat_amount, item.currency)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          item.latest_fta_status
                            ? FTA_BADGE[item.latest_fta_status] ?? FTA_BADGE.PENDING
                            : 'bg-slate-500/15 text-[var(--text-muted)] border-slate-500/30'
                        }`}
                      >
                        {item.latest_fta_status ?? 'NOT_TRANSMITTED'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <a
                          href={`/api/finance/invoices/${encodeURIComponent(item.id)}/peppol-xml?format=xml`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
                        >
                          XML
                        </a>
                        <button
                          type="button"
                          disabled={transmittingId === item.id}
                          onClick={() => void handleTransmitDoc(item.id, item.document_number)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
                        >
                          <Send className="w-3 h-3" />
                          {transmittingId === item.id ? 'Transmitting...' : 'Transmit PINT-AE'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* TAB 3: CERTIFIED UAE MoF ASP CONNECTOR SETUP */}
      {activeTab === 'connector' && (
        <div className="space-y-6">
          {/* Provider Selector Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {catalog.map((spec) => {
              const selected = formProvider === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  onClick={() => handleSelectProvider(spec.id, formEnv)}
                  className={`text-left rounded-2xl border p-4 transition-all space-y-2 ${
                    selected
                      ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/40'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-emerald-500/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sm text-[var(--text-main)]">{spec.name}</span>
                    {selected && <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />}
                  </div>
                  <div className="text-[10px] font-semibold text-emerald-500">{spec.accreditationBadge}</div>
                  <p className="text-xs text-[var(--text-muted)] leading-relaxed">{spec.description}</p>
                </button>
              );
            })}
          </div>

          {/* Configuration Form */}
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div className="flex items-center gap-2">
                <Settings2 className="w-5 h-5 text-emerald-500" />
                <div>
                  <h2 className="text-base font-bold text-[var(--text-main)]">
                    {selectedSpec?.name ?? formProvider} Configuration
                  </h2>
                  <p className="text-xs text-[var(--text-muted)]">{selectedSpec?.docsHint}</p>
                </div>
              </div>
              <div className="flex items-center gap-1 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-xl p-1">
                {(['SANDBOX', 'PRODUCTION'] as const).map((env) => (
                  <button
                    key={env}
                    type="button"
                    onClick={() => handleSelectProvider(formProvider, env)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      formEnv === env
                        ? env === 'PRODUCTION'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-amber-500 text-black'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {env}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">ASP Submission API URL (HTTPS)</label>
                <input
                  type="url"
                  value={formApiUrl}
                  onChange={(e) => setFormApiUrl(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">OAuth2 Token URL (Optional)</label>
                <input
                  type="url"
                  value={formAuthUrl}
                  onChange={(e) => setFormAuthUrl(e.target.value)}
                  placeholder="https://auth-test.pageroonline.com/oauth2/token"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">
                  Peppol Participant ID (<code className="font-mono">0235:&lt;TRN&gt;</code>)
                </label>
                <input
                  type="text"
                  value={formParticipantId}
                  onChange={(e) => setFormParticipantId(e.target.value)}
                  placeholder={readiness?.trn ? `0235:${readiness.trn}` : '0235:100123456700003'}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">ASP Client ID / Entity ID</label>
                <input
                  type="text"
                  value={formClientId}
                  onChange={(e) => setFormClientId(e.target.value)}
                  placeholder="Client ID from Pagero / Avalara portal"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">
                  OAuth2 Client Secret (AES-256-GCM Encrypted){' '}
                  {connector?.hasClientSecret && (
                    <span className="ml-1 text-emerald-500 font-semibold">· Saved</span>
                  )}
                </label>
                <input
                  type="password"
                  value={formClientSecret}
                  onChange={(e) => setFormClientSecret(e.target.value)}
                  placeholder={connector?.hasClientSecret ? '•••••••• (leave blank to preserve)' : 'Enter Client Secret'}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-muted)] mb-1">
                  Bearer / ASP API Key (AES-256-GCM Encrypted){' '}
                  {connector?.hasApiKey && (
                    <span className="ml-1 text-emerald-500 font-semibold">· Saved</span>
                  )}
                </label>
                <input
                  type="password"
                  value={formApiKey}
                  onChange={(e) => setFormApiKey(e.target.value)}
                  placeholder={connector?.hasApiKey ? '•••••••• (leave blank to preserve)' : 'Enter API Key (Avalara / ClearTax / Custom)'}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[var(--text-main)]"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-[var(--text-main)] cursor-pointer">
              <input
                type="checkbox"
                checked={formAutoTransmit}
                onChange={(e) => setFormAutoTransmit(e.target.checked)}
                className="rounded border-[var(--border-subtle)]"
              />
              Auto-transmit PINT-AE documents to ASP upon invoice / credit note finalization
            </label>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                disabled={savingConnector}
                onClick={() => void handleSaveConnector()}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs disabled:opacity-50"
              >
                {savingConnector ? 'Saving...' : 'Save ASP Connector'}
              </button>
              <button
                type="button"
                disabled={testingConnector}
                onClick={() => void handleTestConnector()}
                className="px-4 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] font-semibold text-xs disabled:opacity-50"
              >
                {testingConnector ? 'Testing Connection...' : 'Test Live ASP Handshake'}
              </button>
              {connector?.lastHealthCheckAt && (
                <span className="text-xs text-[var(--text-muted)]">
                  Last check ({connector.lastHealthStatus}): {connector.lastHealthMessage}
                </span>
              )}
            </div>
          </div>

          {/* Inbound ASP Status Webhook Callback Card */}
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-blue-400" />
                <div>
                  <h3 className="text-sm font-bold text-[var(--text-main)]">
                    Inbound ASP FTA Status Webhook Callback
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Configure this URL in your ASP portal so asynchronous FTA TDDS clearance &amp; rejection callbacks update Fleet360 in real time.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={rotatingSecret}
                onClick={() => void handleRotateWebhookSecret()}
                className="px-3.5 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              >
                {rotatingSecret ? 'Rotating...' : connector?.webhookSecretPrefix ? 'Rotate Webhook Secret' : 'Generate Webhook Secret'}
              </button>
            </div>

            <div className="flex items-center gap-2 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-xl px-3.5 py-2.5 text-xs font-mono">
              <span className="text-emerald-500 font-bold">POST</span>
              <span className="flex-1 truncate text-[var(--text-main)]">{webhookFullUrl}</span>
              <button
                type="button"
                onClick={() => copyValue(webhookFullUrl, 'url')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px]"
              >
                <Copy className="w-3 h-3" /> {copiedText === 'url' ? 'Copied' : 'Copy URL'}
              </button>
            </div>

            {connector?.webhookSecretPrefix && !revealedWebhookSecret && (
              <div className="text-xs text-[var(--text-muted)]">
                Active Webhook Secret Prefix:{' '}
                <code className="font-mono text-[var(--text-main)]">{connector.webhookSecretPrefix}••••••</code>{' '}
                (pass via <code className="font-mono">X-Peppol-Webhook-Key</code> header)
              </div>
            )}

            {revealedWebhookSecret && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2 text-xs">
                <div className="font-semibold text-amber-500">
                  One-Time Webhook Secret — Copy &amp; Store Now (shown once)
                </div>
                <div className="flex items-center gap-2 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 font-mono">
                  <span className="flex-1 break-all text-[var(--text-main)]">{revealedWebhookSecret}</span>
                  <button
                    type="button"
                    onClick={() => copyValue(revealedWebhookSecret, 'secret')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-500 text-black font-semibold shrink-0"
                  >
                    <Copy className="w-3 h-3" /> {copiedText === 'secret' ? 'Copied' : 'Copy Secret'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
