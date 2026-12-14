'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Plug,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  Play,
  Trash2,
  Power,
  Link2,
  Unlink,
  Plus,
  ShieldCheck,
  AlertTriangle,
  CloudDownload,
  Loader2,
  X,
  CheckCircle2,
  Radio,
  Cpu,
  Search,
  Sparkles,
} from 'lucide-react';
import type { TelematicsProviderId, TelematicsProviderMeta } from '@/lib/telematics/provider-adapters';

interface ConnectorItem {
  id: string;
  tenantId: string;
  provider: TelematicsProviderId;
  providerCode: string;
  displayName: string;
  keyPrefix: string;
  ingestionMode: 'WEBHOOK' | 'API_POLL' | 'HYBRID';
  apiBaseUrl: string | null;
  hasPullCredentials: boolean;
  isActive: boolean;
  lastIngestedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  totalPingsIngested: number;
  createdBy: string | null;
  createdAt: string;
  webhookPath: string;
}

interface DeviceMappingItem {
  id: string;
  connectorId: string | null;
  provider: TelematicsProviderId;
  externalDeviceId: string;
  externalLabel: string | null;
  vehicleId: string | null;
  vehicleCode: string | null;
  licensePlate: string | null;
  vehicleMakeModel: string | null;
  mappingStatus: 'MAPPED' | 'UNMAPPED' | 'IGNORED';
  lastLat: number | null;
  lastLng: number | null;
  lastSpeedKmh: number | null;
  lastOdometerKm: number | null;
  lastFuelPct: number | null;
  lastIgnition: boolean | null;
  lastSeenAt: string | null;
  pingCount: number;
}

interface FleetVehicleOption {
  id: string;
  vehicleCode: string | null;
  licensePlate: string | null;
  make: string | null;
  model: string | null;
  deviceId: string | null;
  status: string | null;
}

interface RevealedKeyState {
  provider: TelematicsProviderId;
  displayName: string;
  rawApiKey: string;
  webhookUrl: string;
  curlExample: string;
  isRotation?: boolean;
}

interface TurnkeyConnectorsPanelProps {
  onDevicesUpdated?: () => void;
}

const PROVIDER_ACCENTS: Record<
  TelematicsProviderId,
  { badge: string; border: string; dot: string; shortLabel: string }
> = {
  teltonika: {
    badge: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    border: 'border-sky-500/30',
    dot: 'bg-sky-500',
    shortLabel: 'TELTONIKA',
  },
  ruptela: {
    badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    border: 'border-emerald-500/30',
    dot: 'bg-emerald-500',
    shortLabel: 'RUPTELA',
  },
  wialon: {
    badge: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
    border: 'border-indigo-500/30',
    dot: 'bg-indigo-500',
    shortLabel: 'WIALON',
  },
  geotab: {
    badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    border: 'border-amber-500/30',
    dot: 'bg-amber-500',
    shortLabel: 'GEOTAB',
  },
  samsara: {
    badge: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
    border: 'border-violet-500/30',
    dot: 'bg-violet-500',
    shortLabel: 'SAMSARA',
  },
};

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs)) return '—';
  const sec = Math.max(0, Math.floor(diffMs / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function vehicleLabel(v: FleetVehicleOption): string {
  const main = v.vehicleCode || v.licensePlate || v.id.slice(0, 8);
  const sub = [v.licensePlate && v.vehicleCode ? v.licensePlate : null, v.make, v.model]
    .filter(Boolean)
    .join(' ');
  return sub ? `${main} · ${sub}` : main;
}

export default function TurnkeyConnectorsPanel({ onDevicesUpdated }: TurnkeyConnectorsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<TelematicsProviderMeta[]>([]);
  const [connectors, setConnectors] = useState<ConnectorItem[]>([]);
  const [mappings, setMappings] = useState<DeviceMappingItem[]>([]);
  const [vehicles, setVehicles] = useState<FleetVehicleOption[]>([]);
  const [origin, setOrigin] = useState('');

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [revealedKey, setRevealedKey] = useState<RevealedKeyState | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Pull API setup drawer modal state
  const [setupModalProvider, setSetupModalProvider] = useState<TelematicsProviderMeta | null>(null);
  const [setupDisplayName, setSetupDisplayName] = useState('');
  const [setupApiBaseUrl, setSetupApiBaseUrl] = useState('');
  const [setupCredentials, setSetupCredentials] = useState<Record<string, string>>({});

  // Test ping target vehicle selector per connector
  const [testTargetVehicleByConnector, setTestTargetVehicleByConnector] = useState<Record<string, string>>({});

  // Mapping workbench filters + manual add form
  const [mappingFilter, setMappingFilter] = useState<'ALL' | 'UNMAPPED' | 'MAPPED' | 'IGNORED'>('ALL');
  const [mappingSearch, setMappingSearch] = useState('');
  const [pendingVehicleByMapping, setPendingVehicleByMapping] = useState<Record<string, string>>({});

  const [showAddMapping, setShowAddMapping] = useState(false);
  const [newMapProvider, setNewMapProvider] = useState<TelematicsProviderId>('teltonika');
  const [newMapExtId, setNewMapExtId] = useState('');
  const [newMapLabel, setNewMapLabel] = useState('');
  const [newMapVehicleId, setNewMapVehicleId] = useState('');

  const loadData = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch('/api/telematics/connectors', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to load telematics connectors.' });
        return;
      }
      setProviders(data.providers || []);
      setConnectors(data.connectors || []);
      setMappings(data.mappings || []);
      setVehicles(data.vehicles || []);
      setOrigin(data.origin || (typeof window !== 'undefined' ? window.location.origin : ''));
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Network error loading connectors.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData(true);
  }, [loadData]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedField(key);
    setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 2000);
  };

  const handleOneClickConnect = async (provider: TelematicsProviderMeta) => {
    setBusyKey(`create:${provider.id}`);
    setBanner(null);
    try {
      const res = await fetch('/api/telematics/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.id,
          displayName: `${provider.name} Production`,
          ingestionMode: 'WEBHOOK',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || `Failed to connect ${provider.name}.` });
        return;
      }
      setRevealedKey({
        provider: provider.id,
        displayName: data.connector.displayName,
        rawApiKey: data.rawApiKey,
        webhookUrl: data.webhookUrl,
        curlExample: data.curlExample,
      });
      setBanner({
        type: 'success',
        text: `${provider.name} connector created with a dedicated SHA-256 API key. Copy your key below.`,
      });
      await loadData(false);
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Connection failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const openPullSetupModal = (provider: TelematicsProviderMeta) => {
    setSetupModalProvider(provider);
    setSetupDisplayName(`${provider.name} Live Feed`);
    setSetupApiBaseUrl(provider.defaultApiBaseUrl || '');
    setSetupCredentials({});
  };

  const handleCreateWithCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setupModalProvider) return;
    setBusyKey(`modal:${setupModalProvider.id}`);
    setBanner(null);
    try {
      const res = await fetch('/api/telematics/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: setupModalProvider.id,
          displayName: setupDisplayName.trim() || `${setupModalProvider.name} Live Feed`,
          ingestionMode: 'HYBRID',
          apiBaseUrl: setupApiBaseUrl.trim() || null,
          apiCredentials: setupCredentials,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to save connector.' });
        return;
      }
      setRevealedKey({
        provider: setupModalProvider.id,
        displayName: data.connector.displayName,
        rawApiKey: data.rawApiKey,
        webhookUrl: data.webhookUrl,
        curlExample: data.curlExample,
      });
      setSetupModalProvider(null);
      setBanner({
        type: 'success',
        text: `${setupModalProvider.name} hybrid connector configured (AES-256-GCM credentials + webhook key issued).`,
      });
      await loadData(false);
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Failed to create connector.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRotateKey = async (c: ConnectorItem) => {
    if (!confirm(`Rotate API key for "${c.displayName}"? The previous key will stop working immediately.`)) {
      return;
    }
    setBusyKey(`rotate:${c.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/telematics/connectors/${c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rotate-key' }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Key rotation failed.' });
        return;
      }
      const webhookUrl = `${origin}${c.webhookPath}`;
      setRevealedKey({
        provider: c.provider,
        displayName: c.displayName,
        rawApiKey: data.rawApiKey,
        webhookUrl,
        curlExample: `curl -X POST "${webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Telematics-Key: ${data.rawApiKey}" \\\n  -d '{}'`,
        isRotation: true,
      });
      setBanner({ type: 'success', text: `API key rotated for ${c.displayName}. Update your gateway header.` });
      await loadData(false);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestPing = async (c: ConnectorItem) => {
    setBusyKey(`test:${c.id}`);
    setBanner(null);
    try {
      const vehicleId = testTargetVehicleByConnector[c.id] || undefined;
      const res = await fetch(`/api/telematics/connectors/${c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test-ping', vehicleId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Live test ping failed.' });
        return;
      }
      const processed = data.ingestResult?.processed ?? 0;
      const discovered = data.autoDiscoveredCount ?? 0;
      setBanner({
        type: 'success',
        text: `${c.providerCode} certified test ping ingested (${processed} vehicle GPS update${processed === 1 ? '' : 's'}, ${discovered} newly discovered device${discovered === 1 ? '' : 's'}).`,
      });
      await loadData(false);
      onDevicesUpdated?.();
    } finally {
      setBusyKey(null);
    }
  };

  const handlePullSync = async (c: ConnectorItem) => {
    setBusyKey(`sync:${c.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/telematics/connectors/${c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pull-sync' }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Outbound pull sync failed.' });
        await loadData(false);
        return;
      }
      setBanner({
        type: 'success',
        text: `${c.providerCode} live pull sync completed: ${data.ingestResult?.totalReceived ?? 0} telemetry records fetched (${data.mappedCount ?? 0} mapped to fleet).`,
      });
      await loadData(false);
      onDevicesUpdated?.();
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleActive = async (c: ConnectorItem) => {
    setBusyKey(`toggle:${c.id}`);
    try {
      const res = await fetch(`/api/telematics/connectors/${c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !c.isActive }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to update connector state.' });
        return;
      }
      await loadData(false);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteConnector = async (c: ConnectorItem) => {
    if (!confirm(`Delete connector "${c.displayName}"? Its API key will be revoked immediately.`)) {
      return;
    }
    setBusyKey(`del:${c.id}`);
    try {
      const res = await fetch(`/api/telematics/connectors/${c.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to delete connector.' });
        return;
      }
      setBanner({ type: 'success', text: `Connector "${c.displayName}" revoked and removed.` });
      await loadData(false);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveMapping = async (
    mapping: DeviceMappingItem,
    nextVehicleId: string | null,
    nextStatus?: 'MAPPED' | 'UNMAPPED' | 'IGNORED',
  ) => {
    setBusyKey(`map:${mapping.id}`);
    setBanner(null);
    try {
      const res = await fetch('/api/telematics/connectors/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: mapping.provider,
          externalDeviceId: mapping.externalDeviceId,
          externalLabel: mapping.externalLabel,
          connectorId: mapping.connectorId,
          vehicleId: nextVehicleId,
          mappingStatus: nextStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to update vehicle mapping.' });
        return;
      }
      setBanner({
        type: 'success',
        text: nextVehicleId
          ? `Paired ${mapping.provider.toUpperCase()} device ${mapping.externalDeviceId} to fleet vehicle.`
          : `Updated mapping status for ${mapping.externalDeviceId}.`,
      });
      await loadData(false);
      onDevicesUpdated?.();
    } finally {
      setBusyKey(null);
    }
  };

  const handleManualAddMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMapExtId.trim()) return;
    setBusyKey('map:manual');
    setBanner(null);
    try {
      const res = await fetch('/api/telematics/connectors/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: newMapProvider,
          externalDeviceId: newMapExtId.trim(),
          externalLabel: newMapLabel.trim() || null,
          vehicleId: newMapVehicleId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'error', text: data.error || 'Failed to map external device.' });
        return;
      }
      setNewMapExtId('');
      setNewMapLabel('');
      setNewMapVehicleId('');
      setShowAddMapping(false);
      setBanner({ type: 'success', text: `External device ${data.mapping.externalDeviceId} mapped successfully.` });
      await loadData(false);
      onDevicesUpdated?.();
    } finally {
      setBusyKey(null);
    }
  };

  const filteredMappings = mappings.filter((m) => {
    if (mappingFilter !== 'ALL' && m.mappingStatus !== mappingFilter) return false;
    if (!mappingSearch.trim()) return true;
    const q = mappingSearch.trim().toLowerCase();
    return (
      m.externalDeviceId.toLowerCase().includes(q) ||
      (m.externalLabel || '').toLowerCase().includes(q) ||
      m.provider.toLowerCase().includes(q) ||
      (m.vehicleCode || '').toLowerCase().includes(q) ||
      (m.licensePlate || '').toLowerCase().includes(q)
    );
  });

  const mappedCount = mappings.filter((m) => m.mappingStatus === 'MAPPED').length;
  const unmappedCount = mappings.filter((m) => m.mappingStatus === 'UNMAPPED').length;

  if (loading) {
    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-12 flex items-center justify-center gap-3 text-sm text-[var(--text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin text-cyan-500" />
        Loading certified telematics connectors &amp; live device mappings…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Status Banner */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-medium ${
            banner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            onClick={() => setBanner(null)}
            className="opacity-70 hover:opacity-100 p-1"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* One-Time API Key Reveal Card */}
      {revealedKey && (
        <div className="rounded-2xl border-2 border-cyan-500/50 bg-[var(--bg-surface)] p-5 shadow-lg space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-cyan-500" />
                <h3 className="text-base font-bold text-[var(--text-main)]">
                  {revealedKey.isRotation ? 'Rotated' : 'New'} {revealedKey.displayName} API Credential
                </h3>
                <span className="px-2 py-0.5 text-[10px] font-bold uppercase rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  Shown Once Only
                </span>
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-1">
                Fleet360 stores only a SHA-256 hash of this key. Copy it into your {revealedKey.provider.toUpperCase()} webhook header now.
              </p>
            </div>
            <button
              onClick={() => setRevealedKey(null)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"
            >
              Done &amp; Hide Key
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
                  1. Certified Webhook URL
                </span>
                <button
                  onClick={() => copyText('url', revealedKey.webhookUrl)}
                  className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400 font-semibold hover:underline"
                >
                  {copiedField === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'url' ? 'Copied' : 'Copy URL'}
                </button>
              </div>
              <code className="block font-mono text-[var(--text-main)] break-all">
                {revealedKey.webhookUrl}
              </code>
            </div>

            <div className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
                  2. X-Telematics-Key Secret
                </span>
                <button
                  onClick={() => copyText('key', revealedKey.rawApiKey)}
                  className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400 font-semibold hover:underline"
                >
                  {copiedField === 'key' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'key' ? 'Copied' : 'Copy Key'}
                </button>
              </div>
              <code className="block font-mono font-bold text-emerald-700 dark:text-emerald-300 break-all">
                {revealedKey.rawApiKey}
              </code>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
                3. Ready-to-Run cURL Verification
              </span>
              <button
                onClick={() => copyText('curl', revealedKey.curlExample)}
                className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400 font-semibold hover:underline"
              >
                {copiedField === 'curl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedField === 'curl' ? 'Copied cURL' : 'Copy cURL'}
              </button>
            </div>
            <pre className="font-mono text-[11px] text-[var(--text-main)] overflow-x-auto whitespace-pre-wrap break-all">
              {revealedKey.curlExample}
            </pre>
          </div>
        </div>
      )}

      {/* Section 1: 5 Certified Telematics Providers Catalog */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[var(--text-main)] flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-500" />
              Certified Turnkey Telematics Connectors (5 Providers)
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              1-click tenant-isolated API key provisioning &amp; native payload adapters for Teltonika, Ruptela, Wialon, Geotab, and Samsara.
            </p>
          </div>
          <button
            onClick={() => loadData(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-main)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Status
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
          {providers.map((p) => {
            const accent = PROVIDER_ACCENTS[p.id];
            const activeForProvider = connectors.filter((c) => c.provider === p.id && c.isActive);
            const isCreating = busyKey === `create:${p.id}`;

            return (
              <div
                key={p.id}
                className={`rounded-2xl border bg-[var(--bg-surface)] p-4 flex flex-col justify-between gap-4 shadow-sm transition hover:shadow-md ${
                  activeForProvider.length > 0 ? accent.border : 'border-[var(--border-subtle)]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${accent.badge}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${accent.dot}`} />
                      {accent.shortLabel}
                    </span>
                    {activeForProvider.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {activeForProvider.length} Live
                      </span>
                    ) : (
                      <span className="text-[10px] font-medium text-[var(--text-faint)]">Ready</span>
                    )}
                  </div>

                  <div>
                    <h3 className="text-sm font-bold text-[var(--text-main)]">{p.name}</h3>
                    <p className="text-[11px] text-[var(--text-muted)] mt-1 leading-relaxed">
                      {p.tagline}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span className="px-2 py-0.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[10px] font-mono text-[var(--text-muted)]">
                      {p.protocol}
                    </span>
                    {p.supportsApiPoll && (
                      <span className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-[10px] font-semibold text-cyan-700 dark:text-cyan-300">
                        + Live Pull Sync
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    onClick={() => handleOneClickConnect(p)}
                    disabled={isCreating}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
                  >
                    {isCreating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plug className="w-3.5 h-3.5" />
                    )}
                    {isCreating ? 'Provisioning…' : '1-Click Connect'}
                  </button>

                  {p.supportsApiPoll && (
                    <button
                      onClick={() => openPullSetupModal(p)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-main)] text-[11px] font-semibold transition"
                    >
                      <CloudDownload className="w-3.5 h-3.5 text-cyan-500" />
                      Setup API Pull Sync
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 2: Active Tenant Connectors */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-sm">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-cyan-500" />
              Active Tenant Connectors ({connectors.length})
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              Per-tenant SHA-256 webhook keys &amp; outbound sync credentials. Run a 1-click Live Test Ping to verify parsing and auto-discover vehicles.
            </p>
          </div>
        </div>

        {connectors.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Radio className="w-8 h-8 mx-auto text-[var(--text-faint)]" />
            <p className="text-sm font-semibold text-[var(--text-main)]">No telematics connectors provisioned yet</p>
            <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
              Click <strong>&ldquo;1-Click Connect&rdquo;</strong> on Teltonika, Ruptela, Wialon, Geotab, or Samsara above to generate a dedicated tenant webhook URL and API key.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {connectors.map((c) => {
              const accent = PROVIDER_ACCENTS[c.provider];
              const fullWebhookUrl = `${origin}${c.webhookPath}`;
              return (
                <div key={c.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${accent.badge}`}>
                        {c.providerCode}
                      </span>
                      <span className="text-sm font-bold text-[var(--text-main)] truncate">
                        {c.displayName}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          c.isActive
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-500/15 text-[var(--text-muted)] border-[var(--border-subtle)]'
                        }`}
                      >
                        {c.isActive ? 'ACTIVE' : 'PAUSED'}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[10px] font-mono text-[var(--text-muted)]">
                        Key: {c.keyPrefix}…
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-muted)]">
                        {c.ingestionMode}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
                      <button
                        onClick={() => copyText(`wh:${c.id}`, fullWebhookUrl)}
                        className="inline-flex items-center gap-1 font-mono text-cyan-700 dark:text-cyan-400 hover:underline"
                        title="Copy webhook endpoint URL"
                      >
                        {copiedField === `wh:${c.id}` ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        POST {c.webhookPath}
                      </button>
                      <span>
                        Pings: <strong className="text-[var(--text-main)]">{c.totalPingsIngested.toLocaleString()}</strong>
                      </span>
                      <span>
                        Last Ingest: <strong className="text-[var(--text-main)]">{formatRelativeTime(c.lastIngestedAt)}</strong>
                      </span>
                      {c.hasPullCredentials && (
                        <span>
                          Last Pull: <strong className="text-[var(--text-main)]">{formatRelativeTime(c.lastSyncedAt)}</strong>
                        </span>
                      )}
                    </div>

                    {c.lastError && (
                      <div className="inline-flex items-center gap-1.5 text-[11px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 px-2.5 py-1 rounded-lg">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate max-w-xl">{c.lastError}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      value={testTargetVehicleByConnector[c.id] || ''}
                      onChange={(e) =>
                        setTestTargetVehicleByConnector((prev) => ({
                          ...prev,
                          [c.id]: e.target.value,
                        }))
                      }
                      aria-label={`Select target vehicle for ${c.displayName} test ping`}
                      className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-main)] max-w-[180px]"
                    >
                      <option value="">Auto-discover device</option>
                      {vehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {vehicleLabel(v)}
                        </option>
                      ))}
                    </select>

                    <button
                      onClick={() => handleTestPing(c)}
                      disabled={busyKey === `test:${c.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
                    >
                      {busyKey === `test:${c.id}` ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      Test Live Ping
                    </button>

                    {c.hasPullCredentials && (
                      <button
                        onClick={() => handlePullSync(c)}
                        disabled={busyKey === `sync:${c.id}`}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
                      >
                        {busyKey === `sync:${c.id}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CloudDownload className="w-3.5 h-3.5" />
                        )}
                        Pull Sync
                      </button>
                    )}

                    <button
                      onClick={() => handleRotateKey(c)}
                      disabled={busyKey === `rotate:${c.id}`}
                      title="Rotate API Key"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-main)] text-xs font-semibold"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busyKey === `rotate:${c.id}` ? 'animate-spin' : ''}`} />
                      Rotate
                    </button>

                    <button
                      onClick={() => handleToggleActive(c)}
                      disabled={busyKey === `toggle:${c.id}`}
                      title={c.isActive ? 'Pause connector' : 'Resume connector'}
                      className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)] hover:text-[var(--text-main)]"
                    >
                      <Power className={`w-3.5 h-3.5 ${c.isActive ? 'text-emerald-500' : 'text-slate-400'}`} />
                    </button>

                    <button
                      onClick={() => handleDeleteConnector(c)}
                      disabled={busyKey === `del:${c.id}`}
                      title="Delete connector"
                      className="p-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 3: Live Vehicle Mapping Workbench */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-sm">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-main)] flex items-center gap-2">
              <Link2 className="w-4 h-4 text-cyan-500" />
              Live Vehicle Mapping Workbench ({mappings.length})
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              Every device sending pings via Teltonika, Ruptela, Wialon, Geotab, or Samsara is auto-discovered here. Pair to a Fleet360 vehicle in 1 click.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              {mappedCount} Mapped
            </span>
            <span className="px-2.5 py-1 rounded-full font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
              {unmappedCount} Unmapped
            </span>
            <button
              onClick={() => setShowAddMapping((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold shadow-sm transition"
            >
              <Plus className="w-3.5 h-3.5" />
              Map External Device
            </button>
          </div>
        </div>

        {/* Inline Manual Device Mapping Bar */}
        {showAddMapping && (
          <form
            onSubmit={handleManualAddMapping}
            className="px-5 py-4 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)] grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">Provider</label>
              <select
                value={newMapProvider}
                onChange={(e) => setNewMapProvider(e.target.value as TelematicsProviderId)}
                className="w-full px-3 py-2 rounded-xl text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]"
              >
                <option value="teltonika">Teltonika</option>
                <option value="ruptela">Ruptela</option>
                <option value="wialon">Wialon</option>
                <option value="geotab">Geotab</option>
                <option value="samsara">Samsara</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
                External Device ID / IMEI *
              </label>
              <input
                type="text"
                required
                value={newMapExtId}
                onChange={(e) => setNewMapExtId(e.target.value)}
                placeholder="e.g. 864201047281920 or b123"
                className="w-full px-3 py-2 rounded-xl text-xs font-mono bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
                Label / Unit Name
              </label>
              <input
                type="text"
                value={newMapLabel}
                onChange={(e) => setNewMapLabel(e.target.value)}
                placeholder="Optional label"
                className="w-full px-3 py-2 rounded-xl text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
                Target Fleet360 Vehicle
              </label>
              <select
                value={newMapVehicleId}
                onChange={(e) => setNewMapVehicleId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]"
              >
                <option value="">— Leave Unmapped —</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {vehicleLabel(v)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busyKey === 'map:manual'}
                className="flex-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
              >
                Save Mapping
              </button>
              <button
                type="button"
                onClick={() => setShowAddMapping(false)}
                className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Filter & Search Bar */}
        <div className="px-5 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-canvas)]/50">
          <div className="flex items-center gap-1.5">
            {(['ALL', 'UNMAPPED', 'MAPPED', 'IGNORED'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setMappingFilter(tab)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  mappingFilter === tab
                    ? 'bg-cyan-600 text-white'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface)]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={mappingSearch}
              onChange={(e) => setMappingSearch(e.target.value)}
              placeholder="Search IMEI, label, vehicle, plate…"
              className="w-full pl-8 pr-3 py-1.5 rounded-xl text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]"
            />
          </div>
        </div>

        {/* Mappings Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-canvas)] text-[var(--text-muted)] uppercase tracking-wider font-semibold border-b border-[var(--border-subtle)]">
              <tr>
                <th className="p-3.5">Provider &amp; External ID</th>
                <th className="p-3.5">Live Telemetry Snapshot</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5">Paired Fleet360 Vehicle</th>
                <th className="p-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredMappings.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-10 text-center text-[var(--text-muted)]">
                    <Cpu className="w-6 h-6 mx-auto mb-2 text-[var(--text-faint)]" />
                    No external telematics devices discovered yet. Click <strong>&ldquo;Test Live Ping&rdquo;</strong> on a connector above or point your gateway to your webhook URL.
                  </td>
                </tr>
              ) : (
                filteredMappings.map((m) => {
                  const accent = PROVIDER_ACCENTS[m.provider];
                  const selectedVeh =
                    pendingVehicleByMapping[m.id] !== undefined
                      ? pendingVehicleByMapping[m.id]
                      : m.vehicleId || '';
                  const isDirty = selectedVeh !== (m.vehicleId || '');
                  const isBusy = busyKey === `map:${m.id}`;

                  return (
                    <tr key={m.id} className="hover:bg-[var(--bg-surface-hover)] transition">
                      <td className="p-3.5">
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${accent.badge}`}>
                            {accent.shortLabel}
                          </span>
                          <span className="font-mono font-bold text-[var(--text-main)]">
                            {m.externalDeviceId}
                          </span>
                        </div>
                        {m.externalLabel && (
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            Observed: {m.externalLabel}
                          </div>
                        )}
                      </td>

                      <td className="p-3.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {m.lastLat !== null && m.lastLng !== null ? (
                          <div className="space-y-0.5">
                            <div className="text-[var(--text-main)] font-semibold">
                              {m.lastLat.toFixed(4)}, {m.lastLng.toFixed(4)} · {Math.round(m.lastSpeedKmh ?? 0)} km/h
                            </div>
                            <div className="text-[10px]">
                              {m.lastOdometerKm !== null ? `${Math.round(m.lastOdometerKm).toLocaleString()} km` : '—'}
                              {m.lastFuelPct !== null ? ` · Fuel ${Math.round(m.lastFuelPct)}%` : ''}
                              {` · ${m.pingCount.toLocaleString()} pings · ${formatRelativeTime(m.lastSeenAt)}`}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[var(--text-faint)]">Awaiting first ping…</span>
                        )}
                      </td>

                      <td className="p-3.5">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            m.mappingStatus === 'MAPPED'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                              : m.mappingStatus === 'UNMAPPED'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                : 'bg-slate-500/15 text-[var(--text-muted)] border-[var(--border-subtle)]'
                          }`}
                        >
                          {m.mappingStatus}
                        </span>
                      </td>

                      <td className="p-3.5">
                        <select
                          value={selectedVeh}
                          onChange={(e) =>
                            setPendingVehicleByMapping((prev) => ({
                              ...prev,
                              [m.id]: e.target.value,
                            }))
                          }
                          aria-label={`Select Fleet360 vehicle for ${m.externalDeviceId}`}
                          className="w-full max-w-[240px] px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                        >
                          <option value="">— Unmapped —</option>
                          {vehicles.map((v) => (
                            <option key={v.id} value={v.id}>
                              {vehicleLabel(v)}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="p-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleSaveMapping(m, selectedVeh || null)}
                            disabled={isBusy || (!isDirty && Boolean(m.vehicleId))}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition disabled:opacity-40 ${
                              isDirty
                                ? 'bg-cyan-600 hover:bg-cyan-500 text-white shadow-sm'
                                : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-main)]'
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Link2 className="w-3.5 h-3.5" />
                            )}
                            {isDirty ? 'Save Pair' : 'Paired'}
                          </button>

                          {m.vehicleId && (
                            <button
                              onClick={() => {
                                setPendingVehicleByMapping((prev) => ({ ...prev, [m.id]: '' }));
                                void handleSaveMapping(m, null, 'UNMAPPED');
                              }}
                              disabled={isBusy}
                              title="Unmap vehicle"
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-rose-500/10 hover:text-rose-600 text-[var(--text-muted)]"
                            >
                              <Unlink className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal: Setup Outbound API Pull Sync (Wialon / Geotab / Samsara) */}
      {setupModalProvider && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[var(--text-main)]">
                  Connect {setupModalProvider.name} (Webhook + Live Pull Sync)
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Outbound API tokens are encrypted at rest with AES-256-GCM and restricted to official {setupModalProvider.name} HTTPS hosts.
                </p>
              </div>
              <button
                onClick={() => setSetupModalProvider(null)}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateWithCredentials} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[var(--text-main)] mb-1">
                  Connector Display Name
                </label>
                <input
                  type="text"
                  required
                  value={setupDisplayName}
                  onChange={(e) => setSetupDisplayName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl text-xs bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                />
              </div>

              {setupModalProvider.allowedApiHosts.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-[var(--text-main)] mb-1">
                    Certified API Host (HTTPS)
                  </label>
                  <select
                    value={setupApiBaseUrl}
                    onChange={(e) => setSetupApiBaseUrl(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                  >
                    {setupModalProvider.allowedApiHosts.map((host) => (
                      <option key={host} value={`https://${host}`}>
                        https://{host}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {setupModalProvider.credentialFields.map((field) => (
                <div key={field.key}>
                  <label className="block text-xs font-semibold text-[var(--text-main)] mb-1">
                    {field.label}
                  </label>
                  <input
                    type={field.secret ? 'password' : 'text'}
                    value={setupCredentials[field.key] || ''}
                    onChange={(e) =>
                      setSetupCredentials((prev) => ({
                        ...prev,
                        [field.key]: e.target.value,
                      }))
                    }
                    placeholder={field.placeholder}
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-main)]"
                  />
                </div>
              ))}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setSetupModalProvider(null)}
                  className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyKey === `modal:${setupModalProvider.id}`}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
                >
                  {busyKey === `modal:${setupModalProvider.id}` ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  Save &amp; Issue API Key
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
