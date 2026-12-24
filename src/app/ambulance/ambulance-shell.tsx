'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import PlatformHomeBar from '@/components/PlatformHomeBar';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';

export default function AmbulanceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  // The Auto-Dispatch CAD Board is a full-screen specialist surface — it
  // brings its own chrome, so render only ModuleGuard around children.
  if (pathname === '/ambulance/dispatch') {
    return (
      <ModuleGuard moduleId="ambulance" moduleName="Ambulance Management" moduleIcon="🚑">
        <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">{children}</div>
      </ModuleGuard>
    );
  }

  return (
    <ModuleGuard moduleId="ambulance" moduleName="Ambulance Management" moduleIcon="🚑">
      <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-main)]">
        <PlatformHomeBar moduleName="Ambulance Management" moduleIcon="🚑" accentColor="from-rose-600 to-pink-700" />
        <AppShell>
          <div className="p-6">{children}</div>
        </AppShell>
      </div>
    </ModuleGuard>
  );
}
