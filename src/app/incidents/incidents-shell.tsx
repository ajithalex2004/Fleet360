'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import ModuleGuard from '@/components/ModuleGuard';
import AppShell from '@/components/nav/AppShell';
import { IncidentPrefsProvider } from './prefs';

export default function IncidentsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';

  // The ER Dispatch Board moved to the Ambulance Management module
  // (src/app/ambulance); /incidents/ambulance/* only redirect there.
  if (pathname.startsWith('/incidents/ambulance')) return <>{children}</>;

  return (
    <ModuleGuard moduleId="incidents" moduleName="Incident & Emergency Response System" moduleIcon="🚨">
      {/* AppShell renders the top bar (PlatformHomeBar) and the page scroll area. */}
      <AppShell>
        {/* The user's default page and time zone (Incidents › My settings). */}
        <IncidentPrefsProvider>
          <div className="p-6 text-[var(--text-main)]">{children}</div>
        </IncidentPrefsProvider>
      </AppShell>
    </ModuleGuard>
  );
}
