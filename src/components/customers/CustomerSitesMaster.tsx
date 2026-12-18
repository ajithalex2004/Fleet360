'use client';

/**
 * Entities / Sites Master — unified CRUD screen for `customer_sites`, shared
 * by Customer Management (`/customer-mgmt/sites`) and Field Service Management
 * (`/service-tickets/sites`).
 *
 * Supports filtering by customer, searching across site/customer/address/contact,
 * pinning coordinates on Google Maps (`GoogleMapPickerModal`), activating /
 * deactivating sites, and soft-deleting sites without breaking historical
 * service requests.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  ChevronLeft,
  ExternalLink,
  MapPin,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-theme';
import SmartDataGrid, { type KpiTile, type SmartDataGridColumn } from '@/components/ui/SmartDataGrid';
import {
  CheckboxField,
  FormAlert,
  FormField,
  FormFooter,
  FormPanel,
  FormSection,
  PrimaryButton,
  SecondaryButton,
  SelectInput,
  TextInput,
} from '@/components/ui/form-kit';
import GoogleMapPickerModal, { type PickedLocation } from '@/components/logistics/GoogleMapPickerModal';

export interface SiteMasterRecord {
  id: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  name: string;
  code: string | null;
  address: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  contactPerson: string | null;
  contactMobile: string | null;
  contactEmail: string | null;
  isActive: boolean;
  assetCount: number;
  requestCount: number;
  createdAt: string;
  updatedAt: string;
}

interface CustomerOption {
  id: string;
  code: string;
  name: string;
  contactPerson: string | null;
  contactPhone: string | null;
  address?: string | null;
  city?: string | null;
}

interface SiteFormState {
  customerId: string;
  name: string;
  code: string;
  address: string;
  city: string;
  latitude: string;
  longitude: string;
  contactPerson: string;
  contactMobile: string;
  contactEmail: string;
  isActive: boolean;
}

const emptySiteForm = (customerId = ''): SiteFormState => ({
  customerId,
  name: '',
  code: '',
  address: '',
  city: '',
  latitude: '',
  longitude: '',
  contactPerson: '',
  contactMobile: '',
  contactEmail: '',
  isActive: true,
});

export function CustomerSitesMaster({
  apiBase,
  backHref,
  backLabel,
  accent = 'cyan',
}: {
  /** `/api/customers/sites` or `/api/service-tickets/sites` */
  apiBase: string;
  backHref: string;
  backLabel: string;
  accent?: 'cyan' | 'violet' | 'blue';
}) {
  const [sites, setSites] = useState<SiteMasterRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [customerFilter, setCustomerFilter] = useState('');
  const [showInactive, setShowInactive] = useState(true);

  const [editing, setEditing] = useState<SiteMasterRecord | 'new' | null>(null);
  const [form, setForm] = useState<SiteFormState>(() => emptySiteForm());
  const [pickingMap, setPickingMap] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}?includeInactive=1`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error ?? 'Failed to load entities / sites');
      }
      setSites(Array.isArray(data.sites) ? data.sites : []);
      setCustomers(Array.isArray(data.customers) ? data.customers : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load entities / sites');
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredRows = useMemo(() => {
    return sites.filter((s) => {
      if (customerFilter && s.customerId !== customerFilter) return false;
      if (!showInactive && !s.isActive) return false;
      return true;
    });
  }, [sites, customerFilter, showInactive]);

  const kpis = useMemo<KpiTile[]>(() => {
    const activeCount = sites.filter((s) => s.isActive).length;
    const pinnedCount = sites.filter((s) => s.latitude != null && s.longitude != null).length;
    const customerSet = new Set(sites.map((s) => s.customerId));
    return [
      { label: 'Total Entities / Sites', value: sites.length, tone: 'blue' },
      { label: 'Active Sites', value: activeCount, tone: 'emerald' },
      { label: 'Pinned on Google Maps', value: pinnedCount, tone: 'violet' },
      { label: 'Customers with Sites', value: customerSet.size, tone: 'amber' },
    ];
  }, [sites]);

  const openCreate = () => {
    const defaultCust = customerFilter || (customers.length === 1 ? customers[0].id : '');
    const selectedCust = customers.find((c) => c.id === defaultCust);
    setForm({
      ...emptySiteForm(defaultCust),
      contactPerson: selectedCust?.contactPerson ?? '',
      contactMobile: selectedCust?.contactPhone ?? '',
      city: selectedCust?.city ?? '',
    });
    setModalError(null);
    setEditing('new');
  };

  const openEdit = useCallback((site: SiteMasterRecord) => {
    setForm({
      customerId: site.customerId,
      name: site.name,
      code: site.code ?? '',
      address: site.address ?? '',
      city: site.city ?? '',
      latitude: site.latitude != null ? String(site.latitude) : '',
      longitude: site.longitude != null ? String(site.longitude) : '',
      contactPerson: site.contactPerson ?? '',
      contactMobile: site.contactMobile ?? '',
      contactEmail: site.contactEmail ?? '',
      isActive: site.isActive,
    });
    setModalError(null);
    setEditing(site);
  }, []);

  const handleCustomerChangeInModal = (nextCustomerId: string) => {
    const cust = customers.find((c) => c.id === nextCustomerId);
    setForm((prev) => ({
      ...prev,
      customerId: nextCustomerId,
      contactPerson: prev.contactPerson || cust?.contactPerson || '',
      contactMobile: prev.contactMobile || cust?.contactPhone || '',
      city: prev.city || cust?.city || '',
    }));
  };

  const handleSave = async () => {
    setModalError(null);
    if (!form.customerId) {
      setModalError('Select a customer.');
      return;
    }
    if (!form.name.trim()) {
      setModalError('Entity / site name is required.');
      return;
    }
    setSaving(true);
    try {
      const isNew = editing === 'new';
      const url = isNew ? apiBase : `${apiBase}/${(editing as SiteMasterRecord).id}`;
      const method = isNew ? 'POST' : 'PATCH';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: form.customerId,
          name: form.name.trim(),
          code: form.code.trim() || null,
          address: form.address.trim() || null,
          city: form.city.trim() || null,
          latitude: form.latitude.trim() !== '' ? Number(form.latitude) : null,
          longitude: form.longitude.trim() !== '' ? Number(form.longitude) : null,
          contactPerson: form.contactPerson.trim() || null,
          contactMobile: form.contactMobile.trim() || null,
          contactEmail: form.contactEmail.trim() || null,
          isActive: form.isActive,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setModalError(data?.error ?? 'Could not save entity / site');
        return;
      }
      setEditing(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = useCallback(
    async (site: SiteMasterRecord) => {
      if (
        !window.confirm(
          `Delete entity / site "${site.name}" (${site.customerName})?\n\nExisting historical requests linked to this site will remain intact.`,
        )
      ) {
        return;
      }
      setError(null);
      const res = await fetch(`${apiBase}/${site.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? 'Failed to delete entity / site');
        return;
      }
      await load();
    },
    [apiBase, load],
  );

  const columns = useMemo<SmartDataGridColumn<SiteMasterRecord>[]>(
    () => [
      {
        key: 'customer',
        header: 'Customer',
        filter: 'select',
        accessor: (s) => `${s.customerName} (${s.customerCode})`,
        render: (s) => (
          <div>
            <div className="text-xs font-semibold text-[var(--text-main)]">{s.customerName}</div>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">{s.customerCode}</div>
          </div>
        ),
      },
      {
        key: 'site',
        header: 'Entity / Site',
        accessor: (s) => `${s.name} ${s.code ?? ''}`.trim(),
        render: (s) => (
          <div>
            <div className="text-xs font-semibold text-[var(--text-main)]">{s.name}</div>
            {s.code && <div className="font-mono text-[11px] text-[var(--text-muted)]">{s.code}</div>}
          </div>
        ),
      },
      {
        key: 'address',
        header: 'Site Address & City',
        accessor: (s) => [s.address, s.city].filter(Boolean).join(', '),
        render: (s) => (
          <span className="text-xs text-[var(--text-main)]">
            {[s.address, s.city].filter(Boolean).join(', ') || '—'}
          </span>
        ),
      },
      {
        key: 'map',
        header: 'Google Maps Pin',
        accessor: (s) =>
          s.latitude != null && s.longitude != null
            ? `${s.latitude.toFixed(5)}, ${s.longitude.toFixed(5)}`
            : 'Not pinned',
        render: (s) =>
          s.latitude != null && s.longitude != null ? (
            <a
              href={`https://www.google.com/maps?q=${s.latitude},${s.longitude}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-blue-500 hover:underline"
            >
              <MapPin className="w-3 h-3 shrink-0" />
              {s.latitude.toFixed(4)}, {s.longitude.toFixed(4)}
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">Not pinned</span>
          ),
      },
      {
        key: 'contact',
        header: 'Contact Person & Mobile',
        accessor: (s) => [s.contactPerson, s.contactMobile, s.contactEmail].filter(Boolean).join(' '),
        render: (s) => (
          <div>
            <div className="text-xs font-medium text-[var(--text-main)]">{s.contactPerson || '—'}</div>
            {s.contactMobile && (
              <div className="font-mono text-[11px] text-[var(--text-muted)]">{s.contactMobile}</div>
            )}
          </div>
        ),
      },
      {
        key: 'usage',
        header: 'Assets / Requests',
        align: 'center',
        filter: false,
        accessor: (s) => s.assetCount + s.requestCount,
        render: (s) => (
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {s.assetCount} assets · {s.requestCount} requests
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        filter: 'select',
        accessor: (s) => (s.isActive ? 'Active' : 'Inactive'),
        render: (s) => (
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              s.isActive
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border-emerald-500/30'
                : 'bg-slate-500/10 text-[var(--text-muted)] border-[var(--border-subtle)]'
            }`}
          >
            {s.isActive ? 'Active' : 'Inactive'}
          </span>
        ),
      },
      {
        key: 'actions',
        header: '',
        filter: false,
        sortable: false,
        render: (s) => (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            <SecondaryButton icon={Pencil} onClick={() => openEdit(s)} title={`Edit ${s.name}`}>
              Edit
            </SecondaryButton>
            <SecondaryButton
              icon={Trash2}
              onClick={() => void handleDelete(s)}
              title={`Delete ${s.name}`}
              className="hover:text-rose-500"
            >
              Delete
            </SecondaryButton>
          </div>
        ),
      },
    ],
    [openEdit, handleDelete],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Entities / Sites Master"
        subtitle="Manage customer branches, facilities, buildings, site contacts, and Google Maps pins used across Field Service Requests & AMCs."
        icon={MapPin}
        accent={accent}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={backHref}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> {backLabel}
            </Link>
            <PrimaryButton icon={Plus} onClick={openCreate} disabled={customers.length === 0}>
              Add entity / site
            </PrimaryButton>
          </div>
        }
      />

      {error && <FormAlert>{error}</FormAlert>}

      {!loading && customers.length === 0 && (
        <FormAlert tone="info">
          Add at least one customer in{' '}
          <Link href="/customer-mgmt" className="underline font-semibold">
            Customer Management
          </Link>{' '}
          before creating entities / sites.
        </FormAlert>
      )}

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="w-full sm:w-80">
          <SelectInput
            value={customerFilter}
            onChange={(e) => setCustomerFilter(e.target.value)}
            aria-label="Filter by customer"
          >
            <option value="">All customers ({customers.length})</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.code})
              </option>
            ))}
          </SelectInput>
        </div>
        <CheckboxField
          label="Show inactive sites"
          checked={showInactive}
          onChange={setShowInactive}
        />
      </div>

      <SmartDataGrid<SiteMasterRecord>
        rows={filteredRows}
        columns={columns}
        getRowId={(s) => s.id}
        onRowClick={(s) => openEdit(s)}
        loading={loading}
        kpis={kpis}
        emptyMessage={
          customerFilter
            ? 'No entities / sites registered for this customer yet — click "Add entity / site".'
            : 'No entities / sites registered yet — click "Add entity / site" to create the first one.'
        }
        toolbar={{
          title: 'Customer Entities & Sites',
          exportName: 'customer-entities-sites',
        }}
      />

      {/* Add / Edit Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editing === 'new' ? 'Add entity / site' : `Edit ${editing.name}`}
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <FormPanel
              title={editing === 'new' ? 'Add Entity / Site' : `Edit Entity / Site — ${editing.name}`}
              subtitle="Auto-loads into Field Service Requests (Web & Customer Portal) when this customer is selected."
              icon={Building2}
              actions={
                <SecondaryButton icon={X} onClick={() => setEditing(null)}>
                  Close
                </SecondaryButton>
              }
            >
              {modalError && <FormAlert>{modalError}</FormAlert>}

              <FormSection title="Customer & site identity" icon={Building2} columns={2}>
                <FormField label="Customer" required span="full">
                  <SelectInput
                    value={form.customerId}
                    onChange={(e) => handleCustomerChangeInModal(e.target.value)}
                    aria-label="Site customer"
                  >
                    <option value="">— Select a customer —</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.code})
                      </option>
                    ))}
                  </SelectInput>
                </FormField>
                <FormField label="Entity / site name" required>
                  <TextInput
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Burjeel Medical City — Main Campus"
                    autoFocus
                  />
                </FormField>
                <FormField label="Site code" hint="Optional reference code">
                  <TextInput
                    value={form.code}
                    onChange={(e) => setForm((p) => ({ ...p, code: e.target.value }))}
                    placeholder="e.g. BMC-AUH-01"
                    className="font-mono"
                  />
                </FormField>
              </FormSection>

              <FormSection title="Location & Google Maps pin" icon={MapPin} columns={2}>
                <FormField label="Site address" span="full">
                  <TextInput
                    value={form.address}
                    onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                    placeholder="Street, building, industrial zone…"
                  />
                </FormField>
                <FormField label="City">
                  <TextInput
                    value={form.city}
                    onChange={(e) => setForm((p) => ({ ...p, city: e.target.value }))}
                    placeholder="e.g. Abu Dhabi"
                  />
                </FormField>
                <FormField
                  label="Google Maps location"
                  hint={
                    form.latitude && form.longitude
                      ? `Pinned: ${Number(form.latitude).toFixed(5)}, ${Number(form.longitude).toFixed(5)}`
                      : 'Search or drop a pin on Google Maps'
                  }
                >
                  <div className="flex items-center gap-2">
                    <SecondaryButton icon={MapPin} onClick={() => setPickingMap(true)}>
                      {form.latitude ? 'Change pin' : 'Tag on map'}
                    </SecondaryButton>
                    {form.latitude && (
                      <SecondaryButton
                        onClick={() => setForm((p) => ({ ...p, latitude: '', longitude: '' }))}
                      >
                        Clear pin
                      </SecondaryButton>
                    )}
                  </div>
                </FormField>
              </FormSection>

              <FormSection title="Site contact & status" columns={2}>
                <FormField label="Contact person">
                  <TextInput
                    value={form.contactPerson}
                    onChange={(e) => setForm((p) => ({ ...p, contactPerson: e.target.value }))}
                    placeholder="On-site facility manager"
                  />
                </FormField>
                <FormField label="Mobile number">
                  <TextInput
                    value={form.contactMobile}
                    onChange={(e) => setForm((p) => ({ ...p, contactMobile: e.target.value }))}
                    placeholder="+971 5x xxx xxxx"
                  />
                </FormField>
                <FormField label="Contact email" span="full">
                  <TextInput
                    type="email"
                    value={form.contactEmail}
                    onChange={(e) => setForm((p) => ({ ...p, contactEmail: e.target.value }))}
                    placeholder="facilities@customer.ae"
                  />
                </FormField>
                <div className="md:col-span-full">
                  <CheckboxField
                    label="Active (available for selection on new Field Service Requests)"
                    checked={form.isActive}
                    onChange={(v) => setForm((p) => ({ ...p, isActive: v }))}
                  />
                </div>
              </FormSection>

              <FormFooter
                secondary={
                  <SecondaryButton onClick={() => setEditing(null)}>Cancel</SecondaryButton>
                }
              >
                <PrimaryButton
                  icon={editing === 'new' ? Plus : Pencil}
                  busy={saving}
                  onClick={() => void handleSave()}
                >
                  {editing === 'new' ? 'Create entity / site' : 'Save changes'}
                </PrimaryButton>
              </FormFooter>
            </FormPanel>
          </div>

          <GoogleMapPickerModal
            open={pickingMap}
            title="Tag the entity / site on Google Maps"
            initial={
              form.latitude && form.longitude
                ? {
                    lat: Number(form.latitude),
                    lng: Number(form.longitude),
                    label: form.address || form.name || undefined,
                  }
                : null
            }
            initialSearchQuery={
              !form.latitude
                ? [form.address, form.city, form.name].filter(Boolean).join(', ') || undefined
                : undefined
            }
            onClose={() => setPickingMap(false)}
            onPick={(loc: PickedLocation) => {
              setPickingMap(false);
              setForm((p) => ({
                ...p,
                latitude: String(loc.lat),
                longitude: String(loc.lng),
                address: p.address || loc.address,
                name: p.name || loc.name,
              }));
            }}
          />
        </div>
      )}
    </div>
  );
}
