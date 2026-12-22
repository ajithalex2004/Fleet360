'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';

/**
 * Ambulance Management module shell (split out of the Incidents module).
 * The ER Dispatch Board is a full-screen specialist surface with its own
 * chrome, so it gets only the ModuleGuard.
 */
export default function AmbulanceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  if (pathname === '/ambulance/dispatch') {
    return (
      <ModuleGuard moduleId="ambulance-mgmt" moduleName="Ambulance Management" moduleIcon="🚑">
        <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)]">{children}</div>
      </ModuleGuard>
    );
  }

  return (
    <ModuleGuard moduleId="ambulance-mgmt" moduleName="Ambulance Management" moduleIcon="🚑">
      {/* AppShell renders the top bar (PlatformHomeBar) and the page scroll area. */}
      <AppShell>
        <div className="p-6 text-[var(--text-main)]">{children}</div>
      </AppShell>
    </ModuleGuard>
  );
}
