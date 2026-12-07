'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Eye,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  CHECKLIST_ITEM_TYPES,
  CHECKLIST_TYPES,
  type ChecklistItemDef,
  type ChecklistItemType,
  type ChecklistType,
  type FsmChecklistTemplate,
} from '@/lib/service-tickets/dispatch';

const TYPE_LABELS: Record<ChecklistType, string> = {
  PRE_WORK_SAFETY: 'Pre-Work Safety / HSE',
  JOB_SOP: 'Job Execution SOP',
  QA_INSPECTION: 'QA / Post-Work Inspection',
  HANDOVER: 'Customer Handover',
};

const TYPE_BADGE: Record<ChecklistType, string> = {
  PRE_WORK_SAFETY: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  JOB_SOP: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  QA_INSPECTION: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  HANDOVER: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
};

const ITEM_TYPE_LABEL: Record<ChecklistItemType, string> = {
  BOOL: 'Pass / Fail',
  NUMBER: 'Numeric Reading',
  TEXT: 'Text Observation',
  PHOTO: 'Photo Proof',
};

interface DraftTemplate {
  id: string | null;
  code: string;
  name: string;
  checklistType: ChecklistType;
  serviceTypeKey: string;
  isMandatory: boolean;
  isActive: boolean;
  items: ChecklistItemDef[];
}

function makeEmptyDraft(): DraftTemplate {
  return {
    id: null,
    code: '',
    name: '',
    checklistType: 'JOB_SOP',
    serviceTypeKey: '',
    isMandatory: true,
    isActive: true,
    items: [
      { id: 'item_1', label: 'PPE verified & site work area isolated', type: 'BOOL', required: true, failOnFalse: true },
    ],
  };
}

export default function ChecklistTemplateBuilderPage() {
  const [templates, setTemplates] = useState<FsmChecklistTemplate[]>([]);
  const [serviceTypes, setServiceTypes] = useState<Array<{ key: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'ALL' | ChecklistType>('ALL');
  const [draft, setDraft] = useState<DraftTemplate>(makeEmptyDraft);
  const [showPreview, setShowPreview] = useState(false);
  const [previewVals, setPreviewVals] = useState<Record<string, boolean | string>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [tplRes, cfgRes] = await Promise.all([
        fetch('/api/service-tickets/checklists/templates', { cache: 'no-store' }),
        fetch('/api/service-tickets/form-fields', { cache: 'no-store' }).catch(() => null),
      ]);
      const tplJson = await tplRes.json().catch(() => ({}));
      if (tplRes.ok && Array.isArray(tplJson.templates)) {
        const list = tplJson.templates as FsmChecklistTemplate[];
        setTemplates(list);
      }
      if (cfgRes && cfgRes.ok) {
        const cfgJson = await cfgRes.json().catch(() => ({}));
        const rawTypes = cfgJson.typeConfigByType as Record<string, { name?: string }> | undefined;
        if (rawTypes && typeof rawTypes === 'object') {
          setServiceTypes(
            Object.entries(rawTypes)
              .map(([key, v]) => ({ key, name: v?.name || key }))
              .sort((a, b) => a.name.localeCompare(b.name))
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (filterType !== 'ALL' && t.checklistType !== filterType) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.code.toLowerCase().includes(q) ||
        (t.serviceTypeKey ?? '').toLowerCase().includes(q)
      );
    });
  }, [templates, search, filterType]);

  const selectTemplate = (tpl: FsmChecklistTemplate) => {
    setDraft({
      id: tpl.id,
      code: tpl.code,
      name: tpl.name,
      checklistType: tpl.checklistType,
      serviceTypeKey: tpl.serviceTypeKey ?? '',
      isMandatory: tpl.isMandatory,
      isActive: tpl.isActive,
      items: tpl.items.map((it) => ({ ...it })),
    });
    setPreviewVals({});
    setNotice(null);
  };

  const cloneTemplate = (tpl: FsmChecklistTemplate) => {
    setDraft({
      id: null,
      code: `${tpl.code}_COPY`,
      name: `${tpl.name} (Copy)`,
      checklistType: tpl.checklistType,
      serviceTypeKey: tpl.serviceTypeKey ?? '',
      isMandatory: tpl.isMandatory,
      isActive: true,
      items: tpl.items.map((it) => ({ ...it })),
    });
    setNotice({ kind: 'ok', text: `Cloned "${tpl.name}" into editor — click Save Template to create.` });
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    setNotice(null);
    try {
      const res = await fetch('/api/service-tickets/checklists/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seedDefaults: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      await loadData();
      setNotice({ kind: 'ok', text: 'Seeded standard FSM safety, SOP & handover checklist templates.' });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Failed to seed templates' });
    } finally {
      setSeeding(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) {
      setNotice({ kind: 'err', text: 'Template name is required.' });
      return;
    }
    const validItems = draft.items.filter((i) => i.label.trim().length > 0);
    if (validItems.length === 0) {
      setNotice({ kind: 'err', text: 'Add at least one checklist item with a label.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const isEdit = Boolean(draft.id);
      const res = await fetch('/api/service-tickets/checklists/templates', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isEdit ? { id: draft.id } : {}),
          code: draft.code.trim() || undefined,
          name: draft.name.trim(),
          checklistType: draft.checklistType,
          serviceTypeKey: draft.serviceTypeKey.trim() || null,
          isMandatory: draft.isMandatory,
          isActive: draft.isActive,
          items: validItems,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const saved = json.template as FsmChecklistTemplate;
      await loadData();
      if (saved) selectTemplate(saved);
      setNotice({ kind: 'ok', text: isEdit ? `Updated template "${saved.name}".` : `Created template "${saved.name}".` });
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to save template.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tpl: FsmChecklistTemplate) => {
    if (!confirm(`Delete checklist template "${tpl.name}"? Existing completed runs will remain intact.`)) return;
    setNotice(null);
    try {
      const res = await fetch(`/api/service-tickets/checklists/templates?id=${encodeURIComponent(tpl.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      if (draft.id === tpl.id) setDraft(makeEmptyDraft());
      await loadData();
      setNotice({ kind: 'ok', text: `Deleted checklist template "${tpl.name}".` });
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to delete template.' });
    }
  };

  const addItem = (type: ChecklistItemType = 'BOOL') => {
    const nextIdx = draft.items.length + 1;
    setDraft((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          id: `item_${Date.now().toString(36)}_${nextIdx}`,
          label: '',
          type,
          required: true,
          ...(type === 'BOOL' ? { failOnFalse: false } : {}),
        },
      ],
    }));
  };

  const updateItem = (idx: number, patch: Partial<ChecklistItemDef>) => {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    setDraft((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.items.length) return prev;
      const next = [...prev.items];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { ...prev, items: next };
    });
  };

  const removeItem = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== idx),
    }));
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 inline-flex items-center gap-1">
              <ClipboardCheck className="w-3.5 h-3.5" /> Digital SOP &amp; Safety Checklists
            </span>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
            Admin Checklist Template Builder
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Design reusable pre-work HSE safety checks, technical SOP checklists, QA inspections &amp; customer handover forms for the Technician Field App and signed FSR PDFs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/service-tickets"
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            ← Requests Desk
          </Link>
          <Link
            href="/service-tickets/field-app"
            className="px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
          >
            Open Field App
          </Link>
          <button
            type="button"
            onClick={handleSeedDefaults}
            disabled={seeding}
            className="px-3 py-2 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" /> {seeding ? 'Seeding…' : 'Seed Starter Templates'}
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(makeEmptyDraft());
              setNotice(null);
            }}
            className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> New Template
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex items-center gap-2 ${
            notice.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          {notice.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          {notice.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Template Library */}
        <div className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Templates ({filteredTemplates.length})
            </h2>
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              title="Refresh templates"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates…"
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {(['ALL', ...CHECKLIST_TYPES] as const).map((tp) => (
              <button
                key={tp}
                type="button"
                onClick={() => setFilterType(tp)}
                className={`px-2 py-1 rounded-lg text-[10px] font-semibold ${
                  filterType === tp
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tp === 'ALL' ? 'All' : tp.replace(/_/g, ' ')}
              </button>
            ))}
          </div>

          <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1">
            {loading ? (
              <p className="text-xs text-slate-500 py-6 text-center">Loading templates…</p>
            ) : filteredTemplates.length === 0 ? (
              <div className="p-5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">No checklist templates found.</p>
                <button
                  type="button"
                  onClick={handleSeedDefaults}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold"
                >
                  Seed Starter Templates
                </button>
              </div>
            ) : (
              filteredTemplates.map((tpl) => {
                const selected = draft.id === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    onClick={() => selectTemplate(tpl)}
                    className={`cursor-pointer rounded-xl border p-3 transition-all space-y-1.5 ${
                      selected
                        ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-indigo-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white leading-snug">
                          {tpl.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">{tpl.code}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => cloneTemplate(tpl)}
                          className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                          title="Clone template"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(tpl)}
                          className="p-1 rounded hover:bg-rose-500/20 text-rose-500"
                          title="Delete template"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold ${TYPE_BADGE[tpl.checklistType]}`}>
                        {tpl.checklistType.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[10px] text-slate-500 tabular-nums">{tpl.items.length} items</span>
                      {tpl.isMandatory && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[9px] font-semibold">
                          Mandatory
                        </span>
                      )}
                      {!tpl.isActive && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-500 text-[9px] font-semibold">
                          Inactive
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      Scope: {tpl.serviceTypeKey || 'All Service Types'}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Visual Template Editor + Live Mobile Preview */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                {draft.id ? `Editing Template: ${draft.name}` : 'Create New Checklist Template'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Completed checklists automatically appear inside signed Field Service Report (FSR) PDFs.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPreview((p) => !p)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                  showPreview
                    ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                <Eye className="w-3.5 h-3.5" /> {showPreview ? 'Back to Builder' : 'Field App Preview'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : draft.id ? 'Save Changes' : 'Create Template'}
              </button>
            </div>
          </div>

          {showPreview ? (
            /* Live Technician Field App Preview */
            <div className="max-w-md mx-auto rounded-2xl border-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 space-y-3 shadow-inner">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                <div>
                  <div className="text-[10px] uppercase font-bold text-indigo-600 dark:text-indigo-400">
                    Technician Mobile Preview
                  </div>
                  <div className="text-sm font-bold">{draft.name || 'Untitled Checklist'}</div>
                </div>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${TYPE_BADGE[draft.checklistType]}`}>
                  {draft.checklistType.replace(/_/g, ' ')}
                </span>
              </div>
              {draft.items.map((item, idx) => (
                <div
                  key={item.id}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2"
                >
                  <div className="text-xs font-medium text-slate-900 dark:text-white">
                    {idx + 1}. {item.label || 'Untitled check'}
                    {item.required && <span className="text-rose-500 ml-1">*</span>}
                    {item.failOnFalse && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[9px] font-semibold">
                        Safety Gate
                      </span>
                    )}
                  </div>
                  {item.type === 'BOOL' ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewVals((v) => ({ ...v, [item.id]: true }))}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border ${
                          previewVals[item.id] === true
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        PASS / YES
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewVals((v) => ({ ...v, [item.id]: false }))}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border ${
                          previewVals[item.id] === false
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        FAIL / NO
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        type={item.type === 'NUMBER' ? 'number' : 'text'}
                        value={typeof previewVals[item.id] === 'string' ? String(previewVals[item.id]) : ''}
                        onChange={(e) => setPreviewVals((v) => ({ ...v, [item.id]: e.target.value }))}
                        placeholder={
                          item.type === 'NUMBER'
                            ? `Enter reading${item.unit ? ` (${item.unit})` : ''}…`
                            : item.type === 'PHOTO'
                              ? 'Photo URL or mobile camera capture…'
                              : 'Enter observation…'
                        }
                        className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                      />
                      {item.unit && <span className="text-xs font-semibold text-slate-500">{item.unit}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            /* Template Metadata + Visual Item Editor */
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Template Name *
                  </label>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                    placeholder="e.g. Chiller Preventive Maintenance SOP"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Template Code (auto-generated if blank)
                  </label>
                  <input
                    type="text"
                    value={draft.code}
                    onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value.toUpperCase() }))}
                    placeholder="e.g. HVAC_CHILLER_PM"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Checklist Category
                  </label>
                  <select
                    value={draft.checklistType}
                    onChange={(e) => setDraft((d) => ({ ...d, checklistType: e.target.value as ChecklistType }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    {CHECKLIST_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {TYPE_LABELS[ct]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Service Type Scope
                  </label>
                  <select
                    value={draft.serviceTypeKey}
                    onChange={(e) => setDraft((d) => ({ ...d, serviceTypeKey: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="">Global — Applies to All Service Types</option>
                    {serviceTypes.map((st) => (
                      <option key={st.key} value={st.key}>
                        {st.name} ({st.key})
                      </option>
                    ))}
                    {draft.serviceTypeKey && !serviceTypes.some((s) => s.key === draft.serviceTypeKey) && (
                      <option value={draft.serviceTypeKey}>{draft.serviceTypeKey}</option>
                    )}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.isMandatory}
                    onChange={(e) => setDraft((d) => ({ ...d, isMandatory: e.target.checked }))}
                    className="rounded border-slate-400"
                  />
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                  Mandatory before visit completion
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.isActive}
                    onChange={(e) => setDraft((d) => ({ ...d, isActive: e.target.checked }))}
                    className="rounded border-slate-400"
                  />
                  Active in Field App
                </label>
              </div>

              {/* Checklist Items Builder */}
              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    Inspection Items ({draft.items.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {CHECKLIST_ITEM_TYPES.map((tp) => (
                      <button
                        key={tp}
                        type="button"
                        onClick={() => addItem(tp)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-300 text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> {ITEM_TYPE_LABEL[tp]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {draft.items.map((item, idx) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-slate-400 w-5 text-center tabular-nums">
                          {idx + 1}
                        </span>
                        <input
                          type="text"
                          value={item.label}
                          onChange={(e) => updateItem(idx, { label: e.target.value })}
                          placeholder="Inspection prompt / verification question…"
                          className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                        <select
                          value={item.type}
                          onChange={(e) => updateItem(idx, { type: e.target.value as ChecklistItemType })}
                          className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        >
                          {CHECKLIST_ITEM_TYPES.map((tp) => (
                            <option key={tp} value={tp}>
                              {ITEM_TYPE_LABEL[tp]}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => moveItem(idx, -1)}
                            disabled={idx === 0}
                            className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-30"
                            title="Move up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveItem(idx, 1)}
                            disabled={idx === draft.items.length - 1}
                            className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-30"
                            title="Move down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeItem(idx)}
                            className="p-1 rounded hover:bg-rose-500/20 text-rose-500"
                            title="Remove item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 pl-7 text-[11px]">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-600 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={item.required}
                            onChange={(e) => updateItem(idx, { required: e.target.checked })}
                          />
                          Required
                        </label>
                        {item.type === 'BOOL' && (
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-rose-600 dark:text-rose-400">
                            <input
                              type="checkbox"
                              checked={Boolean(item.failOnFalse)}
                              onChange={(e) => updateItem(idx, { failOnFalse: e.target.checked })}
                            />
                            Fail on NO (safety/QA gate)
                          </label>
                        )}
                        {item.type === 'NUMBER' && (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="text-slate-500">Unit:</span>
                            <input
                              type="text"
                              value={item.unit ?? ''}
                              onChange={(e) => updateItem(idx, { unit: e.target.value })}
                              placeholder="°C / PSI / V"
                              className="w-24 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
