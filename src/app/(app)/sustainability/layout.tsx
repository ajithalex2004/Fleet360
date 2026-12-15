'use client';

import ModuleGuard from '@/components/ModuleGuard';

export default function SustainabilityLayout({ children }: { children: React.ReactNode }) {
  return (
    <ModuleGuard moduleId="sustainability" moduleName="Sustainability & ESG" moduleIcon="🌱">
      <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-main)]">
        <div className="relative flex-1 min-h-0 overflow-y-auto p-6">{children}</div>
      </div>
    </ModuleGuard>
  );
}
