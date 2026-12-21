'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';

export default function IncidentsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  // The ER Dispatch Board is a full-screen specialist surface — it
  // brings its own chrome, so we render only the ModuleGuard around children.
  if (pathname === '/incidents/ambulance/dispatch') {
    return (
      <ModuleGuard moduleId="incidents" moduleName="Incident & Emergency Response System" moduleIcon="🚨">
        <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">{children}</div>
      </ModuleGuard>
    );
  }

  return (
    <ModuleGuard moduleId="incidents" moduleName="Incident & Emergency Response System" moduleIcon="🚨">
      {/* AppShell renders the top bar (PlatformHomeBar) and the page scroll area. */}
      <AppShell>
        <div className="p-6 text-[var(--text-main)]">{children}</div>
      </AppShell>
    </ModuleGuard>
  );
}
