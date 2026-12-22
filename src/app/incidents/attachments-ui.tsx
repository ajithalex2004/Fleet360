'use client';
/**
 * Incident attachments in the UI (IMS guide 1.2 "Incident Attachment
 * Details"): the incident panel's Attachments section (list, open, add,
 * remove) and the file picker on the Report Incident form. Files are
 * checked again on the server (src/lib/incidents/attachments.ts).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_UPLOAD, type IncidentAttachment } from '@/lib/incidents/attachment-rules';
import { useIncidentPrefs } from './prefs';

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const isImage = (mime: string) => /^image\/(png|jpe?g|gif|webp)$/i.test(mime);
const icon = (mime: string) => (isImage(mime) ? '🖼️' : /pdf/i.test(mime) ? '📄' : /sheet|excel|csv/i.test(mime) ? '📊' : /word|document/i.test(mime) ? '📝' : '📎');

/** Quick browser-side checks so an obvious mistake doesn't need a round trip. */
export function pickProblem(files: File[]): string | null {
  if (files.length > MAX_ATTACHMENTS_PER_UPLOAD) return `Attach at most ${MAX_ATTACHMENTS_PER_UPLOAD} files at a time`;
  const big = files.find((f) => f.size > MAX_ATTACHMENT_BYTES);
  return big ? `${big.name} is larger than 10 MB` : null;
}

/** Uploads files to an incident; resolves to an error message or null. */
export async function uploadAttachments(incidentId: string, files: File[], description?: string): Promise<string | null> {
  const fd = new FormData();
  for (const f of files) fd.append('file', f);
  if (description?.trim()) fd.append('description', description.trim());
  try {
    const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/attachments`, { method: 'POST', body: fd });
    if (res.ok) return null;
    const d = await res.json().catch(() => ({}));
    return d.error ?? `Upload failed (HTTP ${res.status})`;
  } catch {
    return 'Upload failed: could not reach the server';
  }
}

/** The incident panel's Attachments section. */
export function AttachmentsPanel({ incidentId, onChanged }: { incidentId: string; onChanged?: () => void }) {
  const { fmt } = useIncidentPrefs();
  const [items, setItems] = useState<IncidentAttachment[]>([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<IncidentAttachment | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/attachments`, { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setItems(d.attachments ?? []); setAvailable(d.available !== false); }
    } finally { setLoading(false); }
  }, [incidentId]);
  useEffect(() => { void load(); }, [load]);

  async function add(files: File[]) {
    if (files.length === 0) return;
    const problem = pickProblem(files);
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    const err = await uploadAttachments(incidentId, files);
    setBusy(false);
    if (input.current) input.current.value = '';
    if (err) { setError(err); return; }
    await load(); onChanged?.();
  }

  async function remove(a: IncidentAttachment) {
    if (!window.confirm(`Remove ${a.fileName} from this incident?`)) return;
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/attachments/${encodeURIComponent(a.id)}`, { method: 'DELETE' });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error ?? 'Could not remove it'); return; }
      await load(); onChanged?.();
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-red-400 uppercase tracking-wider font-semibold">Attachments{items.length ? ` (${items.length})` : ''}</p>
        {available && (
          <>
            <input ref={input} type="file" multiple accept={ATTACHMENT_ACCEPT} className="hidden"
              onChange={(e) => void add(Array.from(e.target.files ?? []))} />
            <button type="button" disabled={busy} onClick={() => input.current?.click()}
              className="text-[11px] font-semibold text-sky-300 border border-sky-500/30 px-2.5 py-1 rounded-md hover:bg-sky-500/10 disabled:opacity-50">
              {busy ? 'Working…' : '📎 Add files'}
            </button>
          </>
        )}
      </div>

      {!available && <p className="text-xs text-[var(--text-faint)]">Attachments need database migration 20261227090000_incident_attachments_settings.</p>}
      {available && loading && <p className="text-xs text-[var(--text-faint)]">Loading…</p>}
      {available && !loading && items.length === 0 && (
        <p className="text-xs text-[var(--text-faint)]">No attachments. Photos, PDFs, Word / Excel files and text, up to 10 MB each.</p>
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}

      <ul className="space-y-1.5">
        {items.map((a) => (
          <li key={a.id} className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs">
            {isImage(a.mimeType) ? (
              <button type="button" onClick={() => setPreview(a)} className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- private /uploads file, not optimisable */}
                <img src={a.url} alt="" className="w-9 h-9 rounded object-cover border border-[var(--border-subtle)]" />
              </button>
            ) : <span className="text-lg shrink-0">{icon(a.mimeType)}</span>}
            <div className="min-w-0 flex-1">
              <a href={a.url} target="_blank" rel="noopener noreferrer" className="block truncate text-sky-300 hover:text-sky-200">{a.fileName}</a>
              <p className="text-[10px] text-[var(--text-faint)] truncate">
                {formatBytes(a.sizeBytes)} · {fmt(a.uploadedAt, { dateStyle: 'short', timeStyle: 'short' })}{a.uploadedBy ? ` · ${a.uploadedBy}` : ''}
                {a.description ? ` · ${a.description}` : ''}
              </p>
            </div>
            <button type="button" disabled={busy} onClick={() => void remove(a)} aria-label={`Remove ${a.fileName}`}
              className="text-[var(--text-faint)] hover:text-red-300 disabled:opacity-50">✕</button>
          </li>
        ))}
      </ul>

      {preview && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-6" onClick={() => setPreview(null)}>
          <div className="max-w-4xl max-h-full space-y-2" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element -- private /uploads file */}
            <img src={preview.url} alt={preview.fileName} className="max-h-[80vh] rounded-lg" />
            <div className="flex items-center justify-between text-xs text-slate-200">
              <span>{preview.fileName}</span>
              <button type="button" onClick={() => setPreview(null)} className="px-3 py-1 rounded bg-white/10 hover:bg-white/20">OK</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Files chosen on the Report Incident form; uploaded once the incident exists. */
export function AttachmentPicker({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  return (
    <div className="space-y-1">
      <input ref={input} type="file" multiple accept={ATTACHMENT_ACCEPT} className="hidden"
        onChange={(e) => {
          const next = [...files, ...Array.from(e.target.files ?? [])];
          const problem = pickProblem(next);
          setError(problem ?? '');
          if (!problem) onChange(next);
          e.target.value = '';
        }} />
      <button type="button" onClick={() => input.current?.click()} className="text-xs text-sky-300 hover:text-sky-200">📎 Attach files (optional)</button>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-1 text-[11px] rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-muted)]">
              {f.name} <span className="text-[var(--text-faint)]">{formatBytes(f.size)}</span>
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="hover:text-red-300">✕</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-[11px] text-red-300">{error}</p>}
    </div>
  );
}
