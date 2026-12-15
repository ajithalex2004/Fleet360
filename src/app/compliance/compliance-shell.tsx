'use client';

import React from 'react';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';

export default function ComplianceShell({ children }: { children: React.ReactNode }) {
  return (
    <ModuleGuard moduleId="compliance" moduleName="Compliance & Regulatory" moduleIcon="⚖️">
      {/* AppShell renders the top bar (PlatformHomeBar) and the page scroll area. */}
      <AppShell>
        <div className="p-6 text-[var(--text-main)]">{children}</div>
      </AppShell>
    </ModuleGuard>
  );
}
