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
  /** Colour of the item's background tint and icon, so each action is easy to spot. */
  tone?: RowActionTone;
}

export type RowActionTone =
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'orange'
  | 'violet'
  | 'cyan'
  | 'teal'
  | 'sky'
  | 'pink'
  | 'slate';

// Full class strings (not built from the tone name) so Tailwind keeps them in the build.
const TONE_CLASSES: Record<RowActionTone, { item: string; icon: string }> = {
  blue: { item: 'bg-blue-500/10 hover:bg-blue-500/20 border-blue-500/25', icon: 'text-blue-500' },
  emerald: { item: 'bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/25', icon: 'text-emerald-500' },
  amber: { item: 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/25', icon: 'text-amber-500' },
  rose: { item: 'bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/30', icon: 'text-rose-500' },
  orange: { item: 'bg-orange-500/10 hover:bg-orange-500/20 border-orange-500/25', icon: 'text-orange-500' },
  violet: { item: 'bg-violet-500/10 hover:bg-violet-500/20 border-violet-500/25', icon: 'text-violet-500' },
  cyan: { item: 'bg-cyan-500/10 hover:bg-cyan-500/20 border-cyan-500/25', icon: 'text-cyan-500' },
  teal: { item: 'bg-teal-500/10 hover:bg-teal-500/20 border-teal-500/25', icon: 'text-teal-500' },
  sky: { item: 'bg-sky-500/10 hover:bg-sky-500/20 border-sky-500/25', icon: 'text-sky-500' },
  pink: { item: 'bg-pink-500/10 hover:bg-pink-500/20 border-pink-500/25', icon: 'text-pink-500' },
  slate: { item: 'bg-slate-500/10 hover:bg-slate-500/20 border-slate-500/25', icon: 'text-slate-500' },
};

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
    const estHeight = items.length * 46 + 12;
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
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl p-1.5 space-y-1"
            onClick={(e) => e.stopPropagation()}
          >
            {items.map((it) => {
              const tone = TONE_CLASSES[it.tone ?? 'slate'];
              return (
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
                data-tone={it.tone ?? 'slate'}
                className={`w-full flex items-start gap-2 px-2.5 py-2 rounded-lg border text-left text-xs text-[var(--text-main)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${tone.item}`}
              >
                <span className={`mt-0.5 shrink-0 ${tone.icon}`}>{it.icon}</span>
                <span className="min-w-0">
                  <span className="block font-semibold">{it.label}</span>
                  {it.hint && <span className="block text-[10px] text-[var(--text-muted)] truncate">{it.hint}</span>}
                </span>
              </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
