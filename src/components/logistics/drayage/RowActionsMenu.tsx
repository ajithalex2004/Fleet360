'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';

export interface RowActionItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
  /** Optional second line (e.g. "Planned: DRY-L1-1234"). */
  hint?: string;
  testId?: string;
}

const MENU_WIDTH = 224;

/**
 * "⋮" row menu for the secondary actions of a grid row. The menu is rendered in a portal with fixed
 * positioning, so it is never clipped by the grid's scroll container. Closes on outside click, Escape,
 * scroll or resize.
 */
export function RowActionsMenu({ items, label = 'More actions' }: { items: RowActionItem[]; label?: string }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = pos !== null;

  const close = useCallback(() => setPos(null), []);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) {
      close();
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const estHeight = items.length * 40 + 12;
    const below = r.bottom + 4;
    const top = below + estHeight > window.innerHeight ? Math.max(8, r.top - estHeight - 4) : below;
    const left = Math.min(Math.max(8, r.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8);
    setPos({ top, left });
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  if (items.length === 0) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        data-testid="row-actions-menu-button"
        className={`inline-flex items-center justify-center w-7 h-7 rounded-lg border text-[var(--text-muted)] transition-colors ${
          open
            ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
            : 'border-[var(--border-subtle)] bg-[var(--bg-main)] hover:text-[var(--text-main)] hover:border-blue-500/40'
        }`}
      >
        <MoreVertical className="w-4 h-4" />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-testid="row-actions-menu"
            style={{ position: 'fixed', top: pos.top, left: pos.left, width: MENU_WIDTH, zIndex: 60 }}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl py-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            {items.map((it) => (
              <button
                key={it.key}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                title={it.title}
                data-testid={it.testId}
                onClick={() => {
                  close();
                  it.onSelect();
                }}
                className="w-full flex items-start gap-2 px-3 py-2 text-left text-xs text-[var(--text-main)] hover:bg-blue-500/10 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span className="mt-0.5 shrink-0 text-[var(--text-muted)]">{it.icon}</span>
                <span className="min-w-0">
                  <span className="block font-semibold">{it.label}</span>
                  {it.hint && <span className="block text-[10px] text-[var(--text-muted)] truncate">{it.hint}</span>}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
