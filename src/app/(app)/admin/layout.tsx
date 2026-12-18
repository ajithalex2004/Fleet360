'use client';

import ModuleGuard from '@/components/ModuleGuard';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <ModuleGuard moduleId="admin" moduleName="Admin" moduleIcon="⚙️">
      <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-main)]">
        {/*
          Inner content area:
          - `relative`       — positioning context for child pages that use
                               `absolute inset-0` (e.g. /admin/roles) to fill
                               the page area.
          - `flex-1 min-h-0` — takes the remaining vertical space below
                               AppShell's top bar. min-h-0 lets it shrink below
                               its content height when an absolute child
                               pins itself to all four edges.
          - `overflow-y-auto` — pages with natural content height scroll here
                               (AppShell's top bar stays pinned to the top).
        */}
        <div className="relative flex-1 min-h-0 overflow-y-auto p-6">{children}</div>
      </div>
    </ModuleGuard>
  );
}
