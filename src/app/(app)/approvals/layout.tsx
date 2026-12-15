'use client';

export default function ApprovalsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg-canvas)]">
      <main className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
        <div className="relative flex-1 min-h-0 overflow-y-auto p-8">{children}</div>
      </main>
    </div>
  );
}
