'use client';

import React, { useRef, useState } from 'react';
import { Building2, Download, MapPin, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import {
  ONBOARDING_EDITION_BY_ID,
  parseDepartmentsCsv,
  parseSitesCsv,
  sampleDepartmentsCsvForEdition,
  sampleSitesCsvForEdition,
  type OnboardingDepartmentRow,
  type OnboardingEditionId,
  type OnboardingSiteRow,
} from '@/lib/onboarding/templates';

interface DepartmentsSitesCsvStepProps {
  editionId: OnboardingEditionId;
  departments: OnboardingDepartmentRow[];
  sites: OnboardingSiteRow[];
  onChangeDepartments: (rows: OnboardingDepartmentRow[]) => void;
  onChangeSites: (rows: OnboardingSiteRow[]) => void;
}

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function DepartmentsSitesCsvStep({
  editionId,
  departments,
  sites,
  onChangeDepartments,
  onChangeSites,
}: DepartmentsSitesCsvStepProps) {
  const deptFileRef = useRef<HTMLInputElement | null>(null);
  const siteFileRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<'departments' | 'sites'>('departments');
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptCode, setNewDeptCode] = useState('');
  const [deptCsvNotice, setDeptCsvNotice] = useState<string | null>(null);

  const [newSiteCustomer, setNewSiteCustomer] = useState('');
  const [newSiteName, setNewSiteName] = useState('');
  const [newSiteCity, setNewSiteCity] = useState('Dubai');
  const [newSiteAddress, setNewSiteAddress] = useState('');
  const [newSiteContact, setNewSiteContact] = useState('');
  const [newSiteMobile, setNewSiteMobile] = useState('');
  const [siteCsvNotice, setSiteCsvNotice] = useState<string | null>(null);

  const editionTemplate = ONBOARDING_EDITION_BY_ID[editionId];

  const handleLoadEditionStarter = () => {
    onChangeDepartments([...editionTemplate.starterDepartments]);
    onChangeSites([...editionTemplate.starterSites]);
    setDeptCsvNotice(`Loaded ${editionTemplate.starterDepartments.length} starter departments for ${editionTemplate.shortName}.`);
    setSiteCsvNotice(`Loaded ${editionTemplate.starterSites.length} sample sites for ${editionTemplate.shortName}.`);
  };

  const handleDeptCsvFile = async (file: File) => {
    const text = await file.text();
    const { rows, errors } = parseDepartmentsCsv(text);
    const merged = [...departments];
    const seen = new Set(merged.map((d) => d.name.toLowerCase()));
    let added = 0;
    for (const r of rows) {
      if (!seen.has(r.name.toLowerCase())) {
        seen.add(r.name.toLowerCase());
        merged.push(r);
        added++;
      }
    }
    onChangeDepartments(merged);
    setDeptCsvNotice(
      `Imported ${added} department${added === 1 ? '' : 's'} from ${file.name}` +
        (errors.length ? ` (${errors.length} skipped)` : '.'),
    );
  };

  const handleSitesCsvFile = async (file: File) => {
    const text = await file.text();
    const { rows, errors } = parseSitesCsv(text);
    const merged = [...sites];
    const seen = new Set(merged.map((s) => `${s.customerName.toLowerCase()}::${s.siteName.toLowerCase()}`));
    let added = 0;
    for (const r of rows) {
      const k = `${r.customerName.toLowerCase()}::${r.siteName.toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(r);
        added++;
      }
    }
    onChangeSites(merged);
    setSiteCsvNotice(
      `Imported ${added} site${added === 1 ? '' : 's'} from ${file.name}` +
        (errors.length ? ` (${errors.length} skipped)` : '.'),
    );
  };

  const addDepartment = () => {
    const name = newDeptName.trim();
    if (!name) return;
    if (departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) return;
    const code =
      newDeptCode.trim().toUpperCase() ||
      name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 14);
    onChangeDepartments([...departments, { name, code }]);
    setNewDeptName('');
    setNewDeptCode('');
  };

  const addSite = () => {
    const siteName = newSiteName.trim();
    if (!siteName) return;
    const customerName = newSiteCustomer.trim() || 'Primary Account';
    const siteCode = siteName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 14);
    onChangeSites([
      ...sites,
      {
        customerName,
        siteName,
        siteCode,
        address: newSiteAddress.trim(),
        city: newSiteCity.trim() || 'Dubai',
        contactPerson: newSiteContact.trim(),
        contactMobile: newSiteMobile.trim(),
        contactEmail: '',
      },
    ]);
    setNewSiteName('');
    setNewSiteAddress('');
    setNewSiteContact('');
    setNewSiteMobile('');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">Departments &amp; Sites CSV Import</h2>
          <p className="text-slate-400 mt-1 text-sm">
            Import your organizational departments and customer entities/sites via CSV, or apply your{' '}
            <strong className="text-slate-200">{editionTemplate.shortName}</strong> starter template in 1 click. (Optional — you can also edit later.)
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadEditionStarter}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-400/40 text-indigo-200 text-xs font-semibold transition"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Load {editionTemplate.badge} Template
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-2 border-b border-white/10 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('departments')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
            activeTab === 'departments'
              ? 'bg-blue-600 text-white'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          Departments ({departments.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('sites')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
            activeTab === 'sites'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <MapPin className="w-3.5 h-3.5" />
          Customers &amp; Sites ({sites.length})
        </button>
      </div>

      {activeTab === 'departments' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-slate-800/70 border border-white/10">
            <div className="text-xs text-slate-300">
              CSV columns: <code className="font-mono text-blue-300">name,code</code>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={deptFileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleDeptCsvFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => downloadCsv(`fleet360-departments-${editionId}.csv`, sampleDepartmentsCsvForEdition(editionId))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-white/10 text-xs text-slate-300"
              >
                <Download className="w-3.5 h-3.5" /> Sample CSV
              </button>
              <button
                type="button"
                onClick={() => deptFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
              >
                <Upload className="w-3.5 h-3.5" /> Upload CSV
              </button>
            </div>
          </div>

          {deptCsvNotice && (
            <div className="px-3.5 py-2 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-300">
              {deptCsvNotice}
            </div>
          )}

          {/* Quick inline add */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <input
              type="text"
              value={newDeptName}
              onChange={(e) => setNewDeptName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addDepartment())}
              placeholder="Department name (e.g. Fleet Operations)"
              className="sm:col-span-7 px-3.5 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <input
              type="text"
              value={newDeptCode}
              onChange={(e) => setNewDeptCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addDepartment())}
              placeholder="Code (e.g. OPS)"
              className="sm:col-span-3 px-3.5 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs font-mono text-white placeholder-slate-500"
            />
            <button
              type="button"
              onClick={addDepartment}
              className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-white"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>

          {/* Preview list */}
          <div className="rounded-xl border border-white/10 overflow-hidden bg-slate-950/40">
            {departments.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No departments queued yet. Click <strong>Load {editionTemplate.badge} Template</strong> or upload a CSV.
              </div>
            ) : (
              <div className="divide-y divide-white/5 max-h-56 overflow-y-auto">
                {departments.map((d, idx) => (
                  <div key={`${d.name}-${idx}`} className="px-4 py-2.5 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="px-2 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 font-mono text-[10px] text-blue-300">
                        {d.code || 'DEPT'}
                      </span>
                      <span className="text-white font-medium truncate">{d.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeDepartments(departments.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-rose-400 p-1"
                      aria-label={`Remove ${d.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-slate-800/70 border border-white/10">
            <div className="text-xs text-slate-300">
              CSV columns: <code className="font-mono text-emerald-300">customer_name,site_name,site_code,address,city,contact_person,contact_mobile</code>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={siteFileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleSitesCsvFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => downloadCsv(`fleet360-sites-${editionId}.csv`, sampleSitesCsvForEdition(editionId))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-white/10 text-xs text-slate-300"
              >
                <Download className="w-3.5 h-3.5" /> Sample CSV
              </button>
              <button
                type="button"
                onClick={() => siteFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
              >
                <Upload className="w-3.5 h-3.5" /> Upload CSV
              </button>
            </div>
          </div>

          {siteCsvNotice && (
            <div className="px-3.5 py-2 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-300">
              {siteCsvNotice}
            </div>
          )}

          {/* Quick inline add site */}
          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <input
              type="text"
              value={newSiteCustomer}
              onChange={(e) => setNewSiteCustomer(e.target.value)}
              placeholder="Customer name *"
              className="sm:col-span-2 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <input
              type="text"
              value={newSiteName}
              onChange={(e) => setNewSiteName(e.target.value)}
              placeholder="Entity / Site name *"
              className="sm:col-span-2 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <input
              type="text"
              value={newSiteCity}
              onChange={(e) => setNewSiteCity(e.target.value)}
              placeholder="City / Emirate"
              className="sm:col-span-1 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <button
              type="button"
              onClick={addSite}
              className="sm:col-span-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-white"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
            <input
              type="text"
              value={newSiteAddress}
              onChange={(e) => setNewSiteAddress(e.target.value)}
              placeholder="Site address (optional)"
              className="sm:col-span-3 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <input
              type="text"
              value={newSiteContact}
              onChange={(e) => setNewSiteContact(e.target.value)}
              placeholder="Contact person"
              className="sm:col-span-2 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
            <input
              type="text"
              value={newSiteMobile}
              onChange={(e) => setNewSiteMobile(e.target.value)}
              placeholder="+971 50..."
              className="sm:col-span-1 px-3 py-2 bg-slate-800 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
            />
          </div>

          {/* Sites preview */}
          <div className="rounded-xl border border-white/10 overflow-hidden bg-slate-950/40">
            {sites.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No customer entities or sites queued yet. Upload a CSV or click <strong>Load {editionTemplate.badge} Template</strong>.
              </div>
            ) : (
              <div className="divide-y divide-white/5 max-h-56 overflow-y-auto">
                {sites.map((s, idx) => (
                  <div key={`${s.customerName}-${s.siteName}-${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-emerald-300">{s.customerName}</span>
                        <span className="text-slate-500">→</span>
                        <span className="text-white font-medium truncate">{s.siteName}</span>
                        <span className="font-mono text-[10px] text-slate-400">({s.city})</span>
                      </div>
                      {(s.address || s.contactPerson) && (
                        <div className="text-[11px] text-slate-400 truncate mt-0.5">
                          {[s.address, s.contactPerson, s.contactMobile].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeSites(sites.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-rose-400 p-1 shrink-0"
                      aria-label={`Remove ${s.siteName}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
