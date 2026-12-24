'use client';

import React from 'react';
import PlatformHomeBar from '@/components/PlatformHomeBar';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';

export default function IncidentsShell({ children }: { children: React.ReactNode }) {
  return (
    <ModuleGuard moduleId="incidents" moduleName="Incident & Emergency Response" moduleIcon="🚨">
      <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-main)]">
        <PlatformHomeBar moduleName="Incident & Emergency Response" moduleIcon="🚨" accentColor="from-red-500 to-rose-600" />
        <AppShell>
          <div className="p-6">{children}</div>
        </AppShell>
      </div>
    </ModuleGuard>
  );
}
