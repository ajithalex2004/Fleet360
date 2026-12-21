'use client';
import React from 'react';

/** Prev / next pager for the server-paged incident lists. */
export function Pager({
  page, pageCount, total, pageSize, onPage, disabled,
}: {
  page: number; pageCount: number; total: number; pageSize: number;
  onPage: (page: number) => void; disabled?: boolean;
}) {
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const btn = 'text-xs px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] disabled:opacity-40 disabled:hover:text-[var(--text-muted)] transition-colors';
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
      <span>Showing {from}–{to} of {total}</span>
      <div className="flex items-center gap-2">
        <button type="button" className={btn} disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>← Prev</button>
        <span>Page {page} of {pageCount}</span>
        <button type="button" className={btn} disabled={disabled || page >= pageCount} onClick={() => onPage(page + 1)}>Next →</button>
      </div>
    </div>
  );
}
